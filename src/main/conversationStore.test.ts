import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from './conversationStore'
import { ConversationTitleCoordinator } from './conversationTitle'
import { WorkbenchDataStore } from './workbenchDataStore'
import { copyConversationAttachments } from './conversationMoveFiles'
import type { ProjectInfo } from '../shared/types'

const roots: string[] = []
const stores: ConversationStore[] = []
afterEach(async () => {
  await Promise.allSettled(stores.splice(0).map((store) => store.flush()))
  for (const root of roots.splice(0)) {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try { await fs.rm(root, { recursive: true, force: true }); break }
      catch (error) {
        const code = error && typeof error === 'object' && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
        if (!['ENOTEMPTY', 'EPERM', 'EBUSY'].includes(code) || attempt === 5) throw error
        await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
  }
})

async function fixture(): Promise<{ project: string; userData: string; data: WorkbenchDataStore; store: ConversationStore }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-conversation-'))
  roots.push(root)
  const project = path.join(root, 'project')
  await fs.mkdir(project)
  const userData = path.join(root, 'userdata')
  const data = new WorkbenchDataStore(userData)
  const store = new ConversationStore(data)
  stores.push(store)
  return { project, userData, data, store }
}

describe('ConversationStore', () => {
  it('reads only the current chat and includes uncheckpointed in-turn corrections', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-recall', surface: 'workspace' })
    await store.saveView(project, 'ws-recall', 0, { timeline: [
      { id: 'old', kind: 'user', time: '2026-01-01', content: '先构建再测试' },
      { id: 'answer', kind: 'answer', time: '2026-01-01', content: '助手的推测' }
    ] })
    await store.appendUser(project, 'ws-recall', 0, 'current', { prompt: '改成只出 JAR' })
    await store.appendUser(project, 'ws-recall', 0, 'current', { prompt: '我自己测试', steerId: 'add' })
    expect(await store.recentUserRequests(project, 'ws-recall', 0)).toEqual(['先构建再测试', '改成只出 JAR', '我自己测试'])
    await expect(store.recentUserRequests(project, 'ws-recall', 1)).rejects.toThrow('变更')
  }, 20_000)
  it('moves the original chat, attachments, native turn and chronological notice across restarts and back', async () => {
    const { project, userData, store } = await fixture()
    const a = { name: '甲', path: project } as ProjectInfo
    const b = { name: '乙', path: path.join(path.dirname(project), 'destination') } as ProjectInfo
    await fs.mkdir(b.path)
    const attachment = '.modmind/attachments/1234abcd-folder'
    await fs.mkdir(path.join(a.path, attachment), { recursive: true })
    await fs.writeFile(path.join(a.path, attachment, '图.txt'), 'original')
    const id = 'ws-transfer'
    await store.create(a.path, { id, surface: 'workspace', title: '原对话' })
    await store.appendUser(a.path, id, 0, 'first', { prompt: '检查附件', attachments: [{ path: attachment }] })
    await store.setNativeState(a.path, id, 0, 'codex', 'original-thread', 'original-turn', 'first')
    const native = vi.fn(async (doc: import('../shared/types').ConversationDocument) => {
      await copyConversationAttachments(a.path, b.path, doc)
      return doc.native
    })
    await store.move(a, b, id, native)
    await store.move(a, b, id, native)
    expect(native).toHaveBeenCalledTimes(1)
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect(await reopened.list(a.path, undefined, true)).toEqual([])
    expect(await reopened.read(a.path, id)).toBeNull()
    expect(await reopened.readContext(a.path, id)).toBeNull()
    await expect(reopened.ensureProjection(a.path, { id, surface: 'workspace' })).rejects.toThrow('移到其他项目')
    expect((await reopened.list(b.path)).map(row => row.id)).toEqual([id])
    expect(await fs.readFile(path.join(b.path, attachment, '图.txt'), 'utf8')).toBe('original')
    const moved = (await reopened.read(b.path, id))!
    expect(moved.native.codex?.sessionId).toBe('original-thread')
    expect(moved.nativeTurns.first.codex).toBe('original-turn')
    expect(moved.events.map(e => e.kind)).toEqual(['user', 'system'])
    await reopened.setNativeState(b.path, id, 0, 'codex', 'original-thread', undefined, undefined, undefined, moved.projectMove!.id)
    expect((await reopened.readContext(b.path, id))?.projectMove?.delivered).toBeUndefined()
    await reopened.setNativeState(b.path, id, 0, 'codex', 'original-thread', 'next-turn', 'next', undefined, moved.projectMove!.id)
    expect((await reopened.readContext(b.path, id))?.projectMove?.delivered).toEqual({ codex: true })
    await reopened.move(b, a, id, async doc => doc.native)
    expect((await reopened.read(a.path, id))?.events.map(e => e.kind)).toEqual(['user', 'system', 'system'])
    const back = await reopened.readContext(a.path, id)
    expect(back?.projectMove?.priorNotices?.quota).toEqual([moved.projectMove!.message])
    expect(back?.projectMove?.priorNotices?.codex).toBeUndefined()
  })

  it('leaves the source available on preparation failure and rejects unrelated destination collisions', async () => {
    const { project, store } = await fixture()
    const a = { name: 'A', path: project } as ProjectInfo
    const b = { name: 'B', path: path.join(path.dirname(project), 'other') } as ProjectInfo
    await fs.mkdir(b.path)
    const input = { id: 'idea-existing', surface: 'inspiration' as const }
    await store.create(a.path, input)
    await expect(store.move(a, b, input.id, async () => { throw Error('native unavailable') })).rejects.toThrow('native unavailable')
    expect(await store.read(b.path, input.id)).toBeNull()
    expect((await store.list(a.path))[0]?.id).toBe(input.id)
    await store.create(b.path, input)
    const prepare = vi.fn()
    await expect(store.move(a, b, input.id, prepare)).rejects.toThrow('同一标识')
    expect(prepare).not.toHaveBeenCalled()
  })

  it('resumes an interrupted native move without allowing edits or another move in between', async () => {
    const { project, userData, store } = await fixture()
    const a = { name: 'A', path: project } as ProjectInfo
    const b = { name: 'B', path: path.join(path.dirname(project), 'next') } as ProjectInfo
    await fs.mkdir(b.path)
    const { id } = await store.create(a.path, { surface: 'workspace' })
    await expect(store.move(a, b, id, async (_, begin) => { await begin(); throw Error('lost reply') })).rejects.toThrow('lost reply')
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    await expect(reopened.appendUser(a.path, id, 0, 'stale', { prompt: '过期窗口' })).rejects.toThrow('完成移动')
    await expect(reopened.delete(a.path, id)).rejects.toThrow('完成移动')
    await reopened.move(a, b, id, async doc => doc.native)
    expect((await reopened.read(b.path, id))?.events.map(event => event.kind)).toEqual(['system'])
  })
  it('rejects reads and appends when the sole existing journal is unreadable', async () => {
    const { project, userData, store } = await fixture()
    const id = 'ws-denied'
    await store.ensureProjection(project, { id, surface: 'workspace' })
    await store.appendUser(project, id, 0, 'first', 'must remain')
    const buckets = await fs.readdir(path.join(userData, 'workbench-journal'))
    const primary = path.join(project, '.modmind', 'workbench-journal', id, 'events.jsonl')
    await fs.rm(path.join(userData, 'workbench-journal', buckets[0], id, 'events.jsonl'))
    await fs.rm(path.join(project, '.modmind', 'conversations-v3', `${id}.jsonl`))
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    const originalStat = fs.stat.bind(fs)
    const mock = vi.spyOn(fs, 'stat').mockImplementation((async (target: Parameters<typeof fs.stat>[0]) => {
      if (String(target) === primary) throw Object.assign(new Error('read denied'), { code: 'EACCES' })
      return originalStat(target)
    }) as typeof fs.stat)
    try {
      await expect(reopened.readProjection(project, id)).rejects.toThrow('could not be read')
      await expect(reopened.eventsSince(project, id, 0)).rejects.toThrow('could not be read')
      await expect(reopened.appendUser(project, id, 0, 'second', 'must not write')).rejects.toThrow('could not be read')
    } finally { mock.mockRestore() }
    expect((await reopened.readProjection(project, id))?.lastSequence).toBe(1)
    expect((await reopened.appendUser(project, id, 0, 'second', 'safe retry')).sequence).toBe(2)
  })

  it('retains an index compaction watermark when cleanup leaves a stale replica', async () => {
    const { project, userData, store } = await fixture()
    await store.ensureProjection(project, { id: 'ws-deleted', surface: 'workspace' })
    const compatibility = path.join(project, '.modmind', 'conversations-v3', 'index-updates.jsonl')
    const counters = (store as unknown as { indexWrites: Map<string, number> }).indexWrites
    counters.set(`${project.toLowerCase()}\n$conversation-index`, 1_023)
    const open = fs.open.bind(fs), remove = fs.rm.bind(fs)
    const openMock = vi.spyOn(fs, 'open').mockImplementation((async (target, flags, ...args) => {
      if (String(target) === compatibility && flags === 'a+') throw Object.assign(new Error('append denied'), { code: 'EACCES' })
      return open(target, flags, ...args)
    }) as typeof fs.open)
    const removeMock = vi.spyOn(fs, 'rm').mockImplementation((async (target, ...args) => {
      if (String(target) === compatibility) throw Object.assign(new Error('cleanup denied'), { code: 'EACCES' })
      return remove(target, ...args)
    }) as typeof fs.rm)
    try { await store.delete(project, 'ws-deleted') }
    finally { openMock.mockRestore(); removeMock.mockRestore() }
    expect(await store.list(project)).toEqual([])
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect(await reopened.list(project)).toEqual([])
    // A restarted logical clock must advance past the compacted watermark too.
    await reopened.ensureProjection(project, { id: 'ws-new', surface: 'workspace' })
    expect((await reopened.list(project)).map(summary => summary.id)).toEqual(['ws-new'])
  })

  it('uses projection, indexed pages and append without replaying all journal strings', async () => {
    const { project, store, data } = await fixture()
    await store.ensureProjection(project, { id: 'ws-projection', surface: 'workspace' })
    const fullJournal = vi.spyOn(data, 'readJournal')
    await store.appendUser(project, 'ws-projection', 0, 'first', { prompt: 'retain' })
    const saved = await store.saveProjection(project, 'ws-projection', 0, { timeline: [{ sequence: 1, content: 'retain' }] })
    expect(saved).toMatchObject({ events: [], lastSequence: 1, checkpointSequence: 1 })
    expect((await store.ensureProjection(project, { id: 'ws-projection', surface: 'workspace' })).events).toEqual([])
    expect((await store.readProjection(project, 'ws-projection'))?.lastSequence).toBe(1)
    expect((await store.eventsSince(project, 'ws-projection', 0)).events).toHaveLength(1)
    expect(fullJournal).not.toHaveBeenCalled()
  })

  it('invalidates offsets for external edits and keeps the latest duplicate across replicas', async () => {
    const { project, userData, store, data } = await fixture()
    await store.create(project, { id: 'ws-offsets', surface: 'workspace' })
    const events = Array.from({ length: 1_025 }, (_, index) => ({ eventId: `e-${index}`, conversationId: 'ws-offsets', generation: 0, turnId: 'turn', sequence: index + 1, kind: 'system', time: 'T', payload: index }))
    await data.appendJournal(project, '.modmind/conversations-v3/ws-offsets.jsonl', events.map(event => JSON.stringify(event)).join('\n') + '\n')
    expect((await store.eventsSince(project, 'ws-offsets', 0, 1_024, 1)).events[0].sequence).toBe(1_025)
    // Move the first event to the end in just one replica. Pages must deduplicate
    // before applying their sequence window, matching a complete recovery read.
    const replacement = { ...events[0], sequence: 2_000, payload: 'newest' }
    const compatibility = path.join(project, '.modmind', 'conversations-v3', 'ws-offsets.jsonl')
    await fs.appendFile(compatibility, JSON.stringify(replacement) + '\n')
    expect((await store.eventsSince(project, 'ws-offsets', 0, 0, 1)).events.map(event => event.sequence)).toEqual([2])
    expect((await store.readProjection(project, 'ws-offsets'))?.lastSequence).toBe(2_000)
    expect((await store.eventsSince(project, 'ws-offsets', 0, 1_999, 1)).events[0].payload).toBe('newest')
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect((await reopened.eventsSince(project, 'ws-offsets', 0, 0, 2)).events.map(event => event.sequence)).toEqual([2, 3])
    // The event truth survives corruption of both kinds of disposable index.
    await fs.writeFile(`${compatibility}.offsets.json`, '{}')
    await fs.writeFile(`${compatibility}.offsets.bin`, 'broken')
    const repaired = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(repaired)
    expect((await repaired.eventsSince(project, 'ws-offsets', 0, 1_999, 1)).events[0].sequence).toBe(2_000)
  })

  it('serializes sequences and generation changes across independent store instances', async () => {
    const { project, userData, store } = await fixture()
    const other = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(other)
    await store.ensureProjection(project, { id: 'ws-shared', surface: 'workspace' })
    const appended = await Promise.all(Array.from({ length: 8 }, (_, index) => (index % 2 ? other : store).appendUser(project, 'ws-shared', 0, `t-${index}`, index)))
    expect(appended.map(event => event.sequence).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    await other.replaceView(project, 'ws-shared', 0, {})
    await expect(store.saveProjection(project, 'ws-shared', 0, {})).rejects.toThrow('新分支')
    await expect(store.eventsSince(project, 'ws-shared', 0)).rejects.toThrow('重新载入历史')
    expect((await store.appendUser(project, 'ws-shared', 1, 'fresh', null)).sequence).toBe(1)
  })

  it('splits a stream batch larger than 8 MiB without rejecting valid individual events', async () => {
    const { project, store } = await fixture()
    await store.ensureProjection(project, { id: 'ws-batch', surface: 'workspace' })
    const jobs = Array.from({ length: 20 }, (_, index) => store.appendOutput(project, { kind: 'delta', content: `${index}:` + 'x'.repeat(450_000), time: 'T', conversationId: 'ws-batch', generation: 0, turnId: 'turn' }))
    await store.flush()
    const results = await Promise.all(jobs)
    expect(results.map(event => event.sequence)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1))
    const sequences: number[] = []
    let cursor: number | null = 0
    do {
      const page = await store.eventsSince(project, 'ws-batch', 0, cursor)
      expect(page.events.length).toBeGreaterThan(0)
      expect(page.events.length).toBeLessThan(20)
      sequences.push(...page.events.map(event => event.sequence))
      cursor = page.nextSequence
      if (cursor !== null) expect(cursor).toBe(sequences.at(-1))
    } while (cursor !== null)
    expect(sequences).toEqual(results.map(event => event.sequence))
  }, 30_000)

  it('updates a large compatible summary baseline without rewriting it for each mutation', async () => {
    const { project, userData, store, data } = await fixture()
    const template = await store.create(project, { id: 'ws-summary', surface: 'workspace' })
    const summaries = Array.from({ length: 2_000 }, (_, index) => ({ ...template, id: `ws-${index}`, events: undefined, view: undefined, native: undefined, nativeTurns: undefined }))
    await data.write(project, '.modmind/conversations-v2/index.json', JSON.stringify(summaries))
    const before = await data.read(project, '.modmind/conversations-v2/index.json')
    await store.rename(project, 'ws-summary', 'changed')
    await store.appendUser(project, 'ws-summary', 0, 't', 'continue')
    expect((await data.read(project, '.modmind/conversations-v2/index.json')).revision).toBe(before.revision)
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect((await reopened.list(project)).find(summary => summary.id === 'ws-summary')?.title).toBe('changed')
    await reopened.delete(project, 'ws-summary')
    expect((await store.list(project)).some(summary => summary.id === 'ws-summary')).toBe(false)
  })

  it('reads and appends beyond the JavaScript argument-count limit from a real journal', async () => {
    const { project, store, userData } = await fixture()
    await store.create(project, { id: 'ws-large', surface: 'workspace' })
    const count = 150_000
    const lines = Array.from({ length: count }, (_, index) => JSON.stringify({ eventId: `e-${index}`, conversationId: 'ws-large', generation: 0, turnId: 'turn', sequence: index + 1, kind: 'user', time: 'T', payload: { prompt: 'retained' } })).join('\n') + '\n'
    const journal = path.join(project, '.modmind', 'conversations-v3', 'ws-large.jsonl')
    await fs.mkdir(path.dirname(journal), { recursive: true })
    await fs.writeFile(journal, lines)
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    const page = await reopened.eventsSince(project, 'ws-large', 0, count - 1, 1)
    expect(page.events.map(event => event.sequence)).toEqual([count])
    const first = await reopened.eventsSince(project, 'ws-large', 0, 0, 5_000)
    expect(first.events).toHaveLength(5_000)
    expect([first.events[0].sequence, first.events.at(-1)?.sequence, first.nextSequence]).toEqual([1, 5_000, 5_000])
    const second = await reopened.eventsSince(project, 'ws-large', 0, first.nextSequence!, 5_000)
    expect([second.events[0].sequence, second.events.at(-1)?.sequence, second.nextSequence]).toEqual([5_001, 10_000, 10_000])
    expect((await reopened.appendUser(project, 'ws-large', 0, 'new-turn', { prompt: 'next' })).sequence).toBe(count + 1)
  }, 30_000)
  it('retains borrowed and shared native sessions when deleting conversation records', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-parent', surface: 'workspace' })
    await store.setNativeState(project, 'ws-parent', 0, 'codex', 'parent-native', undefined, undefined, 'managed-home')
    const branch = await store.fork(project, { sourceConversationId: 'ws-parent', backend: 'codex', view: {} })
    expect(await store.nativeSessionsForDeletion(project, branch.id)).toEqual({})
    expect(await store.nativeSessionsForDeletion(project, 'ws-parent')).toEqual({})
    await store.setNativeState(project, branch.id, branch.generation, 'codex', 'branch-native', undefined, undefined, 'managed-home')
    expect((await store.nativeSessionsForDeletion(project, branch.id)).codex?.sessionId).toBe('branch-native')
    expect((await store.nativeSessionsForDeletion(project, 'ws-parent')).codex?.sessionId).toBe('parent-native')
  })
  it('blocks a fork until native deletion and parent removal finish', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-parent', surface: 'workspace' })
    await store.setNativeState(project, 'ws-parent', 0, 'codex', 'parent-native')
    const nativeFile = path.join(project, 'native-session.jsonl')
    await fs.writeFile(nativeFile, 'native history')
    let started!: () => void
    let release!: () => void
    const deleting = new Promise<void>(resolve => { started = resolve })
    const barrier = new Promise<void>(resolve => { release = resolve })
    const deletion = store.delete(project, 'ws-parent', async sessions => {
      expect(sessions.codex?.sessionId).toBe('parent-native')
      started()
      await barrier
      await fs.unlink(nativeFile)
    })
    await deleting
    const fork = store.fork(project, { sourceConversationId: 'ws-parent', id: 'ws-branch', backend: 'codex', view: {} })
      .then(value => ({ value }), error => ({ error }))
    release()
    await deletion
    expect(await fork).toEqual({ error: expect.objectContaining({ message: '要分支的原对话不存在' }) })
    expect(await store.read(project, 'ws-branch')).toBeNull()
    await expect(fs.stat(nativeFile)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it('preserves the native session when a fork precedes parent deletion', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-parent', surface: 'workspace' })
    await store.setNativeState(project, 'ws-parent', 0, 'codex', 'parent-native')
    const nativeFile = path.join(project, 'native-session.jsonl')
    await fs.writeFile(nativeFile, 'native history')
    const fork = store.fork(project, { sourceConversationId: 'ws-parent', id: 'ws-branch', backend: 'codex', view: {} })
    const deletion = store.delete(project, 'ws-parent', async sessions => {
      expect(sessions).toEqual({})
      if (sessions.codex) await fs.unlink(nativeFile)
    })
    await Promise.all([fork, deletion])
    expect((await store.read(project, 'ws-branch'))?.native.codex?.sessionId).toBe('parent-native')
    expect(await fs.readFile(nativeFile, 'utf8')).toBe('native history')
  })
  it('preserves the parent and releases the lifecycle lane if native deletion fails', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-parent', surface: 'workspace' })
    await store.setNativeState(project, 'ws-parent', 0, 'codex', 'parent-native')
    await expect(store.delete(project, 'ws-parent', async () => { throw new Error('native unavailable') })).rejects.toThrow('native unavailable')
    const branch = await store.fork(project, { sourceConversationId: 'ws-parent', backend: 'codex', view: {} })
    expect(branch.native.codex?.sessionId).toBe('parent-native')
    expect(await store.read(project, 'ws-parent')).not.toBeNull()
  })
  it('backfills a temporary title from the earliest durable question with bounded pages', async () => {
    const { store, data, project } = await fixture()
    const id = 'ws-title-backfill'
    await store.create(project, { id, surface: 'workspace' })
    const rawRead = vi.spyOn(data, 'readJournal')
    for (let n = 0; n < 19; n++) await store.appendUser(project, id, 0, 'ack-' + n, { prompt: '继续' })
    await store.appendUser(project, id, 0, 'old', { prompt: '为农作物添加季节系统' })
    const last = await store.appendUser(project, id, 0, 'new', { prompt: '给窗口换颜色' })
    await store.saveProjection(project, id, 0, { timeline: [{ kind: 'user', content: '给窗口换颜色', turnId: 'new', sequence: last.sequence }] })
    const page = vi.spyOn(data, 'conversationJournalPage')
    const requestAiName = vi.fn(async (_path: string, _prompt: string) => '农作物季节')
      .mockRejectedValueOnce(new Error('offline'))
    const titles = new ConversationTitleCoordinator({
      keyFor: (path, id) => path + id, read: store.readSummary.bind(store), firstQuestion: store.firstTitleQuestion.bind(store),
      setGeneratedTitle: store.setGeneratedTitle.bind(store), resolveBackend: async () => 'codex', requestAiName
    })
    const input = { projectPath: project, conversationId: id, generation: 0, triggerTurnId: 'new' }
    expect(await titles.ensureTitle(input)).toMatchObject({ title: '为农作物添加季节系统', titleSource: 'local' })
    expect(page).toHaveBeenCalledTimes(2)
    await store.appendUser(project, id, 0, 'resume', { prompt: '继续' })
    expect(await titles.ensureTitle({ ...input, triggerTurnId: 'resume' })).toMatchObject({ title: '农作物季节', titleSource: 'ai' })
    expect(requestAiName.mock.calls.map(([, prompt]) => prompt.split('\n').at(-1))).toEqual(['用户：为农作物添加季节系统', '用户：为农作物添加季节系统'])
    expect(page.mock.calls.every(args => args[5] === 16)).toBe(true)
    expect(rawRead).not.toHaveBeenCalled()
    expect(await store.setGeneratedTitle(project, id, '迟到的临时标题', 0, 'local')).toMatchObject({ title: '农作物季节' })
    expect(await store.firstTitleQuestion(project, id, 0)).toBe('')
  })

  it('names view-only inspiration history and inherited questions before the new journal', async () => {
    const { store, data, project } = await fixture()
    const id = 'idea-inherited-title'
    await store.create(project, { id, surface: 'inspiration', view: { messages: [
      { role: 'assistant', content: '介绍', status: 'completed' },
      { role: 'user', content: '好的', status: 'completed' },
      { role: 'user', content: '附带文件', replay: { prompt: '设计矿物生成规则' }, status: 'completed' }
    ] } })
    await store.appendUser(project, id, 0, 'later', { prompt: '继续' })
    const page = vi.spyOn(data, 'conversationJournalPage')
    expect(await store.firstTitleQuestion(project, id, 0, 'later')).toBe('设计矿物生成规则')
    expect(await store.firstTitleQuestion(project, id, 1, 'later')).toBe('')
    expect(page).not.toHaveBeenCalled()
  })

  it('preserves title provenance on import and marks an explicitly named fork as manual', async () => {
    const { store, project } = await fixture()
    const original = await store.ensureProjection(project, { id: 'ws-import-title', surface: 'workspace', title: '自选标题', titleSource: 'manual' })
    expect(await store.firstTitleQuestion(project, original.id, 0)).toBe('')
    expect((await store.setGeneratedTitle(project, original.id, '迟到标题', 0)).title).toBe('自选标题')
    const branch = await store.fork(project, { sourceConversationId: original.id, title: '自选分支名', view: {} })
    expect(branch).toMatchObject({ title: '自选分支名', titleSource: 'manual' })
    const unnamed = await store.fork(project, { sourceConversationId: original.id, view: {} })
    expect(unnamed.titleSource).toBeUndefined()
  })

  it('keeps pinned conversations first and protects manual names from late AI or view saves', async () => {
    const { project, store, userData } = await fixture()
    await store.create(project, { id: 'ws-first', surface: 'workspace', title: '用户首问' })
    await store.create(project, { id: 'ws-second', surface: 'workspace', title: '较新的对话' })
    await store.pin(project, 'ws-first', true)
    expect((await store.list(project, 'workspace')).map(entry => entry.id)).toEqual(['ws-first', 'ws-second'])
    const storeInternals = store as unknown as { readUnlocked: () => Promise<unknown> }
    const fullRead = vi.spyOn(storeInternals, 'readUnlocked')
    expect((await store.readSummary(project, 'ws-first'))?.title).toBe('用户首问')
    await store.setGeneratedTitle(project, 'ws-first', '旧分支标题', 5)
    expect((await store.readSummary(project, 'ws-first'))?.title).toBe('用户首问')
    await store.setGeneratedTitle(project, 'ws-first', 'AI 归纳的短标题')
    expect(fullRead).not.toHaveBeenCalled()
    fullRead.mockRestore()
    await store.rename(project, 'ws-first', '我的自定义标题')
    await store.setGeneratedTitle(project, 'ws-first', '迟到的 AI 标题')
    await store.saveView(project, 'ws-first', 0, { timeline: [] }, '旧的用户首问')
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect((await reopened.read(project, 'ws-first'))).toMatchObject({ title: '我的自定义标题', titleSource: 'manual', pinned: true })
    await reopened.pin(project, 'ws-first', false)
    expect((await reopened.list(project, 'workspace')).map(entry => entry.id)).toEqual(['ws-first', 'ws-second'])
  })
  it('persists beginner identity through reload, professional use and branching', async () => {
    const { project, store, userData } = await fixture()
    const source = await store.create(project, { id: 'ws-beginner', surface: 'workspace', agentMode: 'beginner', title: '小白作品' })
    await store.create(project, { id: source.id, surface: 'workspace' })
    await store.saveView(project, source.id, source.generation, { timeline: [{ id: 'message', content: '保留上下文' }] })
    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    expect((await reopened.list(project, 'workspace'))[0].agentMode).toBe('beginner')
    const branch = await reopened.fork(project, { sourceConversationId: source.id, view: { timeline: [] } })
    expect(branch.agentMode).toBe('beginner')
    expect((await reopened.read(project, source.id))?.view.timeline).toEqual([{ id: 'message', content: '保留上下文' }])
    const legacy = await reopened.create(project, { id: 'ws-legacy', surface: 'workspace' })
    expect(legacy.agentMode).toBeUndefined()
    await reopened.create(project, { id: legacy.id, surface: 'workspace', agentMode: 'beginner' })
    expect((await reopened.read(project, legacy.id))?.agentMode).toBe('beginner')
  })
  it('removes inspiration history in place and prevents old journals or saves from restoring it', async () => {
    const { project, store, userData, data } = await fixture()
    await store.create(project, { id: 'idea-delete', surface: 'inspiration', title: 'Ideas' })
    const deleted = await store.appendOutput(project, { kind: 'answer', content: 'delete me', time: 'T1', conversationId: 'idea-delete', generation: 0, turnId: 'deleted' })
    await store.setNativeState(project, 'idea-delete', 0, 'codex', 'old-thread', 'old-turn', 'deleted')
    const oldJournal = await data.readJournal(project, '.modmind/conversations-v3/idea-delete.jsonl')
    const updated = await store.replaceView(project, 'idea-delete', 0, { messages: [
      { role: 'user', content: 'keep me', status: 'completed', sequence: deleted.sequence }
    ] })
    expect(updated).toMatchObject({ id: 'idea-delete', generation: 1, native: {}, nativeTurns: {}, events: [], lastSequence: 0 })
    expect(updated.view.messages?.[0].sequence).toBeUndefined()
    expect(await data.readJournal(project, '.modmind/conversations-v3/idea-delete.jsonl')).toEqual([])
    await expect(store.saveView(project, updated.id, 0, { messages: [] })).rejects.toThrow()
    await expect(store.appendOutput(project, { ...deleted, content: 'late', generation: 0 })).rejects.toThrow()
    // Simulate an old replica surviving a crash during journal cleanup.
    await data.appendJournal(project, '.modmind/conversations-v3/idea-delete.jsonl', oldJournal.join(''))
    const reopened = new ConversationStore(new WorkbenchDataStore(userData))
    stores.push(reopened)
    expect((await reopened.list(project, 'inspiration')).map(entry => entry.id)).toEqual(['idea-delete'])
    const restored = await reopened.read(project, updated.id)
    expect(restored?.view.messages?.map(message => message.content)).toEqual(['keep me'])
    expect(restored?.events).toEqual([])
    await reopened.replaceView(project, updated.id, 1, { messages: [] })
    expect((await reopened.read(project, updated.id))?.view.messages).toEqual([])
    await expect(reopened.eventsSince(project, updated.id, 0)).rejects.toThrow('重新载入历史')
  })

  it('rejects a queued old stream when replacing history and accepts the new generation', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'idea-queued', surface: 'inspiration' })
    const replacement = store.replaceView(project, 'idea-queued', 0, { messages: [] })
    const stale = store.appendOutput(project, { kind: 'delta', content: 'late', time: 'T1', conversationId: 'idea-queued', generation: 0, turnId: 'old' })
    const rejected = expect(stale).rejects.toThrow()
    await replacement
    await rejected
    const fresh = await store.appendOutput(project, { kind: 'answer', content: 'new', time: 'T2', conversationId: 'idea-queued', generation: 1, turnId: 'new' })
    expect(fresh.sequence).toBe(1)
    expect((await store.read(project, 'idea-queued'))?.events).toHaveLength(1)
  })

  it('keeps first and last native attempts across reload and clears positions when replacing a thread', async () => {
    const { project, store, userData } = await fixture()
    await store.create(project, { id: 'ws-turns', surface: 'workspace' })
    await store.appendUser(project, 'ws-turns', 0, 'user-turn', { prompt: 'test' })
    await store.setNativeState(project, 'ws-turns', 0, 'quota', 'thread-a', 'first', 'user-turn')
    await store.setNativeState(project, 'ws-turns', 0, 'quota', 'thread-a', 'retry', 'user-turn')
    const reopened = new ConversationStore(new WorkbenchDataStore(userData))
    stores.push(reopened)
    const before = await reopened.fork(project, { sourceConversationId: 'ws-turns', beforeTurnId: 'user-turn', backend: 'quota', view: {} })
    expect(before.parent).toMatchObject({ nativeMode: 'native', nativeTurnId: 'first', boundary: 'before' })
    const through = await reopened.fork(project, { sourceConversationId: 'ws-turns', throughTurnId: 'user-turn', backend: 'quota', view: {} })
    expect(through.parent?.nativeTurnId).toBe('retry')
    await store.setNativeState(project, 'ws-turns', 0, 'quota', 'replacement')
    const rebuilt = await store.fork(project, { sourceConversationId: 'ws-turns', beforeTurnId: 'user-turn', backend: 'quota', view: {} })
    expect(rebuilt.parent?.nativeMode).toBe('visible-history-rebuild')
  })
  it('persists routed events in sequence and replays only missing events', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    await store.appendUser(project, 'ws-a', 0, 'turn-a', { prompt: 'hello' }, 'run-a')
    const output = await store.appendOutput(project, { kind: 'delta', content: 'ok', time: new Date().toISOString(), conversationId: 'ws-a', generation: 0, turnId: 'turn-a', runId: 'run-a' })
    expect(output.sequence).toBe(2)
    const page = await store.eventsSince(project, 'ws-a', 0, 1)
    expect(page.events.map((event) => event.sequence)).toEqual([2])
  })

  it('retains consecutive persisted deltas for complete recovery', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    const base = { kind: 'delta' as const, time: new Date().toISOString(), conversationId: 'ws-a', generation: 0, turnId: 'turn-a', runId: 'run-a' }
    await store.appendOutput(project, { ...base, content: 'hello' })
    await store.appendOutput(project, { ...base, content: ' world' })
    const document = await store.read(project, 'ws-a')
    expect(document?.events).toHaveLength(2)
    expect(document?.events.map((event) => event.sequence)).toEqual([1, 2])
  })

  it('preserves inspiration reasoning projections and journal events after reopening storage', async () => {
    const { project, userData, store } = await fixture()
    const id = 'idea-reasoning'
    await store.create(project, { id, surface: 'inspiration' })
    const base = { kind: 'reasoning' as const, time: 'T1', conversationId: id, generation: 0, turnId: 'turn-a', itemId: 'thought-a' }
    await store.appendOutput(project, { ...base, content: '核对约束', reasoning: { phase: 'delta', channel: 'summary', index: 0 } })
    const reasoning = { summary: ['核对约束'], text: ['先检查已有方案'] }
    const completed = await store.appendOutput(project, { ...base, content: '', reasoning: { phase: 'completed', ...reasoning } })
    const saved = await store.saveProjection(project, id, 0, { messages: [{
      id: 'thought-a', role: 'assistant', kind: 'reasoning', content: '核对约束\n先检查已有方案',
      reasoning, reasoningCompleted: true, isFinal: false, status: 'completed',
      turnId: 'turn-a', sequence: completed.sequence
    }] })
    await store.flush()

    const reopened = new ConversationStore(new WorkbenchDataStore(userData)); stores.push(reopened)
    const document = await reopened.read(project, id)
    expect(document?.view).toEqual(saved.view)
    expect(document?.view.messages?.[0]).toMatchObject({ kind: 'reasoning', reasoning, reasoningCompleted: true, isFinal: false })
    expect(document?.events).toHaveLength(2)
    expect(document?.events.map(event => event.payload)).toEqual([
      expect.objectContaining({ kind: 'reasoning', content: '核对约束', reasoning: { phase: 'delta', channel: 'summary', index: 0 } }),
      expect.objectContaining({ kind: 'reasoning', reasoning: { phase: 'completed', ...reasoning } })
    ])
  })

  it('migrates v2 events to the journal once and ignores a torn replica', async () => {
    const { project, userData, data, store } = await fixture()
    const created = await store.create(project, { id: 'ws-a', surface: 'workspace' })
    const event = { eventId: 'legacy-event', conversationId: 'ws-a', generation: 0, turnId: 'turn-a', sequence: 1, kind: 'user' as const, time: 'T1', payload: { prompt: 'keep' } }
    await data.write(project, '.modmind/conversations-v2/ws-a.json', JSON.stringify({ ...created, lastSequence: 1, events: [event] }))
    expect((await store.read(project, 'ws-a'))?.events).toEqual([event])
    await fs.writeFile(path.join(project, '.modmind', 'workbench-journal', 'ws-a', 'events.jsonl'), '{torn', 'utf8')
    await fs.writeFile(path.join(project, '.modmind', 'conversations-v3', 'ws-a.jsonl'), '{torn', 'utf8')
    const recovered = await new ConversationStore(new WorkbenchDataStore(userData)).read(project, 'ws-a')
    expect(recovered?.events).toEqual([event])
  })

  it('deduplicates replicated events and deletes their journal', async () => {
    const { project, data, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    await store.appendUser(project, 'ws-a', 0, 'turn-a', { prompt: 'once' })
    const [event] = (await store.read(project, 'ws-a'))!.events
    await data.appendJournal(project, '.modmind/conversations-v3/ws-a.jsonl', `${JSON.stringify(event)}\n`)
    expect((await store.read(project, 'ws-a'))?.events).toHaveLength(1)
    await store.delete(project, 'ws-a')
    expect(await data.readJournal(project, '.modmind/conversations-v3/ws-a.jsonl')).toEqual([])
  })

  it('checkpoints rendered events without truncating the saved view', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    const output = await store.appendOutput(project, { kind: 'answer', content: 'complete', time: 'T1', conversationId: 'ws-a', generation: 0, turnId: 'turn-a' })
    const saved = await store.saveView(project, 'ws-a', 0, { timeline: [{ id: 'answer', kind: 'answer', content: 'complete', time: 'T1', sequence: output.sequence }] })
    expect(saved.view.timeline).toHaveLength(1)
    expect(saved.events).toHaveLength(1)
    expect(saved.checkpointSequence).toBe(output.sequence)
  })

  it('forks a checkpointed view without losing native turn mappings or reusing old sequences', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    const firstUser = await store.appendUser(project, 'ws-a', 0, 'turn-a', { prompt: 'keep' })
    await store.setNativeState(project, 'ws-a', 0, 'codex', 'thread-a', 'native-turn-a', 'turn-a')
    const secondUser = await store.appendUser(project, 'ws-a', 0, 'turn-b', { prompt: 'replace' })
    await store.setNativeState(project, 'ws-a', 0, 'codex', 'thread-a', 'native-turn-b', 'turn-b')
    await store.saveView(project, 'ws-a', 0, { timeline: [
      { id: 'user-a', kind: 'user', turnId: 'turn-a', content: 'keep', sequence: firstUser.sequence },
      { id: 'user-b', kind: 'user', turnId: 'turn-b', content: 'replace', sequence: secondUser.sequence }
    ] })

    const fork = await store.fork(project, {
      sourceConversationId: 'ws-a', id: 'ws-b', beforeTurnId: 'turn-b', backend: 'codex',
      view: { timeline: [{ id: 'user-a', kind: 'user', turnId: 'turn-a', content: 'keep', sequence: firstUser.sequence }] }
    })
    expect(fork.parent).toMatchObject({ nativeMode: 'native', boundary: 'before', nativeTurnId: 'native-turn-b' })
    expect(fork.nativeTurns).toEqual({ 'turn-a': { codex: 'native-turn-a' } })
    expect(fork.events).toEqual([])
    expect(fork.lastSequence).toBe(0)
    expect((fork.view.timeline?.[0] as { sequence?: number }).sequence).toBeUndefined()
    const next = await store.appendOutput(project, { kind: 'delta', content: 'new', time: 'T3', conversationId: 'ws-b', generation: fork.generation, turnId: 'turn-c' })
    expect(next.sequence).toBe(1)
  })

  it('updates index recency for terminal events without waiting for a view checkpoint', async () => {
    const { project, store } = await fixture()
    const created = await store.create(project, { id: 'ws-a', surface: 'workspace' })
    await new Promise((resolve) => setTimeout(resolve, 5))
    await store.appendOutput(project, { kind: 'answer', content: 'done', time: 'T1', conversationId: 'ws-a', generation: 0, turnId: 'turn-a' })
    const document = await store.read(project, 'ws-a')
    const summary = (await store.list(project, 'workspace'))[0]
    expect(summary.updatedAt).toBe(document?.updatedAt)
    expect(summary.updatedAt > created.updatedAt).toBe(true)
  })

  it('rejects late events from an old generation', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    const fork = await store.fork(project, { sourceConversationId: 'ws-a', id: 'ws-b', view: { timeline: [] }, backend: 'codex' })
    await expect(store.appendOutput(project, { kind: 'delta', content: 'late', time: new Date().toISOString(), conversationId: fork.id, generation: 0, turnId: 'turn-a' })).rejects.toThrow('旧对话分支')
  })

  it('serializes the shared index across concurrent conversations', async () => {
    const { project, store } = await fixture()
    await Promise.all(Array.from({ length: 12 }, (_, index) => store.create(project, { id: `ws-${index}`, surface: 'workspace', title: `Conversation ${index}` })))
    const listed = await store.list(project, 'workspace')
    expect(new Set(listed.map((entry) => entry.id)).size).toBe(12)
  })

  it('forks before a deleted turn so native history cannot retain it', async () => {
    const { project, store } = await fixture()
    await store.create(project, { id: 'ws-a', surface: 'workspace' })
    await store.appendUser(project, 'ws-a', 0, 'turn-a', { prompt: 'keep' })
    await store.appendUser(project, 'ws-a', 0, 'turn-b', { prompt: 'delete' })
    await store.setNativeState(project, 'ws-a', 0, 'codex', 'thread-a', 'native-turn-b', 'turn-b')
    const fork = await store.fork(project, { sourceConversationId: 'ws-a', id: 'ws-b', beforeTurnId: 'turn-b', view: { timeline: [{ id: 'user-a', turnId: 'turn-a', kind: 'user', content: 'keep' }] }, backend: 'codex' })
    expect(fork.events).toEqual([])
    expect(fork.nativeTurns).toEqual({})
    expect(fork.parent).toMatchObject({ boundary: 'before', nativeTurnId: 'native-turn-b', nativeMode: 'native' })
    expect(fork.nativeForkPending).toBe(true)
    const consumed = await store.setNativeState(project, fork.id, fork.generation, 'codex', 'thread-fork')
    expect(consumed.nativeForkPending).toBe(false)
  })
})
