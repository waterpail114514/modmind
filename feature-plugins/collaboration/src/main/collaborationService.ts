import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { accountAppearance } from '../../../../src/shared/accountProfile'
import { constants, createWriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Readable } from 'node:stream'
import { ZipFile } from 'yazl'
import { LinkApi, LinkError, isLinkError, linkId, linkKey, linkPage, sha256, writeLinkFile } from '../../../../src/main/linkApi'
import { projectVersion, readLinkProjectFile, receiveProjectBundle, compareProjectVersions, checkBundle, PROJECT_LINK_FORMAT, PROJECT_MANIFEST, type ProjectBundle, type ProjectVersion, type LinkFile } from '../../../../src/main/linkProjectFiles'
import { applyLinkBundle } from '../../../../src/main/linkApply'
import type { InspirationNote } from '../../../../src/shared/inspirationKnowledge'
import type { CollaborationPlanTask, CollaborationSavedDraft, CollaborationSubmissionDraft } from '../../../../src/shared/collaboration'
import type { CollaborationProject as Project, CollaborationRecord as RecordItem, CollaborationEntry as Entry, CollaborationOverview as Overview, CollaborationMember, CollaborationCapabilities, CollaborationSyncStatus, CollaborationTransfer } from '../../../../src/shared/collaboration'
import { CollaborationObjects, COLLABORATION_BLOCK_BYTES, type CollaborationObjectRef as Ref, type CollaborationObjectCache } from './collaborationObjects'
import { checkoutExists, createCheckout, discardCheckout, type LocalCheckout } from './localCheckout'
import { groupCapacity, groupedInvitations, groupLinkPrefix, makeGroup, revokeGroup, type ProjectInvitation } from './groupInvites'
import { memberPhotoBytes, photoLimit } from './memberPhoto'
import { decodeSyncPreview, mergedFile, syncFilePreview, syncRows, syncSelections, syncTextLimit } from './syncReview'
import type { FilePreview, SyncFilePreview, SyncPage, SyncRow } from '../../components/syncReviewTypes'

interface Manifest extends ProjectBundle { kind: 'modmind.collaboration.v1'; entries: Array<LinkFile & { objects: Ref[] }>; baseVersionId: string | null }
interface State {
  projectId?: string; keys: Record<string, string>; epoch?: string; baseVersionId?: string | null; baseRevision?: string
  objects: CollaborationObjectCache; requests: Record<string, string>; overview?: Overview
  knowledge?: InspirationNote[]; hydrated: Record<string, { version: number; content: globalThis.Record<string, unknown> }>
  recovery?: string
  initializing?: boolean
  checkouts?: Record<string, LocalCheckout>
  drafts?: Partial<Record<'inspiration' | 'workbench', CollaborationSavedDraft>>
}
type Input = globalThis.Record<string, unknown>
interface Session { state: State; save(): Promise<void>; assert(): void; accountId: string; root: string; request<T>(route: string, body?: object, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', signal?: AbortSignal): Promise<T>; objects: CollaborationObjects }
interface SyncPlan {
  id: string
  versionId: string
  previousVersionId: string | null
  previousRevision?: string
  base?: ProjectVersion
  local: ProjectVersion
  cloud: Manifest
  rows: SyncRow[]
}
const prefix = '/collaboration/projects/'
const type = (name: string) => 'application/vnd.modmind.collaboration.' + name + '.v1+json'
const normalizeRecord = (item: RecordItem): RecordItem => {
  const legacy = /^modmind\.collaboration\.([a-z-]+)\.v1$/.exec(item.contentType)
  return legacy ? { ...item, contentType: type(legacy[1]) } : item
}
const text = (value: unknown, max = 20000) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const recordId = (value: unknown): string => { if (typeof value !== 'string' || !/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/.test(value)) throw new LinkError('INVALID_INPUT', '记录标识无效'); return value }
const submittedTypes = ['code', 'knowledge-proposal', 'task-plan', 'task-result'].map(type)
const taskClaimId = (id: string, version: number) => 'task-claim-' + sha256(JSON.stringify([id, version])).slice(0, 32)
const submissionSource = (owner: string, id: string, version: number, kind: string) => sha256(JSON.stringify([owner, id, version, kind])).slice(0, 32)
function taskClaims(submissions: RecordItem[], members: CollaborationMember[]) {
  const eligible = new Set(members.filter(member => member.role !== 'reader').map(member => member.accountId))
  const claims = new Map<string, RecordItem>()
  for (const item of submissions) {
    if (item.contentType !== type('task-claim') || item.version !== 1 || !eligible.has(item.ownerId)) continue
    const { taskId, taskVersion } = item.state
    if (typeof taskId !== 'string' || typeof taskVersion !== 'number' || item.recordId !== taskClaimId(taskId, taskVersion)) continue
    const earlier = claims.get(item.recordId)
    if (!earlier || item.createdAt < earlier.createdAt || (item.createdAt === earlier.createdAt && item.ownerId < earlier.ownerId)) claims.set(item.recordId, item)
  }
  return claims
}

const taskAssignee = (task: RecordItem, claims: Map<string, RecordItem>): string => text(task.state.assigneeId)
  || (task.state.status === 'todo' ? claims.get(taskClaimId(task.recordId, task.version))?.ownerId ?? '' : '')

function legacyKnowledgeAuthors(decisions: RecordItem[]) {
  const authors = new Map<string, string>()
  for (const item of decisions) {
    const { targetOwnerId, targetId, targetVersion } = item.state
    if (item.state.decision !== 'accept' || typeof targetOwnerId !== 'string' || typeof targetId !== 'string' || typeof targetVersion !== 'number') continue
    authors.set(submissionSource(targetOwnerId, targetId, targetVersion, 'knowledge'), targetOwnerId)
    authors.set('knowledge-' + sha256(targetOwnerId + targetId).slice(0, 32) + ':' + targetVersion, targetOwnerId)
  }
  return authors
}

function knowledgeAuthor(note: RecordItem, authors: Map<string, string>): RecordItem {
  if (note.state.authorId || typeof note.state.sourceVersion !== 'number') return note
  const key = text(note.state.submissionSource) || note.recordId + ':' + note.state.sourceVersion
  const authorId = authors.get(key)
  return authorId ? { ...note, state: { ...note.state, authorId } } : note
}
function planTasks(value: unknown): CollaborationPlanTask[] {
  if (!Array.isArray(value) || !value.length || value.length > 12) throw new LinkError('INVALID_INPUT', '每份计划需要 1–12 条任务')
  return value.map((item: Input | null) => {
    const title = text(item?.title, 160), goal = text(item?.goal, 2000), acceptance = text(item?.acceptance, 2000)
    if (!title || !goal || !acceptance) throw new LinkError('INVALID_INPUT', '每条任务都需要标题、目标和验收条件')
    return { title, goal, acceptance, assigneeId: text(item?.assigneeId, 128), knowledgeIds: Array.isArray(item?.knowledgeIds) ? item.knowledgeIds.slice(0, 32).map(recordId) : [] }
  })
}
const unwrap = <T>(value: T | globalThis.Record<string, T>, key: string): T => ((value as globalThis.Record<string, T>)[key] ?? value) as T
const empty = (): Overview => ({ connected: false, enabled: false, keyReady: false, offline: false, projects: [], members: [], tasks: [], knowledge: [], submissions: [], decisions: [] })
const authErrors = new Set(['PROJECT_NOT_FOUND', 'PROJECT_PERMISSION_DENIED', 'DEVICE_REVOKED', 'TOKEN_INVALID', 'DEVICE_CHANGED', 'HTTP_401', 'HTTP_403'])

function readAccessBundle(value: unknown, origin: string) {
  const raw = text(value, 24000)
  const group = raw.startsWith(groupLinkPrefix)
  if (!group && !raw.startsWith('modmind-collab:v1:')) throw new LinkError('INVALID_INPUT', '请粘贴完整的协作邀请或访问密钥更新包')
  let bundle: Input
  try {
    const encoded = raw.slice(group ? groupLinkPrefix.length : 18)
    if (typeof value !== 'string' || value.trim().length > 24000 || !/^[a-zA-Z0-9_-]+$/.test(encoded)) throw Error()
    bundle = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  } catch { throw new LinkError('INVALID_INPUT', '协作邀请格式无效') }
  if (!bundle || bundle.site !== origin || typeof bundle.projectId !== 'string' || !/^[a-f0-9]{32}$/.test(bundle.projectId) || !bundle.keys || typeof bundle.keys !== 'object') throw new LinkError('INVALID_INPUT', '邀请的站点或项目标识无效')
  const keys = bundle.keys as Record<string, string>
  if (Array.isArray(keys) || !Object.keys(keys).length || Object.keys(keys).length > 64 || Object.entries(keys).some(([id, key]) => !linkId(id) || typeof key !== 'string' || Buffer.from(key, 'base64url').length !== 32) || !linkId(bundle.epoch) || !Object.hasOwn(keys, bundle.epoch)) throw new LinkError('INVALID_INPUT', '项目访问密钥无效')
  const tokens = group ? bundle.tokens : undefined
  if (group && (!Array.isArray(tokens) || tokens.length < 2 || tokens.length > groupCapacity || new Set(tokens).size !== tokens.length || tokens.some(t => typeof t !== 'string' || !t || t.length > 512))) throw new LinkError('INVALID_INPUT', '群邀请名额无效')
  return { projectId: bundle.projectId, keys, epoch: bundle.epoch, token: typeof bundle.token === 'string' ? bundle.token : undefined, tokens: tokens as string[] | undefined }
}

/** Business state stays encrypted locally; the API stores references and CAS versions only. */
export class CollaborationService {
  private sessions = new Map<string, Session>()
  private openingSessions = new Map<string, Promise<Session>>()
  private transfer?: CollaborationTransfer
  private controller?: AbortController
  private writing = false
  private disposed = false
  private transferOwner = ''
  private photoChecks = new WeakMap<Session, Map<string, { source: string; until: number }>>()
  private photoSyncs = new WeakMap<Session, Promise<{ changed: boolean; warning?: string }>>()
  private syncPlans = new WeakMap<Session, SyncPlan>()
  private observedCloudVersions = new WeakMap<Session, { projectId: string; versionId: string | null }>()
  private dirtyKnowledge = new WeakMap<Session, symbol>()
  constructor(private readonly api: LinkApi, private readonly directory: string,
    private readonly assertMutable: (root: string) => void = () => {}, private readonly changed: () => void = () => {}, private readonly applied?: (root: string) => Promise<unknown>) {}

  private async session(root?: string): Promise<Session> {
    await this.api.initialize()
    const identity = this.api.identity
    if (!identity) throw new LinkError('NOT_ENROLLED', '请先在云空间连接账号')
    const actual = root ? await fs.realpath(root) : '', owner = JSON.stringify([this.api.origin, identity.accountId, identity.deviceId])
    const id = sha256(owner + '\0' + actual)
    const cached = this.sessions.get(id)
    if (cached) { cached.assert(); return cached }
    const opening = this.openingSessions.get(id)
    if (opening) return opening
    const next = this.loadSession(id, actual, owner, identity.accountId)
    this.openingSessions.set(id, next)
    try { return await next } finally { this.openingSessions.delete(id) }
  }
  private async loadSession(id: string, actual: string, owner: string, accountId: string): Promise<Session> {
    const file = path.join(this.directory, id + '.sealed')
    let state: State
    try { state = JSON.parse(this.api.seal.decrypt(await fs.readFile(file))) as State }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = { keys: {}, objects: {}, requests: {}, hydrated: {} } }
    const journal = path.join(this.directory, id + '.requests.sealed')
    try { state.requests = JSON.parse(this.api.seal.decrypt(await fs.readFile(journal))) as State['requests'] } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const assert = () => { if (this.disposed || owner !== JSON.stringify([this.api.origin, this.api.identity?.accountId, this.api.identity?.deviceId])) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换，请重新打开协作面板') }
    let saves: Promise<unknown> = Promise.resolve()
    const save = async () => { assert(); const bytes = this.api.seal.encrypt(JSON.stringify(state)); const next = saves.then(() => { assert(); return writeLinkFile(file, bytes) }); saves = next.catch(() => undefined); await next; assert() }
    let journals: Promise<unknown> = Promise.resolve()
    const saveRequests = async () => { assert(); const bytes = this.api.seal.encrypt(JSON.stringify(state.requests)); const next = journals.then(() => { assert(); return writeLinkFile(journal, bytes) }); journals = next.catch(() => undefined); await next; assert() }
    const request = async <T>(route: string, body?: object, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', signal?: AbortSignal): Promise<T> => {
      assert(); signal?.throwIfAborted()
      const signature = sha256(JSON.stringify([route, method, body]))
      if (method !== 'GET' && !state.requests[signature] && Object.keys(state.requests).length >= 256) throw new LinkError('LINK_BUSY', '待恢复的请求过多，请先重试此前操作')
      const key = method === 'GET' ? undefined : state.requests[signature] ?? (state.requests[signature] = linkKey())
      if (key) await saveRequests()
      try {
        let result: T
        try { result = await this.api.request<T>(route, { method, body, key, signal }) }
        catch (error) {
          if (!(isLinkError(error)) || !error.retryable || error.retryAfterMs > 30000 || signal?.aborted) throw error
          await new Promise<void>((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(signal?.reason) }; const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, Math.max(1000, error.retryAfterMs)); signal?.addEventListener('abort', abort, { once: true }) })
          assert(); result = await this.api.request<T>(route, { method, body, key, signal })
        }
        assert()
        if (key) { delete state.requests[signature]; await saveRequests() }
        return result
      } catch (error) {
        assert()
        if (key && isLinkError(error) && !error.retryable && !['INVALID_RESPONSE', 'HTTP_500', 'HTTP_502', 'HTTP_503'].includes(error.code)) { delete state.requests[signature]; await saveRequests() }
        throw error
      }
    }
    assert()
    const session: Session = { state, save, assert, request, accountId, root: actual,
      objects: new CollaborationObjects(this.api, path.join(this.directory, id, 'objects'), request, assert) }
    this.sessions.set(id, session)
    if (this.sessions.size > 8) this.sessions.delete(this.sessions.keys().next().value!)
    return session
  }
  private async list<T>(s: Session, route: string): Promise<T[]> {
    const items: T[] = []; let cursor = ''
    for (let page = 0; page < 40; page++) {
      const result = linkPage<T>(await s.request(route + (route.includes('?') ? '&' : '?') + 'limit=50' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')), 'items')
      items.push(...result.items); if (!result.nextCursor) return items
      if (result.nextCursor === cursor) throw new LinkError('INVALID_RESPONSE', '云端分页未前进')
      cursor = result.nextCursor
    }
    throw new LinkError('LIST_TOO_LARGE', '项目记录超过本版读取上限，请整理已结束记录')
  }
  private async project(s: Session, manage = false): Promise<Project> {
    if (!s.state.projectId) throw new LinkError('PROJECT_REQUIRED', '请先创建或加入协作项目')
    const p = unwrap<Project>(await s.request(prefix + s.state.projectId), 'project')
    if (p.projectId !== s.state.projectId || !['reader', 'contributor', 'manager'].includes(p.role)) throw new LinkError('INVALID_RESPONSE', '项目权限信息无效')
    if (manage && (p.role !== 'manager' || p.permissions?.manage === false)) throw new LinkError('PROJECT_PERMISSION_DENIED', '这项操作需要项目管理权限')
    this.observedCloudVersions.set(s, { projectId: p.projectId, versionId: p.currentVersionId })
    return p
  }
  async lobby() {
    let s: Session
    try { s = await this.session() } catch (error) { if (isLinkError(error) && error.code === 'NOT_ENROLLED') return empty(); throw error }
    const capabilities = await s.request<CollaborationCapabilities>('/collaboration/capabilities')
    const enabled = capabilities.enabled && capabilities.protocolVersion === 1
    const projects = enabled ? await this.list<Project>(s, '/collaboration/projects') : []
    const localProjects = []
    for (const project of projects) {
      const checkout = s.state.checkouts?.[project.projectId]
      if (checkout && await checkoutExists(checkout)) localProjects.push({ name: project.name, path: checkout.root })
    }
    s.assert()
    return { ...empty(), connected: true, enabled, accountId: s.accountId, projects, localProjects }
  }

  private async acceptAccess(s: Session, bundle: ReturnType<typeof readAccessBundle>, signal: AbortSignal) {
    const read = async () => {
      const project = unwrap<Project>(await s.request(prefix + bundle.projectId, undefined, 'GET', signal), 'project')
      if (project.projectId !== bundle.projectId || !['reader', 'contributor', 'manager'].includes(project.role)) throw new LinkError('INVALID_RESPONSE', '邀请项目与返回结果不符')
      return project
    }
    if (bundle.tokens) {
      try { return await read() } catch (error) { if (!isLinkError(error) || !['PROJECT_NOT_FOUND', 'PROJECT_PERMISSION_DENIED'].includes(error.code)) throw error }
      // Different accounts start at different seats. The server grants each seat atomically.
      const start = parseInt(sha256(s.accountId).slice(0, 8), 16) % bundle.tokens.length
      for (let i = 0; i < bundle.tokens.length; i++) {
        const token = bundle.tokens[(start + i) % bundle.tokens.length]
        try { await s.request('/collaboration/invitations/accept', { token }, 'POST', signal) }
        catch (error) {
          if (isLinkError(error) && ['INVITATION_USED', 'INVITATION_EXPIRED', 'INVITATION_REVOKED'].includes(error.code)) {
            if (error.code === 'INVITATION_USED') {
              // Another device of this account may already have redeemed the same seat.
              try { return await read() } catch (membership) {
                if (!isLinkError(membership) || !['PROJECT_NOT_FOUND', 'PROJECT_PERMISSION_DENIED'].includes(membership.code)) throw membership
              }
            }
            continue
          }
          try { return await read() } catch { s.assert(); throw error }
        }
        return await read()
      }
      try { return await read() } catch (error) {
        if (!isLinkError(error) || !['PROJECT_NOT_FOUND', 'PROJECT_PERMISSION_DENIED'].includes(error.code)) throw error
        throw new LinkError('INVITATION_UNAVAILABLE', '群邀请已满、过期或被撤销，请向管理者索取新链接')
      }
    }
    if (bundle.token) {
      try { await s.request('/collaboration/invitations/accept', { token: bundle.token }, 'POST', signal) }
      catch (error) {
        // A previous attempt may have accepted the one-use invitation before a local write failed.
        try { return await read() } catch { s.assert(); throw error }
      }
    }
    return read()
  }

  async join(value: unknown, allocate: (folder: string) => Promise<string>) {
    if (this.writing) throw new LinkError('BUSY', '当前协作操作正在进行，请稍候')
    this.writing = true
    const controller = new AbortController()
    this.controller = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60_000)])
    try {
      const account = await this.session()
      const bundle = readAccessBundle(value, this.api.origin)
      const project = await this.acceptAccess(account, bundle, signal)
      const checkouts = account.state.checkouts ??= {}
      let checkout = checkouts[project.projectId]
      if (!checkout || !await checkoutExists(checkout)) {
        account.assert()
        checkout = await createCheckout(project, allocate)
        checkouts[project.projectId] = checkout
        try { await account.save() }
        catch (error) { delete checkouts[project.projectId]; await discardCheckout(checkout.root); throw error }
      }
      const local = await this.session(checkout.root)
      account.assert()
      if (local.state.projectId && local.state.projectId !== project.projectId) throw new LinkError('ALREADY_LINKED', '本机工程已连接另一个协作项目')
      local.state.projectId = project.projectId
      local.state.epoch = bundle.epoch
      local.state.keys = { ...local.state.keys, ...bundle.keys }
      local.state.baseRevision ??= checkout.seedRevision
      await local.save()
      await this.syncJoinedPhoto(local, project)
      let warning: string | undefined
      if (project.currentVersionId && !local.state.baseVersionId) {
        try { await this.execute(checkout.root, { operation: 'pull' }, signal) }
        catch (error) {
          account.assert()
          if (isLinkError(error) && authErrors.has(error.code)) throw error
          warning = '已加入项目，首次同步未完成。可在协作页点击“同步”重试。' + (error as Error).message
        }
      }
      account.assert()
      return { projectId: project.projectId, path: checkout.root, waitingForVersion: !project.currentVersionId, warning }
    } finally { this.writing = false; this.controller = undefined; this.changed() }
  }
  private async records(s: Session, scope: 'shared' | 'submission'): Promise<RecordItem[]> {
    return (await this.list<RecordItem>(s, prefix + s.state.projectId + '/records?scope=' + scope)).filter(item => !item.deleted).map(normalizeRecord)
  }
  private async readRecord(s: Session, id: string, scope = 'shared', ownerId?: string): Promise<RecordItem> {
    return normalizeRecord(unwrap<RecordItem>(await s.request(prefix + s.state.projectId + '/records/' + recordId(id) + '?scope=' + scope + (ownerId ? '&ownerId=' + encodeURIComponent(ownerId) : '')), 'record'))
  }
  private async taskAssignment(s: Session, task: RecordItem): Promise<string> {
    if (task.state.assigneeId || task.state.status !== 'todo') return text(task.state.assigneeId)
    const [submissions, members] = await Promise.all([this.records(s, 'submission'), this.list<CollaborationMember>(s, prefix + s.state.projectId + '/members')])
    return taskAssignee(task, taskClaims(submissions, members))
  }
  private async syncJoinedPhoto(s: Session, p: Project) {
    if (p.role === 'reader') return
    try { await this.syncPhotos(s, p, false) } catch { s.assert() } // Opening the collaboration page retries optional photo transfers.
  }
  async syncMemberPhotos(root: string) {
    const s = await this.session(root), p = await this.project(s)
    return p.role === 'reader' ? { changed: false } : this.syncPhotos(s, p, true)
  }
  private syncPhotos(s: Session, p: Project, includeReaders: boolean) {
    const pending = this.photoSyncs.get(s)
    if (pending) return pending
    const update = (async () => {
      let changed = false, warning: string | undefined
      const signal = AbortSignal.timeout(12000)
      const profile = await this.api.accountProfile().catch(() => this.api.profile)
      s.assert()
      const checked = this.photoChecks.get(s) ?? new Map<string, { source: string; until: number }>()
      this.photoChecks.set(s, checked)
      let sharedRecords: Promise<RecordItem[]> | undefined
      const sync = async (account: string, url: string | null, scope: 'shared' | 'submission') => {
        const cacheKey = JSON.stringify([scope, account]), source = JSON.stringify([url, s.state.epoch])
        const cached = checked.get(cacheKey)
        if (cached?.source === source && cached.until > Date.now()) return
        const id = scope === 'submission' ? 'member-photo' : 'member-photo-' + sha256(account).slice(0, 32)
        const records = scope === 'shared' ? await (sharedRecords ??= this.records(s, 'shared'))
          : await this.list<RecordItem>(s, prefix + p.projectId + '/records?scope=submission&ownerId=' + encodeURIComponent(account))
        const previous = records.find(r => !r.deleted && r.recordId === id && (scope === 'shared' || r.ownerId === account))
        const bytes = url ? await memberPhotoBytes(url, signal) : undefined
        const digest = bytes ? sha256(bytes) : ''
        if ((previous?.state.digest ?? '') !== digest || (bytes && previous?.state.epoch !== s.state.epoch)) {
          const epoch = await this.policy(s)
          const ref = bytes && await s.objects.put(p.projectId, bytes, 'metadata', epoch, s.state.keys[epoch], [], s.state.objects, signal)
          await s.request(prefix + p.projectId + '/records/' + id, { scope, expectedVersion: previous?.version ?? 0, contentType: type('member-photo'), state: { epoch, digest }, objectIds: ref ? [ref.objectId] : [] }, 'PUT', signal)
          changed = true
          await s.save()
        }
        checked.set(cacheKey, { source, until: Date.now() + 5 * 60000 })
        if (checked.size > 256) checked.delete(checked.keys().next().value!)
      }
      const trySync = async (account: string, url: string | null, scope: 'shared' | 'submission') => {
        try { await sync(account, url, scope) }
        catch (error) {
          s.assert()
          if (isLinkError(error) && authErrors.has(error.code)) throw error
          warning = '部分头像未能同步，刷新可重试。'
        }
      }
      if (profile?.accountId === s.accountId) await trySync(s.accountId, profile.avatarUrl ?? null, 'submission')
      if (includeReaders && p.role === 'manager') {
        const members = await this.list<CollaborationMember>(s, prefix + p.projectId + '/members')
        // Only mirror photos from the service or the authenticated account's own avatar CDN.
        const origins = new Set([this.api.origin, ...(profile?.avatarUrl ? [new URL(profile.avatarUrl).origin] : [])])
        for (const member of members.filter(m => m.role === 'reader' && m.avatarUrl !== undefined)) {
          const url = accountAppearance(member, this.api.origin).avatarUrl ?? null
          if (signal.aborted) { warning = '部分头像未能同步，刷新可重试。'; break }
          if (!url || origins.has(new URL(url).origin)) await trySync(member.accountId, url, 'shared')
        }
      }
      return { changed, warning }
    })().finally(() => this.photoSyncs.delete(s))
    this.photoSyncs.set(s, update)
    return update
  }
  async memberPhoto(root: string, account: string, signal = AbortSignal.timeout(10000)) {
    const s = await this.session(root), p = await this.project(s)
    const member = s.state.overview?.members.find(m => m.accountId === account) as (CollaborationMember & { photoObjectId?: string }) | undefined
    if (!member?.photoObjectId || !s.state.overview?.keyReady) return null
    const ref = await s.objects.metadata(p.projectId, member.photoObjectId, '', signal)
    if (ref.sizeBytes > photoLimit + 40) throw new LinkError('INVALID_OBJECT', '协作头像超过大小限制')
    const bytes = await s.objects.get(p.projectId, ref, s.state.keys, signal)
    if (bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP') throw new LinkError('INVALID_OBJECT', '协作头像格式无效')
    return 'data:image/webp;base64,' + bytes.toString('base64')
  }
  private async initializeProject(s: Session, p: Project, signal: AbortSignal): Promise<void> {
    if (p.role !== 'manager' || !s.state.epoch || !s.state.keys[s.state.epoch]) throw new LinkError('PROJECT_PERMISSION_DENIED', '请导入项目访问密钥')
    const existing = (await this.records(s, 'shared')).find(r => r.recordId === 'key-policy')
    if (existing && existing.state.epoch !== s.state.epoch) throw new LinkError('PROJECT_KEY_REQUIRED', '项目访问密钥已更新，请导入更新包')
    if (!existing) await s.request(prefix + p.projectId + '/records/key-policy', { scope: 'shared', expectedVersion: 0, contentType: type('key-policy'), state: { epoch: s.state.epoch }, objectIds: [] }, 'PUT', signal)
    s.state.initializing = false; s.state.overview = undefined; await s.save()
    await this.syncJoinedPhoto(s, p)
  }
  private async policy(s: Session): Promise<string> {
    const record = await this.readRecord(s, 'key-policy')
    const epoch = text(record.state.epoch, 128)
    if (!epoch || !s.state.keys[epoch]) throw new LinkError('PROJECT_KEY_REQUIRED', '需要项目访问密钥，请向项目管理者获取更新包')
    s.state.epoch = epoch; return epoch
  }
  private async hydrate(s: Session, item: RecordItem, signal = AbortSignal.timeout(120000)): Promise<Entry> {
    if (![...submittedTypes, type('task'), type('knowledge'), type('decision')].includes(item.contentType)) return item
    const key = item.scope + ':' + item.ownerId + ':' + item.recordId
    const cached = s.state.hydrated[key]
    if (cached?.version === item.version) return { ...item, content: cached.content }
    const objectId = item.objectIds[item.contentType === type('code') ? 1 : 0]
    if (!objectId) return item
    const ref = await s.objects.metadata(s.state.projectId!, objectId, text(item.state.epoch), signal)
    const raw = await s.objects.json<Input>(s.state.projectId!, ref, s.state.keys, signal)
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LinkError('INVALID_OBJECT', '记录内容格式无效')
    const content: Input = item.contentType === type('task') ? { goal: text(raw.goal), acceptance: text(raw.acceptance), knowledgeIds: Array.isArray(raw.knowledgeIds) ? raw.knowledgeIds.slice(0, 32).map(recordId) : [] }
      : item.contentType === type('decision') ? { comment: text(raw.comment) }
      : item.contentType === type('task-plan') ? { tasks: planTasks(raw.tasks) }
      : { body: text(raw.body), ...([type('task-result'), type('code')].includes(item.contentType) ? { verification: text(raw.verification) } : {}) }
    s.state.hydrated[key] = { version: item.version, content }
    const ids = Object.keys(s.state.hydrated); if (ids.length > 128) delete s.state.hydrated[ids[0]]
    return { ...item, content }
  }
  async overview(root: string, cached = false): Promise<Overview> {
    let s: Session
    try { s = await this.session(root) } catch (error) { if (isLinkError(error) && error.code === 'NOT_ENROLLED') return empty(); throw error }
    const transfer = this.transferOwner === JSON.stringify([s.accountId, s.root]) ? this.transfer : undefined
    if ((cached || this.writing) && s.state.overview) return { ...s.state.overview, transfer }
    const dirtyKnowledge = this.dirtyKnowledge.get(s)
    try {
      const capabilities = await s.request<CollaborationCapabilities>('/collaboration/capabilities')
      if (!capabilities.enabled || capabilities.protocolVersion !== 1) return { ...empty(), connected: true, accountId: s.accountId }
      const projects = await this.list<Project>(s, '/collaboration/projects')
      const result = { ...empty(), connected: true, enabled: true, accountId: s.accountId, projects, updatedAt: new Date().toISOString(), transfer,
        awaitingInitialSync: Boolean(s.state.baseRevision && !s.state.baseVersionId) }
      if (!s.state.projectId) {
        const spaces = linkPage<Input>(await s.request('/storage/spaces'), 'spaces').items
        result.spaces = spaces.filter(item => item.kind === 'private' && item.state === 'active').map(item => ({ spaceId: String(item.spaceId ?? item.id), kind: String(item.kind), state: String(item.state), storageLimitBytes: String(item.storageLimitBytes ?? '') }))
      } else {
        const p = await this.project(s)
        const [members, shared, submissions, space] = await Promise.all([this.list<CollaborationMember>(s, prefix + p.projectId + '/members'), this.records(s, 'shared'), this.records(s, 'submission'), s.request<Overview['space']>(prefix + p.projectId + '/space')])
        const epoch = text(shared.find(item => item.recordId === 'key-policy')?.state.epoch)
        const photos = new Map(submissions.filter(r => r.recordId === 'member-photo' && r.contentType === type('member-photo')).map(r => [r.ownerId, r]))
        const readerPhotos = new Map(shared.filter(r => r.contentType === type('member-photo')).map(r => [r.recordId, r]))
        result.members = members.map(member => {
          const own = photos.get(member.accountId)
          const mirror = member.role === 'reader' ? readerPhotos.get('member-photo-' + sha256(member.accountId).slice(0, 32)) : undefined
          const photo = mirror ?? own
          return { ...member, ...accountAppearance(member.accountId === s.accountId && member.avatarUrl === undefined ? { ...this.api.profile, ...member } : member, this.api.origin), photoObjectId: photo?.objectIds[0] }
        })
        result.project = p; result.space = unwrap(space, 'space'); result.keyReady = !!s.state.keys[epoch]; result.baseVersionId = s.state.baseVersionId; result.recoveryAvailable = !!s.state.recovery; result.initializing = s.state.initializing
        result.decisions = shared.filter(item => item.contentType === type('decision'))
        result.submissions = submissions.filter(item => submittedTypes.includes(item.contentType))
        const decisions = new Map(result.decisions.map(item => [item.recordId, item.state.decision]))
        const claims = taskClaims(submissions, members)
        const taskResults = new Map<string, RecordItem[]>()
        for (const item of result.submissions) if (item.state.taskId) {
          const id = String(item.state.taskId), attempts = taskResults.get(id) ?? []
          attempts.push(item)
          taskResults.set(id, attempts)
        }
        result.tasks = shared.filter(item => item.contentType === type('task') && (!item.state.planDecisionId || decisions.get(String(item.state.planDecisionId)) === 'accept')).map(item => {
          const assigneeId = taskAssignee(item, claims)
          const progress = submissions.filter(r => r.contentType === type('progress') && r.state.taskId === item.recordId && r.ownerId === assigneeId && r.state.taskVersion === item.version).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]
          const attempts = taskResults.get(item.recordId)?.filter(r => r.state.taskVersion === item.version && r.ownerId === assigneeId) ?? []
          const pending = attempts.some(r => !['accept', 'reject'].includes(String(decisions.get(this.decisionId(r)))))
          const status = item.state.status === 'done' ? 'done' : pending ? 'review' : attempts.length && (!progress || progress.state.status === 'review') ? 'doing' : progress?.state.status ?? item.state.status ?? 'todo'
          return { ...item, state: { ...item.state, assigneeId }, title: text(item.state.title), assigneeId, status: status as 'todo', goal: '', acceptance: '', knowledgeIds: [] }
        })
        const knowledge: Entry[] = []
        const authors = legacyKnowledgeAuthors(result.decisions)
        if (result.keyReady) for (const note of shared.filter(item => item.contentType === type('knowledge')).slice(0, 100)) {
          const item = knowledgeAuthor(note, authors)
          try { knowledge.push(await this.hydrate(s, item)) } catch (error) { if (isLinkError(error) && authErrors.has(error.code)) throw error; knowledge.push({ ...item, contentError: (error as Error).message }) }
        }
        result.knowledge = knowledge
        s.state.knowledge = knowledge.filter(item => item.content).map(item => ({ id: 'team-' + item.recordId, title: '团队 · ' + text(item.state.title), content: text(item.content?.body), updatedAt: item.updatedAt, scope: 'project' }))
        if (result.keyReady) s.state.epoch = epoch
      }
      s.assert(); s.state.overview = { ...result, transfer: undefined }; await s.save()
      if (this.dirtyKnowledge.get(s) === dirtyKnowledge) this.dirtyKnowledge.delete(s)
      return result
    } catch (error) {
      s.assert()
      if (isLinkError(error) && authErrors.has(error.code)) { s.state.overview = undefined; s.state.knowledge = []; await s.save(); throw error }
      if (s.state.overview) return { ...s.state.overview, offline: true, error: (error as Error).message, transfer }
      throw error
    }
  }
  async knowledge(root: string): Promise<InspirationNote[]> {
    const s = await this.session(root)
    if (!s.state.projectId) return []
    await this.project(s)
    const fresh = !this.dirtyKnowledge.has(s) && Date.now() - Date.parse(s.state.overview?.updatedAt ?? '') < 30000
    const view = await this.overview(root, fresh)
    if (view.offline || !view.keyReady) return []
    return s.state.knowledge ?? []
  }
  async syncStatus(root: string): Promise<CollaborationSyncStatus | null> {
    const s = await this.session(root)
    if (!s.state.projectId) return null
    const project = await this.project(s)
    s.assert()
    return { projectId: project.projectId, currentVersionId: project.currentVersionId, baseVersionId: s.state.baseVersionId ?? null }
  }
  async cachedProjectStatus(root: string) {
    const s = await this.session(root)
    if (!s.state.projectId) return null
    const project = s.state.overview?.project
    const observed = this.observedCloudVersions.get(s)
    const version = observed?.projectId === s.state.projectId ? observed.versionId
      : project?.projectId === s.state.projectId ? project.currentVersionId : null
    return { pending: Boolean(version && version !== s.state.baseVersionId) }
  }
  private async putRecord(s: Session, id: string, scope: 'shared' | 'submission', contentType: string, state: RecordItem['state'], content: Input | undefined, expectedVersion: number, signal: AbortSignal, dependencies: string[] = []): Promise<RecordItem> {
    const epoch = await this.policy(s)
    let objectIds = dependencies
    if (content) { const ref = await s.objects.putJson(s.state.projectId!, content, 'metadata', epoch, s.state.keys[epoch], [], s.state.objects, signal); objectIds = [...dependencies, ref.objectId]; await s.save() }
    const record = unwrap<RecordItem>(await s.request(prefix + s.state.projectId + '/records/' + recordId(id), { scope, expectedVersion, contentType, state: { ...state, epoch }, objectIds }, 'PUT', signal), 'record')
    if (scope === 'shared' && contentType === type('knowledge')) this.dirtyKnowledge.set(s, Symbol('shared knowledge updated'))
    return record
  }
  private decisionId(item: RecordItem) { return 'decision-' + sha256(item.ownerId + item.recordId + item.version).slice(0, 32) }
  private target(item: RecordItem): RecordItem['state'] { return { targetId: item.recordId, targetOwnerId: item.ownerId, targetVersion: item.version } }
  private async claim(s: Session, item: RecordItem, signal: AbortSignal): Promise<RecordItem> {
    const id = this.decisionId(item), existing = (await this.records(s, 'shared')).find(r => r.recordId === id)
    if (existing?.state.decision === 'reject') throw new LinkError('ALREADY_REVIEWED', '这份提交已退回，请等待作者重新提交')
    if (existing) return existing
    return this.putRecord(s, id, 'shared', type('decision'), { ...this.target(item), decision: 'receiving' }, undefined, 0, signal)
  }
  private async currentManifest(s: Session, p: Project, signal: AbortSignal): Promise<Manifest | undefined> {
    if (!p.currentVersionId) return undefined
    const manifest = await this.versionManifest(s, p.projectId, p.currentVersionId, signal)
    if (!manifest) throw new LinkError('INVALID_RESPONSE', '正式版本清单缺失')
    return manifest
  }
  private async versionManifest(s: Session, projectId: string, versionId: string, signal: AbortSignal): Promise<Manifest | undefined> {
    const versions = await this.list<Input>(s, prefix + projectId + '/versions')
    const v = versions.find(item => item.versionId === versionId)
    if (!v) return undefined
    if (!linkId(v.manifestObjectId)) throw new LinkError('INVALID_RESPONSE', '正式版本清单缺失')
    return this.manifest(s, v.manifestObjectId, signal)
  }
  private async manifest(s: Session, id: string, signal: AbortSignal): Promise<Manifest> {
    const ref = await s.objects.metadata(s.state.projectId!, id, '', signal)
    const result = await s.objects.json<Manifest>(s.state.projectId!, ref, s.state.keys, signal)
    checkBundle(result)
    if (result.kind !== 'modmind.collaboration.v1' || !Array.isArray(result.entries) || result.entries.length !== result.files.length || result.conversations?.length || result.entries.some((item, i) => !Array.isArray(item.objects) || item.objects.length > 64 || item.path !== result.files[i].path || item.sha256 !== result.files[i].sha256 || item.sizeBytes !== result.files[i].sizeBytes)) throw new LinkError('INVALID_OBJECT', '协作版本清单格式无效')
    return result
  }
  private progress(phase: string, done = 0, total = 0) { if (this.transfer?.status === 'running') { Object.assign(this.transfer, { phase, done, total }); this.changed() } }
  private async manifestRef(s: Session, manifest: Manifest, epoch: string, signal: AbortSignal): Promise<Ref> {
    let dependencies = [...new Set(manifest.entries.flatMap(file => file.objects.map(ref => ref.objectId)))]
    while (dependencies.length > 64) {
      const level: string[] = []
      for (let i = 0; i < dependencies.length; i += 64) { const group = dependencies.slice(i, i + 64); const node = await s.objects.putJson(s.state.projectId!, { kind: 'dependencies', objects: group }, 'manifest', epoch, s.state.keys[epoch], group, s.state.objects, signal); level.push(node.objectId); await s.save() }
      dependencies = level
    }
    const ref = await s.objects.putJson(s.state.projectId!, manifest, 'manifest', epoch, s.state.keys[epoch], dependencies, s.state.objects, signal)
    await s.save(); return ref
  }
  private async snapshot(s: Session, p: Project, signal: AbortSignal): Promise<{ manifest: Manifest; ref: Ref }> {
    const epoch = await this.policy(s), version = await projectVersion(s.root, signal), baseline = await this.currentManifest(s, p, signal)
    const previous = new Map(baseline?.entries.map(file => [file.path, file]))
    const entries: Manifest['entries'] = []
    for (const [index, file] of version.files.entries()) {
      signal.throwIfAborted(); this.progress('加密并上传项目文件', index, version.files.length)
      const old = previous.get(file.path)
      if (old?.sha256 === file.sha256 && old.sizeBytes === file.sizeBytes && old.objects.every(ref => ref.epoch === epoch)) { entries.push(old); continue }
      if (file.sizeBytes > COLLABORATION_BLOCK_BYTES * 64) throw new LinkError('FILE_TOO_LARGE', '单个文件超过本版 512 MiB 上限：' + file.path)
      const bytes = await readLinkProjectFile(s.root, file.path)
      if (sha256(bytes) !== file.sha256 || bytes.length !== file.sizeBytes) throw new LinkError('PROJECT_CHANGED', '上传期间工程发生变化，请保存后重新提交')
      const objects: Ref[] = []
      for (let start = 0; start < bytes.length; start += COLLABORATION_BLOCK_BYTES) objects.push(await s.objects.put(p.projectId, bytes.subarray(start, start + COLLABORATION_BLOCK_BYTES), 'file', epoch, s.state.keys[epoch], [], s.state.objects, signal))
      entries.push({ ...file, objects })
      if (index % 16 === 0) await s.save()
    }
    const local = JSON.parse((await readLinkProjectFile(s.root, 'modmind.project.json')).toString()) as Input
    const manifest: Manifest = { ...version, format: PROJECT_LINK_FORMAT, kind: 'modmind.collaboration.v1', projectId: String(local.projectId), baseRevision: baseline?.revision ?? null, baseVersionId: p.currentVersionId, conversations: [], entries }
    const ref = await this.manifestRef(s, manifest, epoch, signal)
    if ((await projectVersion(s.root, signal)).revision !== version.revision) throw new LinkError('PROJECT_CHANGED', '上传期间工程发生变化，请保存后重新提交')
    await s.save(); return { manifest, ref }
  }
  private async publish(s: Session, p: Project, manifest: Manifest, ref: Ref, label: string, signal: AbortSignal): Promise<Input> {
    const latest = await this.project(s, true)
    if (latest.currentVersionId !== manifest.baseVersionId) {
      const current = (await this.list<Input>(s, prefix + p.projectId + '/versions')).find(v => v.versionId === latest.currentVersionId && v.revision === manifest.revision)
      if (current) return { versionId: current.versionId }
      throw new LinkError('VERSION_CONFLICT', '正式版本已经更新，请先同步后重新提交')
    }
    let version: Input
    try { version = unwrap<Input>(await s.request(prefix + p.projectId + '/versions', { revision: manifest.revision, label, manifestObjectId: ref.objectId }, 'POST', signal), 'version') }
    catch (error) {
      if (!(isLinkError(error)) || error.code !== 'REVISION_EXISTS') throw error
      const existing = (await this.list<Input>(s, prefix + p.projectId + '/versions')).find(v => v.revision === manifest.revision)
      if (!existing) throw error
      version = existing
    }
    if (version.versionId === latest.currentVersionId) return { versionId: version.versionId }
    const result = await s.request<Input>(prefix + p.projectId + '/current', { expectedVersion: latest.pointerVersion, versionId: version.versionId }, 'PUT', signal)
    return { ...result, versionId: version.versionId }
  }
  async detail(root: string, id: string, scope: string, ownerId?: string): Promise<Entry> {
    const s = await this.session(root); await this.project(s)
    let item = await this.readRecord(s, id, scope, ownerId)
    if (item.contentType === type('task')) item = { ...item, state: { ...item.state, assigneeId: await this.taskAssignment(s, item) } }
    if (item.contentType === type('knowledge') && item.state.sourceVersion && !item.state.authorId) {
      item = knowledgeAuthor(item, legacyKnowledgeAuthors((await this.records(s, 'shared')).filter(record => record.contentType === type('decision'))))
    }
    const value = await this.hydrate(s, item)
    await s.save(); return value
  }
  async review(root: string, id: string, ownerId: string): Promise<Input> {
    const s = await this.session(root), p = await this.project(s), signal = AbortSignal.timeout(120000)
    const submission = await this.readRecord(s, id, 'submission', ownerId)
    if (submission.contentType !== type('code')) throw new LinkError('INVALID_INPUT', '请选择代码提交')
    const manifest = await this.manifest(s, submission.objectIds[0], signal), baseline = await this.currentManifest(s, p, signal)
    const files = compareProjectVersions(baseline ?? { revision: '', files: [], sizeBytes: 0 }, manifest)
    const excerpts: Input[] = []
    let excerptBytes = 0
    for (const file of files.slice(0, 12)) {
      const entry = manifest.entries.find(item => item.path === file.path)
      if (!entry || entry.sizeBytes > 24000 || !/\.(?:java|kt|js|ts|tsx|jsx|json|toml|md|mcmeta|yml|yaml|properties|txt|xml|gradle|glsl|vsh|fsh)$/.test(entry.path)) continue
      const bytes = Buffer.concat(await Promise.all(entry.objects.map(ref => s.objects.get(p.projectId, ref, s.state.keys, signal))))
      if (sha256(bytes) !== entry.sha256) throw new LinkError('INVALID_OBJECT', '审查文件校验失败')
      const beforeEntry = baseline?.entries.find(item => item.path === file.path)
      let before: string | undefined
      if (beforeEntry && beforeEntry.sizeBytes <= 24000) before = Buffer.concat(await Promise.all(beforeEntry.objects.map(ref => s.objects.get(p.projectId, ref, s.state.keys, signal)))).toString('utf8')
      excerptBytes += bytes.length + Buffer.byteLength(before ?? '')
      if (excerptBytes > 96000) break
      excerpts.push({ path: file.path, before, after: bytes.toString('utf8') })
    }
    let knowledgeBytes = 0
    return { submission, revision: manifest.revision, baseVersionId: manifest.baseVersionId, currentVersionId: p.currentVersionId, stale: manifest.baseVersionId !== p.currentVersionId, files: files.slice(0, 200), fileCount: files.length, filesTruncated: files.length > 200, excerpts, excerptLimit: 12, knowledge: (s.state.knowledge ?? []).filter(note => (knowledgeBytes += Buffer.byteLength(note.content)) <= 20000) }
  }
  private requireSyncPlan(s: Session, id: unknown): SyncPlan {
    const plan = this.syncPlans.get(s)
    if (!plan || plan.id !== id || plan.previousVersionId !== (s.state.baseVersionId ?? null) || plan.previousRevision !== s.state.baseRevision) {
      throw new LinkError('SYNC_REVIEW_STALE', '审查已过期，请重新比较本机和云端版本')
    }
    return plan
  }
  async syncPreview(root: string, input: Input): Promise<SyncPage> {
    const s = await this.session(root)
    let plan: SyncPlan
    if (input.reviewId !== undefined) plan = this.requireSyncPlan(s, input.reviewId)
    else {
      const p = await this.project(s), signal = AbortSignal.timeout(120000)
      const previousVersionId = s.state.baseVersionId ?? null, previousRevision = s.state.baseRevision
      const [cloud, local] = await Promise.all([this.currentManifest(s, p, signal), projectVersion(s.root, signal)])
      if (!cloud || !p.currentVersionId) throw new LinkError('NO_VERSION', '项目尚未发布正式版本')
      let base: ProjectVersion | undefined
      if (previousRevision === local.revision) base = local
      else if (previousRevision === cloud.revision) base = cloud
      else if (previousVersionId) {
        const original = await this.versionManifest(s, p.projectId, previousVersionId, signal)
        if (!previousRevision || original?.revision === previousRevision) base = original
      }
      s.assert()
      if (previousVersionId !== (s.state.baseVersionId ?? null) || previousRevision !== s.state.baseRevision) throw new LinkError('SYNC_REVIEW_STALE', '同步状态已更新，请重新审查')
      plan = { id: linkKey(), versionId: p.currentVersionId, previousVersionId, previousRevision, cloud, local, base, rows: syncRows(base, local, cloud) }
      this.syncPlans.set(s, plan)
    }
    const conflicts = plan.rows.filter(file => file.kind === 'conflict')
    const conflictCloudBytes = conflicts.reduce((sum, file) => sum + (file.cloud ?? 0), 0)
    const suggestedCloudBytes = plan.rows.reduce((sum, file) => sum + (file.kind === 'cloud' ? file.cloud ?? 0 : 0), 0)
    const match = typeof input.search === 'string' ? input.search.toLowerCase() : ''
    const files = plan.rows.filter(file => (input.conflictsOnly !== true || file.kind === 'conflict') && file.path.toLowerCase().includes(match))
    const offset = Math.min(Number.isSafeInteger(input.offset) ? Math.max(0, Number(input.offset)) : 0, files.length), limit = 80
    return { reviewId: plan.id, baseKnown: Boolean(plan.base), files: files.slice(offset, offset + limit), matching: files.length, total: plan.rows.length, conflicts: conflicts.length, conflictCloudBytes, suggestedCloudBytes, offset, limit }
  }
  private async *versionFile(s: Session, file: Manifest['entries'][number], signal: AbortSignal) {
    const hash = createHash('sha256'); let size = 0
    for (const ref of file.objects) {
      signal.throwIfAborted()
      const bytes = await s.objects.get(s.state.projectId!, ref, s.state.keys, signal)
      size += bytes.length
      if (size > file.sizeBytes) throw new LinkError('INVALID_OBJECT', '文件大小超出声明')
      hash.update(bytes)
      yield bytes
    }
    if (size !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new LinkError('INVALID_OBJECT', '文件完整性校验失败：' + file.path)
  }
  private async checkedLocalFile(s: Session, file: LinkFile) {
    const bytes = await readLinkProjectFile(s.root, file.path)
    if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) throw new LinkError('SYNC_REVIEW_STALE', '本机文件已修改，请重新审查：' + file.path)
    return bytes
  }
  private async copyReviewFile(s: Session, file: LinkFile, destination: string) {
    if (file.path === PROJECT_MANIFEST) {
      await fs.writeFile(destination, await this.checkedLocalFile(s, file), { flag: 'wx', mode: 0o600 })
      return
    }
    const source = path.join(s.root, file.path), resolved = await fs.realpath(source)
    const within = path.relative(s.root, resolved)
    if (!within || within === '..' || within.startsWith('..' + path.sep) || path.isAbsolute(within) || !(await fs.lstat(source)).isFile()) {
      throw new LinkError('SYNC_REVIEW_STALE', '本机文件已移出项目，请重新审查：' + file.path)
    }
    await fs.copyFile(resolved, destination, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  }
  private async previewFile(s: Session, file: LinkFile | undefined, signal: AbortSignal): Promise<FilePreview> {
    if (!file) return { kind: 'missing' }
    if (file.sizeBytes > syncTextLimit) return { kind: 'unsupported' }
    if (!('objects' in file)) return decodeSyncPreview(await this.checkedLocalFile(s, file))
    const chunks: Buffer[] = []
    for await (const chunk of this.versionFile(s, file as Manifest['entries'][number], signal)) chunks.push(chunk)
    return decodeSyncPreview(Buffer.concat(chunks))
  }
  async syncFile(root: string, input: Input): Promise<SyncFilePreview> {
    const s = await this.session(root), plan = this.requireSyncPlan(s, input.reviewId), p = await this.project(s)
    if (p.currentVersionId !== plan.versionId) throw new LinkError('SYNC_REVIEW_STALE', '正式版本已更新，请重新审查')
    const row = plan.rows.find(item => item.path === input.path)
    if (!row) throw new LinkError('INVALID_INPUT', '文件不在本次审查中')
    const signal = AbortSignal.timeout(120000)
    const base = plan.base && ('entries' in plan.base ? plan.base as Manifest : undefined)
    const [local, cloud, original] = await Promise.all([
      this.previewFile(s, plan.local.files.find(file => file.path === row.path), signal),
      this.previewFile(s, plan.cloud.entries.find(file => file.path === row.path), signal),
      base ? this.previewFile(s, base.entries.find(file => file.path === row.path), signal) : undefined
    ])
    s.assert()
    this.requireSyncPlan(s, input.reviewId)
    return syncFilePreview(row.path, original ?? (plan.base ? local : undefined), local, cloud)
  }
  private async applySyncReview(s: Session, p: Project, input: Input, signal: AbortSignal) {
    const plan = this.requireSyncPlan(s, input.reviewId)
    this.assertMutable(s.root)
    if (p.currentVersionId !== plan.versionId || (await projectVersion(s.root, signal)).revision !== plan.local.revision) throw new LinkError('SYNC_REVIEW_STALE', '本机或云端版本已修改，请重新审查')
    const choices = syncSelections(plan.rows, input.choices, input.conflictFallback)
    const result = new Map<string, { file: LinkFile; source: 'local' | 'cloud' | 'text'; text?: string }>(plan.local.files.map(file => [file.path, { file, source: 'local' }]))
    const local = new Map(plan.local.files.map(file => [file.path, file]))
    const remote = new Map(plan.cloud.entries.map(file => [file.path, file]))
    for (const row of plan.rows) {
      const choice = choices.get(row.path)
      const source = choice?.source ?? (row.kind === 'cloud' ? 'cloud' : 'local')
      if (source === 'cloud') {
        const file = remote.get(row.path)
        if (file) result.set(row.path, { file, source })
        else result.delete(row.path)
      } else if (choice?.source === 'text') {
        const variants = await Promise.all([this.previewFile(s, local.get(row.path), signal), this.previewFile(s, remote.get(row.path), signal)])
        if (variants.some(file => file.kind === 'unsupported')) throw new LinkError('INVALID_INPUT', '请选择本机或云端文件：' + row.path)
        result.set(row.path, { file: mergedFile(row.path, choice.text), source, text: choice.text })
      }
    }
    if (!result.has(PROJECT_MANIFEST)) throw new LinkError('INVALID_INPUT', '请保留项目清单')
    const names = new Set<string>()
    for (const name of result.keys()) {
      const key = name.normalize('NFC').toLowerCase()
      if (names.has(key)) throw new LinkError('SYNC_PATH_CONFLICT', '审查结果含有重名文件：' + name)
      names.add(key)
    }
    for (const name of names) if (name.split('/').some((_part, index, parts) => index > 0 && names.has(parts.slice(0, index).join('/')))) throw new LinkError('SYNC_PATH_CONFLICT', '同一路径同时有文件和文件夹，请调整审查选择：' + name)
    const changed = result.size !== plan.local.files.length || plan.local.files.some(file => {
      const next = result.get(file.path)?.file
      return next?.sha256 !== file.sha256 || next.sizeBytes !== file.sizeBytes
    })
    const stage = changed ? await fs.mkdtemp(path.join(this.directory, 'sync-review-')) : undefined
    try {
      let revision = plan.local.revision, recovery = s.state.recovery
      if (stage) {
        const bytes = [...result.values()].reduce((total, item) => total + item.file.sizeBytes, 0)
        if (result.size > 20_000 || bytes > 2 * 1024 ** 3) throw new LinkError('PROJECT_TOO_LARGE', '审查结果超出项目同步限制，请调整文件选择')
        const space = await fs.statfs(stage)
        if (space.bavail * space.bsize < bytes + 16 * 1024 ** 2) throw new LinkError('DISK_FULL', '电脑没有足够空间准备审查结果')
        let done = 0
        for (const item of result.values()) {
          signal.throwIfAborted(); this.progress('准备审查后的项目文件', done++, result.size)
          const target = path.join(stage, item.file.path)
          await fs.mkdir(path.dirname(target), { recursive: true })
          if (item.source === 'cloud') await pipeline(this.versionFile(s, remote.get(item.file.path)!, signal), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
          else if (item.source === 'text') await fs.writeFile(target, item.text!, { flag: 'wx', mode: 0o600 })
          else await this.copyReviewFile(s, item.file, target)
        }
        const version = await projectVersion(stage, signal, true)
        if (version.files.length !== result.size || version.files.some(file => file.sha256 !== result.get(file.path)?.file.sha256)) throw new LinkError('SYNC_REVIEW_STALE', '审查暂存的文件已变化，请重新比较')
        const manifestBytes = await readLinkProjectFile(stage, PROJECT_MANIFEST)
        if (sha256(manifestBytes) !== result.get(PROJECT_MANIFEST)!.file.sha256) throw new LinkError('INVALID_PROJECT', '审查结果的项目清单无效')
        const manifest = JSON.parse(manifestBytes.toString('utf8')) as Input
        const bundle = checkBundle({ ...version, format: PROJECT_LINK_FORMAT, projectId: String(manifest.projectId), baseRevision: plan.local.revision, conversations: [] })
        await this.checkSyncTarget(s, plan, signal)
        this.progress('应用审查结果并保留恢复点')
        recovery = await applyLinkBundle(s.root, stage, bundle, signal)
        revision = version.revision
      } else await this.checkSyncTarget(s, plan, signal)
      s.state.baseRevision = plan.cloud.revision; s.state.baseVersionId = plan.versionId; s.state.recovery = recovery; await s.save()
      this.syncPlans.delete(s)
      let project: unknown, warning: string | undefined
      if (changed && this.applied) {
        try { project = await this.applied(s.root) }
        catch { warning = '审查结果已写入，项目界面刷新失败。重新打开项目可读取最新文件。' }
      }
      return { recovery, revision, versionId: plan.versionId, projectChanged: changed, localChanges: revision !== plan.cloud.revision, project, warning }
    } finally { if (stage) await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined) }
  }
  private async checkSyncTarget(s: Session, plan: SyncPlan, signal: AbortSignal) {
    const latest = await this.project(s)
    if (latest.currentVersionId !== plan.versionId || (await projectVersion(s.root, signal)).revision !== plan.local.revision) throw new LinkError('SYNC_REVIEW_STALE', '本机或云端版本已修改，请重新审查')
    s.assert(); this.assertMutable(s.root); signal.throwIfAborted()
  }
  async draft(root: string, surface: 'inspiration' | 'workbench') {
    const s = await this.session(root)
    await this.project(s)
    return s.state.drafts?.[surface] ?? null
  }
  async submissionEntry(root: string): Promise<boolean> {
    try { return Boolean((await this.session(root)).state.projectId) }
    catch (error) { if (isLinkError(error) && error.code === 'NOT_ENROLLED') return false; throw error }
  }

  async submit(root: string, input: Input, source: { surface?: 'inspiration' | 'workbench'; authorization?: { id: string; accountId: string } } = {}) {
    if (source.surface && input.mode !== 'draft' && !source.authorization) throw new LinkError('PROJECT_PERMISSION_DENIED', '本轮尚未获得协作提交授权')
    return this.command(root, { ...input, operation: input.mode === 'draft' ? 'saveSubmissionDraft' : input.kind === 'files' ? 'submit' : 'submitProposal',
      surface: source.surface, authorization: source.authorization })
  }

  private requireSubmitPermission(p: Project) {
    if (p.role === 'reader' || p.permissions?.submit === false) throw new LinkError('PROJECT_PERMISSION_DENIED', '需要协作成员的提交权限')
  }

  private async assignedTask(s: Session, id: string): Promise<RecordItem> {
    const item = await this.readRecord(s, id)
    if (item.contentType !== type('task') || item.state.status === 'done' || await this.taskAssignment(s, item) !== s.accountId) throw new LinkError('PROJECT_PERMISSION_DENIED', '请选择由你负责且尚未完成的任务')
    return item
  }

  private async claimTask(s: Session, p: Project, input: Input, signal: AbortSignal) {
    this.requireSubmitPermission(p)
    const id = recordId(input.id), task = await this.readRecord(s, id)
    if (task.version !== input.expectedVersion) throw new LinkError('VERSION_CONFLICT', '任务已更新，请刷新后重新认领')
    if (task.contentType !== type('task') || task.state.status !== 'todo') throw new LinkError('INVALID_INPUT', '只有待处理的任务可以认领')
    if (task.state.planDecisionId && (await this.readRecord(s, recordId(task.state.planDecisionId))).state.decision !== 'accept') {
      throw new LinkError('INVALID_INPUT', '计划进入团队任务后才可以认领')
    }
    const alreadyAssigned = await this.taskAssignment(s, task)
    if (alreadyAssigned === s.accountId) return { taskId: id, assigneeId: alreadyAssigned }
    if (alreadyAssigned) throw new LinkError('TASK_ALREADY_ASSIGNED', '任务已有负责人，请刷新查看')
    try {
      await this.putRecord(s, taskClaimId(id, task.version), 'submission', type('task-claim'), { taskId: id, taskVersion: task.version }, undefined, 0, signal)
    } catch (error) {
      if (!isLinkError(error) || error.code !== 'VERSION_CONFLICT') throw error
    }
    const latest = await this.readRecord(s, id)
    if (latest.version !== task.version) throw new LinkError('VERSION_CONFLICT', '任务已更新，请刷新后重新认领')
    const assigneeId = await this.taskAssignment(s, latest)
    if (assigneeId !== s.accountId) throw new LinkError('TASK_ALREADY_ASSIGNED', '任务已有负责人，请刷新查看')
    return { taskId: id, assigneeId }
  }

  private async submissionDraft(s: Session, p: Project, input: Input): Promise<CollaborationSubmissionDraft> {
    const title = text(input.title, 160), body = text(input.body), verification = text(input.verification)
    if (!title) throw new LinkError('INVALID_INPUT', '请填写提交标题')
    switch (input.kind) {
      case 'plan': {
        const tasks = planTasks(input.tasks)
        const members = await this.list<CollaborationMember>(s, prefix + p.projectId + '/members')
        if (tasks.some(task => task.assigneeId && !members.some(m => m.accountId === task.assigneeId && m.role !== 'reader'))) throw new LinkError('INVALID_INPUT', '请为任务选择可以提交的项目成员')
        return { kind: 'plan', title, tasks }
      }
      case 'knowledge': {
        if (!body) throw new LinkError('INVALID_INPUT', '请填写知识内容')
        if (!input.knowledgeId) return { kind: 'knowledge', title, body }
        const note = await this.readRecord(s, recordId(input.knowledgeId)).catch(error => {
          if (isLinkError(error) && error.code === 'RECORD_NOT_FOUND') return undefined
          throw error
        })
        if (note?.contentType !== type('knowledge') || note.version !== input.knowledgeVersion) throw new LinkError('VERSION_CONFLICT', '团队知识已更新或删除，请刷新后再提交')
        return { kind: 'knowledge', title, body, knowledgeId: note.recordId, knowledgeVersion: note.version }
      }
      case 'result': {
        if (!body) throw new LinkError('INVALID_INPUT', '请填写任务完成说明')
        const task = await this.assignedTask(s, recordId(input.taskId))
        return { kind: 'result', title, body, verification, taskId: task.recordId }
      }
      case 'files':
        return { kind: 'files', title, body, verification, taskId: text(input.taskId, 128) }
      default:
        throw new LinkError('INVALID_INPUT', '请选择提交类型')
    }
  }

  private submissionIdentity(s: Session, kind: string, input: Input) {
    const authorization = input.authorization as { id: string; accountId: string } | undefined
    if (authorization && authorization.accountId !== s.accountId) throw new LinkError('DEVICE_CHANGED', '协作账号已切换，请重新授权')
    const requestId = input.requestId ? recordId(input.requestId) : linkKey()
    const state: RecordItem['state'] = authorization ? { submittedByAi: true, authorizedById: s.accountId, sourceSurface: String(input.surface) } : {}
    const contentHash = sha256(JSON.stringify([kind, input.title, input.tasks, input.body, input.verification, input.taskId, input.knowledgeId, input.knowledgeVersion]))
    return { id: kind + '-' + sha256(authorization?.id ?? requestId).slice(0, 32), state: { ...state, contentHash } }
  }

  private async priorSubmission(s: Session, id: string, contentHash: RecordItem['state'][string]) {
    try {
      const item = await this.readRecord(s, id, 'submission', s.accountId)
      if (item.state.contentHash !== contentHash) throw new LinkError('VERSION_CONFLICT', '本次提交已保存，修改后请新建一份提交')
      return item
    } catch (error) {
      if (isLinkError(error) && ['RECORD_NOT_FOUND', 'HTTP_404'].includes(error.code)) return undefined
      throw error
    }
  }

  private async clearDraft(s: Session, requestId: unknown) {
    for (const surface of ['inspiration', 'workbench'] as const) {
      if (s.state.drafts?.[surface]?.requestId !== requestId || !requestId) continue
      delete s.state.drafts![surface]
      await s.save().catch(() => undefined)
    }
  }

  private async acceptProposal(s: Session, item: RecordItem, input: Input, signal: AbortSignal) {
    const previous = (await this.records(s, 'shared')).find(r => r.recordId === this.decisionId(item))
    if (previous?.state.decision === 'accept') return { alreadyCompleted: true }
    const entry = await this.hydrate(s, item, signal)
    if (!entry.content) throw new LinkError('INVALID_OBJECT', '这份提交的内容读不到，请稍后重试')
    const key = (value: string) => submissionSource(item.ownerId, item.recordId, item.version, value)
    const writes: Array<() => Promise<unknown>> = []
    if (item.contentType === type('task-plan')) {
      const tasks = planTasks(entry.content.tasks)
      const shared = await this.records(s, 'shared')
      const members = await this.list<CollaborationMember>(s, prefix + s.state.projectId + '/members')
      tasks.forEach(({ title, assigneeId, ...content }, index) => {
        const id = 'task-' + key(String(index))
        if (shared.some(r => r.recordId === id && r.state.planDecisionId === this.decisionId(item))) return
        const assignee = assigneeId && members.some(m => m.accountId === assigneeId && m.role !== 'reader') ? assigneeId : ''
        writes.push(() => this.putRecord(s, id, 'shared', type('task'), { title, assigneeId: assignee, status: 'todo', planDecisionId: this.decisionId(item), authorId: item.ownerId }, content, 0, signal))
      })
    } else if (item.contentType === type('task-result')) {
      const task = await this.readRecord(s, recordId(item.state.taskId))
      if (task.state.resultSource !== key('result')) {
        if (task.contentType !== type('task') || task.version !== item.state.taskVersion || task.state.status === 'done' || await this.taskAssignment(s, task) !== item.ownerId) throw new LinkError('VERSION_CONFLICT', '任务已变更，请退回并请负责人重新提交')
        const detail = await this.hydrate(s, task, signal)
        writes.push(() => this.putRecord(s, task.recordId, 'shared', type('task'), { ...task.state, assigneeId: item.ownerId, status: 'done', resultSource: key('result'), authorId: item.ownerId }, detail.content, task.version, signal))
      }
    } else {
      const targetId = item.state.knowledgeId ? recordId(item.state.knowledgeId) : 'knowledge-' + sha256(item.ownerId + item.recordId).slice(0, 32)
      const note = (await this.records(s, 'shared')).find(r => r.recordId === targetId)
      if (note?.state.submissionSource !== key('knowledge') && (item.state.knowledgeId || note?.state.sourceVersion !== item.version)) {
        if (item.state.knowledgeId && (note?.contentType !== type('knowledge') || note.version !== item.state.knowledgeVersion)) throw new LinkError('VERSION_CONFLICT', '团队知识已更新，请退回并请作者重新提交')
        writes.push(() => this.putRecord(s, targetId, 'shared', type('knowledge'), { title: item.state.title, sourceVersion: item.version, submissionSource: key('knowledge'), authorId: item.ownerId }, entry.content, note?.version ?? 0, signal))
      }
    }
    const claim = await this.claim(s, item, signal)
    if (claim.state.decision === 'accept') return { alreadyCompleted: true }
    for (const write of writes) await write()
    return this.putRecord(s, this.decisionId(item), 'shared', type('decision'), { ...this.target(item), decision: 'accept' }, { comment: text(input.comment) }, claim.version, signal)
  }
  async command(root: string, input: Input): Promise<unknown> {
    if (input.operation === 'cancel') { const current = await this.status(root); if (!current || current.status !== 'running') throw new LinkError('NO_RUNNING_TASK', '当前项目没有正在进行的协作操作'); this.controller?.abort(); return current }
    if (this.writing) throw new LinkError('BUSY', '当前协作操作正在进行，请稍候')
    const long = ['submit', 'publishInitial', 'accept', 'pull', 'applySyncReview'].includes(String(input.operation))
    this.writing = true
    if (long) {
      let s: Session
      try { s = await this.session(root) } catch (error) { this.writing = false; throw error }
      this.transferOwner = JSON.stringify([s.accountId, s.root])
      this.controller = new AbortController()
      this.transfer = { id: linkKey(), operation: String(input.operation), status: 'running', phase: '准备中', done: 0, total: 0 }
      const transfer = this.transfer
      void this.execute(root, input, this.controller.signal).then(result => { transfer.status = 'succeeded'; transfer.result = result as Input; transfer.phase = '已完成' }, error => { transfer.status = this.controller?.signal.aborted ? 'cancelled' : 'failed'; transfer.error = (error as Error).message; transfer.errorCode = (error as LinkError).code; transfer.phase = transfer.status === 'cancelled' ? '已取消' : '操作失败' }).finally(() => { this.writing = false; this.changed(); void s.objects.prune().catch(() => undefined) })
      return transfer
    }
    try { return await this.execute(root, input, AbortSignal.timeout(120000)) } finally { this.writing = false; this.changed() }
  }
  private async execute(root: string, input: Input, signal: AbortSignal): Promise<unknown> {
    const s = await this.session(root), operation = String(input.operation)
    if (operation === 'create') {
      if (!text(input.name, 100)) throw new LinkError('INVALID_INPUT', '请填写项目名称')
      let p: Project
      if (s.state.projectId) {
        if (!s.state.initializing) throw new LinkError('ALREADY_LINKED', '本机工程已连接协作项目')
        p = await this.project(s, true)
      } else {
        const spaceId = String(input.spaceId); if (!linkId(spaceId)) throw new LinkError('INVALID_INPUT', '请选择私人云空间')
        p = unwrap<Project>(await s.request('/collaboration/projects', { spaceId, name: text(input.name, 100), formatVersion: 1 }, 'POST', signal), 'project')
        if (!/^[a-f0-9]{32}$/.test(p.projectId)) throw new LinkError('INVALID_RESPONSE', '协作项目标识无效')
        s.state.projectId = p.projectId; s.state.epoch = linkKey(); s.state.keys[s.state.epoch] = randomBytes(32).toString('base64url'); s.state.initializing = true; s.state.overview = undefined; await s.save()
      }
      try { await this.initializeProject(s, p, signal) }
      catch (error) {
        s.assert()
        if (isLinkError(error) && authErrors.has(error.code)) throw error
        return { projectId: p.projectId, initializing: true, warning: '项目已创建，初始化尚未完成：' + (error as Error).message }
      }
      return { projectId: p.projectId, initializing: false }
    }
    if (operation === 'import') {
      const bundle = readAccessBundle(input.bundle, this.api.origin)
      if (s.state.projectId && s.state.projectId !== bundle.projectId) throw new LinkError('ALREADY_LINKED', '本机工程已经连接另一个协作项目')
      const p = await this.acceptAccess(s, bundle, signal)
      s.state.projectId = p.projectId; s.state.keys = { ...s.state.keys, ...bundle.keys }; s.state.epoch = bundle.epoch; await s.save(); await this.syncJoinedPhoto(s, p); return { projectId: p.projectId }
    }
    const p = await this.project(s, ['invite', 'invitations', 'keyBundle', 'task', 'knowledge', 'deleteKnowledge', 'decision', 'accept', 'publishInitial', 'member', 'removeMember', 'revokeInvitation', 'collect'].includes(operation))
    if (operation === 'saveSubmissionDraft' || operation === 'submitProposal') {
      this.requireSubmitPermission(p)
      if (operation === 'saveSubmissionDraft') {
        const surface = input.surface === 'inspiration' ? 'inspiration' : 'workbench'
        const draft = { ...await this.submissionDraft(s, p, input), requestId: linkKey() }
        s.state.drafts = { ...s.state.drafts, [surface]: draft }
        await s.save()
        return { status: 'draft', ...draft }
      }
      const name = input.kind === 'plan' ? 'task-plan' : input.kind === 'result' ? 'task-result' : 'knowledge-proposal'
      const { id, state } = this.submissionIdentity(s, name, input)
      const existing = await this.priorSubmission(s, id, state.contentHash)
      if (existing) { await this.clearDraft(s, input.requestId); return existing }
      const { kind, title, taskId, knowledgeId, knowledgeVersion, ...content } = await this.submissionDraft(s, p, input)
      if (kind === 'files') throw new LinkError('INVALID_INPUT', '请选择提议类型')
      if (taskId) Object.assign(state, { taskId, taskVersion: (await this.assignedTask(s, taskId)).version })
      if (knowledgeId) Object.assign(state, { knowledgeId, knowledgeVersion })
      const submitted = await this.putRecord(s, id, 'submission', type(name), { ...state, title }, content, 0, signal)
      await this.clearDraft(s, input.requestId)
      return submitted
    }
    if (operation === 'initialize') {
      await this.initializeProject(s, p, signal); return { initialized: true }
    }
    if (operation === 'invite' || operation === 'keyBundle') {
      await this.policy(s)
      let invitation: Input | undefined
      if (operation === 'invite') {
        if (!['reader', 'contributor', 'manager'].includes(String(input.role))) throw new LinkError('INVALID_INPUT', '请选择有效成员角色')
        if (input.capacity !== undefined) {
          if (text(input.recipientUserId) || input.role === 'manager') throw new LinkError('INVALID_INPUT', '群邀请仅支持只读或协作成员')
          const group = await makeGroup(s.request, prefix + p.projectId, String(input.role), Number(input.capacity), signal)
          const payload = { site: this.api.origin, projectId: p.projectId, keys: s.state.keys, epoch: s.state.epoch, tokens: group.tokens }
          return { bundle: groupLinkPrefix + Buffer.from(JSON.stringify(payload)).toString('base64url'), invitationId: group.id, expiresAt: group.expiresAt }
        }
        invitation = unwrap<Input>(await s.request(prefix + p.projectId + '/invitations', { role: input.role, ...(text(input.recipientUserId) ? { recipientUserId: text(input.recipientUserId, 128) } : {}), expiresIn: 86400 }, 'POST', signal), 'invitation')
      }
      const bundle = 'modmind-collab:v1:' + Buffer.from(JSON.stringify({ site: this.api.origin, projectId: p.projectId, keys: s.state.keys, epoch: s.state.epoch, ...(invitation ? { token: invitation.token } : {}) })).toString('base64url')
      return { bundle, invitationId: invitation?.invitationId, expiresAt: invitation?.expiresAt }
    }
    if (operation === 'invitations') return groupedInvitations(await this.list(s, prefix + p.projectId + '/invitations'), await this.records(s, 'shared'))
    if (operation === 'revokeInvitation' && String(input.id).startsWith('invite-group-')) return revokeGroup(s.request, prefix + p.projectId, await this.readRecord(s, recordId(input.id)), await this.list(s, prefix + p.projectId + '/invitations'), signal)
    if (operation === 'revokeInvitation') return s.request(prefix + p.projectId + '/invitations/' + recordId(input.id) + '/revoke', {}, 'POST', signal)
    if (operation === 'member' || operation === 'removeMember') {
      const members = await this.list<CollaborationMember>(s, prefix + p.projectId + '/members'), member = members.find(m => m.memberId === input.id)
      if (!member || member.accountId === p.ownerId) throw new LinkError('OWNER_IMMUTABLE', '发起者保留项目管理权限')
      if (operation === 'member') {
        if (!['reader', 'contributor', 'manager'].includes(String(input.role))) throw new LinkError('INVALID_INPUT', '请选择有效成员角色')
        return s.request(prefix + p.projectId + '/members/' + member.memberId, { role: input.role }, 'PATCH', signal)
      }
      // Rotate before removing access: a failed rotation leaves membership unchanged.
      const base = prefix + p.projectId
      const groups = (await this.records(s, 'shared')).filter(r => r.contentType === type('invite-group') && Date.parse(String(r.state.expiresAt)) > Date.now())
      if (groups.length) {
        const invitations = await this.list<ProjectInvitation>(s, base + '/invitations')
        for (const group of groups) await revokeGroup(s.request, base, group, invitations, signal)
      }
      const policy = await this.readRecord(s, 'key-policy'), epoch = linkKey()
      s.state.keys[epoch] = randomBytes(32).toString('base64url'); await s.save()
      await s.request(prefix + p.projectId + '/records/key-policy', { scope: 'shared', expectedVersion: policy.version, contentType: type('key-policy'), state: { epoch }, objectIds: [] }, 'PUT', signal)
      s.state.epoch = epoch; await s.save()
      await s.request(prefix + p.projectId + '/members/' + member.memberId, {}, 'DELETE', signal)
      return { rotated: true, message: '成员已移除。请将访问密钥更新包发送给其余成员。' }
    }
    if (operation === 'claimTask') return this.claimTask(s, p, input, signal)
    if (operation === 'deleteKnowledge') {
      if (input.expectedScope !== p.projectId) throw new LinkError('PROJECT_CHANGED', '协作项目已变更，请重新打开知识条目')
      const id = recordId(input.id), item = await this.readRecord(s, id)
      if (item.contentType !== type('knowledge')) throw new LinkError('INVALID_INPUT', '请选择团队知识条目')
      if (item.version !== input.expectedVersion) throw new LinkError('VERSION_CONFLICT', '团队知识已更新，请刷新后重新确认删除')
      await s.request(prefix + p.projectId + '/records/' + id, { scope: 'shared', expectedVersion: item.version }, 'DELETE', signal)
      delete s.state.hydrated['shared:' + item.ownerId + ':' + id]
      s.state.knowledge = s.state.knowledge?.filter(note => note.id !== 'team-' + id)
      if (s.state.overview) s.state.overview.knowledge = s.state.overview.knowledge.filter(note => note.recordId !== id)
      this.dirtyKnowledge.set(s, Symbol('shared knowledge deleted'))
      await s.save()
      return { deleted: true, id }
    }
    if (operation === 'task' || operation === 'knowledge' || operation === 'proposeKnowledge') {
      if (input.expectedScope && p.projectId !== input.expectedScope) throw new LinkError('PROJECT_CHANGED', '协作项目已变更，请重新打开项目知识')
      const title = text(input.title, 160); if (!title) throw new LinkError('INVALID_INPUT', '请填写标题')
      const scope = operation === 'proposeKnowledge' ? 'submission' : 'shared', name = operation === 'task' ? 'task' : operation === 'knowledge' ? 'knowledge' : 'knowledge-proposal'
      if (p.role === 'reader') throw new LinkError('PROJECT_PERMISSION_DENIED', '只读成员可以查看项目内容')
      const id = input.id ? recordId(input.id) : name + '-' + linkKey(), expectedVersion = Number(input.expectedVersion ?? 0)
      const state: RecordItem['state'] = { title }
      const content: Input = operation === 'task' ? { goal: text(input.goal), acceptance: text(input.acceptance), knowledgeIds: Array.isArray(input.knowledgeIds) ? input.knowledgeIds.slice(0, 32).map(recordId) : [] } : { body: text(input.body) }
      if (operation === 'task' ? !content.goal || !content.acceptance : !content.body) throw new LinkError('INVALID_INPUT', operation === 'task' ? '请填写目标和验收条件' : '请填写知识内容')
      if (operation === 'task') {
        const members = await this.list<CollaborationMember>(s, prefix + p.projectId + '/members'), assigneeId = text(input.assigneeId, 128)
        if (assigneeId && !members.some(m => m.accountId === assigneeId && m.role !== 'reader')) throw new LinkError('INVALID_INPUT', '请选择可以提交的项目成员')
        const current = input.id ? await this.readRecord(s, id) : undefined
        if (current?.state.planDecisionId) state.planDecisionId = current.state.planDecisionId
        Object.assign(state, { assigneeId, status: input.status === 'done' ? 'done' : 'todo' })
      }
      return this.putRecord(s, id, scope, type(name), state, content, expectedVersion, signal)
    }
    if (operation === 'progress') {
      this.requireSubmitPermission(p)
      const task = await this.assignedTask(s, recordId(input.id))
      if (!['todo', 'doing', 'review'].includes(String(input.status))) throw new LinkError('INVALID_INPUT', '请选择有效的执行状态')
      const existing = (await this.records(s, 'submission')).find(r => r.recordId === 'progress-' + task.recordId && r.ownerId === s.accountId)
      return this.putRecord(s, 'progress-' + task.recordId, 'submission', type('progress'), { taskId: task.recordId, taskVersion: task.version, status: String(input.status) }, undefined, existing?.version ?? 0, signal)
    }
    if (operation === 'decision') {
      const item = await this.readRecord(s, recordId(input.id), 'submission', text(input.ownerId))
      if (item.version !== input.expectedVersion) throw new LinkError('VERSION_CONFLICT', '你审查期间这份提交又有新版本，请重新打开后再审查')
      const decision = String(input.decision)
      if (!submittedTypes.includes(item.contentType) || !['accept', 'reject'].includes(decision) || (decision === 'accept' && item.contentType === type('code'))) throw new LinkError('INVALID_INPUT', '请选择有效审查操作')
      if (decision === 'accept') return this.acceptProposal(s, item, input, signal)
      if ((await this.records(s, 'shared')).some(r => r.recordId === this.decisionId(item))) throw new LinkError('ALREADY_REVIEWED', '这份提交已被处理，重新打开列表即可看到最新结果')
      return this.putRecord(s, this.decisionId(item), 'shared', type('decision'), { ...this.target(item), decision }, { comment: text(input.comment) }, 0, signal)
    }
    if (operation === 'submit' || operation === 'publishInitial') {
      this.requireSubmitPermission(p)
      const identity = operation === 'submit' ? this.submissionIdentity(s, 'code', input) : undefined
      if (identity) {
        const existing = await this.priorSubmission(s, identity.id, identity.state.contentHash)
        if (existing) { await this.clearDraft(s, input.requestId); return existing }
      }
      if (operation === 'submit' && p.currentVersionId !== (s.state.baseVersionId ?? null)) throw new LinkError('SYNC_REVIEW_REQUIRED', '正式版本已更新，请先审查本机和云端改动')
      if (s.state.baseRevision && !s.state.baseVersionId) throw new LinkError('NO_BASE_VERSION', '请先同步发起者发布的初始版本')
      if (operation === 'publishInitial' && p.currentVersionId) throw new LinkError('VERSION_CONFLICT', '项目已有正式版本，请提交审查')
      const taskId = text(input.taskId, 128), task = taskId && identity ? await this.assignedTask(s, recordId(taskId)) : undefined
      const { manifest, ref } = await this.snapshot(s, p, signal)
      if (operation === 'publishInitial') { const result = await this.publish(s, p, manifest, ref, '初始版本', signal); s.state.baseVersionId = String(result.versionId); s.state.baseRevision = manifest.revision; await s.save(); return result }
      if ((await this.project(s)).currentVersionId !== p.currentVersionId) throw new LinkError('SYNC_REVIEW_REQUIRED', '正式版本已更新，请先审查本机和云端改动')
      const body = text(input.body), verification = text(input.verification)
      const submitted = await this.putRecord(s, identity!.id, 'submission', type('code'), { ...identity!.state, title: text(input.title, 160) || '项目修改', baseVersionId: p.currentVersionId, revision: manifest.revision, taskId, taskVersion: task?.version ?? null }, body || verification ? { body, verification } : undefined, 0, signal, [ref.objectId])
      if (task) { try { const progress = (await this.records(s, 'submission')).find(r => r.recordId === 'progress-' + taskId && r.ownerId === s.accountId); await this.putRecord(s, 'progress-' + taskId, 'submission', type('progress'), { taskId, taskVersion: task.version, status: 'review' }, undefined, progress?.version ?? 0, signal) } catch { /* The submission is durable; a progress update can be retried independently. */ } }
      await this.clearDraft(s, input.requestId)
      return submitted
    }
    if (operation === 'accept') {
      const item = await this.readRecord(s, recordId(input.id), 'submission', text(input.ownerId))
      if (item.version !== input.expectedVersion || item.contentType !== type('code')) throw new LinkError('VERSION_CONFLICT', '提交已更新，请重新审查')
      const manifest = await this.manifest(s, item.objectIds[0], signal)
      if (manifest.baseVersionId !== p.currentVersionId) {
        const formal = (await this.list<Input>(s, prefix + p.projectId + '/versions')).find(v => v.versionId === p.currentVersionId)
        if (formal?.revision !== manifest.revision) throw new LinkError('VERSION_CONFLICT', '正式版本已经更新，请先同步后重新提交')
      }
      const claim = await this.claim(s, item, signal)
      if (claim.state.decision === 'accept') return { alreadyCompleted: true, versionId: claim.state.versionId }
      for (const [index, file] of manifest.entries.entries()) {
        this.progress('校验提交文件', index, manifest.entries.length)
        const hash = createHash('sha256'); let length = 0
        for (const object of file.objects) { const bytes = await s.objects.get(p.projectId, object, s.state.keys, signal); length += bytes.length; if (length > file.sizeBytes) throw new LinkError('INVALID_OBJECT', '提交文件大小超出声明'); hash.update(bytes) }
        if (length !== file.sizeBytes || hash.digest('hex') !== file.sha256) throw new LinkError('INVALID_OBJECT', '提交文件完整性校验失败：' + file.path)
      }
      const epoch = await this.policy(s), ref = await this.manifestRef(s, manifest, epoch, signal)
      this.progress('接收正式版本')
      const result = await this.publish(s, p, manifest, ref, text(item.state.title, 160), signal)
      await this.putRecord(s, this.decisionId(item), 'shared', type('decision'), { ...this.target(item), decision: 'accept', versionId: String(result.versionId) }, { comment: text(input.comment) }, claim.version, signal)
      if (item.state.taskId) {
        try {
          const task = await this.readRecord(s, String(item.state.taskId))
          if (task.version === item.state.taskVersion && await this.taskAssignment(s, task) === item.ownerId) {
            const detail = await this.hydrate(s, task, signal)
            await this.putRecord(s, task.recordId, 'shared', type('task'), { ...task.state, assigneeId: item.ownerId, status: 'done', authorId: item.ownerId }, detail.content, task.version, signal)
          }
        } catch { return { ...result, warning: '正式版本已接收，关联任务状态需要手动确认' } }
      }
      return result
    }
    if (operation === 'applySyncReview') return this.applySyncReview(s, p, input, signal)
    if (operation === 'pull') {
      this.assertMutable(s.root)
      const before = await projectVersion(s.root, signal)
      const manifest = await this.currentManifest(s, p, signal)
      if (!manifest) throw new LinkError('NO_VERSION', '项目尚未发布正式版本')
      if (before.revision === manifest.revision) { s.state.baseRevision = manifest.revision; s.state.baseVersionId = p.currentVersionId; await s.save(); return { revision: manifest.revision, versionId: p.currentVersionId } }
      if (s.state.baseRevision && before.revision !== s.state.baseRevision) throw new LinkError('LOCAL_CHANGES', '本机有未提交修改，请先提交或保存到独立副本后再同步')
      if (!s.state.baseRevision && input.confirmReplace !== true) throw new LinkError('CONFIRM_REQUIRED', '首次同步会替换受版本管理的本机文件，请确认')
      const temporary = await fs.mkdtemp(path.join(this.directory, 'receive-')), archive = path.join(temporary, 'project.zip'), stage = path.join(temporary, 'stage')
      try {
        const zip = new ZipFile(), complete = pipeline(zip.outputStream, createWriteStream(archive, { flags: 'wx', mode: 0o600 }), { signal })
        zip.on('error', error => (zip.outputStream as Readable).destroy(error)); complete.catch(() => undefined)
        zip.addBuffer(Buffer.from(JSON.stringify({ ...manifest, baseRevision: before.revision })), 'handoff.json')
        try {
          let total = 0
          for (const [index, file] of manifest.entries.entries()) {
            if (file.sizeBytes < 0 || file.sizeBytes > COLLABORATION_BLOCK_BYTES * 64 || (total += file.sizeBytes) > 2 * 1024 ** 3) throw new LinkError('INVALID_OBJECT', '项目文件大小超出限制')
            if (!file.path || file.path.startsWith('/') || file.path.includes('\\') || file.path.split('/').some(part => !part || part === '.' || part === '..')) throw new LinkError('INVALID_OBJECT', '项目文件路径无效')
            this.progress('下载并校验项目文件', index, manifest.entries.length)
          const downloaded = path.join(temporary, 'file-' + index)
          await pipeline(this.versionFile(s, file, signal), createWriteStream(downloaded, { flags: 'wx', mode: 0o600 }), { signal })
            zip.addFile(downloaded, 'project/' + file.path)
          }
          zip.end(); await complete
        } catch (error) { (zip.outputStream as Readable).destroy(error as Error); await complete.catch(() => undefined); throw error }
        await fs.mkdir(stage)
        const bundle = await receiveProjectBundle(archive, stage, signal)
        s.assert(); this.assertMutable(s.root)
        const latest = await this.project(s)
        if (latest.currentVersionId !== p.currentVersionId) throw new LinkError('VERSION_CONFLICT', '下载期间正式版本已更新，请重新同步')
        this.progress('应用文件并保留恢复点')
        const recovery = await applyLinkBundle(s.root, stage, bundle, signal)
        s.state.baseRevision = manifest.revision; s.state.baseVersionId = p.currentVersionId; s.state.recovery = recovery; await s.save()
        return { recovery, revision: manifest.revision, versionId: p.currentVersionId, projectChanged: true, project: await this.applied?.(s.root) }
      } finally { await fs.rm(temporary, { recursive: true, force: true }); await s.objects.prune() }
    }
    if (operation === 'collect') return s.request(prefix + p.projectId + '/objects/collect', { limit: 16 }, 'POST', signal)
    throw new LinkError('INVALID_INPUT', '不支持的协作操作')
  }
  async status(root: string) { const s = await this.session(root); return this.transferOwner === JSON.stringify([s.accountId, s.root]) ? this.transfer : undefined }
  async recovery(root: string) {
    const s = await this.session(root), directory = s.state.recovery
    if (!directory || path.dirname(directory) !== path.dirname(s.root) || !path.basename(directory).startsWith('.modmind-link-recovery-')) throw new LinkError('NO_RECOVERY', '当前项目暂无同步恢复点')
    const stat = await fs.lstat(directory)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new LinkError('NO_RECOVERY', '同步恢复点已移动或删除')
    return directory
  }
  isBusy() { return this.writing }
  dispose() { this.disposed = true; this.controller?.abort(); this.sessions.clear() }
}
