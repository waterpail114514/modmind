import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { CreationFeedbackService } from './creationFeedbackService'
import { WorkbenchContextHistory } from './workbenchContextHistory'

let project: ProjectInfo
let receipts: CreationFeedbackService
let history: WorkbenchContextHistory
const body = ['retained evidence', 'old log'.repeat(5000), 'last line'].join('\r\n')
const items = [{ type: 'message', role: 'user', content: 'original task' },
  ...['one', 'two', 'three', 'four'].flatMap((call_id, index) => [
    { type: 'function_call', name: 'exec_command', call_id, arguments: '{}' },
    { type: 'function_call_output', call_id, output: index === 0 ? [{ type: 'input_text', text: body }] : body }
  ])]
function batch(projected: unknown[]) {
  const notice = projected.at(-1) as { content: { text: string }[] }
  return JSON.parse(notice.content[0].text.split('\n').at(-1)!) as { batch: string; candidates: unknown[] }
}
beforeEach(async () => {
  project = { path: await fs.mkdtemp(path.join(os.tmpdir(), 'context-history-')) } as ProjectInfo
  receipts = new CreationFeedbackService(project)
  history = new WorkbenchContextHistory(receipts, 'workspace/a')
})
afterEach(async () => { await fs.rm(project.path, { recursive: true, force: true }) })

it('keeps the cache prefix on short tasks, replays a stable offer and preserves full native history', async () => {
  expect(await history.project(items)).toBe(items)
  history.observe(61_000, 475_000)
  const offered = await history.project(items)
  const { batch: id, candidates } = batch(offered)
  expect(candidates).toHaveLength(2)
  expect(offered.slice(0, -1)).toEqual(items)
  expect(await history.project([...items, { type: 'message', role: 'user', content: 'continue' }])).toEqual([...offered, { type: 'message', role: 'user', content: 'continue' }])
  const decision = { batch: id, decisions: [{ index: 0, action: 'lines', ranges: [[1, 1], [3, 3]] }, { index: 1, action: 'archive' }] }
  expect((await history.review(decision)).archived).toBe(2)
  expect((await history.review(decision)).archived).toBe(2)
  const projected = await history.project(items)
  expect(projected.slice(-4)).toEqual(items.slice(-4))
  expect(projected[0]).toEqual(items[0])
  const first = JSON.parse((projected[2] as { output: { text: string }[] }).output[0].text)
  expect(first.kept.map((v: { text: string }) => v.text)).toEqual(['retained evidence', 'last line'])
  expect(await receipts.readToolReceipt({ id: first.receiptId, startLine: 3, lineCount: 1 })).toMatchObject({ text: 'last line' })
  expect(await receipts.readToolReceipt({ id: first.receiptId, startLine: 1, lineCount: 2, limit: 18 })).toMatchObject({ text: body.slice(0, 18), nextOffset: 18 })
  expect(await new WorkbenchContextHistory(receipts, 'workspace/a').project(items)).toEqual(projected)
  expect(await new WorkbenchContextHistory(receipts, 'workspace/b').project(items)).toBe(items)
  const otherProject = { ...project, path: await fs.mkdtemp(path.join(project.path, 'other-project-')) }
  const otherReceipts = new CreationFeedbackService(otherProject)
  expect(await new WorkbenchContextHistory(otherReceipts, 'workspace/a').project(items)).toBe(items)
  await expect(otherReceipts.readToolReceipt({ id: first.receiptId })).rejects.toMatchObject({ code: 'ENOENT' })
  expect((items[2] as { output: { text: string }[] }).output[0].text).toBe(body)
})

it('invalidates pending decisions when a replay has different candidate content under the same tail', async () => {
  history.observe(80_000)
  const offer = batch(await history.project(items))
  const fork = items.map((item, i) => i === 2 ? { ...item, output: body + ' from another branch' } : item)
  const projected = await history.project(fork)
  expect(projected).toBe(fork)
  await expect(history.review({ batch: offer.batch, decisions: [{ index: 0, action: 'archive' }] })).rejects.toThrow('失效')
})

it('only replays committed choices during native compaction and leaves pending work untouched', async () => {
  history.observe(80_000)
  const compact = (input: unknown[]) => history.project(input, undefined, 'compaction')
  expect(await compact(items)).toBe(items)
  const offer = batch(await history.project(items))
  expect(await compact(items)).toBe(items)
  await compact([items[0]])
  await history.review({ batch: offer.batch, decisions: [{ index: 0, action: 'lines', ranges: [[3, 3]] }] })
  const opaque = { type: 'compaction', encrypted_content: 'opaque' }
  const input = [opaque, ...items]
  const expected = [opaque, ...await history.project(items)]
  expect(await compact(input)).toEqual(expected)
  expect(await new WorkbenchContextHistory(receipts, 'workspace/a').project(input, undefined, 'compaction')).toEqual(expected)
  const fresh = [ { type: 'function_call', name: 'read_file', call_id: 'fresh', arguments: '{}' },
    { type: 'function_call_output', call_id: 'fresh', output: 'x'.repeat(70_000) } ]
  const trigger = { type: 'compaction_trigger' }
  expect(await compact([...input, ...fresh, trigger])).toEqual([...expected, ...fresh, trigger])
  expect(batch(await history.project([...input, ...fresh])).candidates.length).toBeGreaterThan(0)
  vi.spyOn(receipts, 'indexTool').mockRejectedValueOnce(new Error('IO'))
  expect(await compact(input)).toBe(input)
})

it('keeps the full output on receipt IO failure after restart and recovers it on the next request', async () => {
  history.observe(80_000)
  const offer = batch(await history.project(items))
  await history.review({ batch: offer.batch, decisions: [{ index: 0, action: 'archive' }] })
  const restored = new WorkbenchContextHistory(receipts, 'workspace/a')
  vi.spyOn(receipts, 'indexTool').mockRejectedValueOnce(new Error('IO'))
  expect(await restored.project(items)).toBe(items)
  const compact = await restored.project(items)
  expect(compact[2]).not.toEqual(items[2])
  const receipt = JSON.parse((compact[2] as { output: { text: string }[] }).output[0].text).receiptId
  await fs.unlink(path.join(receipts.root, 'tool-receipts', receipt + '.txt'))
  expect(await restored.project(items)).toEqual(compact)
  expect(await receipts.readToolReceipt({ id: receipt, startLine: 3, lineCount: 1 })).toMatchObject({ text: 'last line' })
})

it('adapts to a small context window and waits for fresh tool output before reviewing again', async () => {
  history.observe(12_000, 20_000)
  const offer = batch(await history.project(items))
  await history.review({ batch: offer.batch, decisions: [] })
  const resumed = new WorkbenchContextHistory(receipts, 'workspace/a')
  resumed.observe(12_000, 20_000)
  expect(await resumed.project(items)).toBe(items)
  const grown = [...items, { type: 'function_call', name: 'read_file', call_id: 'new', arguments: '{}' },
    { type: 'function_call_output', call_id: 'new', output: 'x'.repeat(70_000) }]
  expect(batch(await resumed.project(grown)).batch).not.toBe(offer.batch)
})

it('rejects stale batches, invalid ranges and cancelled writes, and keeps full text when storage fails', async () => {
  history.observe(80_000)
  const offer = batch(await history.project(items))
  const valid = { batch: offer.batch, decisions: [{ index: 0, action: 'archive' }] }
  await expect(new WorkbenchContextHistory(receipts, 'other').review(valid)).rejects.toThrow('失效')
  await expect(history.review({ ...valid, decisions: [...valid.decisions, { index: 1, action: 'lines', ranges: [[1, 999]] }] })).rejects.toThrow('行号')
  await expect(history.review(valid, AbortSignal.abort())).rejects.toThrow()
  vi.spyOn(receipts, 'indexTool').mockRejectedValueOnce(new Error('storage full'))
  await expect(history.review(valid)).rejects.toThrow('storage full')
  expect((await history.project(items)).slice(0, -1)).toEqual(items)
  await history.review(valid)
  const changed = items.map((item, i) => i === 2 ? { ...item, output: body + ' changed' } : item)
  expect((await history.project(changed))[2]).toEqual(changed[2])
})
