import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isMissingFileError } from './fileLockRetry'

export async function readFileSnapshot(filePath: string, maxBytes: number, binary: boolean): Promise<{ data: Buffer; truncated: boolean; originalSize: number; startOffset: number; endOffset: number; capturedAt: string }> {
  const handle = await fs.open(filePath, 'r')
  try {
    const stat = await handle.stat()
    const capturedAt = new Date().toISOString()
    if (binary && stat.size > maxBytes) throw new Error(`binary file exceeds ${maxBytes} bytes`)
    const length = Math.min(maxBytes, stat.size)
    let startOffset = Math.max(0, stat.size - length)
    const buffer = Buffer.alloc(length)
    let bytesRead = 0
    while (bytesRead < length) {
      const read = await handle.read(buffer, bytesRead, length - bytesRead, startOffset + bytesRead)
      if (!read.bytesRead) break
      bytesRead += read.bytesRead
    }
    let data = buffer.subarray(0, bytesRead)
    let endOffset = startOffset + bytesRead
    if (!binary && startOffset > 0) {
      const before = Buffer.alloc(1)
      await handle.read(before, 0, 1, startOffset - 1)
      if (before[0] !== 10) {
        const newline = data.indexOf(10)
        const skip = newline < 0 ? data.length : newline + 1
        data = data.subarray(skip)
        startOffset += skip
      }
    }
    if (!binary && /\.jsonl$/i.test(filePath) && data.length && data[data.length - 1] !== 10) {
      // A writer may still be appending the final record; export complete records only.
      const lastNewline = data.lastIndexOf(10)
      data = data.subarray(0, lastNewline + 1)
      endOffset = startOffset + data.length
    }
    return { data, truncated: startOffset > 0 || endOffset < stat.size, originalSize: stat.size, startOffset, endOffset, capturedAt }
  } finally {
    await handle.close()
  }
}

const DIAGNOSTIC_LOG_BYTES = 8 * 1024 * 1024

/** Caller serializes writes to this log. Keep the current file and one previous file. */
export async function appendDiagnosticJsonl(target: string, line: string, maxBytes = DIAGNOSTIC_LOG_BYTES): Promise<void> {
  const bytes = Buffer.byteLength(line)
  if (bytes > maxBytes) throw new Error('Diagnostic log record exceeds the file limit')
  await fs.mkdir(path.dirname(target), { recursive: true })
  const size = await fs.stat(target).then(stat => stat.size).catch(error => {
    if (!isMissingFileError(error)) throw error
    return 0
  })
  if (size + bytes > maxBytes) {
    const previous = target.replace(/\.jsonl$/u, '.previous.jsonl')
    if (size > maxBytes) {
      // Upgrading an oversized log keeps the newest complete records from a bounded tail read.
      const { data } = await readFileSnapshot(target, maxBytes, false)
      if (data.length) {
        const temporary = `${previous}.${randomUUID()}.tmp`
        try {
          await fs.writeFile(temporary, data, { flag: 'wx', mode: 0o600 })
          await fs.rename(temporary, previous)
        } finally {
          await fs.rm(temporary, { force: true }).catch(() => undefined)
        }
      }
      await fs.unlink(target)
    } else {
      await fs.rename(target, previous)
    }
  }
  await fs.appendFile(target, line, { encoding: 'utf8', mode: 0o600 })
}
