import { promises as fs } from 'node:fs'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { redactDiagnosticText } from '../../../../src/shared/redactDiagnosticText'

const gameLog = 'logs/latest.log'
const launcherLog = 'launcher-console.log'
const sources = [gameLog, launcherLog]
// Keep the numeric cursor compatible while marking offsets from the launcher log.
const launcherCursorMarker = 2 ** 52
const fatalLoaderMessage = /Incompatible mods found|Some of your mods are incompatible|Mod resolution (?:encountered an incompatible mod set|failed)|ModLoadingException|Missing or unsupported mandatory dependencies|ModLoadingIssue.*ERROR/i

async function tail(directory: string, source: string, after: number) {
  const file = path.join(directory, source)
  await assertContentTarget(directory, file)
  const handle = await fs.open(file, 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
  if (!handle) return
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) return
    const { size } = stat
    const start = Math.max(after <= size ? after : 0, size - 65536)
    const buffer = Buffer.alloc(size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    return { source, text: redactDiagnosticText(buffer.toString('utf8', 0, bytesRead)), cursor: start + bytesRead, truncated: start > after || after > size }
  } finally { await handle.close() }
}

export async function readClientLaunchLog(directory: string, after: unknown = 0) {
  if (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0) throw new Error('日志游标无效')
  const previousSource = after >= launcherCursorMarker ? launcherLog : gameLog
  const offset = previousSource === launcherLog ? after - launcherCursorMarker : after
  for (const source of sources) {
    const result = await tail(directory, source, source === previousSource ? offset : 0)
    if (!result || result.cursor === 0) continue
    const cursor = result.cursor + (source === launcherLog ? launcherCursorMarker : 0)
    return { ...result, cursor }
  }
  return { text: '', cursor: 0, truncated: false }
}

export async function loaderFailure(directory: string) {
  for (const source of sources) {
    const log = await tail(directory, source, 0)
    if (!log) continue
    const lines = log.text.split(/\r?\n/)
    const index = lines.findIndex(line => fatalLoaderMessage.test(line))
    if (index < 0) continue
    const details = lines.slice(index, index + 28).filter(line => line.trim() && !/^\s*at\s/.test(line))
    return '模组加载失败（' + source + '）\n' + details.join('\n').slice(0, 3500)
  }
}

export async function waitForClientControl(directory: string, signal: AbortSignal, ready: (signal: AbortSignal) => Promise<unknown>) {
  const stop = new AbortController()
  const combined = AbortSignal.any([signal, stop.signal])
  const observe = async () => {
    while (true) {
      combined.throwIfAborted()
      // Missing or unreadable diagnostics must not prevent a healthy bridge from connecting.
      const failure = await loaderFailure(directory).catch(() => undefined)
      if (failure) {
        // Fabric can print the localized dependency list just after the first error line.
        await delay(400, undefined, { signal: combined })
        throw new Error(await loaderFailure(directory).catch(() => undefined) ?? failure)
      }
      await delay(1200, undefined, { signal: combined })
    }
  }
  try { await Promise.race([ready(combined), observe()]) }
  finally { stop.abort() }
}
