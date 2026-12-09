import { setTimeout as delay } from 'node:timers/promises'
import { redeemInvitation, sealInvitation, sharedInvitationSecret } from './shortInvitation'
import { createHash, randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import { validateProjectNameInput } from '../../../../src/shared/projectName'
import { renamedPath, renamedText, textExtensions } from '../../../../src/main/projectRename'
import { accountAppearance } from '../../../../src/shared/accountProfile'
import { constants, createWriteStream } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { LinkApi, LinkError, isLinkError, linkId, linkKey, linkPage, sha256, writeLinkFile } from '../../../../src/main/linkApi'
import { downloadActivities } from '../../../../src/main/downloadActivityService'
import type { TransferDirection } from '../../../../src/shared/types'
import { canonicalJson, projectVersion, versionOf, type ProjectExclusion, readLinkProjectFile, compareProjectVersions, checkBundle, PROJECT_LINK_FORMAT, PROJECT_MANIFEST, type ProjectBundle, type ProjectVersion, type LinkFile } from '../../../../src/main/linkProjectFiles'
import { applyLinkBundle } from '../../../../src/main/linkApply'
import type { InspirationNote } from '../../../../src/shared/inspirationKnowledge'
import type { LinkDevice } from '../../../../src/shared/deviceLink'
import type { CollaborationPlanTask, CollaborationSavedDraft, CollaborationSubmissionDraft } from '../../../../src/shared/collaboration'
import type { CollaborationProject as Project, CollaborationRecord as RecordItem, CollaborationEntry as Entry, CollaborationOverview as Overview, CollaborationMember, CollaborationCapabilities, CollaborationSyncStatus, CollaborationTransfer } from '../../../../src/shared/collaboration'
import { COLLAB_IGNORE, IGNORE_LIMIT, localRules, rulesFrom, syncExclusion, uploadVersion } from './collaborationIgnore'
import { packSnapshot, packId, expandPacked, encryptedJson, stagePart, type PackedManifest, type PackCache } from './packedSnapshot'
import { type Grant, CollaborationObjects, COLLABORATION_BLOCK_BYTES, type CollaborationObjectRef as Ref, type CollaborationObjectCache } from './collaborationObjects'
import { mapTransfers, transferByteProgress, TRANSFER_CONCURRENCY } from './collaborationTransfers'
import { checkoutExists, createCheckout, discardCheckout, localIdentity, markExistingCheckout, type LocalCheckout } from './localCheckout'
import { groupedInvitations, makeGroup, revokeGroup, type ProjectInvitation } from './groupInvites'
import { encodeAccessBundle, readAccessBundle, type AccessBundle } from './accessBundle'
import { memberPhotoBytes, photoLimit } from './memberPhoto'
import { decodeSyncPreview, mergedFile, syncFilePreview, syncRows, syncSelections, syncTextLimit } from './syncReview'
import type { FilePreview, SyncFilePreview, SyncPage, SyncRow } from '../../components/syncReviewTypes'

interface Manifest extends ProjectBundle { kind: 'modmind.collaboration.v1' | 'modmind.collaboration.v2'; entries: Array<LinkFile & { objects: Ref[] }>; baseVersionId: string | null }
interface State {
  projectId?: string; keys: Record<string, string>; epoch?: string; baseVersionId?: string | null; baseRevision?: string
  objects: CollaborationObjectCache; requests: Record<string, string>; overview?: Overview
  knowledge?: InspirationNote[]; hydrated: Record<string, { version: number; content: globalThis.Record<string, unknown> }>
  reviewedProjectName?: boolean
  independentTransfers?: boolean
  autoSync?: boolean
  lastSeenActivity?: string
  packCache?: PackCache
  recovery?: string
  initializing?: boolean
  checkouts?: Record<string, LocalCheckout>
  drafts?: Partial<Record<'inspiration' | 'workbench', CollaborationSavedDraft>>
}
type Input = globalThis.Record<string, unknown>
interface Session { state: State; save(): Promise<void>; assert(): void; accountId: string; root: string; request<T>(route: string, body?: object, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', signal?: AbortSignal): Promise<T>; objects: CollaborationObjects }
interface SyncPlan {
  exclude?: ProjectExclusion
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
const deviceRecoveryType = type('device-recovery')
const deviceRecoveryId = (source: string, target: string, publicKey: string) => 'device-recovery-' + sha256(JSON.stringify([source, target, publicKey])).slice(0, 32)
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


/** Business state stays encrypted locally; the API stores references and CAS versions only. */
export class CollaborationService {
  private sessions = new Map<string, Session>()
  private openingSessions = new Map<string, Promise<Session>>()
  private transfer?: CollaborationTransfer
  private transferActivity?: string
  private activityPhase = ''
  private activityUpdatedAt = 0
  private activityTimer?: ReturnType<typeof setTimeout>
  private controller?: AbortController
  private writing = false
  private disposed = false
  private transferOwner = ''
  private photoChecks = new WeakMap<Session, Map<string, { source: string; until: number }>>()
  private photoSyncs = new WeakMap<Session, Promise<{ changed: boolean; warning?: string }>>()
  private automaticPlans = new WeakMap<Session, SyncPlan>()
  private syncPlans = new WeakMap<Session, SyncPlan>()
  private observedCloudVersions = new WeakMap<Session, { projectId: string; versionId: string | null }>()
  private dirtyKnowledge = new WeakMap<Session, symbol>()
  private sharingRecovery = false
  private autoRestoring = false
  private backgroundRestore = false
  private restoreCursor = 0
  private recoveryChecks = new Map<string, number>()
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
    const next = this.loadSession(id, actual, owner, identity.accountId).then(async session => {
      if (actual) await this.restoreLocalBinding(session, owner)
      session.assert()
      this.sessions.set(id, session)
      if (this.sessions.size > 8) this.sessions.delete(this.sessions.keys().next().value!)
      return session
    })
    this.openingSessions.set(id, next)
    try { return await next } finally { this.openingSessions.delete(id) }
  }
  private async rememberBinding(s: Session) {
    const projectId = s.state.projectId
    if (!projectId || !s.root) return
    const account = await this.session()
    const entries = account.state.checkouts ??= {}
    const previous = entries[projectId]
    if (previous?.root === s.root && await checkoutExists(previous)) return
    const checkout = await markExistingCheckout(s.root).catch(error => {
      if (['ENOENT', 'EACCES', 'EPERM', 'EROFS'].includes((error as NodeJS.ErrnoException).code ?? '')) return undefined
      throw error
    })
    if (!checkout) return
    if (previous && previous.root !== s.root && await checkoutExists(previous)) return
    account.assert()
    entries[projectId] = { ...checkout, seedRevision: previous?.marker === checkout.marker ? previous.seedRevision : undefined }
    await account.save()
  }

  private async restoreLocalBinding(s: Session, owner: string) {
    if (s.state.projectId) {
      // A linked project on a read-only drive can still be opened.
      await this.rememberBinding(s).catch(() => undefined)
      return
    }
    const account = await this.session()
    const entries = Object.entries(account.state.checkouts ?? {})
    if (!entries.length) return
    const identity = await localIdentity(s.root).catch(() => undefined)
    if (!identity) return
    const matches = entries.filter(([, old]) => identity.marker ? old.marker === identity.marker : identity.localId && old.localId === identity.localId)
    if (matches.length !== 1) return
    const [projectId, old] = matches[0]
    if (old.root === s.root || await checkoutExists(old)) return
    // The old path may be gone. Its sealed session still belongs to this account and device.
    const sourceId = sha256(owner + '\0' + old.root)
    const source = await this.loadSession(sourceId, old.root, owner, s.accountId)
    if (source.state.projectId !== projectId || !source.state.epoch || !source.state.keys[source.state.epoch]) return
    s.assert()
    Object.assign(s.state, { projectId, keys: source.state.keys, epoch: source.state.epoch,
      baseVersionId: source.state.baseVersionId, baseRevision: source.state.baseRevision, autoSync: source.state.autoSync })
    await s.save()
    await this.rememberBinding(s)
  }

  private async loadSession(id: string, actual: string, owner: string, accountId: string): Promise<Session> {
    const file = path.join(this.directory, id + '.sealed')
    let state: State
    try { state = JSON.parse(this.api.seal.decrypt(await fs.readFile(file))) as State }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; state = { keys: {}, objects: {}, requests: {}, hydrated: {} } }
    const journal = path.join(this.directory, id + '.requests.sealed')
    let pendingSince: Record<string, number> = {}
    try {
      const { _pendingSince, ...keys } = JSON.parse(this.api.seal.decrypt(await fs.readFile(journal)))
      state.requests = keys
      pendingSince = _pendingSince ?? {}
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    let lastSweep = 0
    const pruneJournal = () => {
      const now = Date.now()
      if (now - lastSweep < 3600_000) return
      lastSweep = now
      for (const signature of Object.keys(state.requests)) {
        const since = pendingSince[signature] ??= now
        if (now - since > 30 * 86400_000) {
          delete state.requests[signature]
          delete pendingSince[signature]
        }
      }
    }
    const forgetRequest = (signature: string, key: string) => {
      if (state.requests[signature] === key) {
        delete state.requests[signature]
        delete pendingSince[signature]
      }
    }
    pruneJournal()
    const assert = () => { if (this.disposed || owner !== JSON.stringify([this.api.origin, this.api.identity?.accountId, this.api.identity?.deviceId])) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换，请重新打开协作面板') }
    let saves: Promise<unknown> = Promise.resolve()
    const save = async () => { assert(); const bytes = this.api.seal.encrypt(JSON.stringify(state)); const next = saves.then(() => { assert(); return writeLinkFile(file, bytes) }); saves = next.catch(() => undefined); await next; assert() }
    let journals = Promise.resolve()
    let queuedJournal: Promise<void> | undefined
    const saveRequests = () => {
      assert()
      // Requests arriving during a disk write can share the next durable snapshot.
      if (!queuedJournal) {
        queuedJournal = journals.then(async () => {
          queuedJournal = undefined
          assert()
          await writeLinkFile(journal, this.api.seal.encrypt(JSON.stringify({ ...state.requests, _pendingSince: pendingSince })))
          assert()
        })
        journals = queuedJournal.catch(() => undefined)
      }
      return queuedJournal
    }
    const request = async <T>(route: string, body?: object, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' = 'GET', signal?: AbortSignal): Promise<T> => {
      assert(); signal?.throwIfAborted()
      const signature = sha256(JSON.stringify([route, method, body]))
      if (method !== 'GET') pruneJournal()
      const key = method === 'GET' ? undefined : state.requests[signature] ?? (state.requests[signature] = linkKey())
      if (key) { pendingSince[signature] ??= Date.now(); await saveRequests() }
      try {
        let result: T
        try { result = await this.api.request<T>(route, { method, body, key, signal }) }
        catch (error) {
          if (!(isLinkError(error)) || !error.retryable || error.retryAfterMs > 30000 || signal?.aborted) throw error
          await new Promise<void>((resolve, reject) => { const abort = () => { clearTimeout(timer); reject(signal?.reason) }; const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve() }, Math.max(1000, error.retryAfterMs)); signal?.addEventListener('abort', abort, { once: true }) })
          assert(); result = await this.api.request<T>(route, { method, body, key, signal })
        }
        assert()
        if (key) { forgetRequest(signature, key); await saveRequests() }
        return result
      } catch (error) {
        assert()
        if (key && isLinkError(error) && !error.retryable && !['INVALID_RESPONSE', 'HTTP_500', 'HTTP_502', 'HTTP_503'].includes(error.code)) { forgetRequest(signature, key); await saveRequests() }
        throw error
      }
    }
    assert()
    const session: Session = { state, save, assert, request, accountId, root: actual,
      objects: new CollaborationObjects(this.api, path.join(this.directory, id, 'objects'), request, assert) }
    return session
  }
  private async list<T>(s: Session, route: string): Promise<T[]> {
    const items: T[] = []; let cursor = ''
    for (let page = 0; page <= 200; page++) {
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
    try { s = await this.session() } catch (error) { if (isLinkError(error) && error.code === 'NOT_ENROLLED') return { ...empty(), localProjects: [] as {projectId:string;name:string;path:string}[] }; throw error }
    const capabilities = await s.request<CollaborationCapabilities>('/collaboration/capabilities')
    const enabled = capabilities.enabled && capabilities.protocolVersion === 1
    const projects = enabled ? await this.list<Project>(s, '/collaboration/projects') : []
    const localProjects = []
    for (const project of projects) {
      const checkout = s.state.checkouts?.[project.projectId]
      if (checkout && await checkoutExists(checkout)) localProjects.push({ projectId: project.projectId, name: project.name, path: checkout.root })
    }
    s.assert()
    return { ...empty(), connected: true, enabled, accountId: s.accountId, accountName: this.api.profile?.username, projects, localProjects }
  }

  private async renameContext(projectId: string, access: unknown, signal: AbortSignal) {
    const account = await this.session()
    const project = await this.readMembership(account, projectId, signal)
    this.requireSubmitPermission(project)
    const checkout = account.state.checkouts?.[projectId]
    const local = checkout && await checkoutExists(checkout) ? await this.session(checkout.root) : undefined
    if (local && local.state.projectId !== projectId) throw new LinkError('PROJECT_CHANGED', '本地关联已变化，请重新打开项目')
    const policy = unwrap<RecordItem>(await account.request(prefix + projectId + '/records/key-policy?scope=shared', undefined, 'GET', signal), 'record')
    const epoch = text(policy.state.epoch)
    let keys = local?.state.keys
    if (!keys?.[epoch]) {
      const bundle = access ? await this.decodeAccess(account, access, signal, projectId) : await this.receiveDeviceRecovery(account, projectId, epoch, signal)
      if (bundle?.projectId !== projectId || !bundle.keys[epoch]) throw new LinkError('PROJECT_KEY_REQUIRED', '请提供此团队当前的访问密钥包或原邀请')
      keys = bundle.keys
    }
    const state: State = { projectId, epoch, keys, requests: {}, objects: {}, hydrated: {} }
    const session: Session = { ...account, state, root: '', save: async () => account.assert() }
    if (!(await this.capabilities(session)).reviewedProjectName) throw new LinkError('SERVER_UPDATE_REQUIRED', '服务端需要支持团队项目改名')
    const canReview = project.role === 'manager' || policy.state.peerReview === true
    return { project, session, local, epoch, canReview }
  }

  private async renameMetadata(s: Session, manifest: Manifest, signal: AbortSignal) {
    const file = manifest.entries.find(entry => entry.path === PROJECT_MANIFEST)
    if (!file || file.sizeBytes > 128 * 1024) throw new LinkError('INVALID_PROJECT', '正式版本缺少有效的项目清单')
    const chunks: Buffer[] = []
    for await (const chunk of this.versionFile(s, file, signal)) chunks.push(chunk)
    const metadata = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (typeof metadata.name !== 'string' || typeof metadata.namespace !== 'string' || !metadata.namespace) throw new LinkError('INVALID_PROJECT', '正式版本缺少名称或命名空间')
    return metadata as Record<string, unknown> & {name: string; namespace: string}
  }

  async sharedProjectIdentity(root: string) {
    const s = await this.session(root), project = await this.project(s)
    const signal = AbortSignal.timeout(120000)
    const head = await this.currentManifest(s, project, signal)
    const metadata = head ? await this.renameMetadata(s, head, signal) : undefined
    return { projectId: project.projectId, teamName: project.name, name: metadata?.name, namespace: metadata?.namespace, versionId: project.currentVersionId }
  }

  async teamRenameInfo(projectId: string, access?: unknown) {
    const signal = AbortSignal.timeout(120000)
    const { project, session, local, canReview } = await this.renameContext(projectId, access, signal)
    const head = await this.currentManifest(session, project, signal)
    const metadata = head ? await this.renameMetadata(session, head, signal)
      : local ? JSON.parse((await readLinkProjectFile(local.root, PROJECT_MANIFEST)).toString('utf8')) : undefined
    if (!metadata || !head && (project.role !== 'manager' || metadata.draft)) throw new LinkError('NO_VERSION', '请先由发起者发布第一份项目版本')
    return { name: metadata.name, namespace: metadata.namespace, versionId: project.currentVersionId ?? '', canReview }
  }

  async renameTeamProject(input: Input) {
    if (this.writing) throw new LinkError('BUSY', '当前传输完成后可同步项目改名')
    const name = validateProjectNameInput(input.name), namespace = text(input.namespace, 128)
    if (name.length > 80 || !/^[a-z][a-z0-9_]{1,63}$/.test(namespace)) throw new LinkError('INVALID_INPUT', '名称最多 80 个字符，命名空间使用 2–64 位小写字母、数字或下划线，以字母开头')
    const signal = AbortSignal.timeout(20 * 60_000)
    this.writing = true
    try {
      const { project, session: s, local, epoch, canReview } = await this.renameContext(String(input.id), input.bundle, signal)
      const projectId = project.projectId
      const identity = this.submissionIdentity(s, 'code', { requestId: recordId(input.requestId), title: name, body: namespace })
      const prior = await this.priorSubmission(s, identity.id, identity.state.contentHash)
      if (prior) {
        let decision: RecordItem | undefined
        try { decision = await this.readRecord(s, this.decisionId(prior)) }
        catch (error) { if (!isLinkError(error) || !['RECORD_NOT_FOUND','HTTP_404'].includes(error.code)) throw error }
        if (decision?.state.decision === 'accept') return { pending: false }
        if (decision?.state.decision === 'reject') throw new LinkError('ALREADY_REVIEWED', '改名已经退回，请重新读取后调整')
        if (canReview) await this.receiveFiles(s, prior, {}, signal, name)
        return { pending: !canReview }
      }
      if ((project.currentVersionId ?? '') !== input.versionId) throw new LinkError('REVIEW_HEAD_CHANGED', '正式版本已变化，请重新打开改名窗口')
      if (!project.currentVersionId) {
        if (!local || project.role !== 'manager' || input.publishInitial !== true) throw new LinkError('NO_VERSION', '请先确认发布初始版本')
        await this.packedUpload(local, 'publishInitial', {}, signal)
      }
      const latest = project.currentVersionId ? project : await this.project(s)
      const head = await this.currentManifest(s, latest, signal)
      if (!head) throw new LinkError('NO_VERSION', '项目尚未发布正式版本')
      const before = await this.renameMetadata(s, head, signal)
      if (before.name === name && before.namespace === namespace && latest.name === name) return { pending: false }
      const target = { name, namespace }
      const names = new Map<string, string>()
      const paths = new Map<string, string>()
      for (const file of head.entries) {
        const components = file.path.split('/')
        for (let i = 1; i <= components.length; i++) {
          const source = components.slice(0, i).join('/')
          const dest = source === PROJECT_MANIFEST ? source : renamedPath(source, before.namespace, namespace)
          const key = dest.normalize('NFC').toLowerCase()
          if (names.has(key) && names.get(key) !== source) throw new LinkError('REVIEW_CONFLICT', '改名会覆盖现有路径：' + dest)
          names.set(key, source)
          if (i === components.length) paths.set(source, dest)
        }
      }
      const entries = await mapTransfers(head.entries, signal, 2, async (file, active) => {
        const dest = paths.get(file.path)!
        let content: Buffer | undefined
        if (file.path === PROJECT_MANIFEST) {
          content = Buffer.from(canonicalJson({ ...before, name, namespace, namespaceSource: 'manual' }))
        } else if (textExtensions.test(file.path)) {
          const pieces: Buffer[] = []
          for await (const part of this.versionFile(s, file, active)) pieces.push(part)
          const bytes = Buffer.concat(pieces)
          if (!bytes.includes(0)) {
            const previous = bytes.toString('utf8'), updated = renamedText(previous, before, target)
            if (updated !== previous) content = Buffer.from(updated)
          }
        }
        if (!content) return { ...file, path: dest }
        const objects: Ref[] = []
        for (let offset = 0; offset < content.length; offset += COLLABORATION_BLOCK_BYTES) {
          objects.push(await s.objects.put(projectId, content.subarray(offset, offset + COLLABORATION_BLOCK_BYTES), 'file', epoch, s.state.keys[epoch], [], s.state.objects, active))
        }
        return { path: dest, sha256: sha256(content), sizeBytes: content.length, objects }
      })
      entries.sort((a,b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
      const version = versionOf(entries.map(({path, sha256, sizeBytes}) => ({path, sha256, sizeBytes})))
      const renamed = { ...head, ...version, entries, baseRevision: head.revision, baseVersionId: latest.currentVersionId }
      checkBundle(renamed)
      const ref = await this.manifestRef(s, renamed, epoch, signal)
      const item = await s.request<RecordItem>(prefix + projectId + '/upload-finish', { epoch, base: latest.currentVersionId, revision: version.revision,
        manifestId: ref.objectId, submission: { id: identity.id, title: '项目改名 · ' + name, contentHash: identity.state.contentHash } }, 'POST', signal)
      if (canReview) await this.receiveFiles(s, item, {}, signal, name)
      return { pending: !canReview }
    } finally { this.writing = false; this.changed() }
  }

  private async readMembership(s: Session, projectId: string, signal: AbortSignal): Promise<Project> {
    if (!/^[a-f0-9]{32}$/.test(projectId)) throw new LinkError('INVALID_INPUT', '协作项目标识无效')
    const project = unwrap<Project>(await s.request(prefix + projectId, undefined, 'GET', signal), 'project')
    if (project.projectId !== projectId || !['reader', 'contributor', 'manager'].includes(project.role)) {
      throw new LinkError('INVALID_RESPONSE', '协作项目与返回结果不符')
    }
    return project
  }

  private async recoveryDevices(account: Session, signal: AbortSignal): Promise<LinkDevice[]> {
    const devices = await this.api.list<LinkDevice & { deviceId?: string }>('/devices', 'devices', signal)
    account.assert()
    return devices.map(device => ({ ...device, id: device.id ?? device.deviceId! }))
      .filter(device => linkId(device.id) && !device.revokedAt && /^[A-Za-z0-9_-]{120,128}$/.test(device.publicKey))
  }

  private async recoveryRecord(account: Session, projectId: string, id: string, signal: AbortSignal): Promise<RecordItem | undefined> {
    const route = `${prefix}${projectId}/records/${id}?scope=submission&ownerId=${encodeURIComponent(account.accountId)}`
    try { return unwrap<RecordItem>(await account.request(route, undefined, 'GET', signal), 'record') }
    catch (error) {
      if (isLinkError(error) && ['RECORD_NOT_FOUND', 'HTTP_404'].includes(error.code)) return undefined
      throw error
    }
  }

  async shareDeviceRecovery(paths: string[], signal = AbortSignal.timeout(35_000)): Promise<void> {
    if (this.sharingRecovery || this.writing) return
    this.sharingRecovery = true
    try {
      const account = await this.session()
      const sourceDeviceId = this.api.identity!.deviceId
      const roots = new Set(paths.concat(Object.values(account.state.checkouts ?? {}).map(checkout => checkout.root)))
      const candidates = new Map<string, Session>()
      for (const root of roots) {
        signal.throwIfAborted()
        const local = await this.session(root).catch(() => undefined)
        account.assert()
        if (local?.state.projectId && Object.keys(local.state.keys).length && !candidates.has(local.state.projectId)) {
          candidates.set(local.state.projectId, local)
        }
      }
      if (!candidates.size) return
      const peers = (await this.recoveryDevices(account, signal)).filter(device => device.id !== sourceDeviceId)
      for (const [projectId, local] of candidates) {
        if (this.writing || signal.aborted) return
        const now = Date.now()
        for (const [key, until] of this.recoveryChecks) if (until <= now) this.recoveryChecks.delete(key)
        const targets = peers.map(peer => ({ peer, id: deviceRecoveryId(sourceDeviceId, peer.id, peer.publicKey) })).filter(({ id }) =>
          !this.recoveryChecks.has(JSON.stringify([account.accountId, projectId, local.state.epoch, id])))
        if (!targets.length) continue
        try {
          const project = await this.readMembership(account, projectId, signal)
          this.requireSubmitPermission(project)
          const epoch = await this.policy(local)
          for (const { peer, id } of targets) {
            if (this.writing || signal.aborted) return
            const existing = await this.recoveryRecord(account, projectId, id, signal)
            const cacheKey = JSON.stringify([account.accountId, projectId, epoch, id])
            if (existing?.contentType === deviceRecoveryType && existing.state.epoch === epoch && existing.objectIds.length === 1) {
              this.recoveryChecks.set(cacheKey, now + 300_000)
              continue
            }
            const key = this.api.handoffKey(peer, { id, sourceDeviceId, targetDeviceId: peer.id, projectId })
            try {
              const access = encodeAccessBundle(this.api.origin, { projectId, epoch, keys: local.state.keys })
              const ref = await local.objects.put(projectId, Buffer.from(access), 'metadata', id, key.toString('base64url'), [], local.state.objects, signal)
              await local.save()
              await account.request(`${prefix}${projectId}/records/${id}`, { scope: 'submission', expectedVersion: existing?.version ?? 0,
                contentType: deviceRecoveryType, state: { sourceDeviceId, targetDeviceId: peer.id, epoch }, objectIds: [ref.objectId] }, 'PUT', signal)
              this.recoveryChecks.set(cacheKey, now + 300_000)
            } finally { key.fill(0) }
          }
        } catch (error) {
          account.assert()
          if (!isLinkError(error) || !['PROJECT_PERMISSION_DENIED', 'PROJECT_NOT_FOUND', 'PROJECT_KEY_REQUIRED', 'RECORD_NOT_FOUND', 'VERSION_CONFLICT'].includes(error.code)) throw error
          for (const { id } of targets) this.recoveryChecks.set(JSON.stringify([account.accountId, projectId, local.state.epoch, id]), now + 120_000)
        }
      }
    } finally { this.sharingRecovery = false }
  }

  private async receiveDeviceRecovery(account: Session, projectId: string, epoch: string, signal: AbortSignal): Promise<AccessBundle | undefined> {
    const targetDeviceId = this.api.identity!.deviceId
    const devices = await this.recoveryDevices(account, signal)
    const target = devices.find(device => device.id === targetDeviceId)
    if (!target) return undefined
    for (const source of devices) {
      if (source.id === targetDeviceId) continue
      const id = deviceRecoveryId(source.id, targetDeviceId, target.publicKey)
      const item = await this.recoveryRecord(account, projectId, id, signal)
      if (item?.contentType !== deviceRecoveryType || item.ownerId !== account.accountId || item.state.epoch !== epoch
        || item.state.sourceDeviceId !== source.id || item.state.targetDeviceId !== targetDeviceId || item.objectIds.length !== 1) continue
      const key = this.api.handoffKey(source, { id, sourceDeviceId: source.id, targetDeviceId, projectId })
      try {
        const ref = await account.objects.metadata(projectId, item.objectIds[0], id, signal)
        if (ref.sizeBytes > 24_040) continue
        const sealed = await account.objects.get(projectId, ref, { [id]: key.toString('base64url') }, signal)
        try {
          const bundle = readAccessBundle(sealed.toString('utf8'), this.api.origin)
          if (bundle.projectId === projectId && bundle.epoch === epoch && !bundle.token && !bundle.tokens) return bundle
        } finally { sealed.fill(0) }
      } catch (error) {
        if (!isLinkError(error) || !['INVALID_INPUT', 'INVALID_OBJECT', 'OBJECT_NOT_AVAILABLE', 'PROJECT_KEY_REQUIRED'].includes(error.code)) throw error
      } finally { key.fill(0) }
    }
    return undefined
  }

  private async decodeAccess(s: Session, value: unknown, signal: AbortSignal, expectedProjectId?: string) {
    const secret = sharedInvitationSecret(value, this.api.origin)
    if (!secret) return readAccessBundle(value, this.api.origin)
    return redeemInvitation(secret, this.api.origin, lookup => s.request('/collaboration/short-invitations/redeem',
      { lookup, ...(expectedProjectId ? { expectedProjectId } : {}) }, 'POST', signal))
  }

  private async acceptAccess(s: Session, bundle: AccessBundle, signal: AbortSignal) {
    const read = () => this.readMembership(s, bundle.projectId, signal)
    try { return await read() } catch (error) {
      if ((!bundle.token && !bundle.tokens) || !isLinkError(error) || !['PROJECT_NOT_FOUND', 'PROJECT_PERMISSION_DENIED'].includes(error.code)) throw error
    }
    if (bundle.tokens) {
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

  async restoreRecentProjects(paths: string[], allocate: (folder: string) => Promise<string>, remember: (root: string) => Promise<void>) {
    if (this.autoRestoring || this.writing) return { recovered: 0 }
    this.autoRestoring = true
    let recovered = 0
    try {
      const account = await this.session()
      const lobby = await this.lobby()
      const linked = new Set<string>()
      for (const root of paths) {
        const local = await this.session(root).catch(() => undefined)
        account.assert()
        if (local?.state.projectId) linked.add(local.state.projectId)
      }
      const candidates = lobby.projects.filter(project => {
        if (!/^[a-f0-9]{32}$/.test(project.projectId)) return false
        const checkout = account.state.checkouts?.[project.projectId]
        return checkout?.pendingRestore || (!checkout && !linked.has(project.projectId))
      })
      if (!candidates.length) return { recovered }
      const start = this.restoreCursor % candidates.length
      for (let offset = 0; offset < Math.min(candidates.length, 4); offset++) {
        if (this.writing) break
        account.assert()
        const index = (start + offset) % candidates.length
        const project = candidates[index]
        this.restoreCursor = index + 1
        try {
          const checkout = account.state.checkouts?.[project.projectId]
          if (checkout && !await checkoutExists(checkout)) {
            delete checkout.pendingRestore
            await account.save()
            continue
          }
          const result = await this.join(undefined, allocate, project.projectId, account)
          account.assert()
          if (result.warning) break
          await remember(result.path)
          recovered++
          await this.finishRestore(project.projectId)
          break
        } catch (error) {
          account.assert()
          if (!isLinkError(error) || !['DEVICE_RECOVERY_PENDING', 'PROJECT_KEY_REQUIRED', 'PROJECT_PERMISSION_DENIED', 'PROJECT_NOT_FOUND', 'RECORD_NOT_FOUND', 'HTTP_404', 'BUSY'].includes(error.code)) throw error
        }
      }
      return { recovered }
    } catch (error) {
      if (!isLinkError(error) || error.code !== 'NOT_ENROLLED') throw error
      return { recovered }
    } finally { this.autoRestoring = false }
  }

  async finishRestore(projectId: string) {
    const account = await this.session()
    const checkout = account.state.checkouts?.[projectId]
    if (!checkout?.pendingRestore) return
    delete checkout.pendingRestore
    try { await account.save() }
    catch (error) { checkout.pendingRestore = true; throw error }
  }

  async join(value: unknown, allocate: (folder: string) => Promise<string>, restoreProjectId?: string, backgroundAccount?: Session) {
    if (this.writing) throw new LinkError('BUSY', '当前协作操作正在进行，请稍候')
    this.writing = true
    this.backgroundRestore = Boolean(backgroundAccount)
    const controller = new AbortController()
    this.controller = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60_000)])
    try {
      const account = backgroundAccount ?? await this.session()
      account.assert()
      let bundle = value === undefined && restoreProjectId ? undefined : await this.decodeAccess(account, value, signal, restoreProjectId)
      if (bundle && restoreProjectId && restoreProjectId !== bundle.projectId) {
        throw new LinkError('PROJECT_CHANGED', '这个访问包属于另一个协作项目')
      }
      const project = restoreProjectId
        ? await this.readMembership(account, restoreProjectId, signal)
        : await this.acceptAccess(account, bundle!, signal)
      const checkouts = account.state.checkouts ??= {}
      let checkout: LocalCheckout | undefined = checkouts[project.projectId]
      if (checkout && !await checkoutExists(checkout)) checkout = undefined
      const previous = checkout ? await this.session(checkout.root) : undefined
      const policy = unwrap<RecordItem>(await account.request(prefix + project.projectId + '/records/key-policy?scope=shared', undefined, 'GET', signal), 'record')
      const epoch = text(policy.state.epoch)
      if (!bundle && epoch && !Object.hasOwn(previous?.state.keys ?? {}, epoch)) {
        bundle = await this.receiveDeviceRecovery(account, project.projectId, epoch, signal)
        if (!bundle) throw new LinkError('DEVICE_RECOVERY_PENDING', '正在等待已有该项目的设备同步恢复密钥')
      }
      const keys = { ...previous?.state.keys, ...bundle?.keys }
      if (!epoch || !Object.hasOwn(keys, epoch)) {
        throw new LinkError('PROJECT_KEY_REQUIRED', '项目访问密钥已更新，请向管理者索取当前的访问密钥包')
      }
      if (!checkout) {
        account.assert()
        checkout = await createCheckout(project, allocate)
        if (backgroundAccount) checkout.pendingRestore = true
        checkouts[project.projectId] = checkout
        try { await account.save() }
        catch (error) { delete checkouts[project.projectId]; await discardCheckout(checkout.root); throw error }
      }
      const local = previous ?? await this.session(checkout.root)
      account.assert()
      if (local.state.projectId && local.state.projectId !== project.projectId) throw new LinkError('ALREADY_LINKED', '本机工程已连接另一个协作项目')
      local.state.projectId = project.projectId
      local.state.epoch = epoch
      local.state.keys = keys
      local.state.baseRevision ??= checkout.seedRevision
      await local.save()
      await this.syncJoinedPhoto(local, project)
      let warning: string | undefined
      if (project.currentVersionId && !local.state.baseVersionId) {
        try {
          await this.trackTransfer(project.name, 'download', '正在下载协作项目', signal, controller,
            () => this.execute(checkout.root, { operation: 'pull' }, signal))
        }
        catch (error) {
          account.assert()
          if (isLinkError(error) && authErrors.has(error.code)) throw error
          warning = '已加入项目，首次同步未完成。可在协作页点击“同步”重试。' + (error as Error).message
        }
      }
      account.assert()
      return { projectId: project.projectId, path: checkout.root, waitingForVersion: !project.currentVersionId, warning }
    } finally {
      this.writing = false
      this.backgroundRestore = false
      this.controller = undefined
      if (!backgroundAccount) this.changed()
    }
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
  private async capabilities(s: Session) {
    const capabilities = await s.request<CollaborationCapabilities>('/collaboration/capabilities')
    s.state.independentTransfers = capabilities.independentTransfers === true
    s.state.reviewedProjectName = capabilities.reviewedProjectName === true
    return capabilities
  }

  private async initializeProject(s: Session, p: Project, signal: AbortSignal): Promise<void> {
    if (p.role !== 'manager' || !s.state.epoch || !s.state.keys[s.state.epoch]) throw new LinkError('PROJECT_PERMISSION_DENIED', '请导入项目访问密钥')
    await this.capabilities(s)
    const existing = (await this.records(s, 'shared')).find(r => r.recordId === 'key-policy')
    if (existing && existing.state.epoch !== s.state.epoch) throw new LinkError('PROJECT_KEY_REQUIRED', '项目访问密钥已更新，请导入更新包')
    if (!existing) await s.request(prefix + p.projectId + '/records/key-policy', { scope: 'shared', expectedVersion: 0, contentType: type('key-policy'), state: { epoch: s.state.epoch, peerReview: true }, objectIds: [] }, 'PUT', signal)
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
    if (![...submittedTypes, type('task'), type('progress'), type('knowledge'), type('decision')].includes(item.contentType)) return item
    const key = item.scope + ':' + item.ownerId + ':' + item.recordId
    const cached = s.state.hydrated[key]
    if (cached?.version === item.version) return { ...item, content: cached.content }
    const objectId = item.contentType === type('code') && item.state.manifestId ? text(item.state.noteId) : item.objectIds[item.contentType === type('code') ? 1 : 0]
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
      const capabilities = await this.capabilities(s)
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
        result.independentTransfers = capabilities.independentTransfers
        result.peerReview = capabilities.independentTransfers && shared.find(item => item.recordId === 'key-policy')?.state.peerReview === true
        result.autoSync = s.state.autoSync !== false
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
  async teamActivity(root: string, seen?: string) {
    const s = await this.session(root)
    if (!s.state.projectId) return null
    if (s.state.independentTransfers === undefined) {
      await this.capabilities(s)
      await s.save()
    }
    const data = s.state.independentTransfers
      ? await s.request<{activity:string;currentVersionId:string|null}>(prefix+s.state.projectId+'/activity')
      : { activity:'',currentVersionId:(await this.project(s)).currentVersionId }
    if (seen !== undefined && seen === data.activity && seen !== s.state.lastSeenActivity) { s.state.lastSeenActivity=seen; await s.save() }
    return { ...data,projectId:s.state.projectId,unread:!!data.activity && data.activity !== s.state.lastSeenActivity,
      pending:!!data.currentVersionId && data.currentVersionId !== s.state.baseVersionId,autoSync:s.state.autoSync !== false && !!s.state.baseVersionId }
  }
  async applyHomeRename(projectId: string) {
    const checkout = (await this.session()).state.checkouts?.[projectId]
    if (!checkout || !await checkoutExists(checkout)) return
    const s = await this.session(checkout.root)
    if (s.state.projectId !== projectId) return
    const result = await this.autoSync(checkout.root, true) as {conflict?: string} | undefined
    return result?.conflict
  }

  async autoSync(root: string, explicitlyRequested = false) {
    const s=await this.session(root)
    if ((!explicitlyRequested && s.state.autoSync === false) || !s.state.baseVersionId || this.isBusy()) return
    this.assertMutable(root)
    const plan=await this.syncPreview(root,{},true)
    if (!plan.baseKnown || this.isBusy()) return
    const choices = []
    const state=this.requireSyncPlan(s,plan.reviewId)
    for (const row of state.rows.filter(r=>r.kind === 'conflict')) {
      const file=await this.syncFile(root,{reviewId:plan.reviewId,path:row.path})
      if (file.merged === undefined) return {conflict:row.path}
      choices.push({path:row.path,source:'text',text:file.merged})
    }
    return this.command(root,{operation:'applySyncReview',reviewId:plan.reviewId,choices})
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
    const raw = await s.objects.json<Manifest | PackedManifest>(s.state.projectId!, ref, s.state.keys, signal)
    checkBundle(raw)
    const result = (raw.kind === 'modmind.collaboration.packed.v2' || raw.kind === 'modmind.collaboration.packed.v3') ? expandPacked(raw, s.state.projectId!) : raw
    if ((result.kind !== 'modmind.collaboration.v1' && result.kind !== 'modmind.collaboration.v2') || !Array.isArray(result.entries) || result.entries.length !== result.files.length || result.conversations?.length || result.entries.some((item, i) => !Array.isArray(item.objects) || item.objects.length > 64 || item.path !== result.files[i].path || item.sha256 !== result.files[i].sha256 || item.sizeBytes !== result.files[i].sizeBytes)) throw new LinkError('INVALID_OBJECT', '协作版本清单格式无效')
    return result
  }
  private async trackTransfer<T>(name: string, direction: TransferDirection, detail: string, signal: AbortSignal,
    controller: AbortController | undefined, work: () => Promise<T>): Promise<T> {
    const id = downloadActivities.start({ direction, label: '协作 · ' + name, detail, progressUnit: 'bytes',
      ...(controller ? { cancel: async () => { controller.abort() } } : {}) })
    this.transferActivity = id
    this.activityPhase = ''
    this.activityUpdatedAt = 0
    try {
      const result = await work()
      downloadActivities.complete(id, direction === 'upload' ? '协作文件已上传' : direction === 'download' ? '协作文件已下载' : '协作同步完成')
      return result
    } catch (error) {
      if (controller?.signal.aborted) downloadActivities.markCancelled(id)
      else if (isLinkError(error) && error.code === 'SYNC_REVIEW_REQUIRED') downloadActivities.markCancelled(id, error.message)
      else downloadActivities.fail(id, signal.aborted && !controller?.signal.aborted ? '同步超时，请稍后重试' : error)
      throw error
    } finally {
      if (this.transferActivity === id) {
        clearTimeout(this.activityTimer)
        this.activityTimer = undefined
        this.transferActivity = undefined
      }
    }
  }
  private progress(phase: string, done?: number, total?: number) {
    if (this.transfer?.status === 'running') {
      this.transfer.phase = phase
      if (done !== undefined && total !== undefined) Object.assign(this.transfer, { done, total })
    }
    const now = Date.now()
    const id = this.transferActivity
    if (!id) return
    const send = () => {
      this.activityTimer = undefined
      this.activityPhase = phase
      this.activityUpdatedAt = Date.now()
      downloadActivities.update(id, { detail: phase, downloadedBytes: done, totalBytes: total })
    }
    clearTimeout(this.activityTimer)
    if (phase !== this.activityPhase || done === total || now - this.activityUpdatedAt >= 120) send()
    else this.activityTimer = setTimeout(send, 120 - (now - this.activityUpdatedAt))
  }
  private incomingProgress(phase: string, files: Iterable<{ objects: Ref[] }>) {
    const sizes = new Map<string, number>()
    for (const file of files) for (const ref of file.objects) sizes.set(ref.objectId, ref.sizeBytes)
    return transferByteProgress(sizes, (done, total) => this.progress(phase, done, total))
  }
  private async transferFiles<T, R>(files: T[], sizeOf: (file: T) => number, signal: AbortSignal,
    work: (file: T, signal: AbortSignal, blockConcurrency: number) => Promise<R>): Promise<R[]> {
    const results: R[] = []
    // Spend the same slots on either independent small files or one large file's blocks.
    for (let start = 0; start < files.length;) {
      if (sizeOf(files[start]) > COLLABORATION_BLOCK_BYTES) {
        signal.throwIfAborted()
        results.push(await work(files[start++], signal, TRANSFER_CONCURRENCY))
      } else {
        let end = start + 1
        while (end < files.length && sizeOf(files[end]) <= COLLABORATION_BLOCK_BYTES) end++
        const group = await mapTransfers(files.slice(start, end), signal, TRANSFER_CONCURRENCY, (file, active) => work(file, active, 1))
        for (const value of group) results.push(value)
        start = end
      }
    }
    signal.throwIfAborted()
    return results
  }
  private async manifestRef(s: Session, manifest: Manifest, epoch: string, signal: AbortSignal): Promise<Ref> {
    let dependencies = [...new Set(manifest.entries.flatMap(file => file.objects.map(ref => ref.objectId)))]
    while (dependencies.length > 64) {
      const groups: string[][] = []
      for (let i = 0; i < dependencies.length; i += 64) groups.push(dependencies.slice(i, i + 64))
      dependencies = await mapTransfers(groups, signal, TRANSFER_CONCURRENCY, async (group, active) => {
        const node = await s.objects.putJson(s.state.projectId!, { kind: 'dependencies', objects: group }, 'manifest', epoch, s.state.keys[epoch], group, s.state.objects, active)
        return node.objectId
      })
      await s.save()
    }
    const ref = await s.objects.putJson(s.state.projectId!, manifest, 'manifest', epoch, s.state.keys[epoch], dependencies, s.state.objects, signal)
    await s.save(); return ref
  }
  private async packedUpload(s: Session, operation: 'submit' | 'publishInitial', input: Input, signal: AbortSignal) {
    const project = s.state.projectId, epoch = s.state.epoch
    if (!project) throw new LinkError('PROJECT_REQUIRED', '请先创建或加入协作项目')
    if (s.state.independentTransfers === undefined) await this.capabilities(s)
    const independent = s.state.independentTransfers
    if (!independent && !this.api.supportsCollaborationUploadStream) throw new LinkError('HOST_UPDATE_REQUIRED', '发起批量上传需要更新 ModMind 桌面端')
    if (!epoch || !s.state.keys[epoch]) throw new LinkError('PROJECT_KEY_REQUIRED', '请向管理者获取当前项目访问密钥')
    if (s.state.baseRevision && !s.state.baseVersionId) throw new LinkError('NO_BASE_VERSION', '请先同步发起者发布的初始版本')
    const identity = operation === 'submit' ? this.submissionIdentity(s, 'code', input) : undefined
    const key = Buffer.from(s.state.keys[epoch], 'base64url')
    await fs.mkdir(this.directory, { recursive: true })
    const dir = await fs.mkdtemp(path.join(this.directory, 'upload-'))
    try {
      this.progress('正在准备上传')
      const baseline = independent && s.state.baseVersionId ? await this.versionManifest(s, project, s.state.baseVersionId, signal) : undefined
      if (independent && s.state.baseVersionId && !baseline) throw new LinkError('SYNC_REVIEW_REQUIRED', '基准版本已移除，请同步正式版本')
      const snapshot = await packSnapshot(s.root, dir, project, epoch, key, s.state.baseVersionId ?? null, s.state.baseRevision ?? null,
        s.state.packCache ?? {}, signal, independent ? { previous: baseline?.entries ?? [], cacheDirectory: s.objects.packDirectory } : undefined)
      const body = text(input.body), verification = text(input.verification)
      const note = !independent && identity && (body || verification) ? await stagePart(dir, encryptedJson({ body, verification }, key)) : undefined
      const submission = identity ? { id: identity.id, title: text(input.title,160) || '项目修改', contentHash: identity.state.contentHash,
        taskId: input.taskId ? recordId(input.taskId) : undefined, sourceSurface: input.authorization ? input.surface : undefined } : undefined
      const payload = { epoch, base: operation === 'publishInitial' ? null : s.state.baseVersionId ?? null, revision: snapshot.revision,
        packs: snapshot.blobs.map(b => b.descriptor), manifest: snapshot.manifestBlob.descriptor, note: note?.descriptor, submission }
      if (independent) {
        const progress = transferByteProgress(new Map(snapshot.blobs.map((blob,i) => [i,blob.descriptor[0]])), (done,total) => this.progress('上传本次变动的数据包',done,total))
        const signatures = new Map(Object.entries(snapshot.nextCache).map(([signature,descriptor])=>[descriptor,signature]))
        await mapTransfers(snapshot.blobs, signal, 4, async (part, active) => {
          const index = snapshot.blobs.indexOf(part)
          const [sizeBytes, sha] = part.descriptor
          let outstanding:Grant|undefined
          for (let attempt = 0; ; attempt++) {
            try {
              const result = await s.request<{items: Grant[]}>(prefix + project + '/pack-grants', { objects: [{ sizeBytes, sha256: sha, objectType: 'chunk', formatVersion: 1 }] }, 'POST', active)
              const grant = result.items?.[0]
              if (grant?.objectId !== packId(project, part.descriptor)) throw new LinkError('INVALID_GRANT','授权与当前数据包不符')
              outstanding = grant.uploadRequired !== false ? grant : undefined
              await s.objects.uploadPart(grant,part,active,bytes => progress(index,bytes))
              if (grant.uploadRequired !== false) await s.request(prefix+project+'/objects/complete-upload',{objectId:grant.objectId},'POST',active)
              outstanding=undefined
              progress(index,sizeBytes)
              const signature=signatures.get(part.descriptor)!
              const cache = s.state.packCache ??= {}
              cache[signature] = part.descriptor
              await s.save()
              break
            } catch (error) {
              if (!active.aborted && isLinkError(error) && error.code === 'OBJECT_CLEANUP_PENDING') {
                const signature = signatures.get(part.descriptor)
                if (signature && /^[a-f0-9]{64}$/.test(signature)) {
                  const localPack = path.join(s.objects.packDirectory, signature + '.pack')
                  await Promise.all([localPack, localPack + '.sha'].map(file => fs.rm(file, { force: true })))
                  throw new LinkError('PACK_CACHE_MISS', '正在重新打包已进入清理的数据')
                }
              }
              if (active.aborted || attempt >= 3 || isLinkError(error) && !error.retryable && error.code !== 'GRANT_EXPIRED') {
                if (outstanding?.expiresAt) await s.request(prefix+project+'/pack-release',{objectId:outstanding.objectId,expiresAt:outstanding.expiresAt},'POST',AbortSignal.timeout(6000)).catch(()=>undefined)
                active.throwIfAborted()
                throw error
              }
              this.progress('网络波动，正在重试数据包')
              await delay(Math.min(8000,1000 * 2 ** attempt),undefined,{signal:active})
            }
          }
        })
        const ref = await this.manifestRef(s,snapshot.expanded,epoch,signal)
        const noteRef = identity && (body || verification) ? await s.objects.putJson(project,{body,verification},'metadata',epoch,s.state.keys[epoch],[],s.state.objects,signal) : undefined
        if ((await uploadVersion(s.root,signal)).revision !== snapshot.revision) throw new LinkError('PROJECT_CHANGED','上传期间工程已修改，已确认的数据包可在重试时复用')
        this.progress('正在登记提交')
        const result = await s.request<Input>(prefix+project+'/upload-finish',{epoch,base:payload.base,revision:snapshot.revision,submission,manifestId:ref.objectId,noteId:noteRef?.objectId},'POST',signal)
        if (identity) {
          if (result.recordId !== identity.id || result.ownerId !== s.accountId) throw new LinkError('INVALID_RESPONSE','提交回执与作者不符')
          await this.clearDraft(s,input.requestId)
        } else {
          if (!linkId(result.versionId)) throw new LinkError('INVALID_RESPONSE','版本标识无效')
          s.state.baseRevision=snapshot.revision; s.state.baseVersionId=result.versionId
        }
        s.state.packCache=snapshot.nextCache; await s.save()
        return result
      }
      const seen = new Set<number>()
      const sizes = new Map(snapshot.blobs.map((part, index) => [index, part.descriptor[0]]))
      sizes.set(-1, snapshot.manifestBlob.descriptor[0])
      if (note) sizes.set(-2, note.descriptor[0])
      const report = transferByteProgress(sizes, (done, total) => this.progress(done === total ? '等待服务器确认' : '正在上传协作项目', done, total))
      s.assert(); signal.throwIfAborted()
      const requestKey = linkKey()
      const upload = () => this.api.request<Input>(prefix + project + '/upload-session', {
        method: 'POST', body: payload, key: requestKey, signal,
        onUploadFrame: async raw => {
          s.assert(); signal.throwIfAborted()
          if ((await localRules(s.root))?.hash !== snapshot.ignoreHash) throw new LinkError('PROJECT_CHANGED', '.collabignore 已修改，请重新提交')
          const frame = raw as { type: string; slots: number[]; items: Grant[] }
          if (frame?.type !== 'grants' || !Array.isArray(frame.slots) || !Array.isArray(frame.items) || !frame.slots.length || frame.slots.length > 4 || frame.slots.length !== frame.items.length) throw new LinkError('INVALID_RESPONSE','上传会话授权格式无效')
          await mapTransfers(frame.slots, signal, 4, async (slot, active) => {
            const part = slot === -1 ? snapshot.manifestBlob : slot === -2 ? note : snapshot.blobs[slot]
            const grant = frame.items[frame.slots.indexOf(slot)]
            if (!Number.isSafeInteger(slot) || seen.has(slot) || !part || slot >= 0 && grant?.objectId !== packId(project, part.descriptor)) throw new LinkError('INVALID_GRANT','云端授权与本地数据包不匹配')
            seen.add(slot)
            if (slot === -1 && (await uploadVersion(s.root,active)).revision !== snapshot.revision) throw new LinkError('PROJECT_CHANGED','工程在上传期间发生变化，请保存后重试')
            await s.objects.uploadPart(grant, part, active, offset => report(slot, offset))
            report(slot, part.descriptor[0])
          })
        }
      })
      const result = await upload().catch(async error => {
        if (!isLinkError(error) || error.code !== 'NETWORK' || signal.aborted) throw error
        s.assert(); seen.clear()
        return upload()
      })
      s.assert()
      if (identity) {
        if (result?.recordId !== identity.id || result.ownerId !== s.accountId) throw new LinkError('INVALID_RESPONSE','云端返回的提交标识无效')
        await this.clearDraft(s,input.requestId)
      } else {
        if (!linkId(result?.versionId)) throw new LinkError('INVALID_RESPONSE','云端返回的版本标识无效')
        s.state.baseVersionId = result.versionId
        s.state.baseRevision = snapshot.revision
      }
      // A receipt recovered from an earlier upload can refer to different random ciphertext.
      if (seen.size === sizes.size) s.state.packCache = snapshot.nextCache
      await s.save()
      return result
    } catch (error) {
      if (isLinkError(error) && error.code === 'PACK_CACHE_MISS') { s.state.packCache = {}; await s.save() }
      throw error
    } finally {
      key.fill(0)
      if (path.dirname(dir) === path.resolve(this.directory)) await fs.rm(dir, { recursive:true, force:true, maxRetries:3 }).catch(() => undefined)
    }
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
    if (item.contentType === type('task') && item.state.assigneeId) {
      try {
        const progress=await this.readRecord(s,'progress-'+item.recordId,'submission',String(item.state.assigneeId))
        if(progress.state.taskVersion===item.version){
          const detail=await this.hydrate(s,progress)
          value.content={...value.content,progressNote:text(detail.content?.body),progressAt:progress.updatedAt}
        }
      } catch(error) {if(!isLinkError(error)||error.code!=='RECORD_NOT_FOUND')throw error}
    }
    await s.save(); return value
  }
  private async submissionBase(s: Session, submitted: Manifest, signal: AbortSignal) {
    if (!submitted.baseVersionId) return undefined
    const base = await this.versionManifest(s,s.state.projectId!,submitted.baseVersionId,signal)
    if (!base || submitted.baseRevision && base.revision !== submitted.baseRevision) throw new LinkError('BASE_VERSION_MISSING','这份提交的基准版本已不可用，请作者重新同步并提交')
    return base
  }
  async review(root: string, id: string, ownerId: string, input: Input = {}): Promise<Input> {
    const s = await this.session(root), p = await this.project(s), signal = AbortSignal.timeout(120000)
    const submission = await this.readRecord(s, id, 'submission', ownerId)
    if (submission.contentType !== type('code')) throw new LinkError('INVALID_INPUT', '请选择文件提交')
    if (input.peers === true && typeof input.path === 'string') {
      const [submissions,decisions]=await Promise.all([this.records(s,'submission'),this.records(s,'shared')])
      const closed=new Set(decisions.filter(d=>d.contentType===type('decision') && ['accept','reject'].includes(String(d.state.decision))).map(d=>d.recordId))
      const pending=submissions.filter(d=>d.contentType===type('code') && !(d.ownerId===ownerId && d.recordId===id) && !closed.has(this.decisionId(d)))
        .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.ownerId.localeCompare(b.ownerId)||a.recordId.localeCompare(b.recordId))
      const offset=Math.max(0,Math.floor(Number(input.offset)||0)), batch=pending.slice(offset,offset+20)
      const rows=await mapTransfers(batch,signal,3,async(other,active)=>{
        try {
          const version=await this.manifest(s,text(other.state.manifestId)||other.objectIds[0],active)
          const base=await this.submissionBase(s,version,active)
          const path=input.path
          const after=version.files.find(f=>f.path===path),before=base?.files.find(f=>f.path===path)
          return after?.sha256===before?.sha256 ? undefined : {id:other.recordId,ownerId:other.ownerId,title:other.state.title}
        }catch(error){ if(isLinkError(error) && authErrors.has(error.code))throw error; return {id:other.recordId,ownerId:other.ownerId,title:other.state.title,error:(error as Error).message} }
      })
      return {peers:rows.filter(Boolean),checked:batch.length,total:pending.length,offset}
    }
    const manifest = await this.manifest(s, text(submission.state.manifestId) || submission.objectIds[0], signal)
    const baseline = await this.submissionBase(s,manifest,signal)
    const current = manifest.baseVersionId === p.currentVersionId ? baseline : await this.currentManifest(s,p,signal)
    const before = new Map(baseline?.entries.map(file => [file.path,file]))
    const after = new Map(manifest.entries.map(file => [file.path,file]))
    const head = new Map(current?.entries.map(file => [file.path,file]))
    const all = compareProjectVersions(baseline ?? versionOf([]),manifest).map(file => ({
      ...file, beforeSize: before.get(file.path)?.sizeBytes, afterSize: after.get(file.path)?.sizeBytes,
      overlap: head.get(file.path)?.sha256 !== file.before && head.get(file.path)?.sha256 !== file.after
    }))
    const search = text(input.search,240).toLowerCase()
    const matching = all.filter(f => (!input.conflictsOnly || f.overlap) && f.path.toLowerCase().includes(search))
    const offset = Math.max(0,Number(input.offset) || 0), page = matching.slice(offset,offset+100)
    const excerpts: Input[] = []
    let excerptBytes = 0
    const names = input.path ? all.filter(f => f.path === input.path) : input.filesOnly ? [] : page.slice(0,12)
    for (const file of names) {
      if (!input.path && Math.max(file.beforeSize ?? 0,file.afterSize ?? 0) > 24000) continue
      const [original, incoming] = await Promise.all([this.previewFile(s,before.get(file.path),signal),this.previewFile(s,after.get(file.path),signal)])
      const left = original.kind === 'text' ? original.text : undefined
      const right = incoming.kind === 'text' ? incoming.text : undefined
      excerptBytes += Buffer.byteLength(left ?? '') + Buffer.byteLength(right ?? '')
      if (!input.path && excerptBytes > 96000) break
      excerpts.push({path:file.path,before:left,after:right,binary:original.kind === 'unsupported' || incoming.kind === 'unsupported'})
    }
    let knowledgeBytes = 0
    return { submission,revision:manifest.revision,baseVersionId:manifest.baseVersionId,currentVersionId:p.currentVersionId,stale:manifest.baseVersionId !== p.currentVersionId,
      files:page,fileCount:all.length,matching:matching.length,offset,overlaps:all.filter(f=>f.overlap).length,filesTruncated:offset+page.length<matching.length,excerpts,
      knowledge: input.filesOnly || input.path ? [] : (s.state.knowledge ?? []).filter(note => (knowledgeBytes += Buffer.byteLength(note.content)) <= 20000) }
  }

  private async submittedProjectName(s: Session, base: Manifest | undefined, incoming: Manifest, signal: AbortSignal) {
    if (s.state.reviewedProjectName === undefined) {
      await this.capabilities(s)
    }
    if (!s.state.reviewedProjectName || !base) return
    const metadata = (manifest: Manifest) => manifest.entries.find(file => file.path === 'modmind.project.json')
    const before = metadata(base), after = metadata(incoming)
    if (!before || !after || before.sha256 === after.sha256) return
    const readName = async (file: typeof before) => {
      if (file.sizeBytes > 128 * 1024) return
      const pieces: Buffer[] = []
      for await (const piece of this.versionFile(s, file, signal)) pieces.push(piece)
      const record = JSON.parse(Buffer.concat(pieces).toString('utf8'))
      return typeof record?.name === 'string' ? record.name.trim() : undefined
    }
    const [oldName, newName] = await Promise.all([readName(before), readName(after)])
    if (oldName && newName && newName !== oldName) return newName.slice(0, 80)
  }

  private async receiveFiles(s: Session, item: RecordItem, input: Input, signal: AbortSignal, requestedName?: string) {
    const projectId = s.state.projectId!, epoch = await this.policy(s)
    const incomingId = text(item.state.manifestId) || item.objectIds[0]
    const incoming = await this.manifest(s,incomingId,signal)
    const base = await this.submissionBase(s,incoming,signal)
    const projectName = await this.submittedProjectName(s, base, incoming, signal) ?? requestedName
    const comment = text(input.comment)
    const note = comment ? await s.objects.putJson(projectId, { comment }, 'metadata', epoch, s.state.keys[epoch], [], s.state.objects, signal) : undefined
    const verified = new Set<string>()
    for (let attempt = 0; ; attempt++) {
      signal.throwIfAborted()
      const p = await this.project(s)
      if (requestedName && incoming.baseVersionId !== p.currentVersionId) throw new LinkError('REVIEW_HEAD_CHANGED', '正式版本已更新，请重新读取后同步改名')
      if (item.state.epoch !== epoch) throw new LinkError('PROJECT_KEY_REQUIRED','提交密钥已更新，请作者重新提交')
      let manifestId = incomingId, revision = incoming.revision
      const changed = compareProjectVersions(base ?? versionOf([]),incoming)
      const incomingFiles = new Map(incoming.entries.map(f=>[f.path,f]))
      const files = changed.flatMap(f=> { const entry=incomingFiles.get(f.path); return entry && !verified.has(entry.path) ? [entry] : [] })
      await this.transferFiles(files,f=>f.sizeBytes,signal,async(file,active,concurrency)=>{
        for await (const _chunk of this.versionFile(s,file,active,concurrency)) { /* verify only the submitted changes */ }
        verified.add(file.path)
      })
      if (incoming.baseVersionId !== p.currentVersionId) {
        const head = await this.currentManifest(s,p,signal)
        if (!head || !base) throw new LinkError('BASE_VERSION_MISSING','需要作者先同步初始版本')
        const merged = new Map(head.entries.map(f=>[f.path,f]))
        const originals = new Map(base.entries.map(f=>[f.path,f]))
        for (const change of changed) {
          const current = merged.get(change.path), proposal = incomingFiles.get(change.path)
          if (current?.sha256 === change.after) continue
          if (current?.sha256 !== change.before) {
            const [original,left,right] = await Promise.all([originals.get(change.path),current,proposal].map(f=>this.previewFile(s,f,signal)))
            const content = syncFilePreview(change.path,original,left,right).merged
            if (content === undefined) throw new LinkError('REVIEW_CONFLICT','需要处理冲突：'+change.path+'。请作者在本机变更审查中合并后重新提交。')
            const bytes = Buffer.from(content), file = mergedFile(change.path,content)
            const objects = bytes.length ? [await s.objects.put(projectId,bytes,'file',epoch,s.state.keys[epoch],[],s.state.objects,signal)] : []
            merged.set(change.path,{...file,objects})
          } else if (proposal) merged.set(change.path,proposal)
          else merged.delete(change.path)
        }
        const entries = [...merged.values()].sort((a,b)=>Buffer.compare(Buffer.from(a.path),Buffer.from(b.path)))
        const paths = new Set(entries.map(f=>f.path.toLowerCase()))
        if (paths.size !== entries.length || entries.some(f=>f.path.split('/').slice(0,-1).some((_,i,a)=>paths.has(a.slice(0,i+1).join('/').toLowerCase())))) throw new LinkError('REVIEW_CONFLICT','文件与目录的名称冲突，请作者同步后调整')
        const version = versionOf(entries.map(({path,sizeBytes,sha256})=>({path,sizeBytes,sha256})))
        const result = {...incoming,...version,entries,baseVersionId:p.currentVersionId,baseRevision:head.revision}
        checkBundle(result)
        revision=version.revision
        manifestId = revision === head.revision ? incomingId : (await this.manifestRef(s,result,epoch,signal)).objectId
      }
      try {
        return await s.request<Input>(prefix+projectId+'/review-submission',{ownerId:item.ownerId,recordId:item.recordId,recordVersion:item.version,decision:'accept',epoch,
          expectedPointer:p.pointerVersion,revision,manifestId,projectName,commentId:note?.objectId},'POST',signal)
      } catch (error) {
        if (!isLinkError(error) || error.code !== 'REVIEW_HEAD_CHANGED') throw error
        this.progress('队友已接收另一份提交，正在与最新版本合并')
        const jitter = Math.random() * Math.min(5000, 250 * 2 ** Math.min(attempt, 5))
        await delay(100 + jitter, undefined, { signal })
      }
    }
  }
  private requireSyncPlan(s: Session, id: unknown): SyncPlan {
    const manual = this.syncPlans.get(s)
    const plan = manual?.id === id ? manual : this.automaticPlans.get(s)
    if (!plan || plan.id !== id || plan.previousVersionId !== (s.state.baseVersionId ?? null) || plan.previousRevision !== s.state.baseRevision) {
      throw new LinkError('SYNC_REVIEW_STALE', '审查已过期，请重新比较本机和云端版本')
    }
    return plan
  }
  private async syncScope(s: Session, cloud: Manifest, signal: AbortSignal) {
    const local = await localRules(s.root)
    const file = cloud.entries.find(entry => entry.path === COLLAB_IGNORE)
    let incoming = local?.exclude
    if (file && file.sha256 !== local?.hash) {
      if (file.sizeBytes > IGNORE_LIMIT) throw new LinkError('INVALID_COLLAB_IGNORE', '云端 .collabignore 超过 64 KiB')
      const chunks: Buffer[] = []
      for await (const chunk of this.versionFile(s, file, signal)) chunks.push(chunk)
      incoming = rulesFrom(Buffer.concat(chunks))
    }
    const exclude = syncExclusion(cloud.files, local?.exclude, incoming)
    const version = await projectVersion(s.root, signal, false, exclude)
    if (version.files.find(entry => entry.path === COLLAB_IGNORE)?.sha256 !== local?.hash) throw new LinkError('PROJECT_CHANGED', '.collabignore 已修改，请重新比较')
    return { exclude, version }
  }
  async uploadPreview(root: string, input: Input) {
    const s = await this.session(root)
    this.requireSubmitPermission(await this.project(s))
    const version = await uploadVersion(s.root, AbortSignal.timeout(120000))
    s.assert()
    const search = text(input.search, 240).toLowerCase()
    const matches = version.files.filter(file => file.path.toLowerCase().includes(search))
    const offset = Math.min(Number.isSafeInteger(input.offset) ? Math.max(0, Number(input.offset)) : 0, matches.length)
    return { revision: version.revision, total: version.files.length, sizeBytes: version.sizeBytes, matching: matches.length,
      offset, files: matches.slice(offset, offset + 80), ignoreFile: COLLAB_IGNORE }
  }
  async syncPreview(root: string, input: Input, automatic=false): Promise<SyncPage> {
    const s = await this.session(root)
    let plan: SyncPlan
    if (input.reviewId !== undefined) plan = this.requireSyncPlan(s, input.reviewId)
    else {
      const p = await this.project(s), signal = AbortSignal.timeout(120000)
      const previousVersionId = s.state.baseVersionId ?? null, previousRevision = s.state.baseRevision
      const cloud = await this.currentManifest(s, p, signal)
      if (!cloud || !p.currentVersionId) throw new LinkError('NO_VERSION', '项目尚未发布正式版本')
      const { exclude, version: local } = await this.syncScope(s, cloud, signal)
      let base: ProjectVersion | undefined
      if (previousRevision === local.revision) base = local
      else if (previousRevision === cloud.revision) base = cloud
      else if (previousVersionId) {
        const original = await this.versionManifest(s, p.projectId, previousVersionId, signal)
        if (!previousRevision || original?.revision === previousRevision) base = original
      }
      s.assert()
      if (previousVersionId !== (s.state.baseVersionId ?? null) || previousRevision !== s.state.baseRevision) throw new LinkError('SYNC_REVIEW_STALE', '同步状态已更新，请重新审查')
      if (base && exclude) {
        const files = base.files.filter(file => !exclude(file.path, false))
        if (files.length !== base.files.length) base = { ...base, ...versionOf(files) }
      }
      plan = { exclude, id: linkKey(), versionId: p.currentVersionId, previousVersionId, previousRevision, cloud, local, base, rows: syncRows(base, local, cloud) }
      const plans = automatic ? this.automaticPlans : this.syncPlans
      plans.set(s, plan)
    }
    const conflicts = plan.rows.filter(file => file.kind === 'conflict')
    const conflictCloudBytes = conflicts.reduce((sum, file) => sum + (file.cloud ?? 0), 0)
    const suggestedCloudBytes = plan.rows.reduce((sum, file) => sum + (file.kind === 'cloud' ? file.cloud ?? 0 : 0), 0)
    const match = typeof input.search === 'string' ? input.search.toLowerCase() : ''
    const files = plan.rows.filter(file => (input.conflictsOnly !== true || file.kind === 'conflict') && file.path.toLowerCase().includes(match))
    const offset = Math.min(Number.isSafeInteger(input.offset) ? Math.max(0, Number(input.offset)) : 0, files.length), limit = 80
    return { reviewId: plan.id, baseKnown: Boolean(plan.base), files: files.slice(offset, offset + limit), matching: files.length, total: plan.rows.length, conflicts: conflicts.length, conflictCloudBytes, suggestedCloudBytes, offset, limit }
  }
  private async *versionFile(s: Session, file: Manifest['entries'][number], signal: AbortSignal, blockConcurrency = 1, onBytes?: (id: string, offset: number) => void) {
    const hash = createHash('sha256'); let size = 0
    const get = (ref: Ref, task: AbortSignal) => s.objects.get(s.state.projectId!, ref, s.state.keys, task, onBytes)
    for (let start = 0; start < file.objects.length; start += blockConcurrency) {
      signal.throwIfAborted()
      const chunks = await mapTransfers(file.objects.slice(start, start + blockConcurrency), signal, blockConcurrency, get)
      for (const bytes of chunks) {
        size += bytes.length
        if (size > file.sizeBytes) throw new LinkError('INVALID_OBJECT', '文件大小超出声明')
        hash.update(bytes)
        yield bytes
      }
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
    if (p.currentVersionId !== plan.versionId || (await projectVersion(s.root, signal, false, plan.exclude)).revision !== plan.local.revision) throw new LinkError('SYNC_REVIEW_STALE', '本机或云端版本已修改，请重新审查')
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
        const selected = [...result.values()]
        const report = this.incomingProgress('准备审查后的项目文件', selected.filter(item => item.source === 'cloud').map(item => remote.get(item.file.path)!))
        await this.transferFiles(selected, item => item.file.sizeBytes, signal, async (item, active, blockConcurrency) => {
          const target = path.join(stage, item.file.path)
          await fs.mkdir(path.dirname(target), { recursive: true })
          if (item.source === 'cloud') await pipeline(this.versionFile(s, remote.get(item.file.path)!, active, blockConcurrency, report), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: active })
          else if (item.source === 'text') await fs.writeFile(target, item.text!, { flag: 'wx', mode: 0o600 })
          else await this.copyReviewFile(s, item.file, target)
        })
        const version = await projectVersion(stage, signal, true)
        if (version.files.length !== result.size || version.files.some(file => file.sha256 !== result.get(file.path)?.file.sha256)) throw new LinkError('SYNC_REVIEW_STALE', '审查暂存的文件已变化，请重新比较')
        const manifestBytes = await readLinkProjectFile(stage, PROJECT_MANIFEST)
        if (sha256(manifestBytes) !== result.get(PROJECT_MANIFEST)!.file.sha256) throw new LinkError('INVALID_PROJECT', '审查结果的项目清单无效')
        const manifest = JSON.parse(manifestBytes.toString('utf8')) as Input
        const bundle = checkBundle({ ...version, format: PROJECT_LINK_FORMAT, projectId: String(manifest.projectId), baseRevision: plan.local.revision, conversations: [] })
        await this.checkSyncTarget(s, plan, signal)
        this.progress('应用审查结果并保留恢复点')
        recovery = await applyLinkBundle(s.root, stage, bundle, signal, plan.exclude)
        revision = version.revision
      } else await this.checkSyncTarget(s, plan, signal)
      s.state.baseRevision = plan.cloud.revision; s.state.baseVersionId = plan.versionId; s.state.recovery = recovery; await s.save()
      this.syncPlans.delete(s); this.automaticPlans.delete(s)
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
    if (latest.currentVersionId !== plan.versionId || (await projectVersion(s.root, signal, false, plan.exclude)).revision !== plan.local.revision) throw new LinkError('SYNC_REVIEW_STALE', '本机或云端版本已修改，请重新审查')
    s.assert(); this.assertMutable(s.root); signal.throwIfAborted()
  }
  async desktopOverview(root: string, cached: boolean) {
    const overview = await this.overview(root, cached)
    if (!overview.project) return { ...overview, accountName: this.api.profile?.username }
    const s = await this.session(root)
    if (s.accountId !== overview.accountId || s.state.projectId !== overview.project.projectId) throw new LinkError('DEVICE_CHANGED', '协作账号或项目已切换')
    return { ...overview, drafts: s.state.drafts }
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
      const controller = new AbortController()
      this.controller = controller
      this.transfer = { id: linkKey(), operation: String(input.operation), status: 'running', phase: '准备中', done: 0, total: 0, progressUnit: 'bytes' }
      const transfer = this.transfer
      this.changed()
      const direction = input.operation === 'submit' || input.operation === 'publishInitial' ? 'upload' : input.operation === 'pull' ? 'download' : 'sync'
      void this.trackTransfer(path.basename(s.root), direction, '正在准备协作文件', controller.signal, controller,
        () => this.execute(root, input, controller.signal)).then(result => {
        transfer.status = 'succeeded'; transfer.result = result as Input; transfer.phase = '已完成'; transfer.done = transfer.total
      }, error => {
        transfer.status = controller.signal.aborted ? 'cancelled' : 'failed'
        transfer.error = (error as Error).message
        transfer.errorCode = (error as LinkError).code
        transfer.phase = transfer.status === 'cancelled' ? '已取消' : '操作失败'
      }).finally(() => { this.writing = false; this.changed(); void s.objects.prune().catch(() => undefined) })
      return transfer
    }
    try {
      const signal = AbortSignal.timeout(120000)
      const work = () => this.execute(root, input, signal)
      if (input.operation === 'submitProposal') return await this.trackTransfer(path.basename(root), 'upload', '正在上传协作提交', signal, undefined, work)
      return await work()
    } finally { this.writing = false; this.changed() }
  }
  private async execute(root: string, input: Input, signal: AbortSignal): Promise<unknown> {
    const s = await this.session(root), operation = String(input.operation)
    if (operation === 'detach') {
      const projectId = s.state.projectId
      if (!projectId) throw new LinkError('NOT_LINKED', '本机工程尚未关联协作项目')
      s.assert()
      delete s.state.projectId; delete s.state.epoch; delete s.state.initializing
      delete s.state.baseVersionId; delete s.state.baseRevision
      s.state.overview = undefined
      s.state.hydrated = {}
      s.state.requests = {}
      s.state.objects = {}
      await s.save()
      return { projectId, detached: true }
    }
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
      await this.rememberBinding(s)
      try { await this.initializeProject(s, p, signal) }
      catch (error) {
        s.assert()
        if (isLinkError(error) && authErrors.has(error.code)) throw error
        return { projectId: p.projectId, initializing: true, warning: '项目已创建，初始化尚未完成：' + (error as Error).message }
      }
      return { projectId: p.projectId, initializing: false }
    }
    if (operation === 'reconnect') {
      if (s.state.projectId && input.id && input.id !== s.state.projectId) throw new LinkError('ALREADY_LINKED', '本机工程已关联其他协作项目')
      const bundle = input.bundle ? await this.decodeAccess(s, input.bundle, signal, s.state.projectId || text(input.id)) : undefined
      const projectId = text(input.id) || bundle?.projectId
      if (!projectId) throw new LinkError('PROJECT_REQUIRED', '请选择团队项目或粘贴邀请链接')
      if (bundle && bundle.projectId !== projectId) throw new LinkError('PROJECT_CHANGED', '这份邀请属于另一个团队项目')
      if (s.state.projectId && s.state.projectId !== projectId) throw new LinkError('ALREADY_LINKED', '本机工程已关联其他协作项目')
      const project = bundle ? await this.acceptAccess(s, bundle, signal) : await this.readMembership(s, projectId, signal)
      const account = await this.session()
      const policy = unwrap<RecordItem>(await s.request(prefix + project.projectId + '/records/key-policy?scope=shared', undefined, 'GET', signal), 'record')
      const epoch = text(policy.state.epoch)
      const saved = account.state.checkouts?.[project.projectId]
      let keys = s.state.keys
      if (!keys[epoch] && saved) {
        const owner = JSON.stringify([this.api.origin, s.accountId, this.api.identity!.deviceId])
        const previous = await this.loadSession(sha256(owner + '\0' + saved.root), saved.root, owner, s.accountId)
        if (previous.state.projectId === project.projectId) keys = previous.state.keys
      }
      if (!keys[epoch]) {
        const access = bundle ?? await this.receiveDeviceRecovery(account, project.projectId, epoch, signal)
        if (access?.projectId !== project.projectId || !access.keys[epoch]) throw new LinkError('PROJECT_KEY_REQUIRED', '需要此项目当前的访问密钥包或原邀请')
        keys = access.keys
      }
      s.assert()
      Object.assign(s.state, { projectId: project.projectId, epoch, keys, overview: undefined })
      await s.save()
      await this.rememberBinding(s)
      return { projectId: project.projectId }
    }
    if (operation === 'import') {
      const bundle = await this.decodeAccess(s, input.bundle, signal, s.state.projectId)
      if (s.state.projectId && s.state.projectId !== bundle.projectId) throw new LinkError('ALREADY_LINKED', '本机工程已经连接另一个协作项目')
      const p = await this.acceptAccess(s, bundle, signal)
      s.state.projectId = p.projectId; s.state.keys = { ...s.state.keys, ...bundle.keys }; s.state.epoch = bundle.epoch; await s.save(); await this.rememberBinding(s); await this.syncJoinedPhoto(s, p); return { projectId: p.projectId }
    }
    if (operation === 'submit' || operation === 'publishInitial') {
      const upload = { ...input, requestId: input.requestId ?? linkKey() }
      try { return await this.packedUpload(s, operation, upload, signal) }
      catch (error) {
        if (!isLinkError(error) || error.code !== 'PACK_CACHE_MISS') throw error
        return this.packedUpload(s, operation, upload, signal)
      }
    }
    const reviewing = operation === 'accept' || operation === 'decision'
    if (reviewing && s.state.independentTransfers === undefined) await this.capabilities(s)
    const modernReview = reviewing && s.state.independentTransfers
    const p = await this.project(s, !modernReview && ['invite', 'invitations', 'keyBundle', 'task', 'knowledge', 'deleteKnowledge', 'decision', 'accept', 'publishInitial', 'member', 'removeMember', 'revokeInvitation', 'collect'].includes(operation))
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
    if (operation === 'invite' || operation === 'keyBundle' || operation === 'recoveryBundle') {
      const epoch = await this.policy(s)
      let invitation: Input | undefined
      if (operation === 'invite') {
        if (!['reader', 'contributor', 'manager'].includes(String(input.role))) throw new LinkError('INVALID_INPUT', '请选择有效成员角色')
        if (input.shortLink === true && (await this.capabilities(s)).shortInvites === true) {
          const bundle = encodeAccessBundle(this.api.origin, { projectId: p.projectId, keys: s.state.keys, epoch })
          const { url, lookup, sealed } = sealInvitation(this.api.origin, p.projectId, bundle)
          const created = await s.request<{ invitationId: string; expiresAt: string }>(prefix + p.projectId + '/short-invitations', {
            lookup, sealed, role: input.role, capacity: input.capacity ?? 1,
            ...(text(input.recipientUserId) ? { recipientUserId: text(input.recipientUserId, 128) } : {})
          }, 'POST', signal)
          return { ...created, bundle: `我邀请你在 ModMind 跟我一起制作《${p.name}》！\n点击加入协作：${url}` }
        }
        if (input.capacity !== undefined) {
          if (text(input.recipientUserId) || input.role === 'manager') throw new LinkError('INVALID_INPUT', '群邀请仅支持只读或协作成员')
          const group = await makeGroup(s.request, prefix + p.projectId, String(input.role), Number(input.capacity), signal)
          const bundle = encodeAccessBundle(this.api.origin, { projectId: p.projectId, keys: s.state.keys, epoch, tokens: group.tokens })
          return { bundle, invitationId: group.id, expiresAt: group.expiresAt }
        }
        invitation = unwrap<Input>(await s.request(prefix + p.projectId + '/invitations', { role: input.role, ...(text(input.recipientUserId) ? { recipientUserId: text(input.recipientUserId, 128) } : {}), expiresIn: 86400 }, 'POST', signal), 'invitation')
      }
      const token = invitation?.token
      if (invitation && (typeof token !== 'string' || !token || token.length > 512)) throw new LinkError('INVALID_RESPONSE', '云端返回的邀请不完整')
      const bundle = encodeAccessBundle(this.api.origin, { projectId: p.projectId, keys: s.state.keys, epoch, token: typeof token === 'string' ? token : undefined })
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
      await s.request(prefix + p.projectId + '/records/key-policy', { scope: 'shared', expectedVersion: policy.version, contentType: type('key-policy'), state: { ...policy.state, epoch }, objectIds: [] }, 'PUT', signal)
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
      return this.putRecord(s, 'progress-' + task.recordId, 'submission', type('progress'), { taskId: task.recordId, taskVersion: task.version, status: String(input.status) }, text(input.comment,1200) ? {body:text(input.comment,1200)} : undefined, existing?.version ?? 0, signal)
    }
    if (operation === 'reviewPolicy') {
      await this.project(s,true)
      const policy = await this.readRecord(s,'key-policy')
      if (typeof input.enabled !== 'boolean') throw new LinkError('INVALID_INPUT','请选择互审方式')
      return s.request(prefix+p.projectId+'/records/key-policy',{scope:'shared',expectedVersion:policy.version,contentType:policy.contentType,state:{...policy.state,peerReview:input.enabled},objectIds:policy.objectIds},'PUT',signal)
    }
    if (operation === 'autoSyncPolicy') {
      if (typeof input.enabled !== 'boolean') throw new LinkError('INVALID_INPUT','请选择同步方式')
      s.state.autoSync=input.enabled; await s.save(); return { enabled:input.enabled }
    }
    if (operation === 'decision') {
      const item = await this.readRecord(s, recordId(input.id), 'submission', text(input.ownerId))
      if (item.version !== input.expectedVersion) throw new LinkError('VERSION_CONFLICT', '你审查期间这份提交又有新版本，请重新打开后再审查')
      const decision = String(input.decision)
      if (!submittedTypes.includes(item.contentType) || !['accept', 'reject'].includes(decision) || (decision === 'accept' && item.contentType === type('code'))) throw new LinkError('INVALID_INPUT', '请选择有效审查操作')
      if (modernReview && item.contentType === type('code') && decision === 'reject') {
        const epoch = await this.policy(s)
        const ref = text(input.comment) ? await s.objects.putJson(p.projectId,{comment:text(input.comment)},'metadata',epoch,s.state.keys[epoch],[],s.state.objects,signal) : undefined
        return s.request(prefix+p.projectId+'/review-submission',{ownerId:item.ownerId,recordId:item.recordId,recordVersion:item.version,decision,epoch,expectedPointer:p.pointerVersion,commentId:ref?.objectId},'POST',signal)
      }
      if (p.role !== 'manager') throw new LinkError('PROJECT_PERMISSION_DENIED','该提议需要项目管理权限')
      if (decision === 'accept') return this.acceptProposal(s, item, input, signal)
      if ((await this.records(s, 'shared')).some(r => r.recordId === this.decisionId(item))) throw new LinkError('ALREADY_REVIEWED', '这份提交已被处理，重新打开列表即可看到最新结果')
      return this.putRecord(s, this.decisionId(item), 'shared', type('decision'), { ...this.target(item), decision }, { comment: text(input.comment) }, 0, signal)
    }
    if (operation === 'accept') {
      const item = await this.readRecord(s, recordId(input.id), 'submission', text(input.ownerId))
      if (item.version !== input.expectedVersion || item.contentType !== type('code')) throw new LinkError('VERSION_CONFLICT', '提交已更新，请重新审查')
      if (modernReview) return this.receiveFiles(s,item,input,signal)
      const manifest = await this.manifest(s, text(item.state.manifestId) || item.objectIds[0], signal)
      if (manifest.baseVersionId !== p.currentVersionId) {
        const formal = (await this.list<Input>(s, prefix + p.projectId + '/versions')).find(v => v.versionId === p.currentVersionId)
        if (formal?.revision !== manifest.revision) throw new LinkError('VERSION_CONFLICT', '正式版本已经更新，请先同步后重新提交')
      }
      const claim = await this.claim(s, item, signal)
      if (claim.state.decision === 'accept') return { alreadyCompleted: true, versionId: claim.state.versionId }
      const report = this.incomingProgress('校验提交文件', manifest.entries)
      await this.transferFiles(manifest.entries, file => file.sizeBytes, signal, async (file, active, blockConcurrency) => {
        for await (const _chunk of this.versionFile(s, file, active, blockConcurrency, report)) { /* Consume through the final hash check. */ }
      })
      const epoch = await this.policy(s)
      if (manifest.kind === 'modmind.collaboration.v2' && epoch !== item.state.epoch) throw new LinkError('PROJECT_KEY_REQUIRED', '项目密钥已轮换，请作者使用新密钥重新提交')
      const ref = manifest.kind === 'modmind.collaboration.v2'
        ? await s.objects.metadata(p.projectId, text(item.state.manifestId) || item.objectIds[0], epoch, signal)
        : await this.manifestRef(s, manifest, epoch, signal)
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
      const manifest = await this.currentManifest(s, p, signal)
      if (!manifest) throw new LinkError('NO_VERSION', '项目尚未发布正式版本')
      const { exclude, version: before } = await this.syncScope(s, manifest, signal)
      if (before.revision === manifest.revision) { s.state.baseRevision = manifest.revision; s.state.baseVersionId = p.currentVersionId; await s.save(); return { revision: manifest.revision, versionId: p.currentVersionId } }
      if (s.state.baseRevision && before.revision !== s.state.baseRevision) {
        const base = exclude && s.state.baseVersionId ? await this.versionManifest(s, p.projectId, s.state.baseVersionId, signal) : undefined
        if (!base || !exclude || base.revision !== s.state.baseRevision || before.revision !== versionOf(base.files.filter(file => !exclude(file.path, false))).revision) {
          throw new LinkError('LOCAL_CHANGES', '本机有未提交修改，请先提交或保存到独立副本后再同步')
        }
      }
      if (!s.state.baseRevision && input.confirmReplace !== true) throw new LinkError('CONFIRM_REQUIRED', '首次同步会替换受版本管理的本机文件，请确认')
      const stage = await fs.mkdtemp(path.join(this.directory, 'receive-'))
      try {
        const space = await fs.statfs(stage)
        if (space.bavail * space.bsize < manifest.sizeBytes + 16 * 1024 ** 2) throw new LinkError('DISK_FULL', '电脑没有足够空间接收工程')
        const localFiles = new Map(before.files.map(file => [file.path, file]))
        const needsDownload = (file: Manifest['entries'][number]) => {
          const local = localFiles.get(file.path)
          return local?.sha256 !== file.sha256 || local.sizeBytes !== file.sizeBytes
        }
        const report = this.incomingProgress('下载并校验项目文件', manifest.entries.filter(needsDownload))
        await this.transferFiles(manifest.entries, file => file.sizeBytes, signal, async (file, active, blockConcurrency) => {
          if (file.sizeBytes > COLLABORATION_BLOCK_BYTES * 64) throw new LinkError('INVALID_OBJECT', '项目文件大小超出限制')
          const target = path.join(stage, file.path)
          await fs.mkdir(path.dirname(target), { recursive: true })
          if (needsDownload(file)) await pipeline(this.versionFile(s, file, active, blockConcurrency, report), createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal: active })
          else await this.copyReviewFile(s, file, target)
        })
        const project = JSON.parse((await readLinkProjectFile(stage, PROJECT_MANIFEST)).toString()) as Input
        if (project.projectId !== manifest.projectId) throw new LinkError('INVALID_BUNDLE', '工程标识与交接清单不一致')
        const bundle = { ...manifest, baseRevision: before.revision }
        s.assert(); this.assertMutable(s.root)
        const latest = await this.project(s)
        if (latest.currentVersionId !== p.currentVersionId) throw new LinkError('VERSION_CONFLICT', '下载期间正式版本已更新，请重新同步')
        this.progress('应用文件并保留恢复点')
        const recovery = await applyLinkBundle(s.root, stage, bundle, signal, exclude)
        s.state.baseRevision = manifest.revision; s.state.baseVersionId = p.currentVersionId; s.state.recovery = recovery; await s.save()
        return { recovery, revision: manifest.revision, versionId: p.currentVersionId, projectChanged: true, project: await this.applied?.(s.root) }
      } finally { await fs.rm(stage, { recursive: true, force: true }); await s.objects.prune() }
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
  isBusy() { return this.writing && !this.backgroundRestore }
  dispose() { this.disposed = true; this.controller?.abort(); this.sessions.clear() }
}
