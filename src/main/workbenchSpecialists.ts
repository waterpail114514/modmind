import { EventEmitter } from 'node:events'
import { DelegatedMessages, type BindDelegatedInput, type DelegatedMessage } from './delegatedMessages'
import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { assertAgentWriteAllowed } from './agentProtection'
import { readProjectModel } from './projectModels'
import { listProjectDirectory, resolveReadablePath } from './projectTextRead'
import type { ProjectInfo } from '../shared/types'
import type { AiActivity } from '../shared/aiActivity'
import type { AiTokenUsage } from '../shared/types'
import type { SpecialistSessionEvent, SpecialistSessionHeader, SpecialistSessionPage } from '../shared/specialistSession'
import { specialistGapNoticePrefix } from '../shared/specialistSession'
import { MODPACK_MANIFEST } from './modpackService'
import { MODPACK_LOCK_FILE } from './modpackLockService'
import { withProjectMutation } from './projectMutation'

const hash = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')
const running = new Map<string, Promise<void>>()
/** One specialist trajectory stays readable without letting a runaway worker fill the project. */
const TRAIL_MAX_BYTES = 2 * 1024 * 1024
/** Concurrent workers per turn. Extra work waits for a slot instead of failing the dispatch. */
export const MAX_PARALLEL_SPECIALISTS = 4
/** One dispatch call may start this many orders; the rest queue behind the parallel limit. */
export const MAX_BATCH_ORDERS = 8
export const MODPACK_PREPARATION_KEY = 'modpack-selection-and-compatibility'
export const modpackResearchActions = new Set(['modpack_discover', 'mcmod_search', 'mcmod_files'])
const TRAIL_PAGE_LIMIT = 400
/** A finished page must include the last queued write for this receipt. */
const trailWrites = new Map<string, Promise<void>>()
const leases = new Set<string>()
function text(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('专项任务参数无效')
  return value.trim()
}
function paths(value: unknown, root: string, reading: boolean): string[] {
  if (!Array.isArray(value) || value.length > 32) throw new Error('请提供至多 32 个具体文件')
  return [...new Set(value.map(item => {
    const file = text(item, 384).replaceAll('\\', '/')
    if (/^modmind\.project\.json$/i.test(file) || file.split('/').some(p => !p || p === '.' || p === '..' || /[. ]$|[<>:"|?*\x00-\x1f]|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(p)) ||
      file.split('/').some(p => p.startsWith('.') && !(reading && p === '.modmind' && file.startsWith('.modmind/attachments/')))) throw new Error('请选择工程内容文件')
    assertAgentWriteAllowed(root, file)
    return file
  }))]
}
export interface SpecialistOrder {
  key: string; skill: string; request: string; acceptance: string; inputs: string[]; outputs: string[]; sourceDirectory?: string
  fileMode?: 'project' | 'draft'
  /** A value change needs no domain judgement, so the worker runs without loading the skill. */
  light?: boolean
}
interface Receipt extends SpecialistOrder {
  messages?: DelegatedMessage[]
  progress?: { stage: string; updatedAt: string; lastSuccess?: string; lastError?: string }
  turn?: string
  id: string; status: 'queued' | 'running' | 'ready' | 'draft' | 'completed' | 'failed' | 'interrupted'; startedAt: string
  finishedAt?: string; model: string; summary?: string; files: string[]; usage?: AiTokenUsage
  before: Record<string, string | null>; peer?: string; prepared?: boolean; draftFiles?: string[]; error?: string
  projectWrites?: Record<string, { previous: string | null; next: string }>
}
const projectAuthorSkills = new Set(['minecraft-mod-development', 'minecraft-addon-development', 'minecraft-server-plugin-development',
  'minecraft-content-assets', 'minecraft-modpack-authoring', 'minecraft-build-repair', 'minecraft-combat-animation', 'minecraft-combat-vfx'])
function allowsProjectFiles(order: SpecialistOrder): boolean {
  return projectAuthorSkills.has(order.skill) && order.outputs.length > 0 && order.outputs.every(file =>
    /\.(?:json5?|snbt|toml|ya?ml|cfg|conf|properties|mcmeta|mcfunction|js|ts|zs|java|kt|kts|gradle|xml|txt|lang|md)$/i.test(file) &&
    ![MODPACK_MANIFEST, MODPACK_LOCK_FILE].includes(file.toLowerCase()))
}
type ProjectFileAccess = (file: string, value?: string) => Promise<Buffer | null>
/** The receipt identity is visible to the worker so its own trajectory can be recorded. */
export interface SpecialistContext extends SpecialistOrder {
  id: string; startedAt: string; model: string
  messages?: DelegatedMessage[]
  bindInput?: BindDelegatedInput
  projectFile?: ProjectFileAccess
}
export interface SpecialistRun {
  (order: SpecialistContext, directory: string, signal: AbortSignal, model: string, checkpoint: (model?: { file: string; content: string }, inspectedDraft?: ModelDraftInspection) => Promise<string[]>): Promise<{ summary: string; draftOnly?: boolean; usage?: AiTokenUsage }>
}
export type ModelDraftInspection = { file: string; digest: string }
export function inspectModelDraft(file: string, source: string | Buffer): ModelDraftInspection {
  return { file, digest: hash(source) }
}
function hasGeometry(model: Awaited<ReturnType<typeof readProjectModel>>) {
  return model.blockbench?.elements.some(element =>
    (Array.isArray(element.from) && Array.isArray(element.to) && element.from.length === 3 && element.to.length === 3 &&
      element.from.every(Number.isFinite) && element.to.every(Number.isFinite) && element.from.some((n,i) => n !== (element.to as number[])[i])) ||
    (element.vertices && typeof element.vertices === 'object' && Object.keys(element.vertices).length >= 3 &&
      element.faces && typeof element.faces === 'object' && Object.keys(element.faces).length > 0))
}
async function content(root: string, file: string) {
  assertAgentWriteAllowed(root, file)
  const target = path.join(root, file)
  const stat = await fs.stat(target).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return null; throw e })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024) throw new Error('专项材料仅支持 32 MiB 以内的普通文件')
  return fs.readFile(target)
}
async function writeFile(root: string, file: string, data: string | Buffer, beforeRename?: () => Promise<void>) {
  assertAgentWriteAllowed(root, file)
  const target = path.join(root, file)
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temporary = path.join(path.dirname(target), randomUUID() + '.tmp')
  try {
    await fs.writeFile(temporary, data, { flag: 'wx' })
    await beforeRename?.()
    await fs.rename(temporary, target)
  }
  finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
}

/** The active receipt determines where declared outputs are read and written. */
export async function specialistFile(order: SpecialistOrder & Pick<SpecialistContext, 'projectFile'>, workspace: string, input: Record<string, unknown>, signal: AbortSignal, skillDirectory?: string, sourceProject?: ProjectInfo) {
  signal.throwIfAborted()
  const file = text(input.path,384)
  const reference = skillDirectory && /^skill:references\/(?:[\w.-]+\/)*[\w.-]+\.(?:md|json|txt)$/i.test(file)
  const staged = order.inputs.includes(file) || order.outputs.includes(file)
  let readRoot = workspace
  if (!staged && !reference) {
    if (!sourceProject || !order.sourceDirectory || (file !== order.sourceDirectory && !file.startsWith(order.sourceDirectory + '/')) ||
        (input.operation !== 'read' && input.operation !== 'list-source')) throw new Error('该文件不在本次专项范围内')
    paths([file], sourceProject.path, false)
    if (input.operation === 'list-source') return listProjectDirectory(sourceProject, file, input.offset ?? 0, 80)
    await resolveReadablePath(sourceProject, file)
    readRoot = sourceProject.path
  }
  if (input.operation === 'preview-model' && !reference && /\.bbmodel$/i.test(file)) {
    const preview = await readProjectModel(workspace, file)
    return { path: file, opened: true, elements: preview.blockbench?.elements.length ?? 0, warnings: preview.warnings }
  }
  if (input.operation === 'read') {
    const bytes = reference ? await content(skillDirectory!, file.slice('skill:'.length)) :
      order.projectFile && staged ? await order.projectFile(file) : await content(readRoot, file)
    if (!bytes) return { path:file, exists:false }
    if (/\.(?:png|jpe?g|webp)$/i.test(file)) {
      if (bytes.length > 8*1024*1024) throw new Error('参考图超过 8 MiB')
      const mime = /\.png$/i.test(file) ? 'png' : /\.webp$/i.test(file) ? 'webp' : 'jpeg'
      return { path:file, dataUrl:'data:image/'+mime+';base64,'+bytes.toString('base64') }
    }
    const offset = input.offset ?? 0
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('读取位置无效')
    const source = bytes.toString('utf8')
    return { path:file, text:source.slice(offset,offset+12000), nextOffset: offset+12000 < source.length ? offset+12000 : null }
  }
  if (input.operation !== 'write' || !order.outputs.includes(file) || typeof input.content !== 'string' || input.content.length > 1024*1024) throw new Error('写入需要约定的输出文件和文本内容')
  if (order.projectFile) {
    await order.projectFile(file, input.content)
    return { path: file, bytes: Buffer.byteLength(input.content), saved: true, location: 'project' as const }
  }
  await writeFile(workspace, file, input.content)
  return { path:file, bytes:Buffer.byteLength(input.content), saved:true }
}

/** Trajectories are keyed by receipt id, outside any one conversation scope. */
export function specialistTrailPath(root: string, id: string): string {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('专项回执编号无效')
  return path.join(root, '.modmind', 'specialists', 'sessions', id + '.jsonl')
}

/** Skip individual oversized events. A durable marker also fits when the JSONL is full. */
export function appendSpecialistTrail(root: string, id: string, event: SpecialistSessionEvent): Promise<void> {
  let file: string
  try { file = specialistTrailPath(root, id) } catch { return Promise.resolve() }
  const line = JSON.stringify(event) + '\n'
  const bytes = Buffer.byteLength(line)
  const write = (trailWrites.get(file) ?? Promise.resolve()).then(async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    const size = await fs.stat(file).then(stat => stat.size).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return 0
      throw error
    })
    if (size + bytes > TRAIL_MAX_BYTES) {
      await fs.appendFile(file + '.incomplete', '')
      const omitted: SpecialistSessionEvent = { kind: 'output', payload: { kind: 'warning', time: event.payload.time,
        content: '这条过程记录超过剩余容量，已省略正文。', notice: { key: specialistGapNoticePrefix + size, detail: '回放记录缺失' }, terminal: false, recoverable: true } }
      const marker = JSON.stringify(omitted) + '\n'
      if (size + Buffer.byteLength(marker) <= TRAIL_MAX_BYTES) await fs.appendFile(file, marker)
      return
    }
    await fs.appendFile(file, line)
  }).catch(async () => {
    // Keep valid records readable after a failed append, too.
    await fs.appendFile(file + '.incomplete', '').catch(() => undefined)
  })
  trailWrites.set(file, write)
  return write.finally(() => { if (trailWrites.get(file) === write) trailWrites.delete(file) })
}

/** Reads one page of a trajectory; `finished` tells the reader to stop polling. */
export async function readSpecialistSession(root: string, id: string, header: SpecialistSessionHeader, finished: boolean, offset = 0, limit = TRAIL_PAGE_LIMIT): Promise<SpecialistSessionPage> {
  const file = specialistTrailPath(root, id)
  await trailWrites.get(file)
  const data = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return ''; throw error })
  const events: SpecialistSessionEvent[] = []
  let truncated = await fs.stat(file + '.incomplete').then(() => true).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return false
    throw error
  })
  for (const line of data.split('\n')) {
    if (!line) continue
    try {
      const value = JSON.parse(line) as SpecialistSessionEvent
      if (value && (value.kind === 'output' || value.kind === 'progress') && value.payload) {
        events.push(value)
        if (value.kind === 'output' && value.payload.notice?.key?.startsWith(specialistGapNoticePrefix)) truncated = true
      } else truncated = true
    } catch { truncated = true }
  }
  const start = Math.max(0, Math.min(Number.isSafeInteger(offset) ? offset : 0, events.length))
  const size = Math.max(1, Math.min(Number.isSafeInteger(limit) ? limit : TRAIL_PAGE_LIMIT, TRAIL_PAGE_LIMIT))
  return { header, events: events.slice(start, start + size),
    nextOffset: Math.min(events.length, start + size), total: events.length, truncated,
    finished, bytes: Buffer.byteLength(data) }
}

/** One header shape for both the live run and a post-restart reader. */
function sessionHeader(receipt: Receipt): SpecialistSessionHeader {
  return { taskId: receipt.id, key: receipt.key, skill: receipt.skill, request: receipt.request, acceptance: receipt.acceptance,
    inputs: receipt.inputs, outputs: receipt.outputs, ...(receipt.sourceDirectory ? { sourceDirectory: receipt.sourceDirectory } : {}),
    model: receipt.model, startedAt: receipt.startedAt, ...(receipt.finishedAt ? { finishedAt: receipt.finishedAt } : {}),
    phase: receipt.status, ...(receipt.peer ? { peer: / B$/.test(receipt.key) ? 'B' : 'A' } : {}),
    ...(receipt.summary ? { summary: receipt.summary } : {}), ...(receipt.error ? { error: receipt.error } : {}) }
}

/** Reads a trajectory after a restart, when no live WorkbenchSpecialists exists. */
export async function findSpecialistSession(root: string, id: string, offset = 0, limit = TRAIL_PAGE_LIMIT): Promise<SpecialistSessionPage | undefined> {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('专项回执编号无效')
  const scopes = await fs.readdir(path.join(root, '.modmind', 'specialists')).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[]; throw error
  })
  for (const scope of scopes) {
    if (scope === 'sessions') continue
    const file = path.join(root, '.modmind', 'specialists', scope, 'receipts', id + '.json')
    const data = await fs.readFile(file, 'utf8').catch(() => undefined)
    if (!data) continue
    let receipt: Receipt
    try { receipt = JSON.parse(data) as Receipt } catch { continue }
    if (receipt.id !== id) continue
    return readSpecialistSession(root, id, sessionHeader(receipt), Boolean(receipt.finishedAt), offset, limit)
  }
  return undefined
}

/** Counting semaphore; a waiter that is aborted leaves the queue without taking a slot. */
class Semaphore {
  private active = 0
  private readonly waiters: Array<{ grant: () => void; reject: (error: unknown) => void; signal?: AbortSignal; onAbort?: () => void }> = []
  constructor(private readonly limit: number) {}
  async run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    await this.acquire(signal)
    try { return await task() } finally { this.release() }
  }
  private acquire(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.active < this.limit) { this.active += 1; return Promise.resolve() }
    return new Promise<void>((resolve, reject) => {
      const waiter = { grant: () => resolve(), reject, signal } as { grant: () => void; reject: (error: unknown) => void; signal?: AbortSignal; onAbort?: () => void }
      waiter.onAbort = () => {
        const index = this.waiters.indexOf(waiter)
        if (index >= 0) this.waiters.splice(index, 1)
        reject(signal.reason ?? Object.assign(new Error('专项已停止'), { name: 'AbortError' }))
      }
      signal.addEventListener('abort', waiter.onAbort, { once: true })
      this.waiters.push(waiter)
    })
  }
  private release(): void {
    const next = this.waiters.shift()
    if (!next) { this.active -= 1; return }
    if (next.onAbort) next.signal?.removeEventListener('abort', next.onAbort)
    // The slot transfers to the waiter; active stays unchanged.
    next.grant()
  }
}

export class WorkbenchSpecialists {
  private readonly base: string
  private readonly lifetime = new AbortController()
  private owned = new Map<string, Promise<void>>()
  private results = new Map<string, Receipt>()
  private readonly channels = new Map<string, DelegatedMessages>()
  private readonly receiptWrites = new Map<string, Promise<void>>()
  private readonly milestones = new EventEmitter()
  private readonly deliveredReceipts = new Map<string, string>()
  private packPreparation?: string
  private packPreparationRead = false
  /** Orders wait for a free slot instead of failing, so the coordinator never has to do the work itself. */
  private readonly slots = new Semaphore(MAX_PARALLEL_SPECIALISTS)
  constructor(private root: string, scope: string, private turn: string, private model: string | (() => string),
    private skills: string[], private signal: AbortSignal, private run: SpecialistRun,
    private publish: (activity: AiActivity, id: string) => void, private firstModelDraft = false) {
    const relative = '.modmind/specialists/' + hash(scope)
    assertAgentWriteAllowed(root, relative)
    this.base = path.join(root, relative)
  }
  private currentModel() { return typeof this.model === 'function' ? this.model() : this.model }
  /** Start the read-only order before the coordinator decides what to install. */
  async prepareModpack(project: ProjectInfo, request: string): Promise<string> {
    const receipt = [...this.results.values()].find(r => r.turn === this.turn && r.skill === 'diagnosis' && r.key === MODPACK_PREPARATION_KEY)
    if (!receipt) {
      const inputs: string[] = []
      for (const file of [MODPACK_MANIFEST, MODPACK_LOCK_FILE]) {
        const stat = await fs.stat(path.join(this.root, file)).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (stat?.isFile()) inputs.push(file)
      }
      const order = await this.call({ operation: 'start', key: MODPACK_PREPARATION_KEY, skill: 'diagnosis', inputs, outputs: [],
        request: `为 ${project.minecraftVersion} / ${project.loader} 整理整合包的候选模组和安装清单。核对现有清单及锁、平台目录中的兼容版本、依赖和客户端／服务端侧别。区分已核实项与待查项。用户要求：\n${request.slice(0, 7400)}`,
        acceptance: '用户引用项目知识时，用 modmind_project_knowledge_read 搜索后读取原文。通过 modmind_modpack_discover 查询和核对模组标识、目标版本、依赖与侧别。清单逐项给出选择理由和冲突，缺失或离线资料标为待查。安装、写锁和启动验证由主工作台执行。' }) as { taskId: string }
      this.packPreparation = order.taskId
    } else {
      this.packPreparation = receipt.id
      if (['failed', 'interrupted'].includes(receipt.status) && receipt.model === this.currentModel()) await this.call({ operation: 'resume', taskId: receipt.id })
    }
    return `整合包选型、版本兼容、侧别和清单草拟已派给只读专员。用 modmind_workflow_delegate get 读取回执 ${this.packPreparation}（可用 waitMs）；其他专项照常派出。根据回执预览安装计划，由你在真实项目安装、回读锁并验收。`
  }

  /** An unread result is returned to the coordinator even if it skipped get. */
  remainingPackPreparation(): string | undefined {
    if (!this.packPreparation || this.packPreparationRead) return
    const receipt = this.results.get(this.packPreparation)
    if (receipt?.status !== 'completed') throw new Error('整合包调研尚未完成。' + (receipt?.error ?? '请收取或恢复专项回执。') + ' 回执 ' + this.packPreparation)
    this.packPreparationRead = true
    return '整合包调研回执：' + receipt.summary + '\n请根据清单继续原任务，在真实项目核对安装和验证结果。'
  }

  requirePackPreparation(): void {
    if (this.packPreparation && !this.packPreparationRead) throw new Error('请先用 modmind_workflow_delegate get 收取整合包调研回执，再应用安装计划：' + this.packPreparation)
  }
  /** Appends one event to this receipt's own trajectory; it never reaches the main transcript. */
  recordTrail(id: string, event: SpecialistSessionEvent): void {
    void appendSpecialistTrail(this.root, id, event)
    const r = this.results.get(id)
    if (!r || r.finishedAt) return
    const activity = event.kind === 'output' ? event.payload.activity : undefined
    const stage = activity?.title || (event.kind === 'progress' ? event.payload.title : '')
    if (!stage) return
    const failed = activity?.status === 'failed'
    const changedStage = r.progress?.stage !== stage || activity?.status === 'completed' && r.progress?.lastSuccess !== stage
    r.progress = {
      ...r.progress, stage, updatedAt: event.payload.time,
      ...(activity?.status === 'completed' ? { lastSuccess: stage } : {}),
      ...(failed ? { lastError: (activity.detail || stage).slice(0, 200) } : {})
    }
    if (failed || changedStage) {
      this.milestones.emit(id)
      if (!r.peer && (failed || activity?.status === 'completed')) this.emit(r, false)
    }
  }
  /** Reads one page of this receipt's trajectory; the reader polls until `finished`. */
  async readSession(id: string, offset = 0, limit = TRAIL_PAGE_LIMIT): Promise<SpecialistSessionPage | undefined> {
    const receipt = await this.read(text(id, 64))
    if (!receipt) return undefined
    const finished = Boolean(receipt.finishedAt) && !running.has(path.join(this.base, receipt.id))
    return readSpecialistSession(this.root, receipt.id, sessionHeader(receipt), finished, offset, limit)
  }
  private async verifiedFirstDraft(r: Receipt, snapshot: string, file: string) {
    if (!this.firstModelDraft || r.skill !== 'modmind-blockbench-modeling' || r.outputs.length !== 1 ||
        file !== r.outputs[0] || !/\.bbmodel$/i.test(file) || r.before[file] !== null || !r.draftFiles?.includes(file)) return undefined
    const preview = await readProjectModel(snapshot, file)
    if (hasGeometry(preview) && !preview.warnings.length) return '已保存可编辑草稿，模型卡重开验证通过，共 ' + preview.blockbench!.elements.length + ' 个部件。'
  }
  private async persist(receipt: Receipt) {
    const previous = this.receiptWrites.get(receipt.id) ?? Promise.resolve()
    const snapshot = JSON.stringify(receipt)
    const next = previous.catch(() => undefined).then(() => writeFile(this.base, 'receipts/' + receipt.id + '.json', snapshot))
    this.receiptWrites.set(receipt.id, next)
    try { await next; this.results.set(receipt.id, receipt) }
    finally { if (this.receiptWrites.get(receipt.id) === next) this.receiptWrites.delete(receipt.id) }
  }
  private async save(receipt: Receipt) {
    await this.persist(receipt)
    const peer = receipt.peer ? await this.read(receipt.peer) : undefined
    const sealed = Boolean(receipt.peer && (!peer?.finishedAt || !receipt.finishedAt))
    this.emit(receipt, sealed)
    if (peer && !sealed) this.emit(peer, false)
  }
  private emit(receipt: Receipt, sealed: boolean) {
    const stored = receipt.draftFiles ?? (['ready','draft'].includes(receipt.status) ? receipt.outputs : [])
    const drafts = receipt.status === 'completed' ? [] : stored.map(file => path.relative(this.root, path.join(this.base, 'drafts', receipt.id, file)).replaceAll('\\','/'))
    const seconds = receipt.finishedAt ? Math.round((Date.parse(receipt.finishedAt) - Date.parse(receipt.startedAt))/1000) : undefined
    const usage = receipt.usage
    this.publish({ kind: 'tool', tool: 'workbench_specialist', title: receipt.skill === 'diagnosis' ? '专项调查' : '专项制作',
      specialist: { taskId: receipt.id, request: receipt.request.slice(0, 200), skill: receipt.skill, phase: receipt.status,
        peer: receipt.peer ? (/ B$/.test(receipt.key) ? 'B' : 'A') : undefined, sealed },
      status: receipt.error ? 'failed' : receipt.status === 'queued' ? 'running' : receipt.status === 'ready' ? 'running' : receipt.status === 'draft' ? 'completed' : receipt.status, startedAt: receipt.startedAt, completedAt: receipt.finishedAt,
      detail: [receipt.key, receipt.skill, receipt.model, !sealed && receipt.status === 'running' && receipt.progress?.stage, receipt.status === 'queued' ? '等待空闲专员' : '', drafts.length ? '已存草稿' : '', seconds !== undefined ? seconds+' 秒' : '',
        usage?.inputTokens !== undefined ? '输入 '+usage.inputTokens+' token' : '', usage?.outputTokens !== undefined ? '输出 '+usage.outputTokens+' token' : '',
        receipt.model.startsWith('quota /') ? '实扣以账户账单为准' : '', sealed ? '等待两份调查结果' : receipt.error ?? receipt.summary].filter(Boolean).join(' · '),
      files: [...receipt.files, ...drafts].map(file => ({ path: file, operation: receipt.before[file] ? 'edit' : 'create' }))
    }, receipt.id)
  }
  private async read(id: string): Promise<Receipt | undefined> {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('专项回执编号无效')
    const live = this.results.get(id)
    if (live && this.owned.has(path.join(this.base, id))) return live
    const file = 'receipts/' + id + '.json'
    assertAgentWriteAllowed(this.base, file)
    const data = await fs.readFile(path.join(this.base, file), 'utf8').catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return undefined; throw e })
    if (data === undefined) return undefined
    const receipt: Receipt = JSON.parse(data)
    if (receipt.id !== id) throw new Error('专项回执无效')
    if (receipt.sourceDirectory) receipt.sourceDirectory = paths([receipt.sourceDirectory], this.root, false)[0]
    receipt.inputs = paths(receipt.inputs, this.root, true)
    receipt.outputs = paths(receipt.outputs, this.root, false)
    if (receipt.draftFiles) receipt.draftFiles = paths(receipt.draftFiles, this.root, false).filter(file => receipt.outputs.includes(file))
    if (receipt.projectWrites && !running.has(path.join(this.base, id))) {
      for (const file of receipt.outputs) {
        const write = receipt.projectWrites[file]
        if (write && write.previous !== write.next) {
          const live = await content(this.root, file)
          if (live && hash(live) === write.next) {
            write.previous = write.next
            if (!receipt.files.includes(file)) receipt.files.push(file)
          }
        }
      }
    }
    if ((receipt.status === 'running' || receipt.status === 'queued') && !running.has(path.join(this.base, id))) {
      receipt.status = 'interrupted'
      for (const message of receipt.messages ?? []) if (message.status === 'pending') message.status = 'undelivered'
    }
    return receipt
  }
  private async view(r: Receipt, collect = false) {
    const peer = r.peer ? await this.read(r.peer) : undefined
    const sealed = Boolean(r.peer && (!peer?.finishedAt || !r.finishedAt))
    if (collect && !sealed && r.finishedAt) this.deliveredReceipts.set(r.id, r.finishedAt)
    const directory = r.draftFiles?.length || ['ready','draft','completed'].includes(r.status) ? path.join(this.base, 'drafts', r.id) : this.workspace(r)
    const modelCards = r.status === 'completed' ? r.files.filter(file => /\.bbmodel$/i.test(file)).map(file =>
      '[' + path.basename(file) + '](modmind-model:?path=' + encodeURIComponent(file) + ')') : []
    return { taskId: r.id, key: r.key, skill: r.skill, messages: r.messages?.length ? r.messages : undefined, progress: sealed ? undefined : this.results.get(r.id)?.progress ?? r.progress,
      outputs: sealed ? undefined : r.outputs.map(file => ({ path: file, sha256: r.projectWrites?.[file]?.next, state: r.status === 'completed' ? 'final' : r.projectWrites?.[file] ? 'written-provisional' : 'pending' })),
      fileMode: r.skill === 'diagnosis' ? 'read-only' : r.fileMode ?? 'draft', status: r.status, model: r.model, files: r.files, modelCards, draftFiles: r.draftFiles, peer: r.peer, sealed: sealed || undefined, summary: sealed ? undefined : r.summary, error: sealed ? undefined : r.error, usage: r.usage,
      ...(Object.keys(r.projectWrites ?? {}).some(file => r.before[file] != null) ? { originalsDirectory: path.relative(this.root, path.join(this.base, 'originals', r.id)).replaceAll('\\', '/') } : {}),
      draftDirectory: path.relative(this.root, directory).replaceAll('\\', '/') }
  }
  private workspace(r: Receipt) {
    // Each pack survey uses its own snapshot, including when a previous turn had a lock and this one has none.
    const directory = r.skill === 'diagnosis' && r.key === MODPACK_PREPARATION_KEY ? r.id : hash(r.key)
    return path.join(this.base, 'work', directory)
  }
  private async storedReceipts() {
    const names = await fs.readdir(path.join(this.base, 'receipts')).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return []; throw e })
    const tasks = await Promise.all(names.filter(n => /^[a-f0-9]{64}\.json$/.test(n)).map(n => this.read(n.slice(0, -5))))
    return tasks.filter((r): r is Receipt => Boolean(r))
  }
  async call(input: Record<string, unknown>): Promise<unknown> {
    this.signal.throwIfAborted()
    const op = input.operation
    if (op === 'message') {
      const id = text(input.taskId, 64)
      const channel = this.channels.get(id)
      if (!channel) throw new Error('该工单未在本轮运行，请先读取其回执')
      return { taskId: id, message: await channel.post(input.message) }
    }
    if (op === 'list') {
      const tasks = await this.storedReceipts()
      const rows = await Promise.all(tasks.sort((a,b) => b.startedAt.localeCompare(a.startedAt)).slice(0,32).map(r => this.view(r, true)))
      if (rows.some(r => r.taskId === this.packPreparation && r.status === 'completed')) this.packPreparationRead = true
      return rows
    }
    if (op === 'get' || op === 'resume') {
      const id = text(input.taskId, 64)
      if (op === 'get') {
        const job = running.get(path.join(this.base, id))
        const waitMs = input.waitMs ?? 30000
        if (typeof waitMs !== 'number' || !Number.isSafeInteger(waitMs) || waitMs < 0 || waitMs > 45000) throw new Error('专项等待时间为 0 到 45000 毫秒')
        if (job && waitMs > 0) {
          let timer: ReturnType<typeof setTimeout> | undefined
          let wake!: () => void
          const change = new Promise<void>(resolve => { wake = resolve; if (input.waitForProgress === true) this.milestones.once(id, wake); timer = setTimeout(wake, waitMs) })
          try { await Promise.race([job, change]) }
          finally { clearTimeout(timer); this.milestones.off(id, wake) }
        }
      }
      const r = await this.read(id)
      if (!r) throw new Error('本会话未找到该专项任务')
      if (op === 'resume' && !running.has(path.join(this.base,id)) && r.status !== 'completed') {
        if (r.model !== this.currentModel()) throw new Error('恢复专项需要原模型和线路')
        if (r.skill !== 'diagnosis' && !this.skills.includes(r.skill)) throw new Error('该专项技能当前未启用')
        await this.start(r, true)
      }
      this.results.set(r.id, r)
      if (r.id === this.packPreparation && r.status === 'completed') this.packPreparationRead = true
      return this.view(r, true)
    }
    if (op !== 'start' && op !== 'diagnose-pair' && op !== 'batch') throw new Error('未知专项操作')
    // A batch dispatches several independent deliverables in one call, so the coordinator
    // spends one tool turn on the whole plan instead of one turn per worker.
    if (op === 'batch') return this.batch(input)
    const pair = op === 'diagnose-pair'
    const skill = pair ? 'diagnosis' : text(input.skill, 80)
    if (skill !== 'diagnosis' && !this.skills.includes(skill)) throw new Error('当前工程未开放此专项 skill')
    const scope = input.sourceDirectory === undefined ? undefined : paths([input.sourceDirectory], this.root, false)[0]
    if (scope && !(await fs.stat(path.join(this.root, scope))).isDirectory()) throw new Error('只读资料范围需要一个现有的项目子目录')
    const fileMode = input.fileMode
    if (fileMode !== undefined && fileMode !== 'project' && fileMode !== 'draft') throw new Error('未知的专项写入模式')
    const order: SpecialistOrder = { key: text(input.key, pair ? 76 : 80), skill, request: text(input.request, 8000), acceptance: text(input.acceptance, 1600),
      inputs: paths(input.inputs, this.root, true), outputs: paths(input.outputs ?? (pair ? [] : undefined), this.root, false),
      ...(fileMode ? { fileMode } : {}),
      ...(input.light === true ? { light: true } : {}), ...(scope ? { sourceDirectory: scope } : {}) }
    if (skill === 'diagnosis' ? order.outputs.length > 0 : !order.outputs.length) throw new Error('调查只读；制作需要声明交付文件')
    if (fileMode === 'project' && !allowsProjectFiles(order)) throw new Error('直接写项目需要制作专员及明确的源码、配方、脚本或配置文件')
    const idFor = (item: SpecialistOrder) => hash(JSON.stringify([this.turn, item]))
    if (pair) {
      const [a,b] = [' A',' B'].map(suffix => ({ ...order, key: order.key + suffix }))
      const ids = [idFor(a), idFor(b)]
      return Promise.all([this.submit(a, ids[0], ids[1]), this.submit(b, ids[1], ids[0])])
    }
    const id = idFor(order)
    return this.submit(order, id)
  }
  /** Start several orders at once; each keeps its own receipt, key and lease. */
  private async batch(input: Record<string, unknown>): Promise<unknown[]> {
    if (!Array.isArray(input.orders) || !input.orders.length) throw new Error('批量派工需要至少一项工作')
    if (input.orders.length > MAX_BATCH_ORDERS) throw new Error('一次最多派发 ' + MAX_BATCH_ORDERS + ' 项工作')
    const results: unknown[] = []
    for (const entry of input.orders) {
      if (!entry || typeof entry !== 'object') throw new Error('批量派工的工作项无效')
      const item = entry as Record<string, unknown>
      results.push(await this.call({ operation: 'start', ...item }))
    }
    return results
  }
  private async submit(order: SpecialistOrder, id: string, peer?: string) {
    const saved = await this.read(id)
    if (saved) { this.results.set(saved.id, saved); return this.view(saved) }
    const r: Receipt = { ...order, id, turn: this.turn, peer, status: 'queued', startedAt: new Date().toISOString(), model: this.currentModel(), before: {}, files: [] }
    if (!r.fileMode && allowsProjectFiles(r) && !/(?:只(?:交|做|要)|仅(?:交|做)|先给).{0,8}(?:草稿|预览)|(?:不要|先别|不许).{0,4}(?:写入|改动|修改)(?:真实|原)?项目|\bdraft only\b/i.test(r.request)) r.fileMode = 'project'
    await this.start(r, false)
    return this.view(r)
  }
  private projectFile(r: Receipt, workspace: string, signal: AbortSignal, file: string, value?: string): Promise<Buffer | null> {
    return withProjectMutation(this.root, async () => {
      signal.throwIfAborted()
      if (r.fileMode !== 'project' || !r.outputs.includes(file) && !(value === undefined && r.inputs.includes(file))) throw new Error('文件超出派工范围')
      const current = await content(this.root, file)
      if (value === undefined) return current
      if (!value.length) throw new Error('约定输出不能为空')
      if (/\.(?:json|mcmeta)$/i.test(file)) JSON.parse(value.replace(/^\uFEFF/, ''))
      const previous = current && hash(current)
      const bytes = Buffer.from(value), next = hash(bytes)
      const prior = r.projectWrites?.[file]
      // A pending intent survives a crash on either side of the atomic rename.
      if (previous !== (prior ? prior.previous : r.before[file]) && previous !== prior?.next) throw new Error('项目文件已被其他操作修改，请保留现有内容并重新派工：' + file)
      if (!prior && current) await writeFile(this.base, path.join('originals', r.id, file), current)
      await writeFile(workspace, file, bytes)
      r.projectWrites ??= {}
      r.projectWrites[file] = { previous, next }
      await this.persist(r)
      await writeFile(this.root, file, bytes, async () => {
        signal.throwIfAborted()
        const latest = await content(this.root, file)
        if ((latest && hash(latest)) !== previous) throw new Error('项目文件在保存期间发生变化：' + file)
      })
      r.projectWrites[file] = { previous: next, next }
      if (!r.files.includes(file)) r.files.push(file)
      r.progress = { ...r.progress, stage: '已写入，待最终验收', updatedAt: new Date().toISOString(), lastSuccess: '已写入 ' + file }
      await this.save(r)
      this.milestones.emit(r.id)
      return bytes
    })
  }
  private async start(r: Receipt, resume: boolean) {
    const key = path.join(this.base, r.id)
    const workspace = this.workspace(r)
    const snapshot = path.join(this.base, 'drafts', r.id)
    const locks = [workspace, ...r.outputs.map(f => path.join(this.root, f))].map(f => process.platform === 'win32' ? f.toLowerCase() : f)
    if (running.has(key)) return
    if (locks.some(f => leases.has(f))) throw new Error('该文件或专项现场已有负责人，请读取进行中的回执')
    locks.forEach(f => leases.add(f))
    const signal = AbortSignal.any([this.signal, this.lifetime.signal])
    if (resume) for (const message of r.messages ?? []) if (message.status === 'undelivered') message.status = 'pending'
    const channel = new DelegatedMessages(r.messages ??= [], async receipt => {
      if (receipt) {
        const time = receipt.receivedAt ?? new Date().toISOString()
        const title = receipt.status === 'received' ? '已收到主代理补充' : '主代理补充未送达'
        const itemId = 'instruction-' + hash(receipt.text)
        this.recordTrail(r.id, { kind: 'output', payload: { time, kind: 'tool', content: title, itemId, streamId: itemId,
          activity: { kind: 'tool', title, status: receipt.status === 'received' ? 'completed' : 'failed', startedAt: time, completedAt: time, detail: receipt.text } } })
      }
      await this.persist(r)
      this.milestones.emit(r.id)
    })
    this.channels.set(r.id, channel)
    let publishOnly = resume && r.status === 'ready' && !r.messages?.some(message => message.status !== 'received')
    const ownerPath = 'owners/' + hash(r.key) + '.json'
    let started!: () => void
    let failStart!: (error: unknown) => void
    const prepared = new Promise<void>((resolve, reject) => { started = resolve; failStart = reject })
    const job = (async () => {
      try {
        signal.throwIfAborted()
        assertAgentWriteAllowed(this.root, path.relative(this.root, workspace))
        // A recoverable receipt exists before the first paid call, and before the
        // order waits for a slot, so a queued order is never a lost order.
        if (!publishOnly) { r.status = 'queued'; await this.save(r) }
        started()
        await this.slots.run(signal, async () => {
          await fs.mkdir(workspace, { recursive: true })
          if (!publishOnly) {
            const owner = await content(this.base, ownerPath)
            if (resume && owner && JSON.parse(owner.toString('utf8')).id !== r.id) throw new Error('该专项已进入新一轮，请使用最新回执。原草稿保存在本回执中')
            if (resume && r.prepared && r.draftFiles?.length === 1 && !r.messages?.some(message => message.status !== 'received')) {
              const summary = await this.verifiedFirstDraft(r, snapshot, r.draftFiles[0]).catch(() => undefined)
              if (summary) {
                r.summary = summary
                r.status = 'ready'
                publishOnly = true
              }
            }
            await writeFile(this.base, ownerPath, JSON.stringify({ id: r.id }))
          }
          if (!publishOnly && (!resume || !r.prepared)) {
            for (const file of new Set([...r.inputs, ...r.outputs])) {
              assertAgentWriteAllowed(workspace, file)
              const bytes = await content(this.root, file)
              if (r.outputs.includes(file)) r.before[file] = bytes && hash(bytes)
              if (bytes) await writeFile(workspace, file, bytes)
              else if (r.inputs.includes(file)) throw new Error('找不到专项输入文件 ' + file)
              else await fs.rm(path.join(workspace, file), { force: true })
            }
            r.prepared = true
          }
          delete r.error
          delete r.finishedAt
          if (!publishOnly) {
            r.status = 'running'
            await this.save(r)
            const savedModels = new Map<string, string>()
            const automaticModels = new Map<string, string>()
            const deliveredDraft = new AbortController()
            const workerSignal = AbortSignal.any([signal, deliveredDraft.signal])
            let draftSummary: string | undefined
            const saveCheckpoint = async (model?: { file: string; content: string }, inspection?: ModelDraftInspection) => {
              workerSignal.throwIfAborted()
              if (model && r.outputs.includes(model.file) && /\.bbmodel$/i.test(model.file) && Buffer.byteLength(model.content) <= 16 * 1024 * 1024) {
                const previous = await content(workspace, model.file)
                const digest = previous && hash(previous)
                if (digest === r.before[model.file] || digest === automaticModels.get(model.file)) {
                  signal.throwIfAborted()
                  await writeFile(workspace, model.file, model.content)
                  automaticModels.set(model.file, hash(model.content))
                }
              }
              for (const file of r.outputs.filter(file => /\.bbmodel$/i.test(file))) {
                const bytes = await content(workspace, file)
                if (!bytes?.length) continue
                const digest = hash(bytes)
                if (digest === r.before[file] || digest === savedModels.get(file)) continue
                try { await readProjectModel(workspace, file) } catch { continue }
                signal.throwIfAborted()
                await writeFile(snapshot, file, bytes)
                savedModels.set(file, digest)
                r.draftFiles = [...new Set([...(r.draftFiles ?? []), file])]
                await this.save(r)
              }
              // Only a complete candidate or an explicitly reopened draft can end this specialist.
              // Existing files, multi-output jobs and final-quality work keep their ordinary acceptance.
              if (inspection && savedModels.get(inspection.file) === inspection.digest) {
                const verified = await this.verifiedFirstDraft(r, snapshot, inspection.file)
                if (verified) {
                  signal.throwIfAborted()
                  draftSummary = verified
                  deliveredDraft.abort()
                }
              }
              return r.draftFiles ?? []
            }
            let pending: Promise<unknown> = Promise.resolve()
            const checkpoint: Parameters<SpecialistRun>[4] = (model, file) => {
              const next = pending.then(() => saveCheckpoint(model, file))
              pending = next.catch(() => undefined)
              return next
            }
            let acceptingFiles = true
            const projectFile: ProjectFileAccess = (file, value) => {
              if (!acceptingFiles) return Promise.reject(new Error('本次专项已收尾'))
              const access = pending.then(() => this.projectFile(r, workspace, workerSignal, file, value))
              pending = access.then(() => undefined, () => undefined)
              return access
            }
            const context: SpecialistContext = { ...r, bindInput: channel.bind, ...(r.fileMode === 'project' ? { projectFile } : {}) }
            const result = await this.run(context, workspace, workerSignal, r.model, checkpoint).catch(error => {
              if (draftSummary && !signal.aborted) return { summary: draftSummary, draftOnly: false, usage: undefined }
              throw error
            }).finally(() => { acceptingFiles = false; return pending })
            if (!await channel.finish()) throw new Error('专项有补充未送达，请读取 messages 并核对草稿后继续')
            signal.throwIfAborted()
            r.summary = result.summary.slice(0,4000); r.usage = result.usage
            if (!r.outputs.length) {
              r.status = 'completed'
              return
            }
            if (draftSummary) r.summary = draftSummary
            assertAgentWriteAllowed(this.root, path.relative(this.root, snapshot))
            const changedDrafts: string[] = []
            for (const file of r.outputs) {
              const draft = await content(draftSummary ? snapshot : workspace, file)
              if (!draft?.length) throw new Error('草稿缺少约定内容 ' + file)
              if (hash(draft) !== r.before[file]) changedDrafts.push(file)
              if (!draftSummary) await writeFile(snapshot, file, draft)
            }
            r.draftFiles = [...r.outputs]
            if (result.draftOnly && !draftSummary) {
              r.draftFiles = r.outputs.filter(file => savedModels.has(file) || changedDrafts.includes(file))
              if (!r.draftFiles.length) throw new Error('专员未保存新草稿')
              r.status = 'draft'; return
            }
            r.status = 'ready'; await this.save(r)
          }
          signal.throwIfAborted()
          // Check every destination before publishing. Saved digests make interrupted publication replayable.
          const outputs = new Map<string, Buffer>()
          for (const file of r.outputs) {
            const draft = await content(snapshot, file)
            if (!draft?.length) throw new Error('草稿缺少约定内容 ' + file)
            if (/\.bbmodel$/i.test(file)) {
              const preview = await readProjectModel(snapshot, file)
              if (!hasGeometry(preview)) throw new Error('可编辑模型缺少可预览的几何体 ' + file)
            } else if (/\.json$/i.test(file)) JSON.parse(draft.toString('utf8').replace(/^\uFEFF/, ''))
            const current = await content(this.root, file)
            const digest = current && hash(current)
            if (r.projectWrites?.[file] && digest !== r.projectWrites[file].next) throw new Error('项目文件与专员写入记录不一致，请核对后重新派工：' + file)
            if (digest !== hash(draft) && digest !== r.before[file]) throw new Error('源文件已被修改，草稿保留供合并 ' + file)
            if (digest !== hash(draft)) outputs.set(file, draft)
          }
          for (const [file, bytes] of outputs) {
            signal.throwIfAborted()
            const latest = await content(this.root, file)
            if ((latest && hash(latest)) !== r.before[file]) throw new Error('源文件已被修改 ' + file)
            await writeFile(this.root, file, bytes)
          }
          r.files = [...r.outputs]; r.status = 'completed'
        })
      } catch (error) {
        failStart(error)
        if (r.status !== 'ready') {
          r.status = signal.aborted ? 'interrupted' : 'failed'
          const owner = await content(this.base, ownerPath).catch(() => null)
          if (r.prepared && owner && JSON.parse(owner.toString('utf8')).id === r.id) {
            for (const file of r.outputs) {
              const draft = await content(workspace, file).catch(() => null)
              if (draft?.length && hash(draft) !== r.before[file]) {
                await writeFile(snapshot, file, draft)
                r.draftFiles = [...new Set([...(r.draftFiles ?? []), file])]
              }
            }
          }
        }
        r.error = error instanceof Error ? error.message : String(error)
      } finally {
        this.channels.delete(r.id)
        r.finishedAt = new Date().toISOString()
        try {
          if (!await channel.finish() && r.status === 'completed') {
            r.status = 'failed'
            r.error = '有补充未送达，请读取工单结果并核对已有改动'
          }
          await this.save(r)
        } finally { locks.forEach(f => leases.delete(f)); running.delete(key); this.owned.delete(key) }
      }
    })()
    running.set(key, job); this.owned.set(key, job)
    // Return only after a recoverable receipt exists, before the first paid call.
    void job.catch(() => undefined)
    await prepared
  }
  async collectUnread(): Promise<string | undefined> {
    const unread = [...this.results.values()].filter(r => r.turn === this.turn && r.finishedAt && this.deliveredReceipts.get(r.id) !== r.finishedAt)
    const summaries = []
    for (const receipt of unread) {
      const view = await this.view(receipt, true)
      if (!view.sealed) summaries.push({ taskId: view.taskId, key: view.key, status: view.status, outputs: view.outputs, messages: view.messages?.map(m => ({ text: m.text.slice(0, 240), status: m.status })),
        summary: view.summary?.slice(0, 600), error: view.error?.slice(0, 400) })
    }
    if (summaries.length) return '专员工单已结束，下面是尚未收取的回执。结合验收结果答复；需要详情可用原 taskId 查询。\n' + JSON.stringify(summaries)
  }

  async settle() { await Promise.all(this.owned.values()) }
  /**
   * The plan says which domains this turn needs. A coordinator that answers without
   * ever dispatching one of them did the work itself; refuse the finish instead of
   * trusting the prompt. Returns the skills still missing.
   */
  missingDispatches(skills: readonly string[]): string[] {
    const dispatched = new Set([...this.results.values()].filter(receipt => receipt.turn === this.turn).map(receipt => receipt.skill))
    return skills.filter(skill => !dispatched.has(skill))
  }
  async restoreTurn() {
    for (const r of await this.storedReceipts()) {
      if (r.turn === this.turn) this.results.set(r.id, r)
    }
  }
  async close() { this.lifetime.abort(); await this.settle() }
  /**
   * Missing dispatches are a hard stop: the coordinator answers a turn whose required
   * domains never reached a worker. The receipt check runs after settlement so a worker
   * that already ran always counts, and the message is the one the retry layer shows.
   */
  assertDispatched(skills: readonly string[]) {
    const missing = this.missingDispatches(skills)
    if (!missing.length) return
    // The wording matches the existing "completion check failed" family, so the user
    // gets the actionable reply instead of an unknown failure.
    const error = new Error('ModMind 完成检查未通过：本轮安排的 ' + missing.join('、') + ' 还没有派出。请通过 modmind_workflow_delegate 派工并收取回执后再交付。')
    error.name = 'ExternalAgentMissingDispatchError'
    throw error
  }
  delivery(answer: string) {
    const linked = new Set([...answer.matchAll(/\]\(modmind-model:\?path=([^\s)]+)\)/gi)].flatMap(match => {
      try { return [decodeURIComponent(match[1])] } catch { return [] }
    }))
    const lines = [...this.results.values()].flatMap(r => {
      if (r.status !== 'completed' && r.draftFiles?.length) return r.draftFiles.filter(f => /\.bbmodel$/i.test(f)).map(f => {
        const file = path.relative(this.root, path.join(this.base,'drafts',r.id,f)).replaceAll('\\','/')
        return '[草稿 ' + path.basename(f) + '](modmind-model:?path=' + encodeURIComponent(file) + ')'
      })
      if (r.status !== 'completed') return []
      return r.files.flatMap(file => /\.bbmodel$/i.test(file) && !linked.has(file)
        ? ['[' + path.basename(file) + '](modmind-model:?path=' + encodeURIComponent(file) + ')']
        : !answer ? [file] : [])
    })
    return [answer, ...lines].filter(Boolean).join('\n\n')
  }
}
