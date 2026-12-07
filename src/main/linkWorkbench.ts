import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LINK_OPERATIONS, type LinkDevice, type LinkDeviceOverview, type LinkJobSummary, type LinkOperation, type LinkPairing } from '../shared/deviceLink'
import { LinkApi, LinkError, type LinkPolicy, LINK_REQUEST_BYTES, linkId, linkKey, linkPage, linkPairing, sha256, writeLinkFile } from './linkApi'

export interface LinkJob {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
  operation: LinkOperation
  projectId?: string
  revision?: string
  conversationId?: string
  title?: string
  instruction?: string
  cursor?: string
  limit?: number
  status: string
}

type EventType = 'step' | 'log' | 'diff' | 'artifact' | 'approval_required' | 'succeeded' | 'failed' | 'cancelled'
export interface LinkJobEvent {
  type: EventType
  message?: string
  data?: Record<string, unknown>
  actualRevision?: string
  failureCode?: string
}

export interface LinkRun {
  signal: AbortSignal
  deliverArtifact: boolean
  emit(event: LinkJobEvent): void
}

interface PreparedJob {
  actualRevision?: string
  run(context: LinkRun): Promise<Record<string, unknown>>
}

export interface LinkWorkbenchHost {
  prepare(job: LinkJob, signal: AbortSignal): Promise<PreparedJob>
}

const directoryReads: ReadonlySet<LinkOperation> = new Set(['list_projects', 'list_conversations', 'get_history'])
interface Entry {
  operation?: LinkOperation
  summary: LinkJobSummary
  claimKey: string
  updatedAt: number
  outbox: { key: string; event: LinkJobEvent }[]
  eventCount: number
  rejectedResult?: LinkJobEvent
  // Kept for claims written before the desktop approval UI was removed.
  stopRequested?: boolean
}

const terminal = new Set(['succeeded', 'failed', 'cancelled', 'needs_confirmation'])
const offered = new Set(['pending', 'queued', 'offered', 'requested'])
const pendingPairing = new Set(['pending', 'requested', 'offered'])
const MAX_EVENTS = 160
const MAX_JOBS = 512
const JOB_RETENTION_MS = 7 * 86400_000
const mobilePeer = (device: LinkDevice) => !device.revokedAt && ['android', 'ios'].includes(device.platform.toLowerCase())

type LinkJobRecord = LinkJob & {
  state?: string
  request?: Pick<LinkJob, 'projectId' | 'conversationId' | 'revision' | 'title' | 'instruction' | 'cursor' | 'limit'>
}

function jobRecord(value: unknown): LinkJobRecord {
  const input = ((value as { job?: unknown } | null)?.job ?? value) as LinkJobRecord & {
    jobId?: string; requesterDeviceId?: string; createdByDeviceId?: string
  }
  const request = input?.request
  const job = { ...input, id: input?.id ?? input?.jobId, sourceDeviceId: input?.sourceDeviceId ?? input?.requesterDeviceId ?? input?.createdByDeviceId,
    status: input?.state ?? input?.status,
    projectId: input?.projectId ?? request?.projectId ?? undefined, conversationId: input?.conversationId ?? request?.conversationId ?? undefined,
    revision: input?.revision ?? request?.revision ?? undefined, title: input?.title ?? request?.title ?? undefined,
    instruction: input?.instruction ?? request?.instruction ?? undefined, cursor: input?.cursor ?? request?.cursor ?? undefined,
    limit: input?.limit ?? request?.limit ?? undefined }
  if (!linkId(job?.id) || !linkId(job.sourceDeviceId) || !linkId(job.targetDeviceId) || !LINK_OPERATIONS.includes(job.operation) ||
      typeof job.status !== 'string' || (job.projectId !== undefined && !linkId(job.projectId)) ||
      (job.conversationId !== undefined && !linkId(job.conversationId)) ||
      [job.revision, job.title, job.instruction, job.cursor].some(field => field !== undefined && typeof field !== 'string')) {
    throw new LinkError('INVALID_RESPONSE', '任务信息不完整')
  }
  return job
}

function boundedEvent(event: LinkJobEvent): LinkJobEvent {
  const bounded = { ...event, message: event.message?.slice(0, 1000) }
  if (Buffer.byteLength(JSON.stringify(bounded)) <= LINK_REQUEST_BYTES) return bounded
  if (terminal.has(event.type)) throw new LinkError('PAYLOAD_TOO_LARGE', '任务结果超出联动服务限制')
  return { type: event.type, message: bounded.message, actualRevision: event.actualRevision, data: { truncated: true } }
}

function failureEvent(event: LinkJobEvent): LinkJobEvent {
  const { failureCode, ...rest } = event
  const localCode = event.data?.failureCode ?? failureCode
  if (!localCode) return event
  return { ...rest, data: { ...event.data, failureCode: localCode },
    ...(event.type === 'failed' ? { failureCode: 'EXECUTION_FAILED' } : {}) }
}

export class LinkWorkbench {
  private entries: Record<string, Entry> = Object.create(null)
  private ledger?: string
  private disk: Promise<unknown> = Promise.resolve()
  private active?: { id: string; controller: AbortController; completion?: Promise<void> }
  private reader?: NonNullable<LinkWorkbench['active']>
  private devices: LinkDevice[] = []
  private pairings: LinkPairing[] = []
  private policy?: LinkPolicy
  private policyAt = 0
  private rosterAt = 0
  private publishedAt = 0
  private capabilitiesSignature = ''
  private nextEventAt = 0
  private flushing?: Promise<void>
  private incomingCursor?: string
  private error?: string

  constructor(private readonly api: LinkApi, private readonly root: string, private readonly version: string, private readonly host: LinkWorkbenchHost) {}

  get available(): boolean { return this.policy?.enabled === true && this.policy.workbench?.enabled === true }
  get hasPendingEvents(): boolean { return Object.values(this.entries).some(entry => entry.outbox.length > 0) }
  get activeId(): string | undefined { return this.active?.id ?? this.reader?.id }
  job(id: string): LinkJobSummary | undefined { return this.entries[id]?.summary }
  get operations(): LinkOperation[] {
    return this.available ? LINK_OPERATIONS.filter(operation => this.policy?.workbench?.operations?.includes(operation)) : []
  }

  overview(): LinkDeviceOverview {
    return {
      ...this.api.identity, enrollment: this.api.enrollment,
      error: this.error,
      devices: this.devices.map(({ publicKey: _key, ...device }) => device),
      pairings: this.pairings.map(({ signingInput: _input, ...pairing }) => pairing)
    }
  }

  async refresh(signal?: AbortSignal): Promise<void> {
    this.policy = await this.api.policy(signal)
    this.policyAt = Date.now()
    if (!this.api.identity) return
    await this.loadLedger()
    await this.refreshRoster(signal)
  }

  private async refreshRoster(signal?: AbortSignal): Promise<void> {
    const [devices, pairings] = await Promise.all([
      this.api.list<LinkDevice>('/devices', 'devices', signal),
      this.api.list<LinkPairing>('/pairings', 'pairings', signal)
    ])
    this.devices = devices.map((device: LinkDevice & { deviceId?: string }) => ({
      id: device.id ?? device.deviceId!, name: device.name, platform: typeof device.platform === 'string' ? device.platform : '',
      publicKey: device.publicKey, online: device.online === true, revokedAt: device.revokedAt
    })).filter(device => linkId(device.id) && typeof device.name === 'string')
    this.pairings = pairings.map(linkPairing).filter((pairing): pairing is LinkPairing => pairing !== undefined)
    this.rosterAt = Date.now()
    this.error = undefined
  }

  private async confirmMobilePairing(signal: AbortSignal): Promise<void> {
    const local = this.api.identity?.deviceId
    const peers = this.devices.filter(device => device.id !== local && mobilePeer(device))
    const eligible = this.pairings.filter(item => item.targetDeviceId === local &&
      pendingPairing.has(item.status) && peers.some(device => device.id === item.sourceDeviceId))
    const pairing = eligible.find(item => item.purpose === 'workbench') ?? eligible[0]
    if (!pairing) return
    signal.throwIfAborted()
    // The authenticated account roster supplies the peer and signing challenge.
    // Re-read it after confirming before treating any job as authorized.
    this.rosterAt = 0
    await this.api.confirm(pairing, signal)
    await this.refreshRoster(signal)
  }

  private isParticipant(pairing: LinkPairing): boolean {
    return pairing.sourceDeviceId === this.api.identity?.deviceId || pairing.targetDeviceId === this.api.identity?.deviceId
  }

  authorized(peer: string | undefined, purpose = 'workbench'): boolean {
    return !!peer && this.devices.some(device => device.id === peer && !device.revokedAt) && this.pairings.some(pairing =>
      pairing.purpose === purpose && pairing.status === 'confirmed' && this.isParticipant(pairing) &&
      (pairing.sourceDeviceId === peer || pairing.targetDeviceId === peer))
  }

  handoffPeer(peer: string): LinkDevice {
    if (!this.authorized(peer, 'handoff')) throw new LinkError('PAIRING_REQUIRED', '请先与此设备确认工程交接配对')
    return this.devices.find(device => device.id === peer)!
  }

  async prepareArtifactPeer(id: string, signal: AbortSignal): Promise<LinkDevice> {
    return this.prepareHandoffPeer(id, signal, true)
  }

  async prepareHandoffPeer(id: string, signal: AbortSignal, requireWorkbench = false): Promise<LinkDevice> {
    await this.refresh(signal)
    const requester = (): LinkDevice => {
      signal.throwIfAborted()
      const device = this.devices.find(item => item.id === id && item.id !== this.api.identity?.deviceId &&
        (mobilePeer(item) || (!requireWorkbench && this.authorized(id, 'handoff'))))
      if (!device || (requireWorkbench && !this.authorized(id))) throw new LinkError('PAIRING_REVOKED', '这台手机的连接已失效')
      if (!this.policy?.enabled || this.policy.ros?.enabled !== true || (requireWorkbench && !this.available)) throw new LinkError('ROS_DISABLED', '云端暂存暂不可用')
      return device
    }
    const device = requester()
    const pending = () => this.pairings.some(item => item.purpose === 'handoff' && this.isParticipant(item) &&
      (item.sourceDeviceId === id || item.targetDeviceId === id) && pendingPairing.has(item.status))
    if (!this.authorized(id, 'handoff') && !pending()) {
      try { await this.api.pair(device, 'handoff', signal) }
      catch (error) {
        signal.throwIfAborted()
        await this.refreshRoster(signal)
        if (!this.authorized(id, 'handoff') && !pending()) throw error
      }
    }
    while (!this.authorized(id, 'handoff')) {
      await this.refreshRoster(signal)
      requester()
      if (this.authorized(id, 'handoff')) break
      await delay(5000, undefined, { signal })
    }
    return requester()
  }

  stop(): void {
    for (const lane of [this.active, this.reader]) lane?.controller.abort(new Error('电脑已停止接收任务'))
    this.publishedAt = 0
  }

  async clearIdentity(): Promise<void> {
    this.stop()
    await Promise.all([this.active?.completion, this.reader?.completion])
    await this.disk.catch(() => undefined)
    this.ledger = undefined
    this.entries = Object.create(null)
    this.devices = []
    this.pairings = []
    this.rosterAt = 0
    this.incomingCursor = undefined
  }

  private async loadLedger(): Promise<void> {
    const identity = this.api.identity
    if (!identity) return
    const file = path.join(this.root, sha256(identity.accountId + '\n' + identity.deviceId) + '.sealed')
    if (this.ledger === file) return
    await this.disk
    try {
      const records = JSON.parse(this.api.seal.decrypt(await fs.readFile(file))) as Entry[]
      if (!Array.isArray(records)) throw new Error('任务记录无效')
      const recent = records.filter(entry => linkId(entry.summary.id) && !(terminal.has(entry.summary.status) && !entry.outbox.length && Date.now() - entry.updatedAt > JOB_RETENTION_MS))
      this.entries = Object.assign(Object.create(null), Object.fromEntries(recent.map(entry => {
        entry.outbox = entry.outbox.filter(item => item.event.type !== 'approval_required')
        return [entry.summary.id, entry]
      })))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.entries = Object.create(null)
    }
    this.ledger = file
    this.publishedAt = 0
    // A process may have died after a native operation started. Preserve its
    // identity and never repeat it, even when the server offers the job again.
    for (const entry of Object.values(this.entries)) {
      if (entry.summary.status === 'running') {
        entry.summary.status = 'needs_confirmation'
        entry.summary.message = '电脑已重启，请检查原项目和执行结果'
        this.append(entry, { type: 'failed', failureCode: 'EXECUTION_INTERRUPTED', message: entry.summary.message })
      }
    }
    await this.save()
  }

  private save(): Promise<void> {
    if (!this.ledger) return Promise.reject(new Error('任务记录尚未初始化'))
    const file = this.ledger
    const contents = JSON.stringify(Object.values(this.entries))
    const operation = this.disk.catch(() => undefined).then(() => writeLinkFile(file, this.api.seal.encrypt(contents)))
    this.disk = operation
    return operation
  }

  private append(entry: Entry, event: LinkJobEvent): void {
    if (entry.eventCount >= MAX_EVENTS && !terminal.has(event.type) && event.type !== 'artifact') return
    if (event.type === 'log' && entry.outbox.length >= 6) return
    entry.outbox.push({ key: linkKey(), event: boundedEvent(failureEvent(event)) })
    entry.eventCount++
    entry.updatedAt = Date.now()
  }

  private flush(signal: AbortSignal): Promise<void> {
    return this.flushing ??= this.flushOne(signal).finally(() => { this.flushing = undefined })
  }

  private async flushOne(signal: AbortSignal): Promise<void> {
    // Leave headroom for claims and capabilities. A lost response reuses its original event body and key.
    if (Date.now() < this.nextEventAt) return
    const entry = Object.values(this.entries).find(item => item.outbox.length > 0)
    const next = entry?.outbox[0]
    if (!entry || !next) return
    await this.disk
    this.nextEventAt = Date.now() + 2500
    try {
      await this.api.request('/workbench/jobs/' + entry.summary.id + '/events', { method: 'POST', body: next.event, key: next.key, signal })
    } catch (error) {
      if (!(error instanceof LinkError) || error.retryable || /DEVICE|TOKEN|NETWORK/.test(error.code)) throw error
      const invalidPayload = error.code === 'INVALID_INPUT' || error.code === 'FAILURE_CODE_REQUIRED'
      const normalized = invalidPayload ? failureEvent(next.event) : next.event
      if (normalized.failureCode !== next.event.failureCode) {
        entry.outbox[0] = { key: linkKey(), event: normalized }
        await this.save()
        return
      }
      const current = jobRecord(await this.api.request('/workbench/jobs/' + entry.summary.id, { signal }))
      if (terminal.has(current.status)) entry.outbox.length = 0
      else if (invalidPayload) {
        // The server explicitly rejected this payload. Keep the final result locally
        // without preventing other jobs from reporting their results.
        if (terminal.has(next.event.type)) entry.rejectedResult = next.event
        entry.outbox.shift()
      } else throw error
      await this.save()
      return
    }
    entry.outbox.shift()
    await this.save()
  }

  async tick(signal: AbortSignal): Promise<void> {
    if (!this.api.identity) return
    if (Date.now() - this.policyAt >= 60_000 || Date.now() - this.rosterAt >= 15_000) await this.refresh(signal)
    if (!this.available) {
      this.stop()
      return
    }
    for (const lane of [this.active, this.reader]) {
      if (lane && !this.authorized(this.entries[lane.id]?.summary.sourceDeviceId)) lane.controller.abort(new Error('手机授权已撤销'))
    }
    await this.confirmMobilePairing(signal)
    const capabilities = { version: 1, executorVersion: this.version, operations: this.operations, projectFormats: ['modmind.project-zip.v1', 'modmind.artifact.v1'] }
    const signature = JSON.stringify(capabilities)
    if (this.capabilitiesSignature !== signature || Date.now() - this.publishedAt >= 30_000) {
      await this.api.request('/workbench/capabilities', { method: 'POST', body: capabilities, signal })
      this.capabilitiesSignature = signature
      this.publishedAt = Date.now()
    }
    for (const active of [this.active, this.reader]) {
      if (!active) continue
      const job = jobRecord(await this.api.request('/workbench/jobs/' + active.id, { signal }))
      if (job.status === 'cancel_requested' || job.status === 'cancelled' || job.status === 'needs_confirmation') active.controller.abort(new Error('手机已请求停止，或任务等待确认'))
    }
    if (!this.active || !this.reader) {
      let next: LinkJobRecord | undefined
      const resumable = Object.values(this.entries).find(entry => entry.summary.status === 'claiming' && entry.summary.id !== this.reader?.id && entry.summary.id !== this.active?.id &&
        (!entry.operation || !this.laneOccupied(entry.operation)) && this.authorized(entry.summary.sourceDeviceId))
      if (resumable) {
        const recovered = jobRecord(await this.api.request('/workbench/jobs/' + resumable.summary.id, { signal }))
        if (terminal.has(recovered.status) || recovered.status === 'cancel_requested') {
          resumable.summary.status = 'needs_confirmation'
          await this.save()
        } else if (recovered.id === resumable.summary.id && recovered.targetDeviceId === this.api.identity?.deviceId &&
                   recovered.sourceDeviceId === resumable.summary.sourceDeviceId &&
                   (offered.has(recovered.status) || ['claimed', 'running'].includes(recovered.status))) {
          next = recovered
        }
      }
      next ??= await this.findIncomingJob(signal)
      signal.throwIfAborted()
      if (next) {
        const detail = next.state && !next.request ? jobRecord(await this.api.request('/workbench/jobs/' + next.id, { signal })) : next
        if (detail.id !== next.id || detail.sourceDeviceId !== next.sourceDeviceId || detail.targetDeviceId !== next.targetDeviceId ||
            detail.operation !== next.operation || detail.state && !detail.request) throw new LinkError('INVALID_RESPONSE', '任务详情不完整')
        if (offered.has(detail.status) || ['claimed', 'running'].includes(detail.status) && this.entries[detail.id]?.summary.status === 'claiming') {
          if (!this.laneOccupied(detail.operation)) await this.launch(detail)
        }
      }
    }
    await this.flush(signal)
    this.error = undefined
  }

  private laneOccupied(operation: LinkOperation): boolean {
    return Boolean(directoryReads.has(operation) ? this.reader : this.active)
  }

  private async findIncomingJob(signal: AbortSignal): Promise<LinkJobRecord | undefined> {
    const route = '/workbench/jobs?incoming=1'
    const find = (items: unknown[]) => items.map(jobRecord).find(job =>
      offered.has(job.status) && !this.laneOccupied(job.operation) && !Object.hasOwn(this.entries, job.id) &&
      job.targetDeviceId === this.api.identity?.deviceId && this.authorized(job.sourceDeviceId))
    const head = linkPage(await this.api.request(route, { signal }), 'jobs')
    const newest = find(head.items)
    if (newest) return newest

    // Completed jobs stay in the same list. Check the head on each poll, then
    // advance one older page so a long history cannot block new or queued work.
    const cursor = this.incomingCursor || head.nextCursor
    this.incomingCursor = undefined
    if (!head.nextCursor || !cursor) return
    const older = linkPage(await this.api.request(route + '&cursor=' + encodeURIComponent(cursor), { signal }), 'jobs')
    if (older.nextCursor && older.nextCursor !== cursor) this.incomingCursor = older.nextCursor
    return find(older.items)
  }

  private async launch(job: LinkJob): Promise<void> {
    const previous = this.entries[job.id]
    const accepted = !previous?.stopRequested && previous?.summary.message !== '电脑已拒绝'
    if (!previous && Object.keys(this.entries).length >= MAX_JOBS) {
      const cutoff = Date.now() - JOB_RETENTION_MS
      for (const entry of Object.values(this.entries)) {
        if (terminal.has(entry.summary.status) && !entry.outbox.length && entry.updatedAt < cutoff) delete this.entries[entry.summary.id]
      }
      if (Object.keys(this.entries).length >= MAX_JOBS) {
        const oldestRead = Object.values(this.entries).filter(entry => entry.operation && directoryReads.has(entry.operation) &&
          terminal.has(entry.summary.status) && !entry.outbox.length).sort((a, b) => a.updatedAt - b.updatedAt)[0]
        if (oldestRead) delete this.entries[oldestRead.summary.id]
      }
      if (Object.keys(this.entries).length >= MAX_JOBS) throw new LinkError('JOB_LEDGER_FULL', '电脑的联动任务记录已满')
    }
    const entry = previous ?? {
      summary: { id: job.id, sourceDeviceId: job.sourceDeviceId, status: 'claiming' },
      claimKey: linkKey(), updatedAt: Date.now(), outbox: [], eventCount: 0
    }
    entry.operation = job.operation
    this.entries[job.id] = entry
    const active: NonNullable<LinkWorkbench['active']> = { id: job.id, controller: new AbortController() }
    const lane = directoryReads.has(job.operation) ? 'reader' : 'active'
    this[lane] = active
    try {
      await this.save()
    } catch (error) {
      this[lane] = undefined
      throw error
    }
    active.completion = this.execute(job, entry, accepted, active).catch(error => {
      this.error = error instanceof Error ? error.message.slice(0, 300) : '任务记录无法保存'
    }).finally(() => { if (this[lane] === active) this[lane] = undefined })
  }

  private async execute(job: LinkJob, entry: Entry, accepted: boolean, active: NonNullable<LinkWorkbench['active']>): Promise<void> {
    const signal = active.controller.signal
    let prepared: PreparedJob | undefined
    let preflightError: unknown
    const prepare = async () => {
      try {
        if (!this.operations.includes(job.operation)) throw new LinkError('CAPABILITY_UNAVAILABLE', '此电脑不支持该操作')
        prepared = await this.host.prepare(job, signal)
      } catch (error) { preflightError = error }
    }
    signal.throwIfAborted()
    if (!this.authorized(job.sourceDeviceId)) throw new LinkError('PAIRING_REVOKED', '手机授权已撤销')
    let claimed: LinkJobRecord
    try {
      const route = '/workbench/jobs/' + job.id
      const value = await this.api.request(route + '/claim', { method: 'POST', key: entry.claimKey, signal })
      try { claimed = jobRecord(value) }
      catch { claimed = jobRecord(await this.api.request(route, { signal })) }
    } catch (error) {
      if (signal.aborted || !(error instanceof LinkError) || error.retryable) throw error
      entry.summary.status = 'needs_confirmation'
      entry.summary.message = '未能确认任务已领取'
      await this.save()
      return
    }
    const hasClaimDetails = !claimed.state || Boolean(claimed.request)
    if (claimed.id !== job.id || claimed.sourceDeviceId !== job.sourceDeviceId || claimed.targetDeviceId !== job.targetDeviceId ||
        claimed.operation !== job.operation || hasClaimDetails && (claimed.projectId !== job.projectId || claimed.revision !== job.revision ||
        claimed.conversationId !== job.conversationId) ||
        !['claimed', 'running'].includes(claimed.status)) {
      entry.summary.status = 'needs_confirmation'
      entry.summary.message = '任务状态已变化，请在手机查看原任务'
      await this.save()
      return
    }
    entry.summary.status = 'running'
    await this.save()
    if (accepted) await prepare()
    let diskWrites = Promise.resolve()
    const emit = (event: LinkJobEvent): void => {
      const before = entry.outbox.length
      this.append(entry, { actualRevision: prepared?.actualRevision, ...event })
      if (entry.outbox.length === before) return
      // Persist before posting. One delayed write coalesces bursts from the
      // underlying process, and persist remaining events when the task ends.
      if (before === 0) {
        diskWrites = this.save().catch(error => active.controller.abort(error))
      }
    }
    try {
      signal.throwIfAborted()
      if (!accepted) throw entry.stopRequested ? new LinkError('STOPPED', '电脑已停止任务') : new LinkError('EXECUTOR_REJECTED', '电脑已拒绝')
      if (preflightError) throw preflightError
      if (!prepared || !this.authorized(job.sourceDeviceId)) throw new LinkError('PAIRING_REVOKED', '手机授权已撤销')
      const deliverArtifact = this.policy?.ros?.enabled === true
      const result = await prepared.run({ signal, emit, deliverArtifact })
      signal.throwIfAborted()
      emit({ type: 'succeeded', message: '任务完成', data: result })
      entry.summary.status = 'succeeded'
      entry.summary.message = '任务完成'
    } catch (error) {
      const cancelled = signal.aborted || (error instanceof LinkError && ['EXECUTOR_REJECTED', 'STOPPED'].includes(error.code))
      entry.summary.status = cancelled ? 'cancelled' : 'failed'
      entry.summary.message = error instanceof LinkError ? error.message.slice(0, 250) : cancelled ? '任务已停止' : '电脑执行失败，详情请在电脑查看'
      emit({ type: entry.summary.status, message: entry.summary.message, failureCode: error instanceof LinkError ? error.code : cancelled ? 'STOPPED' : 'EXECUTION_FAILED',
        ...(error instanceof LinkError && error.actualRevision ? { actualRevision: error.actualRevision } : {}) })
    }
    await diskWrites
    await this.save()
    if (!signal.aborted) await this.flush(signal).catch(() => { /* A failed delivery stays in the durable outbox. */ })
  }
}
