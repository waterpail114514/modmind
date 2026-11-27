import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process'
import path from 'node:path'

const owned = new Map<ChildProcess, number>()
const stopping = new WeakMap<ChildProcess, Promise<void>>()
let shuttingDown = false

/** Only register a child actually created with detached:true on POSIX. */
function registerManagedChild<T extends ChildProcess>(child: T): T {
  const register = (): void => {
    if (!child.pid || child.pid === process.pid) return
    owned.set(child, child.pid)
    if (shuttingDown) void stopProcessTree(child)
  }
  register()
  child.once('spawn', register)
  // Do not leave orphan descendants or retain a stale PID after the leader exits.
  child.once('exit', () => {
    if (process.platform === 'win32') { owned.delete(child); return }
    try {
      if (groupExists(child)) void stopProcessTree(child)
      else owned.delete(child)
    } catch (error) { console.error('[process-tree] Cannot inspect exited group', error) }
  })
  return child
}

export const spawnManaged: typeof spawn = ((command: string, argvOrOptions?: string[] | import('node:child_process').SpawnOptions, options?: import('node:child_process').SpawnOptions) => {
  if (shuttingDown) throw new Error('应用正在退出，不能启动新任务')
  const argv = Array.isArray(argvOrOptions) ? argvOrOptions : []
  const settings = Array.isArray(argvOrOptions) ? options : argvOrOptions
  return registerManagedChild(spawn(command, argv, { ...settings, detached: process.platform !== 'win32' }))
}) as typeof spawn

function groupExists(child: ChildProcess): boolean {
  const pid = owned.get(child)
  if (!pid || pid <= 1 || pid === process.pid) return false
  try { process.kill(-pid, 0); return true }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ESRCH') return false
    // Darwin can report EPERM for an empty group or one containing only zombies.
    // Confirm there are no live members before treating that group as exited.
    if (process.platform === 'darwin' && code === 'EPERM') {
      try {
        const rows = execFileSync('/bin/ps', ['-axo', 'pgid=,stat='], { encoding: 'utf8', timeout: 5000 })
          .trim().split('\n').filter(Boolean).map(row => row.trim().match(/^(\d+)\s+(\S+)$/))
        if (rows.length && rows.every(row => row !== null)
          && !rows.some(row => Number(row![1]) === pid && !row![2].startsWith('Z'))) return false
      } catch { /* Preserve the original permission error if inspection fails. */ }
    }
    throw error
  }
}

const WINDOWS_SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows'
const WINDOWS_TASKKILL = path.win32.join(WINDOWS_SYSTEM_ROOT, 'System32', 'taskkill.exe')
const WINDOWS_POWERSHELL = path.win32.join(WINDOWS_SYSTEM_ROOT, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

function runWindowsCommand(file: string, args: string[], timeoutMs: number): Promise<{ failed: boolean; stdout: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: timeoutMs }, (error, stdout) => {
      resolve({ failed: Boolean(error), stdout: String(stdout ?? '') })
    })
  })
}

function processIsAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch { return false }
}

/** Direct children of a pid. Windows keeps reporting them after the parent exits, so orphans remain traceable. */
async function windowsChildPids(parentPid: number, timeoutMs: number): Promise<number[]> {
  const script = `$ErrorActionPreference='SilentlyContinue';Get-CimInstance Win32_Process -Filter "ParentProcessId=${parentPid}" | Select-Object -ExpandProperty ProcessId`
  const { failed, stdout } = await runWindowsCommand(WINDOWS_POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], timeoutMs)
  if (failed) return []
  return stdout.split(/\s+/).map(Number).filter((pid) => Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid)
}

/**
 * Terminates the descendants of a Windows process that has already exited.
 * `taskkill /t` walks the tree of a *live* pid, so after the leader exits it can
 * no longer reach anything; without this sweep a departed Codex CLI leaves the
 * MCP server and background shell holding its inherited stdio pipes open, which
 * keeps the turn pending forever (the UI stays on 正在处理 after the answer).
 */
async function terminateWindowsOrphans(deadPid: number, timeoutMs: number): Promise<void> {
  // A live process means the pid was recycled; never touch a foreign tree.
  if (processIsAlive(deadPid)) return
  const found: number[] = []
  const queue = [deadPid]
  const seen = new Set<number>()
  while (queue.length) {
    for (const pid of await windowsChildPids(queue.shift()!, timeoutMs)) {
      if (seen.has(pid)) continue
      seen.add(pid)
      found.push(pid)
      queue.push(pid)
    }
  }
  for (const pid of found.reverse()) {
    if (!processIsAlive(pid)) continue
    await runWindowsCommand(WINDOWS_TASKKILL, ['/pid', String(pid), '/t', '/f'], timeoutMs)
  }
}

export function terminateProcessTree(child: ChildProcess, options: { gracefulTimeoutMs?: number; windowsTimeoutMs?: number } = {}): Promise<void> {
  const active = stopping.get(child)
  if (active) return active
  const task = (async () => {
    if (!child.pid || child.pid <= 1 || child.pid === process.pid) return
    if (process.platform === 'win32') {
      const timeoutMs = options.windowsTimeoutMs ?? 3_000
      if (child.exitCode != null || child.signalCode != null) {
        await terminateWindowsOrphans(child.pid, timeoutMs).catch(() => undefined)
        owned.delete(child)
        return
      }
      await new Promise<void>((resolve, reject) => {
        execFile(WINDOWS_TASKKILL, ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, timeout: timeoutMs }, error => {
          if (error && child.exitCode == null && child.signalCode == null) reject(error)
          else resolve()
        })
      })
      // The leader is gone now, so a straggler it spawned after the tree walk survives.
      await terminateWindowsOrphans(child.pid!, timeoutMs).catch(() => undefined)
      owned.delete(child)
      return
    }
    const pid = owned.get(child)
    const alive = (): boolean => pid ? groupExists(child) : child.exitCode == null && child.signalCode == null
    const signal = (value: NodeJS.Signals): void => {
      try { if (pid) process.kill(-pid, value); else child.kill(value) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error }
    }
    if (!alive()) { owned.delete(child); return }
    signal('SIGTERM')
    const deadline = Date.now() + (options.gracefulTimeoutMs ?? 3000)
    while (alive() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
    if (alive()) signal('SIGKILL')
    const killDeadline = Date.now() + 2000
    while (alive() && Date.now() < killDeadline) await new Promise((resolve) => setTimeout(resolve, 50))
    if (alive()) throw new Error(`进程组 ${pid ?? child.pid} 未确认退出`)
    owned.delete(child)
  })()
  stopping.set(child, task)
  void task.finally(() => stopping.delete(child)).catch(() => undefined)
  return task
}

/** Cancellation callbacks cannot await; shutdown still joins their termination promises. */
export async function stopProcessTree(child: ChildProcess): Promise<void> {
  await terminateProcessTree(child).catch((error) => console.error('[process-tree]', error))
}

export function beginProcessShutdown(): void { shuttingDown = true }
export async function shutdownProcessTrees(): Promise<void> {
  beginProcessShutdown()
  const results = await Promise.allSettled([...owned.keys()].map((child) => terminateProcessTree(child)))
  const errors = results.filter((result) => result.status === 'rejected')
  if (errors.length) throw new AggregateError(errors.map((result) => (result as PromiseRejectedResult).reason), '进程树清理失败')
}
