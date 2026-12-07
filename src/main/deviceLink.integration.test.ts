import { createHash, createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LinkApi } from './linkApi'
import { DesktopLink } from './desktopLink'
import { LinkWorkbench, type LinkJobEvent } from './linkWorkbench'
import { LinkProjectJobs, visibleLinkHistory } from './linkProjectJobs'
import { WorkbenchDataStore } from './workbenchDataStore'
import { ConversationStore } from './conversationStore'
import { exportProjectBundle, projectVersion, receiveProjectBundle } from './linkProjectFiles'
import { applyLinkBundle } from './linkApply'
import { decryptLinkObject, LinkObjects, TRANSFER_LIMIT } from './linkObjects'
import { LinkExchange } from './linkExchange'
import { appendProjectBatch, projectBatchCipherBytes, projectBatchHeader, projectBatchKey, projectBatchLength, projectCipherBytes } from './linkProjectBatches'
import type { ProjectCreateInput, ProjectInfo } from '../shared/types'

const desktop = '0123456789abcdef0123456789abcdef'
const phone = 'abcdef0123456789abcdef0123456789'
const fixtureSeal = { encrypt: (value: string) => Buffer.from(value), decrypt: (value: Buffer) => value.toString() }
const noAbort = new AbortController().signal
const folders: string[] = []
const servers: Server[] = []

async function root(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-link-test-'))
  folders.push(directory)
  return directory
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
  await Promise.all(folders.splice(0).map(folder => fs.rm(folder, { recursive: true, force: true })))
})

async function projectIn(folder: string, source: string): Promise<ProjectInfo> {
  const project: ProjectInfo = {
    path: folder, projectId: 'sample-project', loader: 'fabric', kind: 'mod', minecraftVersion: '1.21.1',
    namespace: 'sample', name: '示例工程', createdAt: '2026-11-10T00:00:00.000Z'
  }
  await fs.mkdir(folder, { recursive: true })
  await fs.writeFile(path.join(folder, 'modmind.project.json'), JSON.stringify(project))
  await fs.writeFile(path.join(folder, 'Source.java'), source)
  return project
}

describe('desktop device link', () => {
  it('keeps each batch under the ROS cap and rejects a batch at the wrong archive offset', async () => {
    const maximum = projectBatchLength(1_000_000_000, 0)
    expect(projectBatchCipherBytes(maximum)).toBe(TRANSFER_LIMIT)
    expect(projectCipherBytes(maximum + 1)).toBe(TRANSFER_LIMIT + 61)
    expect(projectBatchKey(Buffer.alloc(32), 0)).not.toEqual(projectBatchKey(Buffer.alloc(32), maximum))

    const folder = await root()
    const batch = path.join(folder, 'batch')
    const archive = await fs.open(path.join(folder, 'archive'), 'wx')
    try {
      await fs.writeFile(batch, Buffer.concat([projectBatchHeader(3, 1), Buffer.from('abc')]))
      await expect(appendProjectBatch(batch, archive, 3, 0, noAbort)).rejects.toMatchObject({ code: 'INVALID_BATCH' })
      expect((await archive.stat()).size).toBe(0)
      await fs.writeFile(batch, Buffer.concat([projectBatchHeader(3, 0), Buffer.from('abc')]))
      expect(await appendProjectBatch(batch, archive, 0, 0, noAbort)).toEqual({ total: 3, length: 3 })
    } finally { await archive.close() }
  })

  it('resumes a lightweight project directory after changes and checks operations only for the requested page', async () => {
    const folder = await root()
    const sample = await projectIn(path.join(folder, 'sample'), 'class Sample {}')
    const projects = ['c','a','d','b','b'].map(suffix => ({ ...sample, projectId: 'project-' + suffix }))
    const operations = vi.fn(async () => ['edit'])
    const jobs = new LinkProjectJobs({ projects: async () => projects, operations, create: vi.fn(),
      conversations: new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile'))),
      assertIdle: () => undefined, code: vi.fn(), build: vi.fn(), test: vi.fn() })
    async function page(cursor?: string) {
      const prepared = await jobs.prepare({ id: 'catalog', sourceDeviceId: phone, targetDeviceId: desktop,
        status: 'claimed', operation: 'list_projects', title: 'catalog-v2', limit: 2, cursor }, noAbort)
      return prepared.run({ signal: noAbort, deliverArtifact: false, emit: () => undefined })
    }
    expect(await page()).toMatchObject({ projects: [{ id: 'project-a', summaryOnly: true }, { id: 'project-b', unavailable: 'DUPLICATE_PROJECT' }], nextCursor: 'project-b' })
    expect(operations).toHaveBeenCalledTimes(1)
    projects.splice(projects.findIndex(p => p.projectId === 'project-a'), 1)
    expect(await page('project-b')).toMatchObject({ projects: [{ id: 'project-c' }, { id: 'project-d' }], nextCursor: null })
  })
  it('pages desktop creation options through a read-only request without creating a project', async () => {
    const folder = await root()
    const versions = Array.from({ length: 200 }, (_, index) => ({ value: `1.${index}`, title: `1.${index}（电脑版本目录）` }))
    const creationOptions = vi.fn(async () => ({ platforms: [{ value: 'fabric', title: 'Fabric' }], loader: 'fabric', defaultVersion: '1.21', versions }))
    const create = vi.fn()
    const jobs = new LinkProjectJobs({ projects: async () => [], create, creationOptions,
      conversations: new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile'))), operations: async () => [],
      assertIdle: () => undefined, code: vi.fn(), build: vi.fn(), test: vi.fn() })
    const request = { id: 'options', sourceDeviceId: phone, targetDeviceId: desktop, operation: 'list_projects' as const, status: 'claimed',
      instruction: JSON.stringify({ query: 'creation_options', kind: 'mod', loader: 'fabric' }) }
    const all: unknown[] = []
    let cursor: string | undefined
    do {
      const prepared = await jobs.prepare({ ...request, cursor }, noAbort)
      const result = await prepared.run({ signal: noAbort, deliverArtifact: false, emit: () => undefined })
      expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(5100)
      all.push(...result.versions as unknown[])
      cursor = result.nextCursor as string | undefined
    } while (cursor)
    expect(all).toEqual(versions)
    expect(creationOptions).toHaveBeenCalledWith('mod', 'fabric')
    expect(create).not.toHaveBeenCalled()
    await expect(jobs.prepare({ ...request, instruction: '{"query":"creation_options","kind":"unknown"}' }, noAbort)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  })
  it('fills history pages with visible messages and resumes at the first message that did not fit', async () => {
    const folder = await root()
    const project = await projectIn(path.join(folder, 'history'), 'class Sample {}')
    const store = new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile')))
    const chat = await store.create(project.path, { id: 'ws-pages', title: '分页测试', surface: 'workspace' })
    const entries = Array.from({ length: 14 }, (_, index) => ({ id: `reply-${index}`, kind: 'answer', content: `**回复 ${index}**`, time: chat.createdAt }))
    const activities = Array.from({ length: 35 }, (_, index) => ({ id: `status-${index}`, kind: 'status', content: '活动', time: chat.createdAt }))
    await store.saveProjection(project.path, chat.id, chat.generation, { timeline: [...entries, ...activities] })
    const latest = await visibleLinkHistory(store, project.path, chat, undefined, 10, 6200)
    expect(latest.messages.map(row => row.id)).toEqual(entries.slice(4).map(row => row.id))
    expect(latest.nextCursor).toBeTruthy()
    const older = await visibleLinkHistory(store, project.path, chat, latest.nextCursor!, 10, 6200)
    expect(older.messages.map(row => row.id)).toEqual(entries.slice(0, 4).map(row => row.id))
    expect(older.nextCursor).toBeNull()

    await store.saveProjection(project.path, chat.id, chat.generation, { timeline: [...entries, {
      id: 'long', kind: 'answer', content: '长'.repeat(5000), time: chat.createdAt
    }] })
    const long = await visibleLinkHistory(store, project.path, chat, undefined, 10, 6200)
    expect(long.messages).toEqual([expect.objectContaining({ id: 'long', truncated: true })])
    expect(Buffer.byteLength(JSON.stringify(long))).toBeLessThan(6500)
    const jobs = new LinkProjectJobs({ conversations: store, projects: async () => [project], operations: async () => ['get_history'],
      assertIdle: vi.fn(), create: vi.fn(), code: vi.fn(), build: vi.fn(), test: vi.fn() })
    const message = long.messages[0]
    let recovered = message.text
    for (;;) {
      const prepared = await jobs.prepare({ id: 'read-part', sourceDeviceId: phone, targetDeviceId: desktop, status: 'claimed',
        operation: 'get_history', projectId: project.projectId, conversationId: chat.id, title: 'message-body-v2',
        cursor: message.bodyCursor!, instruction: recovered.length + ':' + message.bodyHash }, noAbort)
      const part = await prepared.run({ signal: noAbort, deliverArtifact: false, emit: vi.fn() })
      expect(part.offset).toBe(recovered.length)
      recovered += part.content
      if (part.nextOffset === null) break
      expect(part.nextOffset).toBe(recovered.length)
    }
    expect(recovered).toBe('长'.repeat(5000))
    expect((await visibleLinkHistory(store, project.path, chat, long.nextCursor!, 10, 6200)).messages.at(-1)?.id).toBe('reply-13')
  })

  it('requires explicit remote permission and preserves an opt-out across restarts', async () => {
    const folder = await root()
    const makeLink = () => {
      const link = new DesktopLink('https://localhost', folder, fixtureSeal, 'test', {
        prepare: async () => ({ run: async () => ({}) })
      }, () => undefined)
      vi.spyOn(link.api, 'initialize').mockResolvedValue()
      vi.spyOn(link.api, 'identity', 'get').mockReturnValue({ accountId: 'account', deviceId: desktop })
      vi.spyOn(link.api, 'policy').mockResolvedValue({ enabled: true })
      const tick = vi.spyOn(link.workbench, 'tick').mockResolvedValue()
      return { link, tick }
    }
    const first = makeLink()
    const restarted = makeLink()
    try {
      expect(await first.link.state()).toMatchObject({ enabled: false })
      await first.link.startIfEnrolled()
      expect(first.tick).not.toHaveBeenCalled()
      await first.link.setEnabled(true)
      expect(first.tick).toHaveBeenCalledOnce()
      const signal = first.tick.mock.calls[0][0]
      expect(await first.link.setEnabled(false)).toMatchObject({ enabled: false, status: 'disabled' })
      expect(signal.aborted).toBe(true)
      expect(await restarted.link.startIfEnrolled()).toMatchObject({ enabled: false, status: 'disabled' })
      expect(restarted.tick).not.toHaveBeenCalled()
      expect(await restarted.link.setEnabled(true)).toMatchObject({ enabled: true })
      expect(restarted.tick).toHaveBeenCalledOnce()
    } finally {
      await Promise.all([first.link.stop(), restarted.link.stop()])
    }
  })

  it('routes remote inspiration to its own chat and excludes progress and reasoning from history', async () => {
    const folder = await root()
    const project = await projectIn(path.join(folder, 'ideas'), 'class Sample {}')
    const conversations = new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile')))
    const code = vi.fn(async () => ({ answer: '**灵感回复**' }))
    const jobs = new LinkProjectJobs({
      conversations, projects: async () => [project], operations: async () => ['create_conversation', 'continue_conversation', 'edit'],
      assertIdle: () => undefined, create: async () => project, code, build: async () => undefined, test: async () => undefined
    })
    const request = { id: 'idea-test', sourceDeviceId: phone, targetDeviceId: desktop, projectId: project.projectId, status: 'claimed' }
    const context = { signal: noAbort, deliverArtifact: false, emit: () => undefined }
    const create = await jobs.prepare({ ...request, operation: 'create_conversation', instruction: 'inspiration' }, noAbort)
    expect(await create.run(context)).toMatchObject({ conversation: { id: 'idea-link-idea-test', surface: 'inspiration' } })
    const idea = (await conversations.readContext(project.path, 'idea-link-idea-test'))!
    const revision = (await projectVersion(project.path)).revision
    const send = { ...request, id: 'continue-idea', conversationId: idea.id, instruction: '灵感问题', revision }
    await expect(jobs.prepare({ ...send, operation: 'edit' }, noAbort)).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' })
    const prepared = await jobs.prepare({ ...send, operation: 'continue_conversation' }, noAbort)
    expect(await prepared.run(context)).toMatchObject({ changedFiles: 0, answer: '**灵感回复**', revision })
    expect(code).toHaveBeenCalledWith(project, expect.objectContaining({ surface: 'inspiration' }), expect.anything(), context)

    await conversations.saveProjection(project.path, idea.id, 0, { messages: [
      { id: 'user-a', role: 'user', content: '灵感问题', turnId: 'a' },
      { id: 'user-b', role: 'user', content: '灵感问题', turnId: 'b' },
      { id: 'progress', role: 'assistant', kind: 'tool', content: '正在准备工具' },
      { id: 'reasoning', role: 'assistant', kind: 'reasoning', content: '思考' },
      { id: 'commentary', role: 'assistant', phase: 'commentary', content: '过程说明' },
      { id: 'pending', role: 'assistant', isFinal: false, content: '未完成' },
      { id: 'final', role: 'assistant', isFinal: true, content: '**灵感回复**' }
    ] })
    await conversations.appendOutput(project.path, { kind: 'response', content: '新一轮过程说明',
      conversationId: idea.id, generation: 0, turnId: 'c', time: idea.createdAt })
    const history = await visibleLinkHistory(conversations, project.path, idea, undefined, 10, 6200)
    expect(history.messages.map(row => row.id)).toEqual(['user-a', 'user-b', 'final'])
  })

  it('passes an explicit project namespace through and keeps legacy requests on the generated path', async () => {
    const folder = await root()
    const create = vi.fn(async (input: ProjectCreateInput) => {
      const project = await projectIn(path.join(folder, input.namespace ?? 'generated'), 'class Sample {}')
      project.namespace = input.namespace ?? 'generated'
      await fs.writeFile(path.join(project.path, 'modmind.project.json'), JSON.stringify(project))
      return project
    })
    const jobs = new LinkProjectJobs({
      conversations: new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile'))),
      projects: async () => [], operations: async () => [], assertIdle: () => undefined,
      create, code: async () => ({ answer: '' }), build: async () => undefined, test: async () => undefined
    })
    const request = { id: 'create-test', sourceDeviceId: phone, targetDeviceId: desktop, operation: 'create_project' as const, status: 'claimed', title: '显示名称' }
    const context = { signal: noAbort, deliverArtifact: false, emit: () => undefined }
    for (const namespace of ['', 'Desktop_new', '../desktop', 'class', null, 42, 'x'.repeat(49)]) {
      await expect(jobs.prepare({ ...request, instruction: JSON.stringify({ namespace }) }, noAbort)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect(create).not.toHaveBeenCalled()
    const explicit = await jobs.prepare({ ...request, instruction: JSON.stringify({ kind: 'mod', namespace: 'desktop_new', loader: 'fabric', minecraftVersion: '1.21.1' }) }, noAbort)
    expect(await explicit.run(context)).toMatchObject({ project: { namespace: 'desktop_new' } })
    const legacy = await jobs.prepare(request, noAbort)
    expect(await legacy.run(context)).toMatchObject({ project: { namespace: 'generated' } })
    expect(create.mock.calls[0][0]).toMatchObject({ name: '显示名称', namespace: 'desktop_new' })
    expect(create.mock.calls[1][0]).not.toHaveProperty('namespace')
  })

  it('signs registration and automatically pairs only an eligible phone, then recovers a lost claim', async () => {
    const folder = await root()
    const project = await projectIn(path.join(folder, 'sample'), 'class Sample {}')
    const conversations = new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile')))
    await conversations.create(project.path, { id: 'ws-test', title: '工程对话', surface: 'workspace' })
    await conversations.appendUser(project.path, 'ws-test', 0, 'turn-test', { prompt: '手机询问测试结果' })
    for (let index = 0; index < 68; index++) {
      await conversations.appendOutput(project.path, { kind: 'delta', content: String(index), time: new Date().toISOString(),
        conversationId: 'ws-test', generation: 0, turnId: 'turn-test', streamId: 'stream-' + index })
    }
    await conversations.appendOutput(project.path, { kind: 'answer', content: '测试通过', time: new Date().toISOString(),
      conversationId: 'ws-test', generation: 0, turnId: 'turn-test' })
    const job = { jobId: 'job-history', sourceDeviceId: phone, targetDeviceId: desktop, operation: 'get_history', state: 'queued' }
    const request = { projectId: project.projectId, conversationId: 'ws-test', limit: 4 }
    const events: Record<string, unknown>[] = []
    const claimKeys: string[] = []
    const confirmRoutes: string[] = []
    let publicKey = ''
    let confirmed = false
    let handoffConfirmed = false
    let pending = true
    let offeredPairing = false
    const server = createServer(async (req, res) => {
      const route = req.url!.replace(/^\/api\/link\/v1/, '')
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined
      const send = (value: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ success: true, data: value }))
      const isSigned = (challenge: string) => verify('sha256', Buffer.from(challenge),
        createPublicKey({ key: Buffer.from(publicKey, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(body.signature, 'base64url'))
      if (route === '/policy') return send({ enabled: true, workbench: { enabled: true, operations: ['get_history'] } })
      if (route === '/enrollments') {
        publicKey = body.publicKey
        return send({ enrollmentId: 'enroll-fixture', verificationUri: '/auth/link?device=fixture', userCode: 'ABCD-EFGH',
          expiresAt: new Date(Date.now() + 300_000).toISOString(), signingInput: 'registration-proof' })
      }
      if (route === '/enrollments/enroll-fixture/exchange' && isSigned('registration-proof')) {
        if (pending) { pending = false; return send({}, 202) }
        return send({ accountId: 'account', deviceId: desktop, accessToken: 'fixture-access', refreshToken: 'fixture-refresh',
          accessExpiresAt: new Date(Date.now() + 800_000).toISOString(), refreshExpiresAt: new Date(Date.now() + 86_000_000).toISOString() })
      }
      if (req.headers.authorization !== 'Bearer fixture-access') return res.writeHead(401).end()
      if (route === '/devices') return send({ devices: [
        { deviceId: phone, name: '联调手机', platform: 'android', online: true },
        { deviceId: 'revoked-phone', name: '已撤销', platform: 'android', revokedAt: '2026-11-10' },
        { deviceId: 'other-desktop', name: '其他电脑', platform: 'desktop' }
      ] })
      const pair = { sourceDeviceId: phone, targetDeviceId: desktop, state: 'pending', purpose: 'workbench' }
      const workbenchPairing = { ...pair, pairingId: 'pair-fixture', state: confirmed ? 'confirmed' : 'pending' }
      const handoffPairing = { ...pair, pairingId: 'pair-handoff', purpose: 'handoff', state: handoffConfirmed ? 'confirmed' : 'pending' }
      if (route === '/pairings') return send({ items: [
        { ...pair, pairingId: 'pair-revoked', sourceDeviceId: 'revoked-phone' },
        { ...pair, pairingId: 'pair-desktop', sourceDeviceId: 'other-desktop' },
        { ...pair, pairingId: 'pair-outside', sourceDeviceId: 'outside-roster' },
        { ...pair, pairingId: 'pair-other-target', targetDeviceId: 'other-desktop' },
        ...(offeredPairing ? [handoffPairing, workbenchPairing] : [])
      ] })
      if (route === '/pairings/pair-fixture') return send({ ...workbenchPairing, signingInput: 'pair-proof' })
      if (route === '/pairings/pair-handoff') return send({ ...handoffPairing, signingInput: 'handoff-proof' })
      if (route.startsWith('/pairings/') && route.endsWith('/confirm')) {
        confirmRoutes.push(route)
        if (route === '/pairings/pair-fixture/confirm' && isSigned('pair-proof')) { confirmed = true; return send({}) }
        if (route === '/pairings/pair-handoff/confirm' && isSigned('handoff-proof')) { handoffConfirmed = true; return send({}) }
      }
      if (route === '/workbench/capabilities') return send({})
      if (route === '/workbench/jobs?incoming=1') return send({ items: [job], nextCursor: '1' })
      if (route.startsWith('/workbench/jobs?incoming=1&cursor=')) {
        const page = Number(new URL(route, 'http://localhost').searchParams.get('cursor'))
        return send({ items: [{ ...job, jobId: 'completed-' + page, state: 'succeeded' }], nextCursor: page < 6 ? String(page + 1) : null })
      }
      if (route === '/workbench/jobs/job-history') return send({ job: { ...job, request, state: claimKeys.length > 1 ? 'claimed' : job.state } })
      if (route.endsWith('/claim')) {
        claimKeys.push(String(req.headers['idempotency-key']))
        if (claimKeys.length === 1) return res.destroy()
        return send({ job: { ...job, state: 'claimed' } })
      }
      if (route.endsWith('/events')) { events.push(body); return send({ sequence: events.length }) }
      return res.writeHead(404).end()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as { port: number }
    const origin = 'http://127.0.0.1:' + address.port
    const api = new LinkApi(origin, path.join(folder, 'device.sealed'), fixtureSeal)
    expect(await api.startEnrollment('联调电脑')).toBe(origin + '/auth/link?device=fixture')
    await api.exchangeEnrollment()
    expect(api.identity).toBeUndefined()
    await api.exchangeEnrollment()
    expect(api.identity?.deviceId).toBe(desktop)
    const jobs = new LinkProjectJobs({
      conversations, projects: async () => [project], operations: async () => ['get_history'],
      assertIdle: () => undefined, create: async () => project, code: async () => ({ answer: '' }),
      build: async () => undefined, test: async () => undefined
    })
    const prepare = vi.spyOn(jobs, 'prepare')
    const ledger = path.join(folder, 'jobs')
    const runner = new LinkWorkbench(api, ledger, 'test', jobs)
    await runner.refresh()
    await runner.tick(noAbort)
    expect(prepare).not.toHaveBeenCalled()
    expect(confirmRoutes).toEqual([])
    offeredPairing = true
    await runner.refresh()
    await runner.tick(noAbort)
    expect(confirmRoutes).toEqual(['/pairings/pair-fixture/confirm'])
    await vi.waitFor(() => expect(runner.activeId).toBeUndefined())
    expect(runner.job(job.jobId)?.status).toBe('claiming')
    await runner.tick(noAbort)
    await vi.waitFor(() => expect(runner.activeId).toBeUndefined())
    await runner.tick(noAbort)
    expect(claimKeys).toHaveLength(2)
    expect(claimKeys[0]).toBe(claimKeys[1])
    expect(confirmRoutes).toEqual(['/pairings/pair-fixture/confirm', '/pairings/pair-handoff/confirm'])
    expect(events).toEqual([expect.objectContaining({ type: 'succeeded', data: expect.objectContaining({
      conversation: expect.objectContaining({ id: 'ws-test' }),
      messages: [expect.objectContaining({ role: 'user', content: '手机询问测试结果', turnId: 'turn-test' }), expect.objectContaining({ role: 'assistant', content: '测试通过', turnId: 'turn-test' })]
    }) })])
    const reopened = new LinkWorkbench(api, ledger, 'test', jobs)
    await reopened.tick(noAbort)
    expect(claimKeys).toHaveLength(2)
    expect(reopened.job(job.jobId)?.status).toBe('succeeded')
  }, 15_000)

  it('automatically runs a paired edit in its specified project and conversation', async () => {
    const folder = await root()
    const target = await projectIn(path.join(folder, 'target'), 'class Before {}')
    const other = { ...await projectIn(path.join(folder, 'other'), 'class Unchanged {}'), projectId: 'other-project' }
    const conversations = new ConversationStore(new WorkbenchDataStore(path.join(folder, 'profile')))
    const conversationId = 'ws-continued'
    for (const project of [other, target]) {
      await conversations.create(project.path, { id: conversationId, title: '工程对话', surface: 'workspace' })
    }
    const job = { id: 'job-edit', sourceDeviceId: phone, targetDeviceId: desktop, status: 'offered',
      operation: 'continue_conversation' as const, projectId: target.projectId, conversationId, instruction: '更新示例',
      revision: (await projectVersion(target.path)).revision }
    const code = vi.fn(async (project: ProjectInfo) => {
      await fs.writeFile(path.join(project.path, 'Source.java'), 'class After {}')
      await fs.writeFile(path.join(project.path, 'Sibling.java'), 'class Sibling {}')
      return { answer: '已更新', changedFiles: ['Source.java'] }
    })
    const jobs = new LinkProjectJobs({
      conversations, projects: async () => [other, target], operations: async () => ['continue_conversation'],
      assertIdle: () => undefined, create: async () => target, code, build: async () => undefined, test: async () => undefined
    })
    const api = new LinkApi('https://localhost', path.join(folder, 'device.sealed'), fixtureSeal)
    vi.spyOn(api, 'identity', 'get').mockReturnValue({ accountId: 'account', deviceId: desktop })
    vi.spyOn(api, 'policy').mockResolvedValue({ enabled: true, workbench: { enabled: true, operations: ['continue_conversation'] } })
    vi.spyOn(api, 'list').mockImplementation(async <T>(route: string) => {
      if (route === '/devices') return [{ id: phone, name: '手机', online: true }] as T[]
      if (route === '/pairings') return [{ id: 'workbench-pair', sourceDeviceId: phone, targetDeviceId: desktop, purpose: 'workbench', status: 'confirmed' }] as T[]
      return []
    })
    const claims: string[] = []
    const request = vi.spyOn(api, 'request').mockImplementation(async <T>(route: string) => {
      if (route === '/workbench/jobs?incoming=1') {
        return { jobs: [{ ...job, id: 'unpaired-edit', sourceDeviceId: 'other-device' }], nextCursor: 'older' } as T
      }
      if (route === '/workbench/jobs?incoming=1&cursor=older') return { jobs: [job], nextCursor: 'older-done' } as T
      if (route === '/workbench/jobs?incoming=1&cursor=older-done') return { jobs: [] } as T
      if (route.endsWith('/claim')) {
        claims.push(route)
        return { job: { ...job, status: 'claimed' } } as T
      }
      return {} as T
    })
    const runner = new LinkWorkbench(api, path.join(folder, 'jobs'), 'test', jobs)
    await runner.tick(noAbort)
    await vi.waitFor(() => expect(runner.activeId).toBeUndefined())
    await runner.tick(noAbort)
    expect(runner.job(job.id)?.status).toBe('succeeded')
    expect(claims).toEqual(['/workbench/jobs/job-edit/claim'])
    expect(code).toHaveBeenCalledExactlyOnceWith(target, expect.objectContaining({ id: conversationId }), job,
      expect.objectContaining({ deliverArtifact: false }))
    expect(await fs.readFile(path.join(target.path, 'Source.java'), 'utf8')).toBe('class After {}')
    expect(await fs.readFile(path.join(other.path, 'Source.java'), 'utf8')).toBe('class Unchanged {}')
    expect(request).toHaveBeenCalledWith('/workbench/jobs/job-edit/events', expect.objectContaining({ body: expect.objectContaining({ type: 'diff', data: expect.objectContaining({ items: [expect.objectContaining({ path: 'Source.java' })], total: 1 }) }) }))
  })

  it('checks version, encrypts and resumes objects, and preserves the original bytes when applying', async () => {
    const folder = await root()
    const original = await projectIn(path.join(folder, 'original'), 'class Before {}')
    const received = await projectIn(path.join(folder, 'received'), 'class After {}')
    const base = await projectVersion(original.path)
    const zip = path.join(folder, 'input.zip')
    await fs.mkdir(path.join(received.path, 'build'))
    await fs.writeFile(path.join(received.path, 'build', 'cache.bin'), 'cache')
    const manifest = await exportProjectBundle(received.path, zip, original.projectId!, base.revision, [])
    const objectFiles = path.join(folder, 'objects')
    const key = randomBytes(32)
    let grants = 0
    const objectHttp = vi.fn(async () => new Response(await fs.readFile(path.join(objectFiles, 'object-0'))))
    const api = new LinkApi('https://localhost', path.join(folder, 'unused.sealed'), fixtureSeal)
    vi.spyOn(api, 'request').mockImplementation(async () => {
      grants++
      return { grant: { url: 'https://localhost/object', headers: { 'x-test': 'fixture' } } } as never
    })
    const objects = new LinkObjects(api, objectHttp as typeof fetch)
    const created = await objects.prepare(zip, objectFiles, key, TRANSFER_LIMIT, noAbort)
    expect(created).toHaveLength(1)
    const list = created.map(item => ({ ...item, objectId: 'blob-fixture' }))
    const target = path.join(folder, 'downloads')
    await expect(objects.download('/transfers/sample', list, target, TRANSFER_LIMIT, randomBytes(32), noAbort, () => undefined)).rejects.toThrow('校验失败')
    const verified = await objects.download('/transfers/sample', list, target, TRANSFER_LIMIT, key, noAbort, () => undefined)
    expect(grants).toBe(1)
    const stage = await fs.mkdtemp(path.join(folder, 'verified-'))
    expect(await receiveProjectBundle(verified, stage)).toEqual(manifest)
    expect(manifest.files.map(file => file.path)).toEqual(['Source.java', 'modmind.project.json'])
    await fs.writeFile(path.join(original.path, 'Source.java'), 'class Conflict {}')
    await expect(applyLinkBundle(original.path, stage, manifest, noAbort)).rejects.toThrow('原工程已修改')
    await fs.writeFile(path.join(original.path, 'Source.java'), 'class Before {}')
    const recovery = await applyLinkBundle(original.path, stage, manifest, noAbort)
    expect((await projectVersion(original.path)).revision).toBe(manifest.revision)
    expect(await fs.readFile(path.join(recovery, 'before', 'Source.java'), 'utf8')).toBe('class Before {}')
  })

  it('connects the requesting phone and uploads only the build artifact after it accepts the session', async () => {
    const folder = await root()
    const bytes = Buffer.from('sample jar contents')
    const file = path.join(folder, 'artifact.jar')
    await fs.writeFile(file, bytes)
    const revision = 'sha256-' + '1'.repeat(64)
    const cipherKey = randomBytes(32)
    let object: { sizeBytes: number; sha256: string; id: string }
    let stored: Buffer | undefined
    const objectServer = createServer(async (req, res) => {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      if (req.method === 'PUT' && req.url === '/artifact-object' && req.headers['x-test-signed'] === 'yes') {
        stored = Buffer.concat(chunks)
        expect(req.headers.authorization).toBeUndefined()
        return res.writeHead(200).end()
      }
      return res.writeHead(403).end()
    })
    servers.push(objectServer)
    await new Promise<void>(resolve => objectServer.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (objectServer.address() as { port: number }).port
    const api = new LinkApi(origin, path.join(folder, 'device.sealed'), fixtureSeal)
    vi.spyOn(api, 'identity', 'get').mockReturnValue({ accountId: 'account', deviceId: desktop })
    vi.spyOn(api, 'policy').mockResolvedValue({ enabled: true, workbench: { enabled: true, operations: ['build'] }, ros: { enabled: true } })
    vi.spyOn(api, 'handoffKey').mockImplementation(() => Buffer.from(cipherKey))
    const requester = { id: phone, name: '手机', platform: 'android', online: true, publicKey: 'phone-key' }
    let paired = false
    const pair = vi.spyOn(api, 'pair').mockImplementation(async () => { paired = true })
    vi.spyOn(api, 'list').mockImplementation(async <T>(route: string) => {
      if (route === '/devices') return [requester, { ...requester, id: 'unpaired-phone' }] as T[]
      const connection = { sourceDeviceId: phone, targetDeviceId: desktop, status: 'confirmed' }
      return [
        { ...connection, id: 'workbench-phone', purpose: 'workbench' },
        ...(paired ? [{ ...connection, id: 'artifact-phone', purpose: 'handoff' }] : [])
      ] as T[]
    })
    const session = { sessionId: 'artifact-session', sourceDeviceId: desktop, targetDeviceId: phone, projectId: 'artifact-project',
      baseRevision: revision, status: 'ready', negotiated: { formats: ['modmind.artifact.v1'], transports: ['ros'] } }
    let accepted = false
    const request = vi.spyOn(api, 'request').mockImplementation(async (route, options) => {
      if (route === '/sessions') {
        expect(options?.body).toMatchObject({ sourceDeviceId: desktop, targetDeviceId: phone, capabilities: { formats: ['modmind.artifact.v1'] } })
        return { session: { ...session, status: 'offered' } } as never
      }
      if (route === '/sessions/' + session.sessionId) return { session: { ...session, status: accepted ? 'ready' : 'offered' } } as never
      if (route === '/transfers') {
        expect(accepted).toBe(true)
        expect(options?.body).toMatchObject({ sessionId: session.sessionId })
        object = { ...(options!.body as { objects: { sizeBytes: number; sha256: string }[] }).objects[0], id: 'object-artifact' }
        return { transfer: { ...session, transferId: 'transfer-artifact', objects: [object] } } as never
      }
      if (route.endsWith('/upload-grants')) return { grant: { url: origin + '/artifact-object', headers: { 'x-test-signed': 'yes' } } } as never
      if (route.endsWith('/complete-upload')) {
        expect(stored).toHaveLength(object.sizeBytes)
        expect(createHash('sha256').update(stored!).digest('base64')).toBe(object.sha256)
        return {} as never
      }
      throw new Error('Unexpected request: ' + route)
    })
    const runner = new LinkWorkbench(api, folder, 'test', { prepare: async () => ({ run: async () => ({}) }) })
    // This route operates on a previously recorded artifact and never reads a project.
    const exchange = new LinkExchange(api, runner, folder, {} as ConstructorParameters<typeof LinkExchange>[3])
    const events: LinkJobEvent[] = []
    const artifact = { artifactId: 'artifact-job', name: 'sample.jar', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }
    const job = { id: artifact.artifactId, status: 'claimed', sourceDeviceId: phone, targetDeviceId: desktop,
      operation: 'build' as const, projectId: session.projectId, revision }
    const context = {
      signal: noAbort, deliverArtifact: true, emit: (event: LinkJobEvent) => events.push(event)
    }
    await expect(exchange.deliverArtifact({ ...job, sourceDeviceId: 'unpaired-phone' }, context, artifact, file)).rejects.toMatchObject({ code: 'PAIRING_REVOKED' })
    expect(pair).not.toHaveBeenCalled()
    expect(request).not.toHaveBeenCalled()
    const delivery = exchange.deliverArtifact(job, context, artifact, file)
    await vi.waitFor(() => expect(events[0]?.data).toMatchObject({ status: 'awaiting_acceptance' }))
    expect(pair).toHaveBeenCalledExactlyOnceWith(requester, 'handoff', expect.any(AbortSignal))
    expect(request.mock.calls.some(([route]) => route === '/transfers')).toBe(false)
    expect(stored).toBeUndefined()
    accepted = true
    await delivery
    expect(events.map(event => event.data)).toEqual([
      expect.objectContaining({ ...artifact, transport: 'ros', status: 'awaiting_acceptance', sessionId: session.sessionId }),
      expect.objectContaining({ ...artifact, transport: 'ros', status: 'ready', sessionId: session.sessionId, transferId: 'transfer-artifact' })
    ])
    expect(decryptLinkObject(cipherKey, 0, 1, stored!)).toEqual(bytes)
  }, 15_000)

  it('exchanges an editable project in both directions and reopens verified staging offline', async () => {
    const folder = await root()
    const project = await projectIn(path.join(folder, 'desktop-project'), 'class DesktopVersion {}')
    let stored: Buffer | undefined
    const server = createServer(async (req, res) => {
      if (req.method === 'PUT') {
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        stored = Buffer.concat(chunks)
        return res.writeHead(200).end()
      }
      return res.writeHead(stored ? 200 : 404).end(stored)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
    const owners = await Promise.all([desktop, phone].map(async id => {
      const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
      const publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url')
      const privateKey = pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
      const file = path.join(folder, id + '.sealed')
      await fs.writeFile(file, JSON.stringify({ privateKey, publicKey, tokens: { deviceId: id, accountId: 'fixture' } }))
      const api = new LinkApi(origin, file, fixtureSeal)
      await api.initialize()
      vi.spyOn(api, 'policy').mockResolvedValue({ enabled: true, ros: { enabled: true } })
      return { id, publicKey, api }
    }))
    let turn = 0
    let session: Record<string, unknown> = {}
    let transfer: Record<string, unknown> = {}
    const receipts: string[] = []
    let offline = false
    const makeHost = (owner: typeof owners[number], peer: typeof owners[number], projects: ProjectInfo[]) => {
      vi.spyOn(owner.api, 'request').mockImplementation(async (route, options) => {
        if (offline) throw new Error('fixture offline')
        if (route === '/sessions') {
          session = { ...options!.body, sessionId: 'session-' + ++turn, state: 'offered' }
          return { session } as never
        }
        if (route.endsWith('/accept')) {
          session = { ...session, state: 'ready', negotiated: { formats: ['modmind.project-zip.v1'], transports: ['ros'] } }
          return { session } as never
        }
        if (route.startsWith('/sessions/')) return { session } as never
        if (route === '/transfers') {
          const objects = (options!.body as { objects: { sizeBytes: number }[] }).objects.map((item, index) => ({ ...item, sizeBytes: String(item.sizeBytes), objectId: 'object-' + index }))
          transfer = { ...options!.body, transferId: 'transfer-' + turn, state: 'reserved', objects }
          return { transfer } as never
        }
        if (route.endsWith('/upload-grants') || route.endsWith('/download-grants')) return { grant: { url: origin + '/blob' } } as never
        if (route.endsWith('/complete-upload')) { transfer.state = 'uploaded'; return {} as never }
        if (route.endsWith('/receipts')) { receipts.push((options?.body as { status: string }).status); return {} as never }
        if (route.startsWith('/transfers/')) return { transfer } as never
        throw new Error('Unexpected request: ' + route)
      })
      vi.spyOn(owner.api, 'list').mockImplementation(async route => {
        if (route === '/sessions') return [session] as never
        if (route === '/transfers') return [{ ...transfer, transferId: 'wrong-project', projectId: 'wrong-project' }, transfer] as never
        throw new Error('Unexpected list: ' + route)
      })
      const jobs = new LinkProjectJobs({
        conversations: new ConversationStore(new WorkbenchDataStore(path.join(folder, owner.id + '-profile'))),
        projects: async () => projects, operations: async () => [], assertIdle: () => undefined,
        create: async () => project, code: async () => ({ answer: '' }), build: async () => undefined, test: async () => undefined
      })
      const runner = new LinkWorkbench(owner.api, folder, 'test', jobs)
      vi.spyOn(runner, 'refresh').mockResolvedValue()
      vi.spyOn(runner, 'handoffPeer').mockReturnValue({ ...peer, name: 'peer', online: true, platform: 'desktop' })
      vi.spyOn(runner, 'prepareHandoffPeer').mockResolvedValue({ ...peer, name: 'peer', online: true, platform: 'desktop' })
      const parent = path.join(folder, owner.id + '-projects')
      const exchange = new LinkExchange(owner.api, runner, path.join(folder, 'exchange'), {
        jobs, projectParent: async () => parent, allocate: async name => path.join(parent, name), assertCanApply: () => undefined,
        install: async directory => {
          const installed = JSON.parse(await fs.readFile(path.join(directory, 'modmind.project.json'), 'utf8')) as ProjectInfo
          if (!projects.some(item => item.path === directory)) projects.push(installed)
          return installed
        }
      })
      return exchange
    }
    const phoneProjects: ProjectInfo[] = []
    const desktopExchange = makeHost(owners[0], owners[1], [project])
    const phoneExchange = makeHost(owners[1], owners[0], phoneProjects)
    const outgoing = await desktopExchange.prepare(project.projectId!, [])
    const invitation = await desktopExchange.beginHandoff(outgoing.id, phone)
    expect(invitation.status).toBe('offered')
    await phoneExchange.acceptHandoff(invitation.id)
    const uploaded = await desktopExchange.uploadHandoff(outgoing.id)
    const [offeredToPhone] = (await phoneExchange.overview()).sessions
    expect(offeredToPhone.transferId).toBe(uploaded.transferId)
    const incoming = await phoneExchange.receiveHandoff(invitation.id, offeredToPhone.transferId!)
    offline = true
    expect((await phoneExchange.localPackages()).received).toEqual([{ id: incoming.id, name: project.name }])
    expect(await phoneExchange.previewReceived(incoming.id)).toMatchObject({ revision: outgoing.revision })
    offline = false
    await phoneExchange.installCopy(incoming.id)
    expect(phoneProjects).toHaveLength(1)
    await fs.writeFile(path.join(phoneProjects[0].path, 'Source.java'), 'class EditedOnPhone {}')
    const returned = await phoneExchange.prepare(project.projectId!, [], incoming.revision)
    const reply = await phoneExchange.beginHandoff(returned.id, desktop)
    await desktopExchange.acceptHandoff(reply.id)
    const reuploaded = await phoneExchange.uploadHandoff(returned.id)
    const preview = await desktopExchange.receiveHandoff(reply.id, reuploaded.transferId!)
    expect(preview).toMatchObject({ localRevision: outgoing.revision, canApply: true, totalChanges: 1 })
    const applied = await desktopExchange.applyToProject(preview.id, preview.localRevision!)
    expect(await fs.readFile(path.join(project.path, 'Source.java'), 'utf8')).toBe('class EditedOnPhone {}')
    expect(await fs.readFile(path.join(applied.recovery, 'before', 'Source.java'), 'utf8')).toBe('class DesktopVersion {}')
    expect(receipts).toEqual(['verified', 'applied', 'verified', 'applied'])
  })
})
