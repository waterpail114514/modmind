import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { LinkExchangeView, LinkPackagePreview, LinkProjectTransfer, LinkReceivedPreview, LinkSessionView, LinkSpaceView, LinkStorageVersionView } from '../shared/deviceLink'
import type { ProjectInfo } from '../shared/types'
import { LinkApi, LinkError, linkId, linkKey, linkPage, sha256, writeLinkFile } from './linkApi'
import { LinkObjects, linkEntity, STORAGE_LIMIT, storageKey, TRANSFER_LIMIT, type LinkObject } from './linkObjects'
import { compareProjectVersions, exportProjectBundle, PROJECT_LINK_FORMAT, PROJECT_MANIFEST, projectVersion, receiveProjectBundle, type PortableConversation, type ProjectBundle } from './linkProjectFiles'
import { ensureLinkProjectId, LinkProjectJobs, visibleLinkHistory } from './linkProjectJobs'
import type { LinkJob, LinkRun, LinkWorkbench } from './linkWorkbench'
import type { LinkArtifact } from './linkArtifacts'
import { copyProjectDirectory } from './projectStorage'
import { cloudSpace } from '../shared/cloudStorage'
import { applyLinkBundle } from './linkApply'
import { appendProjectBatch, checkProjectDownloadBudget, PROJECT_ARCHIVE_LIMIT, PROJECT_BATCH_FORMAT, PROJECT_TRANSFER_TIMEOUT,
  projectBatchCipherBytes, projectBatchHeader, projectBatchKey, projectBatchLength, projectCipherBytes, retryProjectBatch } from './linkProjectBatches'

interface Session extends LinkSessionView {
  sessionId?: string
  state?: string
  baseRevision: string
  createdAt?: string
  sourceCapabilities?: { formats?: string[] }
  negotiated?: { formats?: string[]; transports?: string[] }
}

type Objects = (LinkObject & { objectId?: string; id?: string; index?: number; status?: string; state?: string })[]
interface Transfer {
  id: string
  transferId?: string
  sourceDeviceId: string
  targetDeviceId: string
  sessionId: string
  projectId: string
  objects: Objects
  status: string
  state?: string
  expiresAt?: string
  appliedAt?: string
}
interface StorageVersion extends LinkStorageVersionView {
  versionId?: string
  state?: string
  objects: Objects
}
interface Prepared {
  summary: LinkPackagePreview
  projectId: string
  baseRevision: string | null
  sessionId?: string
  targetDeviceId?: string
  transferId?: string
  storageVersionId?: string
  action?: 'handoff' | 'private' | 'backup'
  storage?: { keyFingerprint: string; retentionDays?: number }
}
interface Received {
  bundle: ProjectBundle
  source: 'handoff' | 'storage'
  stage: string
  name: string
  transferId?: string
  installed?: string
}

function byteCount(value: unknown): number | undefined {
  const count = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

interface ExchangeHost {
  jobs: LinkProjectJobs
  transferError?(error: unknown): void
  projectParent(): Promise<string>
  allocate(folder: string): Promise<string>
  install(directory: string): Promise<ProjectInfo>
  assertCanApply(project: ProjectInfo): void
}

const capabilities = { version: 1, formats: [PROJECT_LINK_FORMAT], transports: ['ros'], maxFileBytes: TRANSFER_LIMIT, maxTotalBytes: TRANSFER_LIMIT }
const batchCapabilities = { ...capabilities, formats: [...capabilities.formats, PROJECT_BATCH_FORMAT] }
const ARTIFACT_FORMAT = 'modmind.artifact.v1'
const PHONE_SEND = 'modmind.project-push.v1'
const PHONE_PULL = 'modmind.project-pull.v1'
const liveSession = new Set(['offered', 'pending', 'requested', 'ready'])
const transferable = new Set(['uploaded', 'verified', 'ready', 'complete', 'available'])
const DIRECTORY_TTL = 24 * 60 * 60_000
const MAX_PACKAGES = 12
const revision = (value: string) => /^sha256-[0-9a-f]{64}$/.test(value)
const packageName = /^[a-f0-9-]{36}$/
const receivedName = /^receive-[a-f0-9]{24}$/
const artifactName = /^artifact-[a-f0-9]{32}$/

function safeId(value: string): string {
  if (!linkId(value)) throw new LinkError('INVALID_ID', '联动记录标识无效')
  return value
}

function sessionOf(value: unknown): Session {
  const entry = linkEntity<Session>(value, 'session')
  return { ...entry, id: safeId(entry?.id ?? entry?.sessionId!), status: entry.state ?? entry.status }
}

function transferOf(value: unknown): Transfer {
  const entry = linkEntity<Transfer>(value, 'transfer')
  return { ...entry, id: safeId(entry?.id ?? entry?.transferId!), status: entry.state ?? entry.status, objects: normalizeObjects(entry.objects) }
}

function versionOf(value: unknown): StorageVersion {
  const entry = linkEntity<StorageVersion>(value, 'version')
  return { ...entry, id: safeId(entry?.id ?? entry?.versionId!), status: entry.state ?? entry.status, objects: normalizeObjects(entry.objects) }
}

function normalizeObjects(objects: Objects): Objects {
  return Array.isArray(objects) ? objects.map(item => ({
    ...item, sizeBytes: byteCount(item.sizeBytes) ?? -1, status: item.state ?? item.status
  })) : []
}

function displayVersion(value: StorageVersion): LinkStorageVersionView {
  const { id, kind, projectId, revision, label, status, expiresAt, createdAt } = value
  const sizeBytes = byteCount(value.sizeBytes) ?? value.objects?.reduce((total, object) => total + (byteCount(object.sizeBytes) ?? 0), 0) ?? 0
  return { id, kind, projectId, revision, label, status, expiresAt, createdAt, sizeBytes }
}

export class LinkExchange {
  private active?: AbortController
  private progress?: LinkExchangeView['progress']
  private objects: LinkObjects
  private phoneTransfer?: { view: LinkProjectTransfer; controller: AbortController; close(): void }
  private handled = new Map<string, number>()

  constructor(private readonly api: LinkApi, private readonly roster: LinkWorkbench, private readonly directory: string, private readonly host: ExchangeHost) {
    this.objects = new LinkObjects(api)
  }

  getProgress(): LinkExchangeView['progress'] { return this.progress }
  getPhoneTransfer(): LinkProjectTransfer | null { return this.phoneTransfer?.view ?? null }
  stop(): void { this.active?.abort(new LinkError('STOPPED', '已暂停，可恢复原传输')) }

  cancelPhoneTransfer(id: string): void {
    if (this.phoneTransfer?.view.id === id) {
      this.phoneTransfer.controller.abort()
      this.phoneTransfer.close()
    }
  }

  async pollPhoneTransfers(signal: AbortSignal, changed: (value: LinkProjectTransfer | null) => void): Promise<void> {
    if (this.phoneTransfer || this.active || !this.api.identity) return
    const me = this.api.identity.deviceId
    const page = linkPage<unknown>(await this.api.request('/sessions?limit=20', { signal }), 'sessions')
    const session = page.items.map(sessionOf).find(item => item.targetDeviceId === me &&
      item.status === 'offered' && Date.parse(item.expiresAt ?? '') > Date.now() && !this.handled.has(item.id) &&
      item.sourceCapabilities?.formats?.some(format => format === PHONE_SEND || format === PHONE_PULL))
    if (!session) return
    for (const [id, expires] of this.handled) if (expires <= Date.now()) this.handled.delete(id)
    this.handled.set(session.id, Date.parse(session.expiresAt!))
    const controller = new AbortController()
    const direction = session.sourceCapabilities!.formats!.includes(PHONE_PULL) ? 'send' : 'receive'
    const view: LinkProjectTransfer = { id: session.id, direction }
    this.phoneTransfer = { view, controller, close: () => changed(null) }
    changed(view)
    void this.runPhoneTransfer(session, direction, AbortSignal.any([signal, controller.signal, AbortSignal.timeout(PROJECT_TRANSFER_TIMEOUT)]), changed)
      .finally(() => { this.phoneTransfer = undefined; changed(null) })
  }

  private async runPhoneTransfer(session: Session, direction: LinkProjectTransfer['direction'], signal: AbortSignal,
    changed: (value: LinkProjectTransfer | null) => void): Promise<void> {
    let packageId: string | undefined
    let replyId: string | undefined
    let transferId: string | undefined
    const abort = () => this.stop()
    signal.addEventListener('abort', abort, { once: true })
    const monitor = new AbortController()
    const watchSignal = AbortSignal.any([signal, monitor.signal])
    let cancelledByPeer = false
    let finished = false
    const cancelWatch = (async () => {
      while (!watchSignal.aborted) {
        try {
          await delay(1300, undefined, { signal: watchSignal })
          const current = await this.getSession(session.id, watchSignal)
          if (!liveSession.has(current.status)) {
            cancelledByPeer = true
            this.phoneTransfer?.controller.abort()
            this.phoneTransfer?.close()
            return
          }
        } catch { /* The next poll can recover from a brief connection interruption. */ }
      }
    })()
    try {
      const ready = await this.acceptHandoff(session.id, true)
      const batches = ready.negotiated?.formats?.includes(PROJECT_BATCH_FORMAT) === true
      signal.throwIfAborted()
      if (direction === 'send') {
        const project = await this.host.jobs.find(session.projectId)
        if (!project) throw new LinkError('PROJECT_NOT_FOUND', '电脑上的项目已移除')
        const view = this.phoneTransfer?.view
        if (view) { view.project = project.name; changed({ ...view }) }
        const item = await this.prepare(session.projectId, [], undefined, batches ? PROJECT_ARCHIVE_LIMIT : TRANSFER_LIMIT - 160, signal)
        packageId = item.id
        signal.throwIfAborted()
        const reply = await this.beginHandoff(item.id, session.sourceDeviceId, 'r.' + sha256(session.id).slice(0, 20), batches)
        replyId = reply.id
        signal.throwIfAborted()
        let current: Session
        for (;;) {
          current = await this.getSession(reply.id, signal)
          if (current.status === 'ready') break
          if (!liveSession.has(current.status)) throw new LinkError('TRANSFER_CANCELLED', '传输已取消')
          await delay(950, undefined, { signal })
        }
        if (batches) {
          await this.operation(local => this.sendProjectBatches(current, item, AbortSignal.any([local, signal])))
          finished = true
          return
        }
        const sent = await this.uploadHandoff(item.id)
        transferId = sent.transferId
        for (;;) {
          const result = transferOf(await this.api.request('/transfers/' + transferId, { signal }))
          if (result.appliedAt || ['applied', 'completed'].includes(result.status)) break
          if (['cancelled', 'expired', 'revoked', 'failed'].includes(result.status)) throw new LinkError('TRANSFER_CANCELLED', '传输已取消')
          await delay(1200, undefined, { signal })
        }
      } else {
        if (batches) {
          const preview = await this.operation(local => this.receiveProjectBatches(ready, AbortSignal.any([local, signal])))
          packageId = preview.id
          signal.throwIfAborted()
          await this.installCopy(preview.id, signal)
          finished = true
          return
        }
        for (;;) {
          const page = linkPage<unknown>(await this.api.request('/transfers?limit=30', { signal }), 'transfers')
          const incoming = page.items.map(transferOf).find(item => item.sessionId === session.id &&
            item.sourceDeviceId === session.sourceDeviceId && item.targetDeviceId === session.targetDeviceId &&
            item.projectId === session.projectId && transferable.has(item.status))
          if (incoming) { transferId = incoming.id; break }
          await delay(1200, undefined, { signal })
        }
        signal.throwIfAborted()
        const preview = await this.receiveHandoff(session.id, transferId)
        packageId = preview.id
        signal.throwIfAborted()
        await this.installCopy(preview.id, signal)
      }
      finished = true
    } catch (error) {
      if (!signal.aborted) this.host.transferError?.(error)
      // The originating phone observes the closed session and stops its own work.
    } finally {
      monitor.abort()
      await cancelWatch
      signal.removeEventListener('abort', abort)
      if (!finished) {
        if (replyId) await this.cancelHandoff(replyId, transferId).catch(() => undefined)
        if (!cancelledByPeer) await this.cancelHandoff(session.id, direction === 'receive' ? transferId : undefined).catch(() => undefined)
      }
      if (packageId) await this.removeLocal(packageId).catch(() => undefined)
    }
  }

  private root(): string {
    const identity = this.api.identity
    if (!identity) throw new LinkError('NOT_ENROLLED', '请先登记这台电脑')
    return path.join(this.directory, sha256([this.api.origin, identity.accountId, identity.deviceId].join('\n')))
  }

  private async operation<T>(run: (signal: AbortSignal) => Promise<T>, transferSignal?: AbortSignal): Promise<T> {
    transferSignal?.throwIfAborted()
    if (this.active) throw new LinkError('TRANSFER_BUSY', '请先完成或暂停当前文件操作')
    const controller = new AbortController()
    this.active = controller
    this.progress = undefined
    try { return await run(transferSignal ? AbortSignal.any([controller.signal, transferSignal]) : controller.signal) }
    finally { if (this.active === controller) this.active = undefined }
  }

  private setProgress = (done: number, total: number) => { this.progress = { done, total } }

  private async read<T>(file: string): Promise<T> {
    return JSON.parse(this.api.seal.decrypt(await fs.readFile(file))) as T
  }

  private async save(file: string, value: object): Promise<void> {
    await writeLinkFile(file, this.api.seal.encrypt(JSON.stringify(value)))
  }

  private async cacheFolder(id: string): Promise<string> {
    const root = this.root()
    await fs.mkdir(root, { recursive: true, mode: 0o700 })
    const target = path.join(root, safeId(id))
    let retained = 0
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === id ||
          !(packageName.test(entry.name) || receivedName.test(entry.name) || artifactName.test(entry.name))) continue
      const candidate = path.join(root, entry.name)
      const info = await fs.lstat(candidate)
      if (!info.isSymbolicLink() && Date.now() - info.mtimeMs > DIRECTORY_TTL) await fs.rm(candidate, { recursive: true, force: true })
      else retained++
    }
    const existing = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
    if (existing && !existing.isDirectory()) throw new LinkError('INVALID_PATH', '本机交接目录无效')
    if (!existing && retained >= MAX_PACKAGES) throw new LinkError('TRANSFER_STORAGE_FULL', '本机待交接包已达上限，请移除已完成的本机暂存')
    if (!existing) await fs.mkdir(target, { mode: 0o700 })
    const now = new Date()
    await fs.utimes(target, now, now)
    return target
  }

  async localPackages(storageOnly = false): Promise<Pick<LinkExchangeView, 'packages' | 'received'>> {
    const root = this.root()
    const packages: LinkExchangeView['packages'] = []
    const received: LinkExchangeView['received'] = []
    const directories = await fs.readdir(root, { withFileTypes: true }).catch(error => { if (error.code !== 'ENOENT') throw error; return [] })
    for (const entry of directories.filter(item => item.isDirectory()).slice(0, MAX_PACKAGES)) {
      const id = entry.name
      if (packageName.test(id)) {
        const item = await this.read<Prepared>(path.join(root, id, 'prepared.sealed')).catch(() => undefined)
        if (item && (!storageOnly || item.action !== 'handoff')) packages.push({ ...item.summary, action: item.action, sessionId: item.sessionId, transferId: item.transferId,
          targetDeviceId: item.targetDeviceId, storageVersionId: item.storageVersionId })
      } else if (receivedName.test(id)) {
        const item = await this.read<Received>(path.join(root, id, 'received.sealed')).catch(() => undefined)
        if (item && !item.installed && (!storageOnly || item.source === 'storage')) received.push({ id, name: item.name })
      }
    }
    return { packages, received }
  }

  removeLocal(id: string): Promise<void> {
    return this.operation(async () => {
      if (!packageName.test(id) && !receivedName.test(id)) throw new LinkError('INVALID_ID', '暂存记录标识无效')
      const folder = path.join(this.root(), id)
      const entry = await fs.lstat(folder).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
      if (entry?.isDirectory()) await fs.rm(folder, { recursive: true, force: true })
    })
  }

  async overview(storageOnly = false): Promise<LinkExchangeView> {
    const policy = await this.api.policy()
    const result: LinkExchangeView = {
      ros: policy.enabled && policy.ros?.enabled === true, storage: policy.enabled && policy.storage?.enabled === true,
      sessions: [], spaces: [], versions: [], packages: [], received: [], progress: this.progress
    }
    if (!this.api.identity || !policy.enabled) return result
    if (result.ros && !storageOnly) {
      const sessions = (await this.api.list<unknown>('/sessions', 'sessions')).map(sessionOf)
        .filter(item => item.sourceDeviceId === this.api.identity?.deviceId || item.targetDeviceId === this.api.identity?.deviceId)
      const transfers = sessions.some(item => item.status === 'ready' && item.targetDeviceId === this.api.identity?.deviceId)
        ? (await this.api.list<unknown>('/transfers', 'transfers')).map(transferOf) : []
      result.sessions = sessions.map(({ id, sourceDeviceId, targetDeviceId, projectId, status, expiresAt, negotiated, sizeBytes }) => {
        const match = transfers.find(item => item.sessionId === id && item.sourceDeviceId === sourceDeviceId &&
          item.targetDeviceId === targetDeviceId && item.projectId === projectId &&
          ['uploaded', 'verified', 'ready', 'complete', 'available'].includes(item.status))
        return { id, sourceDeviceId, targetDeviceId, projectId, status, expiresAt, transferId: match?.id, sizeBytes: byteCount(sizeBytes),
          transport: negotiated?.transports?.includes('ros') ? 'ros' : undefined }
      })
    }
    if (result.storage) {
      const [spaces, backups, privateVersions] = await Promise.all([
        this.api.list<LinkSpaceView & { usage?: LinkSpaceView; confirmedBytes?: number }>('/storage/spaces', 'spaces'),
        this.api.list<unknown>('/storage/versions?kind=backup', 'versions'),
        this.api.list<unknown>('/storage/versions?kind=private', 'versions')
      ])
      result.spaces = spaces.map(cloudSpace)
      result.versions = [...backups, ...privateVersions].map(value => displayVersion(versionOf(value)))
    }
    return { ...result, ...await this.localPackages(storageOnly) }
  }

  async projects(): Promise<{ id: string; name: string }[]> {
    const projects = await this.host.jobs.host.projects()
    return Promise.all(projects.map(async project => ({ id: await ensureLinkProjectId(project), name: project.name })))
  }

  async conversations(projectId: string): Promise<{ id: string; title: string }[]> {
    const project = await this.host.jobs.find(safeId(projectId))
    if (!project) throw new LinkError('PROJECT_NOT_FOUND', '工程已不存在')
    return (await this.host.jobs.host.conversations.list(project.path, undefined, true)).map(({ id, title }) => ({ id, title }))
  }

  prepare(projectId: string, conversationIds: string[], baseRevision?: string, limit = STORAGE_LIMIT - 640, transferSignal?: AbortSignal): Promise<LinkPackagePreview> {
    return this.operation(async local => {
      const signal = transferSignal ? AbortSignal.any([local, transferSignal]) : local
      const project = await this.host.jobs.find(safeId(projectId))
      if (!project) throw new LinkError('PROJECT_NOT_FOUND', '工程已不存在')
      if (!Array.isArray(conversationIds) || conversationIds.length > 50 || conversationIds.some(id => !linkId(id)) ||
          (baseRevision && !revision(baseRevision))) throw new LinkError('INVALID_INPUT', '交接范围无效')
      this.host.jobs.host.assertIdle(project)
      const conversations: PortableConversation[] = []
      for (const id of new Set(conversationIds)) conversations.push(await this.exportConversation(project.path, id, signal))
      const id = linkKey()
      const folder = await this.cacheFolder(id)
      const zip = path.join(folder, 'bundle.zip')
      try {
        const manifest = await exportProjectBundle(project.path, zip, projectId, baseRevision || null, conversations, signal, limit)
        const summary = { id, name: project.name, sizeBytes: (await fs.stat(zip)).size, fileCount: manifest.files.length,
          revision: manifest.revision, conversationCount: conversations.length }
        await this.save(path.join(folder, 'prepared.sealed'), { summary, projectId, baseRevision: manifest.baseRevision } satisfies Prepared)
        return summary
      } catch (error) {
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
    })
  }

  private async exportConversation(project: string, id: string, signal: AbortSignal): Promise<PortableConversation> {
    const conversations = this.host.jobs.host.conversations
    const document = await conversations.readContext(project, id)
    if (!document) throw new LinkError('CONVERSATION_NOT_FOUND', '所选对话已不存在')
    let cursor: string | null = null
    let budget = 0
    const pages: PortableConversation['messages'][] = []
    do {
      signal.throwIfAborted()
      const page = await visibleLinkHistory(conversations, project, document, cursor ?? undefined, 100)
      cursor = page.nextCursor
      const items: PortableConversation['messages'] = []
      for (const row of page.messages) {
        budget += Buffer.byteLength(row.text)
        if (budget > 2 * 1024 ** 2 || row.text.length > 64_000) throw new LinkError('HISTORY_TOO_LARGE', '所选对话超出交接限制')
        items.push({ role: row.role, text: row.text })
      }
      pages.unshift(items)
      if (pages.length > 40) throw new LinkError('HISTORY_TOO_LARGE', '所选对话超出交接限制')
    } while (cursor !== null)
    return { id, title: document.title.slice(0, 200), surface: document.surface, messages: pages.flat() }
  }

  beginHandoff(id: string, target: string, replyFormat?: string, batches = false): Promise<LinkSessionView> {
    return this.operation(async signal => {
      const folder = path.join(this.root(), safeId(id))
      const stateFile = path.join(folder, 'prepared.sealed')
      const prepared = await this.read<Prepared>(stateFile)
      if (prepared.action && (prepared.action !== 'handoff' || prepared.targetDeviceId !== target)) throw new LinkError('PACKAGE_IN_USE', '该包已用于另一项传输')
      await this.roster.prepareHandoffPeer(target, AbortSignal.any([signal, AbortSignal.timeout(45_000)]))
      const policy = await this.api.policy(signal)
      if (!policy.enabled || !policy.ros?.enabled) throw new LinkError('ROS_DISABLED', '云端暂存暂不可用')
      if (!batches && prepared.summary.sizeBytes > TRANSFER_LIMIT - 160) throw new LinkError('TRANSFER_TOO_LARGE', '工程包超过 32 MiB 暂存限额')
      const offered = batches ? batchCapabilities : capabilities
      const body = { sourceDeviceId: this.api.identity!.deviceId, targetDeviceId: target, projectId: prepared.projectId,
        baseRevision: prepared.baseRevision ?? prepared.summary.revision, purpose: 'handoff', protocolVersion: 1,
        capabilities: replyFormat ? { ...offered, formats: [...offered.formats, replyFormat,
          ...(batches ? ['bytes.' + prepared.summary.sizeBytes] : [])] } : offered }
      prepared.action = 'handoff'
      prepared.targetDeviceId = target
      await this.save(stateFile, prepared)
      const session = prepared.sessionId ? await this.getSession(prepared.sessionId, signal)
        : sessionOf(await this.api.request('/sessions', { method: 'POST', key: 'session-' + id, body, signal }))
      prepared.sessionId = session.id
      await this.save(stateFile, prepared)
      return session
    })
  }

  acceptHandoff(id: string, batches = false): Promise<Session> {
    return this.operation(async signal => {
      const session = await this.getSession(id, signal)
      if (session.targetDeviceId !== this.api.identity?.deviceId) throw new LinkError('WRONG_DEVICE', '这不是发给本机的交接')
      await this.roster.refresh(signal)
      this.roster.handoffPeer(session.sourceDeviceId)
      if (session.status === 'ready') return session
      return sessionOf(await this.api.request('/sessions/' + id + '/accept', { method: 'POST',
        body: { capabilities: batches ? batchCapabilities : capabilities }, key: 'accept-' + id, signal }))
    })
  }

  uploadHandoff(id: string): Promise<LinkSessionView> {
    return this.operation(async signal => {
      const folder = path.join(this.root(), safeId(id))
      const stateFile = path.join(folder, 'prepared.sealed')
      const prepared = await this.read<Prepared>(stateFile)
      if (!prepared.sessionId) throw new LinkError('SESSION_NOT_FOUND', '请先发起交接')
      const session = await this.getSession(prepared.sessionId, signal)
      if (session.sourceDeviceId !== this.api.identity?.deviceId || session.targetDeviceId !== prepared.targetDeviceId ||
          session.projectId !== prepared.projectId) throw new LinkError('WRONG_SESSION', '交接会话与本机文件不符')
      const key = await this.requireCloudSession(session, session.targetDeviceId, signal)
      try {
        const objects = await this.objects.prepare(path.join(folder, 'bundle.zip'), folder, key, TRANSFER_LIMIT, signal)
        const body = { sessionId: session.id, sourceDeviceId: session.sourceDeviceId, targetDeviceId: session.targetDeviceId,
          projectId: session.projectId, objects }
        const transfer = prepared.transferId ? transferOf(await this.api.request('/transfers/' + safeId(prepared.transferId), { signal }))
          : transferOf(await this.api.request('/transfers', { method: 'POST', body, key: 'transfer-' + id, signal }))
        prepared.transferId = transfer.id
        await this.save(stateFile, prepared)
        this.checkTransfer(transfer, session)
        await this.objects.upload('/transfers/' + transfer.id, transfer.objects, folder, TRANSFER_LIMIT, signal, this.setProgress)
        return { ...session, transferId: transfer.id, transport: 'ros', sizeBytes: objects.reduce((sum, item) => sum + item.sizeBytes, 0) }
      } finally { key.fill(0) }
    })
  }

  receiveHandoff(sessionId: string, transferId: string): Promise<LinkReceivedPreview> {
    return this.operation(async signal => {
      const session = await this.getSession(sessionId, signal)
      if (session.targetDeviceId !== this.api.identity?.deviceId) throw new LinkError('WRONG_DEVICE', '这不是发给本机的交接')
      const route = '/transfers/' + safeId(transferId)
      const transfer = transferOf(await this.api.request(route, { signal }))
      this.checkTransfer(transfer, session)
      const key = await this.requireCloudSession(session, session.sourceDeviceId, signal)
      try {
        const preview = await this.receive(route, transfer.id, transfer.objects, key, 'handoff', session.projectId, undefined, signal)
        await this.api.request(route + '/receipts', { method: 'POST', body: { status: 'verified' }, key: 'verified-' + transfer.id, signal })
        return preview
      } finally { key.fill(0) }
    })
  }

  private async sendProjectBatches(session: Session, item: LinkPackagePreview, signal: AbortSignal): Promise<void> {
    if (!session.negotiated?.formats?.includes(PROJECT_BATCH_FORMAT)) throw new LinkError('CAPABILITY_UNAVAILABLE', '手机需要更新才能分批接收项目')
    const total = projectCipherBytes(item.sizeBytes)
    await checkProjectDownloadBudget(this.api, item.sizeBytes, signal)
    const key = await this.requireCloudSession(session, session.targetDeviceId, signal)
    const folder = path.join(this.root(), item.id)
    const directory = path.join(folder, 'batch')
    let done = 0
    let pendingRoute: string | undefined
    try {
      for (let offset = 0; offset < item.sizeBytes;) {
        const length = projectBatchLength(item.sizeBytes, offset)
        const batchKey = projectBatchKey(key, offset)
        const manifest = await this.objects.prepare(path.join(folder, 'bundle.zip'), directory, batchKey, TRANSFER_LIMIT,
          signal, { offset, length, prefix: projectBatchHeader(item.sizeBytes, offset) }).finally(() => batchKey.fill(0))
        const body = { sessionId: session.id, sourceDeviceId: session.sourceDeviceId, targetDeviceId: session.targetDeviceId,
          projectId: session.projectId, objects: manifest }
        let reservation = linkKey()
        const transfer = await retryProjectBatch(async () => {
          try { return transferOf(await this.api.request('/transfers', { method: 'POST', body, key: reservation, signal })) }
          catch (error) {
            if (error instanceof LinkError && ['STORAGE_QUOTA_EXCEEDED', 'DOWNLOAD_QUOTA_EXCEEDED'].includes(error.code)) reservation = linkKey()
            throw error
          }
        }, signal, true)
        this.checkTransfer(transfer, session)
        const route = '/transfers/' + transfer.id
        pendingRoute = route
        if (manifest.length !== transfer.objects.length || transfer.objects.some((item, index) =>
          item.sha256 !== manifest[index].sha256 || item.sizeBytes !== manifest[index].sizeBytes)) {
          throw new LinkError('INVALID_BATCH', '云端批次清单与本机不一致')
        }
        await retryProjectBatch(async () => {
          const current = transferOf(await this.api.request(route, { signal }))
          this.checkTransfer(current, session)
          await this.objects.upload(route, current.objects, directory, TRANSFER_LIMIT, signal,
            bytes => this.setProgress(done + bytes, total))
        }, signal)
        await fs.rm(directory, { recursive: true, force: true })
        for (;;) {
          const current = await retryProjectBatch(async () => transferOf(await this.api.request(route, { signal })), signal)
          if (current.appliedAt || ['applied', 'completed'].includes(current.status)) break
          if (['cancelled', 'expired', 'revoked', 'failed'].includes(current.status)) throw new LinkError('TRANSFER_CANCELLED', '传输已取消')
          await delay(1200, undefined, { signal })
        }
        pendingRoute = undefined
        done += projectBatchCipherBytes(length)
        offset += length
      }
    } finally {
      key.fill(0)
      if (pendingRoute) await this.api.request(pendingRoute + '/cancel', { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => undefined)
    }
  }

  private async receiveProjectBatches(session: Session, signal: AbortSignal): Promise<LinkReceivedPreview> {
    const key = await this.requireCloudSession(session, session.sourceDeviceId, signal)
    const folder = await this.cacheFolder('receive-' + sha256('batches/' + session.id).slice(0, 24))
    const zip = path.join(folder, 'bundle.zip')
    const batchFolder = path.join(folder, 'batch')
    const seen = new Set<string>()
    let total = 0, offset = 0, done = 0, saved = false
    let last: string | undefined
    let pendingRoute: string | undefined
    try {
      const archive = await fs.open(zip, 'wx', 0o600)
      try {
        while (!total || offset < total) {
          const page = await retryProjectBatch(async () => linkPage<unknown>(await this.api.request('/transfers?limit=30', { signal }), 'transfers'), signal)
          const incoming = page.items.map(transferOf).find(item =>
            item.sessionId === session.id && !seen.has(item.id) && transferable.has(item.status))
          if (!incoming) { await delay(1200, undefined, { signal }); continue }
          const route = '/transfers/' + incoming.id
          const current = await retryProjectBatch(async () => transferOf(await this.api.request(route, { signal })), signal)
          this.checkTransfer(current, session)
          last = current.id
          pendingRoute = route
          const batchKey = projectBatchKey(key, offset)
          try {
            const batch = await retryProjectBatch(() => this.objects.download(route, current.objects, batchFolder, TRANSFER_LIMIT,
              batchKey, signal, bytes => {
                if (total) this.setProgress(done + bytes, projectCipherBytes(total))
              }, true), signal)
            const result = await appendProjectBatch(batch, archive, total, offset, signal)
            total = result.total
            offset += result.length
            done += projectBatchCipherBytes(result.length)
            seen.add(incoming.id)
          } finally {
            batchKey.fill(0)
            await fs.rm(batchFolder, { recursive: true, force: true })
          }
          this.setProgress(done, projectCipherBytes(total))
          await retryProjectBatch(() => this.api.request(route + '/receipts', {
            method: 'POST', body: { status: 'verified' }, key: 'verified-' + incoming.id, signal
          }), signal)
          if (offset < total) await retryProjectBatch(() => this.api.request(route + '/receipts', {
            method: 'POST', body: { status: 'applied' }, key: 'applied-' + incoming.id, signal
          }), signal)
          if (offset < total) pendingRoute = undefined
        }
      } finally { await archive.close() }
      const preview = await this.stageArchive(folder, zip, 'handoff', session.projectId, undefined, last, signal)
      saved = true
      return preview
    } finally {
      key.fill(0)
      if (!saved) {
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
        if (pendingRoute) await this.api.request(pendingRoute + '/cancel', { method: 'POST', signal: AbortSignal.timeout(5000) }).catch(() => undefined)
      }
    }
  }

  private checkTransfer(transfer: Transfer, session: Session): void {
    if (transfer.sessionId !== session.id || transfer.sourceDeviceId !== session.sourceDeviceId ||
        transfer.targetDeviceId !== session.targetDeviceId || transfer.projectId !== session.projectId) throw new LinkError('WRONG_TRANSFER', '云端文件与交接会话不符')
  }

  private async getSession(id: string, signal: AbortSignal): Promise<Session> {
    const session = sessionOf(await this.api.request('/sessions/' + safeId(id), { signal }))
    if (session.id !== id || (session.sourceDeviceId !== this.api.identity?.deviceId && session.targetDeviceId !== this.api.identity?.deviceId)) {
      throw new LinkError('WRONG_SESSION', '此设备未参与交接会话')
    }
    return session
  }

  private async requireCloudSession(session: Session, peerId: string, signal: AbortSignal): Promise<Buffer> {
    if (session.status !== 'ready') throw new LinkError('SESSION_NOT_READY', '请等待对方接受交接')
    if (!session.negotiated?.formats?.includes(PROJECT_LINK_FORMAT) || !session.negotiated.transports?.includes('ros')) {
      throw new LinkError('CAPABILITY_UNAVAILABLE', '对端未接受此格式或云端暂存方式')
    }
    await this.roster.refresh(signal)
    const peer = this.roster.handoffPeer(peerId)
    return this.api.handoffKey(peer, session)
  }

  deliverArtifact(job: LinkJob, context: LinkRun, artifact: LinkArtifact, file: string): Promise<void> {
    return this.operation(async localSignal => {
      const signal = AbortSignal.any([localSignal, context.signal, AbortSignal.timeout(180_000)])
      if (!job.projectId || !job.revision || artifact.sizeBytes > TRANSFER_LIMIT - 160) throw new LinkError('TRANSFER_TOO_LARGE', '构建产物无法通过 32 MiB 暂存交接')
      const peer = await this.roster.prepareArtifactPeer(job.sourceDeviceId, signal)
      const id = 'artifact-' + sha256(artifact.artifactId).slice(0, 32)
      let session = sessionOf(await this.api.request('/sessions', { method: 'POST', key: id + '-session', signal, body: {
        sourceDeviceId: this.api.identity!.deviceId, targetDeviceId: peer.id, projectId: job.projectId,
        baseRevision: job.revision, purpose: 'handoff', protocolVersion: 1, capabilities: { ...capabilities, formats: [ARTIFACT_FORMAT] }
      } }))
      const reference = { ...artifact, format: ARTIFACT_FORMAT, sessionId: session.id, transport: 'ros' }
      context.emit({ type: 'artifact', message: '请在手机接受产物交接', data: { ...reference, status: 'awaiting_acceptance' } })
      while (session.status !== 'ready') {
        if (['cancelled', 'expired', 'rejected', 'failed'].includes(session.status)) throw new LinkError('SESSION_CLOSED', '手机未接受产物交接')
        await delay(5000, undefined, { signal })
        session = await this.getSession(session.id, signal)
      }
      if (session.sourceDeviceId !== this.api.identity?.deviceId || session.targetDeviceId !== peer.id || session.projectId !== job.projectId ||
          !session.negotiated?.formats?.includes(ARTIFACT_FORMAT) || !session.negotiated.transports?.includes('ros')) {
        throw new LinkError('CAPABILITY_UNAVAILABLE', '手机未接受此产物格式')
      }
      await this.roster.refresh(signal)
      const key = this.api.handoffKey(this.roster.handoffPeer(peer.id), session)
      try {
        const folder = await this.cacheFolder(id)
        const objects = await this.objects.prepare(file, folder, key, TRANSFER_LIMIT, signal)
        const transfer = transferOf(await this.api.request('/transfers', { method: 'POST', key: id + '-transfer', signal, body: {
          sessionId: session.id, sourceDeviceId: session.sourceDeviceId, targetDeviceId: session.targetDeviceId, projectId: session.projectId, objects
        } }))
        this.checkTransfer(transfer, session)
        await this.objects.upload('/transfers/' + transfer.id, transfer.objects, folder, TRANSFER_LIMIT, signal, this.setProgress)
        context.emit({ type: 'artifact', message: '产物可在手机领取', data: { ...reference, status: 'ready', transferId: transfer.id } })
        await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
      } finally { key.fill(0) }
    })
  }

  async cancelHandoff(id: string, transferId?: string, signal?: AbortSignal): Promise<void> {
      const requestSignal = signal ?? AbortSignal.timeout(12_000)
      const session = await this.getSession(id, requestSignal)
      if (transferId) {
        const route = '/transfers/' + safeId(transferId)
        const transfer = transferOf(await this.api.request(route, { signal: requestSignal }))
        this.checkTransfer(transfer, session)
        await this.api.request(route + '/cancel', { method: 'POST', key: 'cancel-transfer-' + transfer.id, signal: requestSignal })
      }
      if (['offered', 'pending', 'requested', 'ready'].includes(session.status)) {
        await this.api.request('/sessions/' + session.id + '/cancel', { method: 'POST', key: 'cancel-session-' + session.id, signal: requestSignal })
      }
  }

  saveStorage(id: string, kind: 'backup' | 'private', recoveryKey: string, retentionDays?: number, transferSignal?: AbortSignal): Promise<LinkStorageVersionView> {
    return this.operation(async signal => {
      if (kind !== 'backup' && kind !== 'private') throw new LinkError('INVALID_INPUT', '空间类型无效')
      if (kind === 'backup' && (!Number.isInteger(retentionDays) || retentionDays! < 1 || retentionDays! > 30)) throw new LinkError('INVALID_INPUT', '备份保留期为 1 至 30 天')
      const folder = path.join(this.root(), safeId(id))
      const file = path.join(folder, 'prepared.sealed')
      const prepared = await this.read<Prepared>(file)
      const fingerprint = sha256(recoveryKey)
      if (prepared.action && (prepared.action !== kind || prepared.storage?.keyFingerprint !== fingerprint ||
          prepared.storage?.retentionDays !== retentionDays)) throw new LinkError('PACKAGE_IN_USE', '请使用原备份密钥和保留期重试')
      const key = storageKey(recoveryKey, prepared.projectId, prepared.summary.revision)
      try {
        const policy = await this.api.policy(signal)
        if (!policy.enabled || !policy.storage?.enabled) throw new LinkError('STORAGE_DISABLED', '云空间暂不可用')
        const objects = await this.objects.prepare(path.join(folder, 'bundle.zip'), folder, key, STORAGE_LIMIT, signal)
        prepared.action = kind
        prepared.storage = { keyFingerprint: fingerprint, retentionDays }
        await this.save(file, prepared)
        const route = '/storage/versions'
        const version = prepared.storageVersionId
          ? versionOf(await this.api.request(route + '/' + safeId(prepared.storageVersionId), { signal }))
          : versionOf(await this.api.request(route, { method: 'POST', key: 'storage-' + id, signal, body: {
              kind, projectId: prepared.projectId, revision: prepared.summary.revision,
              label: prepared.summary.name, scope: 'project', objects, ...(kind === 'backup' ? { retentionDays } : {})
            } }))
        prepared.storageVersionId = version.id
        await this.save(file, prepared)
        if (version.projectId !== prepared.projectId || version.revision !== prepared.summary.revision || version.kind !== kind) {
          throw new LinkError('WRONG_VERSION', '云端版本与本机备份不符')
        }
        await this.objects.upload(route + '/' + version.id, version.objects, folder, STORAGE_LIMIT, signal, this.setProgress)
        return displayVersion(versionOf(await this.api.request(route + '/' + version.id, { signal })))
      } finally { key.fill(0) }
    }, transferSignal)
  }

  restoreStorage(id: string, recoveryKey: string, transferSignal?: AbortSignal): Promise<LinkReceivedPreview> {
    return this.operation(async signal => {
      const route = '/storage/versions/' + safeId(id)
      const version = versionOf(await this.api.request(route, { signal }))
      if (version.id !== id || !linkId(version.projectId) || !revision(version.revision)) throw new LinkError('WRONG_VERSION', '云端备份版本无效')
      const key = storageKey(recoveryKey, version.projectId, version.revision)
      try {
        return await this.receive(route, version.id, version.objects, key, 'storage', version.projectId, version.revision, signal)
      } finally { key.fill(0) }
    }, transferSignal)
  }

  private async receive(route: string, id: string, objects: Objects, key: Buffer, source: Received['source'], projectId: string, expected: string | undefined, signal: AbortSignal): Promise<LinkReceivedPreview> {
    const folder = await this.cacheFolder('receive-' + sha256(route).slice(0, 24))
    const stateFile = path.join(folder, 'received.sealed')
    const previous = await this.read<Received>(stateFile).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (previous) return this.preview(path.basename(folder), previous, signal)
    const download = await this.objects.download(route, objects, folder, source === 'handoff' ? TRANSFER_LIMIT : STORAGE_LIMIT, key, signal, this.setProgress)
    return this.stageArchive(folder, download, source, projectId, expected, source === 'handoff' ? id : undefined, signal)
  }

  private async stageArchive(folder: string, download: string, source: Received['source'], projectId: string, expected: string | undefined,
    transferId: string | undefined, signal: AbortSignal): Promise<LinkReceivedPreview> {
    const stateFile = path.join(folder, 'received.sealed')
    const stage = await fs.mkdtemp(path.join(folder, 'project-'))
    try {
      const bundle = await receiveProjectBundle(download, stage, signal)
      if (bundle.projectId !== projectId || (expected && expected !== bundle.revision)) throw new LinkError('WRONG_VERSION', '收到的工程和云端版本不符')
      const manifest = JSON.parse(await fs.readFile(path.join(stage, PROJECT_MANIFEST), 'utf8')) as ProjectInfo
      if (typeof manifest.name !== 'string' || typeof manifest.loader !== 'string' || typeof manifest.minecraftVersion !== 'string' ||
          typeof manifest.namespace !== 'string') throw new LinkError('INVALID_PROJECT', '工程版本信息不完整')
      const received: Received = { bundle, source, stage: path.basename(stage), name: manifest.name.slice(0, 100), transferId }
      const preview = await this.preview(path.basename(folder), received, signal)
      await this.save(stateFile, received)
      return preview
    } catch (error) {
      await fs.rm(stage, { recursive: true, force: true }).catch(() => undefined)
      throw error
    } finally { await fs.rm(download, { force: true }).catch(() => undefined) }
  }

  previewReceived(id: string): Promise<LinkReceivedPreview> {
    return this.operation(async signal => {
      if (!receivedName.test(id)) throw new LinkError('INVALID_ID', '接收记录标识无效')
      const received = await this.read<Received>(path.join(this.root(), id, 'received.sealed'))
      if (received.installed) throw new LinkError('ALREADY_INSTALLED', '此版本已安装')
      return this.preview(id, received, signal)
    })
  }

  private async preview(id: string, received: Received, signal: AbortSignal): Promise<LinkReceivedPreview> {
    const project = await this.host.jobs.find(received.bundle.projectId)
    const before = project && await projectVersion(project.path, signal)
    const changes = before ? compareProjectVersions(before, received.bundle) : []
    return {
      id, name: received.name, fileCount: received.bundle.files.length, sizeBytes: received.bundle.sizeBytes, revision: received.bundle.revision,
      localRevision: before?.revision, canApply: !!before && (received.source === 'storage' || before.revision === received.bundle.baseRevision) && !received.installed,
      changes: changes.slice(0, 150), totalChanges: changes.length
    }
  }

  installCopy(id: string, transferSignal?: AbortSignal): Promise<{ name: string; projectId: string }> {
    return this.operation(async localSignal => {
      const signal = transferSignal ? AbortSignal.any([localSignal, transferSignal]) : localSignal
      if (!/^receive-[a-f0-9]{24}$/.test(id)) throw new LinkError('INVALID_ID', '接收记录标识无效')
      const folder = path.join(this.root(), id)
      const stateFile = path.join(folder, 'received.sealed')
      const received = await this.read<Received>(stateFile)
      if (received.installed) {
        await this.appliedReceipt(received, signal)
        const project = await this.host.install(received.installed)
        return { name: project.name, projectId: project.projectId! }
      }
      const local = await this.host.jobs.find(received.bundle.projectId)
      // A conflicting copy gets its own ID. It remains editable and leaves the
      // installed original available for a later, deliberate merge.
      const projectId = local ? linkKey() : received.bundle.projectId
      const parent = await this.host.projectParent()
      await fs.mkdir(parent, { recursive: true })
      const space = await fs.statfs(parent)
      if (space.bavail * space.bsize < received.bundle.sizeBytes + 8 * 1024 ** 2) throw new LinkError('DISK_FULL', '目标目录没有足够空间')
      const slug = received.name.replace(/[<>:"/\\|?*\u0000-\u001f.]/g, '_').trim().slice(0, 60) || '交接工程'
      const destination = await this.host.allocate(local ? slug + '-副本' : slug)
      try {
        const stage = path.join(folder, received.stage)
        if ((await projectVersion(stage, signal, true)).revision !== received.bundle.revision) throw new LinkError('INVALID_BUNDLE', '本机暂存内容已变化，请重新接收')
        await copyProjectDirectory(stage, destination, signal)
        signal.throwIfAborted()
        const manifest = path.join(destination, PROJECT_MANIFEST)
        const data = JSON.parse(await fs.readFile(manifest, 'utf8')) as ProjectInfo
        await writeLinkFile(manifest, JSON.stringify({ ...data, createdAt: data.createdAt ?? new Date().toISOString(), projectId, path: destination }, null, 2))
        await this.importConversations(destination, received.bundle.conversations)
        signal.throwIfAborted()
        await this.save(stateFile, { ...received, installed: destination })
      } catch (error) {
        await fs.rm(destination, { recursive: true, force: true }).catch(() => undefined)
        throw error
      }
      const project = await this.host.install(destination)
      await this.appliedReceipt(received, signal)
      return { name: project.name, projectId }
    })
  }

  applyToProject(id: string, localRevision: string): Promise<{ name: string; recovery: string }> {
    return this.operation(async signal => {
      if (!/^receive-[a-f0-9]{24}$/.test(id) || !revision(localRevision)) throw new LinkError('INVALID_ID', '接收记录或工程版本无效')
      const folder = path.join(this.root(), id)
      const stateFile = path.join(folder, 'received.sealed')
      const received = await this.read<Received>(stateFile)
      const project = await this.host.jobs.find(received.bundle.projectId)
      if (!project) throw new LinkError('PROJECT_NOT_FOUND', '找不到原工程，请安装为新工程')
      if (received.installed) throw new LinkError('ALREADY_INSTALLED', '此版本已安装')
      if (received.source === 'handoff' && localRevision !== received.bundle.baseRevision) throw new LinkError('REVISION_MISMATCH', '双方都有改动，请将接收版本安装为副本')
      this.host.jobs.host.assertIdle(project)
      this.host.assertCanApply(project)
      const bundle = { ...received.bundle, baseRevision: localRevision }
      const recovery = await applyLinkBundle(project.path, path.join(folder, received.stage), bundle, signal)
      await this.importConversations(project.path, bundle.conversations)
      await this.save(stateFile, { ...received, installed: project.path })
      const installed = await this.host.install(project.path)
      await this.appliedReceipt(received, signal)
      return { name: installed.name, recovery }
    })
  }

  private async importConversations(project: string, conversations: PortableConversation[]): Promise<void> {
    const store = this.host.jobs.host.conversations
    for (const chat of conversations) {
      const now = new Date().toISOString()
      const id = await store.readContext(project, chat.id) ? 'ws-handoff-' + linkKey() : chat.id
      const view = chat.surface === 'workspace'
        ? { timeline: chat.messages.map(item => ({ id: linkKey(), kind: item.role === 'user' ? 'user' : 'response', content: item.text, time: now })) }
        : { messages: chat.messages.map(item => ({ id: linkKey(), role: item.role, content: item.text, time: now })) }
      await store.create(project, { id, title: chat.title, surface: chat.surface, view: view as Parameters<typeof store.create>[1]['view'] })
    }
  }

  private async appliedReceipt(received: Received, signal: AbortSignal): Promise<void> {
    if (received.transferId) await retryProjectBatch(() => this.api.request('/transfers/' + received.transferId + '/receipts', {
      method: 'POST', body: { status: 'applied' }, key: 'applied-' + received.transferId, signal
    }), signal)
  }
}
