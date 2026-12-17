import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import extractZip from 'extract-zip'
import { afterEach, describe, expect, it } from 'vitest'
import { DiagnosticArchiveCollector, summarizeDiagnosticDirectory } from './diagnosticArchive'
import { collectDiagnosticArchive, collectAdditionalAppLogs, exportRecoveryDiagnostics } from './diagnosticDelivery'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

function reportFrom(entries: Array<{ name: string; data: Buffer }>): Record<string, unknown> {
  const report = entries.find((entry) => entry.name === 'collection-report.json')
  if (!report) throw new Error('collection report missing')
  return JSON.parse(report.data.toString('utf8')) as Record<string, unknown>
}

it('creates workbench and specialist reading copies during export, merges reply fragments and redacts their joined text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-journal-export-'))
  temporaryRoots.push(root)
  const journal = path.join(root, 'workbench-journal', 'example')
  await fs.mkdir(journal, { recursive: true })
  const parts = ['先核对。', 'token=', 'examplecredential']
  const payloads = parts.map(content => ({ kind: 'delta', streamId: 'reply', time: '2026-11-30T05:00:00Z', content }))
  const events = payloads.map((payload, i) => ({ sequence: i + 1, eventId: 'e' + i, generation: 0, turnId: 'turn', kind: 'output', time: payload.time, payload }))
  const file = path.join(journal, 'events.jsonl')
  await fs.writeFile(file, [...events, events[2]].map(event => JSON.stringify(event)).join('\n') + '\n{"torn":')
  const id = 'a'.repeat(64)
  const trail = path.join(root, id + '.jsonl')
  await fs.writeFile(trail, payloads.map(payload => JSON.stringify({ kind: 'output', payload })).join('\n') + '\n')
  const collector = new DiagnosticArchiveCollector()
  await collector.addFile(file, 'project/evidence/workbench-journal/example/events.jsonl')
  await collector.addFile(trail, 'project/evidence/specialists/sessions/' + id + '.jsonl')
  const copies = collector.finalize().filter(entry => entry.name.endsWith('.txt'))
  expect(copies).toHaveLength(2)
  for (const { data } of copies) {
    const text = data.toString('utf8')
    expect(text).toContain('回复')
    expect(text).toContain('先核对。token=[REDACTED]')
    expect(text).not.toContain('examplecredential')
    expect(text.split('先核对。')).toHaveLength(2)
  }
  expect(await fs.readdir(journal)).toEqual(['events.jsonl'])
})

describe('DiagnosticArchiveCollector', () => {
  it('keeps complete page captures after ordinary generated-file budgets have been reached', async () => {
    const collector = new DiagnosticArchiveCollector({ maxFileBytes: 64 * 1024, maxFiles: 10 })
    for (let index = 0; index < 12; index++) {
      await collector.addBuffer(`pages/${index}.html`, Buffer.from(`${'x'.repeat(70 * 1024)}TAIL-${index}`), false, true)
      await collector.addJson(`pages/${index}.state.json`, { index }, true)
    }
    const entries = collector.finalize()
    expect(entries.find(entry => entry.name === 'pages/11.html')?.data.toString()).toMatch(/TAIL-11$/)
    expect(reportFrom(entries)).toMatchObject({ totals: { collected: 24, skipped: 0 } })
  })
  it('includes late AI logs after crossing the former 160 MiB budget', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-large-export-'))
    temporaryRoots.push(root)
    const snapshot = path.join(root, 'snapshot.gz')
    const file = await fs.open(snapshot, 'w')
    const snapshotSize = 21 * 1024 * 1024
    try { await file.truncate(snapshotSize) } finally { await file.close() }
    const aiLog = path.join(root, 'ai-output-events.jsonl')
    await fs.writeFile(aiLog, '{"token":"private-value","message":"AI failure evidence"}\n{"partial":')
    const target = path.join(root, 'support.zip')
    const count = await collectDiagnosticArchive(target, async collector => {
      for (let replica = 0; replica < 8; replica++) await collector.addFile(snapshot, `project/${replica}.gz`)
      await collector.addFile(aiLog, 'app-logs/ai-output-events.jsonl')
      await collector.addJson('support-request.json', { description: 'include generated evidence' })
    })
    expect(count).toBe(11)
    const extracted = path.join(root, 'unpacked')
    await extractZip(target, { dir: extracted })
    expect((await fs.stat(path.join(extracted, 'project/7.gz'))).size).toBe(snapshotSize)
    const exported = await fs.readFile(path.join(extracted, 'app-logs/ai-output-events.jsonl'), 'utf8')
    expect(JSON.parse(exported)).toMatchObject({ message: 'AI failure evidence' })
    expect(exported).not.toContain('private-value')
    const report = JSON.parse(await fs.readFile(path.join(extracted, 'collection-report.json'), 'utf8'))
    expect(report).toMatchObject({ limits: { maxTotalBytes: null }, totals: { collected: 10, skipped: 0 }, items: expect.arrayContaining([
      expect.objectContaining({ archiveName: 'app-logs/ai-output-events.jsonl', status: 'collected', truncated: true })
    ]) })
    expect(report.totals.archiveBytes).toBeGreaterThan(160 * 1024 * 1024)
  }, 30_000)

  it('records byte-identical evidence by reference when content dedupe is enabled', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-dedupe-'))
    temporaryRoots.push(root)
    const archiveBytes = Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02, 0x03, 0x00])
    const primary = path.join(root, 'primary.snapshot.gz')
    const mirror = path.join(root, 'mirror.snapshot.gz')
    const other = path.join(root, 'other.snapshot.gz')
    await fs.writeFile(primary, archiveBytes)
    await fs.writeFile(mirror, archiveBytes)
    await fs.writeFile(other, Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x04, 0x05, 0x06, 0x00]))
    const collector = new DiagnosticArchiveCollector({ dedupeContent: true })
    const first = 'project/evidence/workbench-store/a/revisions/1.snapshot.gz'
    const second = 'app-runtime/project-evidence/workbench-mirror/a/revisions/1.snapshot.gz'
    await collector.addFile(primary, first)
    await collector.addFile(mirror, second)
    await collector.addFile(other, 'project/evidence/workbench-store/a/revisions/2.snapshot.gz')
    const entries = collector.finalize()
    expect(entries.filter(entry => entry.name.endsWith('.snapshot.gz')).map(entry => entry.name)).toEqual([
      'project/evidence/workbench-store/a/revisions/1.snapshot.gz',
      'project/evidence/workbench-store/a/revisions/2.snapshot.gz'
    ])
    expect(reportFrom(entries)).toMatchObject({ items: expect.arrayContaining([
      expect.objectContaining({ archiveName: first, status: 'collected' }),
      expect.objectContaining({ archiveName: second, status: 'skipped', duplicateOf: first, reason: expect.stringContaining('identical content') }),
      expect.objectContaining({ archiveName: 'project/evidence/workbench-store/a/revisions/2.snapshot.gz', status: 'collected' })
    ]) })
  })

  it('keeps per-source offsets and capture times when only the complete JSONL records match', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-offsets-'))
    temporaryRoots.push(root)
    const row = '{"row":1}\n'
    const target = path.join(root, 'support.zip')
    const logs = [row, row + '{"row":2', '{"row":0}\n' + row]
    await collectDiagnosticArchive(target, async collector => {
      for (const [index, text] of logs.entries()) {
        const name = index + '.jsonl'
        await fs.writeFile(path.join(root, name), text)
        await collector.addFile(path.join(root, name), name, index === 2 ? row.length : undefined)
      }
    }, { dedupeContent: true })
    const dir = path.join(root, 'unpacked')
    await extractZip(target, { dir })
    expect((await fs.readdir(dir)).sort()).toEqual(['0.jsonl', 'collection-report.json'])
    expect(await fs.readFile(path.join(dir, '0.jsonl'), 'utf8')).toBe(row)
    const report = JSON.parse(await fs.readFile(path.join(dir, 'collection-report.json'), 'utf8'))
    const duplicate = { status: 'skipped', duplicateOf: '0.jsonl', capturedAt: expect.any(String), truncated: true }
    expect(report.items).toMatchObject([
      { archiveName: '0.jsonl', status: 'collected', size: 10, startOffset: 0, endOffset: 10, truncated: false },
      { ...duplicate, archiveName: '1.jsonl', size: 18, startOffset: 0, endOffset: 10 },
      { ...duplicate, archiveName: '2.jsonl', size: 20, startOffset: 10, endOffset: 20 }
    ])
  })

  it('leaves raw page caches out of normal and recovery ZIPs while retaining ordinary logs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-cache-'))
    temporaryRoots.push(root)
    const logs = path.join(root, 'logs')
    const cache = path.join(logs, 'diagnostic-pages', 'old-session', '2', 'other-project')
    await fs.mkdir(cache, { recursive: true })
    await fs.writeFile(path.join(cache, 'editor.json'), '{"html":"<img src=data:image/png;base64,QUJD>"}')
    await fs.writeFile(path.join(logs, 'startup.log'), 'startup failure')
    await fs.mkdir(path.join(logs, 'diagnostic-history'))
    await fs.writeFile(path.join(logs, 'diagnostic-history', 'today.jsonl'), '{}\n')
    for (const mode of ['normal', 'recovery']) {
      const target = path.join(root, mode + '.zip')
      if (mode === 'recovery') await exportRecoveryDiagnostics({ logs, userData: root, target })
      else await collectDiagnosticArchive(target, collector => collectAdditionalAppLogs(collector, logs, new Set()))
      const dir = path.join(root, mode)
      await extractZip(target, { dir })
      const files = await fs.readdir(path.join(dir, 'app-logs'))
      expect(files).not.toContain('diagnostic-pages')
      expect(files.includes('diagnostic-history')).toBe(mode === 'recovery')
      expect(await fs.readFile(path.join(dir, 'app-logs', 'startup.log'), 'utf8')).toBe('startup failure')
    }
  })

  it('preserves an existing ZIP and cleans up staging after collection fails', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-export-failure-'))
    temporaryRoots.push(root)
    const target = path.join(root, 'support.zip')
    await fs.writeFile(target, 'previous export')
    await expect(collectDiagnosticArchive(target, async collector => {
      await collector.addJson('event.json', { persisted: true })
      throw new Error('collection interrupted')
    })).rejects.toThrow('collection interrupted')
    expect(await fs.readFile(target, 'utf8')).toBe('previous export')
    expect(await fs.readdir(root)).toEqual(['support.zip'])
  })

  it('reports a write failure when the destination directory disappears', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-export-missing-directory-'))
    temporaryRoots.push(root)
    const target = path.join(root, 'missing', 'support.zip')
    await expect(collectDiagnosticArchive(target, async collector => {
      await collector.addBuffer('event.log', Buffer.alloc(1024 * 1024))
    })).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readdir(root)).toEqual([])
  })

  it('collects newly modified logs and reports missing and partial files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-archive-'))
    temporaryRoots.push(root)
    await fs.writeFile(path.join(root, 'active.log'), 'token=super-secret\nlatest line\n', 'utf8')
    await fs.writeFile(path.join(root, 'asset.partial-123'), 'partial bytes', 'utf8')
    await fs.writeFile(path.join(root, 'artifact.jar'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 1, 2, 3]))
    const collector = new DiagnosticArchiveCollector()

    await collector.addDirectory(root, 'runtime')
    await collector.addFile(path.join(root, 'missing.log'), 'runtime/missing.log')
    const entries = collector.finalize()

    const active = entries.find((entry) => entry.name === 'runtime/active.log')
    expect(active?.data.toString('utf8')).toContain('latest line')
    expect(active?.data.toString('utf8')).not.toContain('super-secret')
    const report = reportFrom(entries) as { items: Array<Record<string, unknown>> }
    expect(report.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ archiveName: 'runtime/active.log', status: 'collected' }),
      expect.objectContaining({ archiveName: 'runtime/asset.partial-123', status: 'skipped', reason: expect.stringContaining('metadata retained') }),
      expect.objectContaining({ archiveName: 'runtime/artifact.jar', status: 'skipped', reason: expect.stringContaining('binary content omitted') }),
      expect.objectContaining({ archiveName: 'runtime/missing.log', status: 'missing' })
    ]))
  })

  it('keeps the tail of oversized text logs and summarizes runtime caches', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-tail-'))
    temporaryRoots.push(root)
    const target = path.join(root, 'large.log')
    await fs.writeFile(target, `${'old-line\n'.repeat(10_000)}FINAL ROOT CAUSE\n`, 'utf8')
    const collector = new DiagnosticArchiveCollector({ maxFileBytes: 64 * 1024 })

    await collector.addFile(target, 'logs/large.log')
    const entries = collector.finalize()
    const log = entries.find((entry) => entry.name === 'logs/large.log')?.data.toString('utf8') ?? ''
    expect(log).not.toContain('[TRUNCATED')
    expect(reportFrom(entries)).toMatchObject({ items: [expect.objectContaining({ truncated: true, startOffset: expect.any(Number) })] })
    expect(log).toContain('FINAL ROOT CAUSE')

    const summary = await summarizeDiagnosticDirectory(root)
    expect(summary).toMatchObject({ exists: true, files: 1, truncated: false })
    expect(summary.bytes).toBeGreaterThan(64 * 1024)
  })

  it('exports complete UTF-8 JSONL records and reports the exact retained source range', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-jsonl-'))
    temporaryRoots.push(root)
    const target = path.join(root, 'events.jsonl')
    const content = Array.from({ length: 2000 }, (_, id) => JSON.stringify({ id, message: '诊断证据'.repeat(10) })).join('\n') + '\n{"partial":'
    await fs.writeFile(target, content)
    const collector = new DiagnosticArchiveCollector({ maxFileBytes: 64 * 1024 })
    await collector.addFile(target, 'events.jsonl')
    const entries = collector.finalize()
    const data = entries.find(entry => entry.name === 'events.jsonl')!.data
    const records = data.toString('utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(records.at(-1)).toMatchObject({ id: 1999, message: '诊断证据'.repeat(10) })
    expect(data.byteLength).toBeLessThanOrEqual(64 * 1024)
    const report = reportFrom(entries) as { items: Array<{ startOffset: number; endOffset: number; truncated: boolean }> }
    const item = report.items[0]
    expect(item.truncated).toBe(true)
    expect(Buffer.from(content).subarray(item.startOffset, item.endOffset)).toEqual(data)
  })
})
