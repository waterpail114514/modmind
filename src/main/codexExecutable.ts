import { fileStamp } from './preparationFiles'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { windowsCmdInvocation } from './windowsCommand'

export async function validateCodexFile(root: string, executable: string): Promise<void> {
  const relative = path.relative(await fs.realpath(root), await fs.realpath(executable))
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative) || !(await fs.lstat(executable)).isFile()) {
    throw new Error('Codex 执行文件必须是运行时目录内的普通文件')
  }
}
const verifiedVersions = new Map<string, { stamp: string; version: string }>()

export async function probeCodexExecutable(executable: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted()
  // Relative commands and script launchers may resolve a different binary on every invocation.
  const nativePath = path.isAbsolute(executable) && (process.platform === 'win32' ? /\.exe$/i.test(executable) : path.basename(executable) === 'codex')
  const stamp = nativePath ? await fs.stat(executable).then(fileStamp, () => undefined) : undefined
  signal?.throwIfAborted()
  const cached = verifiedVersions.get(executable)
  if (cached && stamp && cached.stamp === stamp) return cached.version
  const version = await runVersion(executable, signal)
  if (stamp) {
    if (verifiedVersions.size >= 16) verifiedVersions.delete(verifiedVersions.keys().next().value!)
    verifiedVersions.set(executable, { stamp, version })
  }
  return version
}

function runVersion(executable: string, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const invocation = process.platform === 'win32' && /\.cmd$/i.test(executable)
      ? windowsCmdInvocation(executable, ['--version'])
      : process.platform === 'win32' && /\.ps1$/i.test(executable)
        ? { command: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', executable, '--version'], windowsVerbatimArguments: false }
        : { command: process.platform === 'win32' && path.isAbsolute(executable) ? path.toNamespacedPath(executable) : executable, args: ['--version'], windowsVerbatimArguments: false }
    execFile(invocation.command, invocation.args, { timeout: 10_000, maxBuffer: 64 * 1024, windowsHide: true, windowsVerbatimArguments: invocation.windowsVerbatimArguments, signal }, (error, stdout, stderr) => {
      if (signal?.aborted) { reject(Object.assign(new Error('Codex 版本检查已停止'), { name: 'AbortError', cause: error })); return }
      const version = `${stdout}\n${stderr}`.match(/(?:^|\s)v?(\d+\.\d+\.\d+)(?:\s|$)/)?.[1]
      if (error || !version) reject(new Error(`无法运行 Codex (${executable})：${error?.message ?? '版本输出无效'}；请检查架构和执行权限`))
      else resolve(version)
    })
  })
}
