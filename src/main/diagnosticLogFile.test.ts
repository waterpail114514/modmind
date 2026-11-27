import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { appendDiagnosticJsonl } from './diagnosticLogFile'

it('keeps a bounded tail of complete records when rotating a legacy oversized AI log', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-ai-log-'))
  const current = path.join(root, 'ai-output-events.jsonl')
  const previous = path.join(root, 'ai-output-events.previous.jsonl')
  const limit = 64
  const recent = '{"recent":"新记录"}\n'
  const line = `${JSON.stringify({ content: 'a'.repeat(42) })}\n`
  const open = fs.open.bind(fs)
  const reads: { length: number; position: number }[] = []
  try {
    await fs.writeFile(current, '{"legacy":"' + 'x'.repeat(1024 * 1024) + '"}\n' + recent + '{"torn":')
    const probe = vi.spyOn(fs, 'open').mockImplementation((async (...args) => {
      const handle = await open(...args)
      if (args[0] === current && args[1] === 'r') {
        const read = handle.read.bind(handle)
        handle.read = ((buffer: Buffer, offset: number, length: number, position: number) => {
          reads.push({ length, position })
          return read(buffer, offset, length, position)
        }) as typeof handle.read
      }
      return handle
    }) as typeof fs.open)
    try { await appendDiagnosticJsonl(current, line, limit) }
    finally { probe.mockRestore() }
    expect(reads).toHaveLength(2)
    expect(reads.reduce((sum, read) => sum + read.length, 0)).toBeLessThanOrEqual(limit + 1)
    expect(reads.every(read => read.position > 1024 * 1024 - limit)).toBe(true)
    expect(await fs.readFile(previous, 'utf8')).toBe(recent)
    expect(await fs.readFile(current, 'utf8')).toBe(line)

    await appendDiagnosticJsonl(current, line, limit)
    expect(await fs.readFile(previous, 'utf8')).toBe(line)
    expect(await fs.readFile(current, 'utf8')).toBe(line)
    expect((await fs.readdir(root)).sort()).toEqual(['ai-output-events.jsonl', 'ai-output-events.previous.jsonl'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
