import { AiRunClock } from './aiRunClock'
import { scopedFilePath } from './scopedFilePath'
import type { SpecialistImages } from './specialistImages'
import { pngEvidence } from './textureEvidence'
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
import { isSpecialistLevel, MAX_SPECIALIST_FILES, type SpecialistLevel } from '../shared/smartWorkflow'
import { normalizeAiModelSelection, type AiModelSelection } from '../shared/aiSelection'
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
// Preserve the workspace location of surveys saved before dispatch became optional.
const LEGACY_MODPACK_PREPARATION_KEY = 'modpack-selection-and-compatibility'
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
  if (!Array.isArray(value) || value.length > MAX_SPECIALIST_FILES) throw new Error('请提供至多 ' + MAX_SPECIALIST_FILES + ' 个具体文件')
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
  level?: SpecialistLevel
  /** A value change needs no domain judgement, so the worker runs without loading the skill. */
  light?: boolean
  /** Assigned by the host only. Links an independent visual review to its frozen source. */
  modelReview?: { parentId: string; file: string; digest: string }
}
interface Receipt extends SpecialistOrder {
  originalModelRequest?: string
  revisionFeedback?: string
  revisionEvidence?: string
  awaitingModelReview?: boolean
  publishedModelVersions?: Record<string, string>
  verdict?: ModelReviewVerdict
  selection?: AiModelSelection
  messages?: DelegatedMessage[]
  progress?: { stage: string; updatedAt: string; lastSuccess?: string; lastError?: string }
  turn?: string
  id: string; status: 'queued' | 'running' | 'ready' | 'draft' | 'completed' | 'failed' | 'interrupted'; startedAt: string
  elapsedMs?: number; finishedAt?: string; model: string; summary?: string; files: string[]; usage?: AiTokenUsage
  before: Record<string, string | null>; peer?: string; prepared?: boolean; draftFiles?: string[]; error?: string
  projectWrites?: Record<string, { previous: string | null; next: string }>
}
type ModelReviewVerdict = 'pass' | 'revise' | 'uncertain'
export type ModelReviewReceipt = Pick<Receipt, 'status' | 'summary' | 'error' | 'verdict'> & { taskId: string; modelReview: NonNullable<Receipt['modelReview']> }
type ModelEvidence = { frames: Array<{ view: string; dataUrl: string }>; geometry: { index: string; locations: string } }
type CoordinatorReview = {
  originalRequest: string
  capture: (source: Buffer, file: string, directory: string, signal: AbortSignal) => Promise<ModelEvidence>
}
interface EvidenceReceipt {
  files: string[]
  opened: string[]
  decision?: 'pass' | 'revise'
  feedback?: string
}
function reviewVerdict(answer: string): ModelReviewVerdict {
  const finalLine = answer.trimEnd().split('\n').at(-1)
  if (finalLine === 'REVIEW_PASS') return 'pass'
  if (finalLine === 'REVIEW_REVISE') return 'revise'
  return 'uncertain'
}
function modelReviewDigest(source: Buffer, frozen: Buffer) {
  return source === frozen ? hash(source) : hash(hash(source) + hash(frozen))
}
function originalModelImages(request: string) {
  return [...request.matchAll(/^- (\.modmind\/attachments\/[^\r\n]+?\.(?:png|webp|jpe?g)) \(image,/gim)].map(match => match[1])
}
function allowsProjectFiles(order: SpecialistOrder): boolean {
  if (order.skill === 'modmind-image-assets') return order.outputs.length > 0 && order.outputs.every(file => /\.png$/i.test(file))
  return order.skill !== 'diagnosis' && order.outputs.length > 0 && order.outputs.every(file =>
    /\.(?:json5?|snbt|toml|ya?ml|cfg|conf|properties|mcmeta|mcfunction|js|ts|zs|java|kt|kts|gradle|xml|txt|lang|md)$/i.test(file) &&
    ![MODPACK_MANIFEST, MODPACK_LOCK_FILE].includes(file.toLowerCase()))
}
type ProjectFileAccess = (file: string, value?: string | Buffer) => Promise<Buffer | null>
/** The receipt identity is visible to the worker so its own trajectory can be recorded. */
export interface SpecialistContext extends SpecialistOrder {
  originalModelRequest?: string
  revisionFeedback?: string
  id: string; startedAt: string; model: string
  selection?: AiModelSelection
  messages?: DelegatedMessage[]
  pauseClock?: () => (() => void) | undefined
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
export async function specialistFile(order: SpecialistOrder & Pick<SpecialistContext, 'projectFile'>, workspace: string, input: Record<string, unknown>, signal: AbortSignal, skillDirectory?: string, sourceProject?: ProjectInfo, images?: SpecialistImages) {
  signal.throwIfAborted()
  if (order.modelReview && (input.operation !== 'read' || !order.inputs.includes(String(input.path)))) throw new Error('验收只可读取此版本的证据文件')
  if (images && order.skill === 'modmind-image-assets' && input.operation === 'list-images') return { files: await images.list() }
  const file = text(input.path ?? (input.operation === 'list-source' ? order.sourceDirectory ?? '.' : undefined), 384).replaceAll('\\', '/')
  if (images && order.skill === 'modmind-image-assets' && input.operation === 'read-image') {
    const bytes = order.outputs.includes(file) ? (order.projectFile ? await order.projectFile(file) : await content(workspace, file)) : await images.png(file)
    if (!bytes) throw new Error('约定贴图尚未写入')
    return { path: file, ...await pngEvidence(bytes), dataUrl: 'data:image/png;base64,' + bytes.toString('base64') }
  }
  if (images && order.skill === 'modmind-image-assets' && input.operation === 'save-image') {
    if (!order.outputs.includes(file) || !/\.png$/i.test(file)) throw new Error('请指定本专项约定的 PNG 输出')
    const bytes = await images.png(input.sourcePath)
    const evidence = await pngEvidence(bytes)
    signal.throwIfAborted()
    if (order.projectFile) await order.projectFile(file, bytes)
    else await writeFile(workspace, file, bytes, async () => signal.throwIfAborted())
    return { path: file, ...evidence, saved: true, location: order.projectFile ? 'project' : 'draft' }
  }
  if (input.operation === 'model-texture') {
    const output = text(input.texturePath, 384)
    if (order.skill !== 'modmind-blockbench-modeling' || order.projectFile || !order.outputs.includes(output) || !/\.png$/i.test(output) ||
      !/\.bbmodel$/i.test(file) || !(order.outputs.includes(file) || order.inputs.includes(file))) throw new Error('请指定已派工的模型及 PNG 输出')
    const source = await content(workspace, file)
    if (!source) throw new Error('模型草稿不存在')
    const model = JSON.parse(source.toString('utf8'))
    const textures = Array.isArray(model.textures) ? model.textures : []
    const index = input.textureIndex ?? (textures.length === 1 ? 0 : undefined)
    if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0 || index >= textures.length) throw new Error('请选择有效的 textureIndex（从 0 开始）')
    const texture = textures[index]
    const embedded = typeof texture?.source === 'string' && /^data:image\/png;base64,([a-z0-9+/]+={0,2})$/i.exec(texture.source)
    if (!embedded) throw new Error('选中的模型纹理没有内嵌 PNG')
    let bytes: Buffer = Buffer.from(embedded[1], 'base64')
    await pngEvidence(bytes)
    if (input.color !== undefined) {
      if (!order.outputs.includes(file) || typeof input.color !== 'string' || !/^#[a-f0-9]{6}$/i.test(input.color)) throw new Error('改色需要约定的模型输出与 #RRGGBB 颜色')
      bytes = await (await import('sharp')).default(bytes, { limitInputPixels: 24_000_000 }).tint(input.color).png().toBuffer()
      texture.source = 'data:image/png;base64,' + bytes.toString('base64')
    }
    const previous = input.color === undefined ? null : await content(workspace, output)
    await writeFile(workspace, output, bytes, async () => signal.throwIfAborted())
    if (input.color !== undefined) {
      try { await writeFile(workspace, file, JSON.stringify(model), async () => signal.throwIfAborted()) }
      catch (error) {
        if (previous) await writeFile(workspace, output, previous)
        else await fs.rm(await scopedFilePath(workspace, output), { force: true })
        throw error
      }
    }
    const saved = await content(workspace, output)
    const savedModel = await content(workspace, file)
    if (!saved || !savedModel || JSON.parse(savedModel.toString()).textures[index]?.source !== 'data:image/png;base64,' + saved.toString('base64')) throw new Error('导出的 PNG 与模型内嵌贴图不一致，请重新检查工作副本')
    return { path: file, texturePath: output, textureIndex: index, ...await pngEvidence(saved), saved: true, location: 'draft' }
  }
  const reference = skillDirectory && (file === 'skill:SKILL.md' || /^skill:references\/(?:[\w.-]+\/)*[\w.-]+\.(?:md|json|txt)$/i.test(file))
  const staged = order.inputs.includes(file) || order.outputs.includes(file)
  let readRoot = workspace
  if (input.operation === 'list-source' || !staged && !reference) {
    if (!sourceProject || (input.operation !== 'read' && input.operation !== 'list-source') ||
        order.sourceDirectory && file !== order.sourceDirectory && !file.startsWith(order.sourceDirectory + '/')) {
      throw new Error('该文件不在本次专项范围内')
    }
    if (file !== '.' || input.operation !== 'list-source') {
      paths([file], sourceProject.path, true)
      await scopedFilePath(sourceProject.path, file)
    }
    if (input.operation === 'list-source') return listProjectDirectory(sourceProject, file, input.offset ?? 0, 80)
    const scope = await resolveReadablePath(sourceProject, file)
    const source = await fs.stat(scope.realTarget)
    const limit = /\.(?:png|jpe?g|webp)$/i.test(file) ? 8 * 1024 * 1024 : 1024 * 1024
    if (!source.isFile() || source.size > limit) throw new Error('请读取容量范围内的项目文件')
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
      return { path:file, ...(images && mime === 'png' ? await pngEvidence(bytes) : {}), dataUrl:'data:image/'+mime+';base64,'+bytes.toString('base64') }
    }
    const offset = input.offset ?? 0
    if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('读取位置无效')
    const source = bytes.toString('utf8')
    return { path:file, text:source.slice(offset,offset+12000), nextOffset: offset+12000 < source.length ? offset+12000 : null }
  }
  if (input.operation === 'write' && /\.png$/i.test(file)) throw new Error('PNG 需要二进制交付；建模使用 model-texture，图像使用 save-image')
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
  private readonly clocks = new Map<string, AiRunClock>()
  private readonly channels = new Map<string, DelegatedMessages>()
  private readonly receiptWrites = new Map<string, Promise<void>>()
  private readonly milestones = new EventEmitter()
  private readonly deliveredReceipts = new Map<string, string>()
  private readonly ownedReceiptIds = new Set<string>()
  /** Orders wait for a free slot before starting a model session. */
  private readonly slots = new Semaphore(MAX_PARALLEL_SPECIALISTS)
  // Producers may all be waiting for reviews. A review must never queue behind them.
  private readonly reviewSlots = new Semaphore(1)
  private readonly startingReviews = new Map<string, Promise<ModelReviewReceipt>>()
  constructor(private root: string, scope: string, private turn: string, private model: string | (() => string),
    private skills: string[], private signal: AbortSignal, private run: SpecialistRun,
    private publish: (activity: AiActivity, id: string) => void, private firstModelDraft = false,
    private selectionForLevel?: (level: SpecialistLevel) => AiModelSelection | undefined,
    private requireFinalModelReview: boolean | CoordinatorReview = false) {
    const relative = '.modmind/specialists/' + hash(scope)
    assertAgentWriteAllowed(root, relative)
    this.base = path.join(root, relative)
  }
  private currentModel() { return typeof this.model === 'function' ? this.model() : this.model }
  /** Appends one event to this receipt's own trajectory; it never reaches the main transcript. */
  recordTrail(id: string, event: SpecialistSessionEvent): void {
    const clock = this.clocks.get(id)
    if (clock) event.payload.timing = event.kind === 'progress' ? clock.mark() : clock.markOutput(event.payload)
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
    const seconds = receipt.finishedAt && receipt.elapsedMs !== undefined ? Math.floor(receipt.elapsedMs / 1000) : undefined
    const usage = receipt.usage
    this.publish({ kind: 'tool', tool: 'workbench_specialist', title: receipt.modelReview ? '模型独立验收' : receipt.skill === 'diagnosis' ? '专项调查' : '专项制作',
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
    return { taskId: r.id, key: r.key, skill: r.skill, modelReview: r.modelReview, verdict: r.verdict, messages: r.messages?.length ? r.messages : undefined, progress: sealed ? undefined : this.results.get(r.id)?.progress ?? r.progress,
      outputs: sealed ? undefined : r.outputs.map(file => ({ path: file, sha256: r.projectWrites?.[file]?.next, state: r.status === 'completed' ? 'final' : r.projectWrites?.[file] ? 'written-provisional' : 'pending' })),
      fileMode: r.skill === 'diagnosis' ? 'read-only' : r.fileMode ?? 'draft', status: r.status, model: r.model, level: r.level, selection: r.selection, files: r.files, modelCards, draftFiles: r.draftFiles, peer: r.peer, sealed: sealed || undefined, summary: sealed ? undefined : r.summary, error: sealed ? undefined : r.error, usage: r.usage,
      ...(r.awaitingModelReview && r.status === 'draft' ? { nextOperation: 'inspect-model' } : {}),
      ...(Object.keys(r.projectWrites ?? {}).some(file => r.before[file] != null) ? { originalsDirectory: path.relative(this.root, path.join(this.base, 'originals', r.id)).replaceAll('\\', '/') } : {}),
      draftDirectory: path.relative(this.root, directory).replaceAll('\\', '/') }
  }
  private workspace(r: Receipt) {
    // Each pack survey uses its own snapshot, including when a previous turn had a lock and this one has none.
    const directory = r.modelReview || r.skill === 'diagnosis' && r.key === LEGACY_MODPACK_PREPARATION_KEY ? r.id : hash(r.key)
    return path.join(this.base, 'work', directory)
  }
  /** Bind externally textured models to the pixels that will actually accompany the output. */
  private async reviewSource(owner: Receipt, file: string, source: Buffer, final: boolean | 'published' = false) {
    const model = JSON.parse(source.toString('utf8').replace(/^\uFEFF/, ''))
    const textures = Array.isArray(model.textures) ? model.textures : []
    const directory = this.workspace(owner)
    let hasLinkedTexture = false
    let total = source.length
    for (const texture of textures) {
      if (/^data:image\/(?:png|jpe?g|webp);base64,/i.test(texture?.source ?? '')) continue
      const link = texture?.relative_path || texture?.path
      if (typeof link !== 'string' || !link) throw new Error('验收缺少模型贴图 ' + String(texture?.name ?? ''))
      const relative = path.relative(directory, path.resolve(directory, path.dirname(file), link.replaceAll('\\', '/'))).replaceAll('\\', '/')
      paths([relative], this.root, true)
      const produced = owner.outputs.includes(relative)
      const staged = final === 'published' ? this.root : final ? path.join(this.base, 'drafts', owner.id) : directory
      const local = final && !produced ? null : await content(staged, relative)
      const bytes = local ?? (produced ? null : await content(this.root, relative))
      if (!bytes) throw new Error('验收贴图缺失 ' + relative)
      total += bytes.length
      if (total > 48 * 1024 * 1024) throw new Error('模型和验收贴图超过 48 MiB')
      const png = await (await import('sharp')).default(bytes, { limitInputPixels: 16_777_216 }).png().toBuffer()
      texture.source = 'data:image/png;base64,' + png.toString('base64')
      hasLinkedTexture = true
    }
    return hasLinkedTexture ? Buffer.from(JSON.stringify(model)) : source
  }
  private async freezeEvidence(owner: Receipt, originalRequest: string, evidence: string, source: Buffer,
    signal: AbortSignal, capture: (source: Buffer) => Promise<ModelEvidence>) {
    await writeFile(evidence, 'frozen.bbmodel', source)
    const inputs: string[] = []
    const originalImages = originalModelImages(originalRequest)
    const referencePaths = originalImages.length ? paths(originalImages, this.root, true) : owner.inputs.filter(name => /\.(png|webp|jpe?g)$/i.test(name))
    if (referencePaths.length > MAX_SPECIALIST_FILES - 7) throw new Error('验收参考图超出专项输入容量')
    for (const ref of referencePaths) {
      const bytes = await content(this.root, ref)
      if (!bytes?.length || bytes.length > 8*1024*1024) throw new Error('验收参考图不可读取')
      const name = 'reference-' + (inputs.length + 1) + path.extname(ref).toLowerCase()
      await writeFile(evidence, name, bytes)
      inputs.push(name)
    }
    const { frames, geometry } = await capture(source)
    if (!frames.length) throw new Error('验收需要工坊返回模型截图')
    for (const [index, frame] of frames.entries()) {
      const match = /^data:image\/png;base64,([a-z0-9+/=]+)$/i.exec(frame.dataUrl)
      if (!match) throw new Error('工坊截图无效')
      const name = 'view-' + (index + 1) + '-' + frame.view.replace(/[^a-z0-9_-]/gi, '') + '.png'
      const bytes = Buffer.from(match[1], 'base64')
      const shot = await pngEvidence(bytes)
      if (shot.transparent === shot.width * shot.height) throw new Error('工坊截图中没有可见模型')
      await writeFile(evidence, name, bytes)
      inputs.push(name)
    }
    await writeFile(evidence, 'geometry-index.jsonl', geometry.index)
    inputs.push('geometry-index.jsonl')
    if (geometry.locations) {
      await writeFile(evidence, 'geometry-locations.jsonl', geometry.locations)
      inputs.push('geometry-locations.jsonl')
    }
    signal.throwIfAborted()
    return inputs
  }
  async reviewModel(parent: SpecialistContext, file: string, originalRequest: string, signal: AbortSignal,
    capture: (source: Buffer) => Promise<{ frames: Array<{ view: string; dataUrl: string }>; geometry: { index: string; locations: string } }>) {
    const owner = this.results.get(parent.id)
    if (!owner || owner.status !== 'running' || owner.skill !== 'modmind-blockbench-modeling' ||
      !owner.outputs.includes(file) || !/\.bbmodel$/i.test(file)) throw new Error('只能验收本建模工单已保存的模型输出')
    const saved = await content(this.workspace(owner), file)
    if (!saved?.length) throw new Error('请先保存可编辑模型')
    const source = await this.reviewSource(owner, file, saved)
    signal.throwIfAborted()
    const digest = modelReviewDigest(saved, source), id = hash(JSON.stringify([owner.id, file, digest, 'visual-geometry-review-v2']))
    const pending = this.startingReviews.get(id)
    if (pending) return pending
    const start = async () => {
      const existing = await this.read(id)
      if (existing) {
        if (existing.status === 'interrupted') await this.start(existing, true, signal)
        return this.waitForModelReview(parent.id, id)
      }
      const evidence = path.join(this.base, 'review-inputs', id)
      const inputs = await this.freezeEvidence(owner, originalRequest, evidence, source, signal, capture)
      const reviewer: Receipt = { id, key: '模型验收 ' + path.basename(file).slice(0,32) + ' ' + digest.slice(0,8), skill: 'diagnosis',
        modelReview: { parentId: owner.id, file, digest }, request: originalRequest.split('\n\nUSER ATTACHMENTS\n')[0].slice(0,16000), acceptance: '独立查看全部参考图和模型视图，按用户原始需求给出结论和可定位的可见证据。',
        inputs, outputs: [], model: owner.model, level: owner.level, selection: owner.selection,
        turn: this.turn, status: 'queued', startedAt: new Date().toISOString(), before: {}, files: [] }
      await this.start(reviewer, false, signal)
      return this.reviewReceipt(reviewer)
    }
    const job = start()
    this.startingReviews.set(id, job)
    try { return await job } finally { this.startingReviews.delete(id) }
  }
  private reviewReceipt(r: Receipt): ModelReviewReceipt {
    return { taskId: r.id, status: r.status, modelReview: r.modelReview!, verdict: r.verdict, summary: r.summary, error: r.error }
  }
  async waitForModelReview(parentId: string, id: string): Promise<ModelReviewReceipt> {
    const existing = await this.read(id)
    if (!existing?.modelReview || existing.modelReview.parentId !== parentId) throw new Error('找不到本建模工单的验收回执')
    await this.call({ operation: 'get', taskId: id, waitMs: 8000 })
    return this.reviewReceipt((await this.read(id))!)
  }
  async reviewedModel(parentId: string, file: string, source: Buffer, final = false) {
    const owner = this.results.get(parentId) ?? await this.read(parentId)
    return Boolean(owner && owner.outputs.includes(file) && await this.acceptedModelVersion(owner, file, source, final))
  }
  private async acceptedModelVersion(owner: Receipt, file: string, source: Buffer, final: boolean | 'published') {
    const frozen = await this.reviewSource(owner, file, source, final)
    const version = modelReviewDigest(source, frozen)
    if (typeof this.requireFinalModelReview === 'object') {
      const directory = this.coordinatorEvidence(owner, file, version)
      return (await this.evidenceReceipt(directory))?.decision === 'pass' ? version : undefined
    }
    const id = hash(JSON.stringify([owner.id, file, version, 'visual-geometry-review-v2']))
    const receipt = await this.read(id)
    return receipt?.status === 'completed' && receipt.verdict === 'pass' ? version : undefined
  }
  private coordinatorEvidence(owner: Receipt, file: string, version: string) {
    return path.join(this.base, 'coordinator-reviews', owner.id, hash(file), version)
  }
  private async evidenceReceipt(directory: string): Promise<EvidenceReceipt | null> {
    const bytes = await content(directory, 'review.json')
    return bytes && JSON.parse(bytes.toString('utf8'))
  }
  private checkResumeRoute(r: Receipt) {
    if (r.selection && r.level) {
      if (JSON.stringify(normalizeAiModelSelection(r.selection)) !== JSON.stringify(normalizeAiModelSelection(this.selectionForLevel?.(r.level)))) {
        throw new Error('恢复专项需要原工单级别的模型、思考强度和线路')
      }
    } else if (r.model !== this.currentModel()) throw new Error('恢复专项需要原模型和线路')
    if (!this.skillAvailable(r.skill)) throw new Error('该专项技能当前未启用')
  }
  private async coordinatorModel(input: Record<string, unknown>) {
    const review = this.requireFinalModelReview
    if (typeof review !== 'object' || this.firstModelDraft) throw new Error('当前工单未启用主代理模型验收')
    const id = text(input.taskId, 64), file = text(input.path, 384)
    return withProjectMutation(path.join(this.base, 'receipts', hash(id)), async () => {
      this.signal.throwIfAborted()
      const r = await this.read(id)
      if (!r || r.skill !== 'modmind-blockbench-modeling' || !r.outputs.includes(file) || !/\.bbmodel$/i.test(file)) throw new Error('请选择本会话建模工单的模型输出')
      const snapshot = path.join(this.base, 'drafts', id)
      const inspecting = input.operation === 'inspect-model'
      if (!inspecting && (r.status === 'completed' || running.has(path.join(this.base, id)))) {
        if (typeof input.version !== 'string' || !/^[a-f0-9]{64}$/.test(input.version)) throw new Error('请提供已查看的稿件版本')
        const prior = await this.evidenceReceipt(this.coordinatorEvidence(r, file, input.version))
        if (!prior?.decision || prior.decision !== input.verdict || prior.feedback !== input.message) throw new Error('此时只能查询已提交的决定')
        return { ...await this.view(r), version: input.version, decision: prior.decision }
      }
      if (r.status !== 'draft' || !r.awaitingModelReview || !r.finishedAt) throw new Error('等待建模专员提交完整草稿后再验收')
      const saved = await content(snapshot, file)
      if (!saved) throw new Error('找不到本版模型草稿')
      const frozen = await this.reviewSource(r, file, saved, true)
      const version = modelReviewDigest(saved, frozen)
      if ((input.version !== undefined || !inspecting || input.evidence !== undefined) && input.version !== version) throw new Error('模型或贴图版本已变化，请重新打开当前稿件')
      const directory = this.coordinatorEvidence(r, file, version)
      let record = await this.evidenceReceipt(directory)
      if (!record) {
        if (!inspecting || input.evidence !== undefined) throw new Error('请先打开本版验收材料')
        const files = await this.freezeEvidence(r, r.originalModelRequest ?? r.request, directory, frozen, this.signal,
          bytes => review.capture(bytes, file, directory, this.signal))
        record = { files, opened: [] }
        await writeFile(directory, 'review.json', JSON.stringify(record))
      }
      if (inspecting) {
        if (input.evidence === undefined) return { taskId: id, path: file, version, request: (r.originalModelRequest ?? r.request).split('\n\nUSER ATTACHMENTS\n')[0], ...record }
        const evidence = text(input.evidence, 120)
        if (!record.files.includes(evidence)) throw new Error('请选择本版清单内的验收材料')
        const value = await specialistFile({ ...r, inputs: record.files, outputs: [] }, directory, { operation: 'read', path: evidence, offset: input.offset }, this.signal)
        if (!('dataUrl' in value || 'text' in value)) throw new Error('验收材料不可读取，请重新提交')
        if (!record.opened.includes(evidence) && (input.offset ?? 0) === 0) {
          record.opened.push(evidence)
          await writeFile(directory, 'review.json', JSON.stringify(record))
        }
        return { ...value, version }
      }
      const decision = input.verdict
      if (decision !== 'pass' && decision !== 'revise') throw new Error('请给出通过或返修结论')
      const feedback = text(input.message, 4000)
      const missing = record.files.filter(name => name !== 'geometry-locations.jsonl' && !record.opened.includes(name))
      if (missing.length) throw new Error('请先查看本版验收材料 ' + missing.join(', '))
      if (record.decision && record.decision !== decision) throw new Error('该版本已验收，请核对最新稿件')
      if (decision === 'revise') {
        this.checkResumeRoute(r)
        if (record.decision === 'revise' && r.revisionEvidence === file + '@' + version && r.revisionFeedback === feedback) {
          return { ...await this.view(r), version, decision, feedback, needsChangedModel: true }
        }
      }
      record.decision = decision
      record.feedback = feedback
      await writeFile(directory, 'review.json', JSON.stringify(record))
      if (decision === 'pass') {
        for (const other of r.outputs.filter(name => name !== file && /\.bbmodel$/i.test(name))) {
          const bytes = await content(snapshot, other)
          if (!bytes || !await this.reviewedModel(id, other, bytes, true)) return { taskId: id, version, decision, pending: other }
        }
        r.status = 'ready'
      } else {
        r.revisionFeedback = feedback
        r.revisionEvidence = file + '@' + version
      }
      r.awaitingModelReview = false
      await this.start(r, true)
      return { ...await this.view(r), version, decision }
    })
  }
  private async storedReceipts() {
    const names = await fs.readdir(path.join(this.base, 'receipts')).catch((e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return []; throw e })
    const tasks = await Promise.all(names.filter(n => /^[a-f0-9]{64}\.json$/.test(n)).map(n => this.read(n.slice(0, -5))))
    return tasks.filter((r): r is Receipt => Boolean(r))
  }
  async call(input: Record<string, unknown>): Promise<unknown> {
    this.signal.throwIfAborted()
    const op = input.operation
    if (op === 'inspect-model' || op === 'decide-model') return this.coordinatorModel(input)
    if (op === 'message') {
      const id = text(input.taskId, 64)
      if ((await this.read(id))?.modelReview) throw new Error('独立验收只读取冻结的证据')
      const channel = this.channels.get(id)
      if (!channel) throw new Error('该工单未在本轮运行，请先读取其回执')
      return { taskId: id, message: await channel.post(input.message) }
    }
    if (op === 'list') {
      const tasks = await this.storedReceipts()
      const rows = await Promise.all(tasks.sort((a,b) => b.startedAt.localeCompare(a.startedAt)).slice(0,32).map(r => this.view(r, true)))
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
      if (op === 'resume' && r.modelReview) throw new Error('请由原建模工单通过 review-model 收取或恢复独立验收')
      if (op === 'resume' && !running.has(path.join(this.base,id)) && r.status !== 'completed') {
        if (r.awaitingModelReview && r.status === 'draft') return this.view(r)
        this.checkResumeRoute(r)
        await this.start(r, true)
      }
      this.results.set(r.id, r)
      return this.view(r, true)
    }
    if (op !== 'start' && op !== 'diagnose-pair' && op !== 'batch') throw new Error('未知专项操作')
    // A batch dispatches several independent deliverables in one call, so the coordinator
    // spends one tool turn on the whole plan instead of one turn per worker.
    if (op === 'batch') return this.batch(input)
    const pair = op === 'diagnose-pair'
    const skill = pair ? 'diagnosis' : text(input.skill ?? 'general', 80)
    if (!this.skillAvailable(skill)) throw new Error('当前工程未开放此专项 skill')
    const scope = input.sourceDirectory === undefined ? undefined : paths([input.sourceDirectory], this.root, false)[0]
    if (scope && !(await fs.stat(path.join(this.root, scope))).isDirectory()) throw new Error('只读资料范围需要一个现有的项目子目录')
    const fileMode = input.fileMode
    if (fileMode !== undefined && fileMode !== 'project' && fileMode !== 'draft') throw new Error('未知的专项写入模式')
    const level = input.level
    if ((this.selectionForLevel || level !== undefined) && (!isSpecialistLevel(level) || !this.selectionForLevel?.(level))) {
      throw new Error('请按工单难度指定当前托管线路支持的工单级别（1 到 5）')
    }
    const order: SpecialistOrder = { key: text(input.key, pair ? 76 : 80), skill, request: text(input.request, 8000), acceptance: text(input.acceptance, 1600),
      inputs: paths(input.inputs ?? [], this.root, true), outputs: paths(input.outputs ?? [], this.root, false),
      ...(fileMode ? { fileMode } : {}), ...(isSpecialistLevel(level) ? { level } : {}),
      ...(input.light === true ? { light: true } : {}), ...(scope ? { sourceDirectory: scope } : {}) }
    if (typeof this.requireFinalModelReview === 'object' && this.skills.includes('modmind-blockbench-modeling') && skill !== 'modmind-blockbench-modeling' &&
      order.outputs.some(file => /\.bbmodel$/i.test(file))) throw new Error('请用 modmind-blockbench-modeling 制作约定的可编辑模型')
    if (skill === 'diagnosis' ? order.outputs.length > 0 : !order.outputs.length) throw new Error('调查只读；制作需要声明交付文件')
    if (fileMode === 'project' && !allowsProjectFiles(order)) throw new Error(skill === 'modmind-image-assets'
      ? '图片专项需要将 outputs 声明为要交付的 PNG 文件' : '直接写项目需要明确的源码、配方、脚本或配置文件')
    const idFor = (item: SpecialistOrder) => hash(JSON.stringify([this.turn, item]))
    if (pair) {
      const [a,b] = [' A',' B'].map(suffix => ({ ...order, key: order.key + suffix }))
      const ids = [idFor(a), idFor(b)]
      return Promise.all([this.submit(a, ids[0], ids[1]), this.submit(b, ids[1], ids[0])])
    }
    const id = idFor(order)
    return this.submit(order, id)
  }
  private skillAvailable(skill: string) {
    return skill === 'general' || skill === 'diagnosis' || this.skills.includes(skill)
  }
  /** Start several orders at once; each keeps its own receipt, key and lease. */
  private async batch(input: Record<string, unknown>): Promise<unknown[]> {
    if (!Array.isArray(input.orders) || !input.orders.length) throw new Error('批量派工需要至少一项工作')
    if (input.orders.length > MAX_BATCH_ORDERS) throw new Error('一次最多派发 ' + MAX_BATCH_ORDERS + ' 项工作')
    const results: unknown[] = []
    for (const entry of input.orders) {
      if (!entry || typeof entry !== 'object') throw new Error('批量派工的工作项无效')
      const item = entry as Record<string, unknown>
      results.push(await this.call({ ...item, operation: 'start' }))
    }
    return results
  }
  private async submit(order: SpecialistOrder, id: string, peer?: string) {
    const saved = await this.read(id)
    if (saved) { this.results.set(saved.id, saved); return this.view(saved) }
    const selection = order.level && this.selectionForLevel?.(order.level)
    const model = selection && order.level
      ? ['quota', selection.account, selection.group, selection.model, selection.reasoningLevel, '第 ' + order.level + ' 级'].filter(Boolean).join(' / ')
      : this.currentModel()
    const r: Receipt = { ...order, id, turn: this.turn, peer, status: 'queued', startedAt: new Date().toISOString(), model, ...(selection ? { selection } : {}), before: {}, files: [] }
    if (typeof this.requireFinalModelReview === 'object' && order.skill === 'modmind-blockbench-modeling') {
      r.originalModelRequest = this.requireFinalModelReview.originalRequest
      r.inputs = paths([...new Set([...r.inputs, ...originalModelImages(r.originalModelRequest)])], this.root, true)
    }
    if (!r.fileMode && allowsProjectFiles(r)) r.fileMode = 'project'
    await this.start(r, false)
    return this.view(r)
  }
  private projectFile(r: Receipt, workspace: string, signal: AbortSignal, file: string, value?: string | Buffer): Promise<Buffer | null> {
    return withProjectMutation(this.root, async () => {
      signal.throwIfAborted()
      if (r.fileMode !== 'project' || !r.outputs.includes(file) && !(value === undefined && r.inputs.includes(file))) throw new Error('文件超出派工范围')
      const current = await content(this.root, file)
      if (value === undefined) return current
      if (!value.length) throw new Error('约定输出不能为空')
      if (typeof value === 'string' && /\.(?:json|mcmeta)$/i.test(file)) JSON.parse(value.replace(/^\uFEFF/, ''))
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
  private async start(r: Receipt, resume: boolean, parentSignal?: AbortSignal) {
    const key = path.join(this.base, r.id)
    const workspace = this.workspace(r)
    const snapshot = path.join(this.base, 'drafts', r.id)
    const locks = [workspace, ...r.outputs.map(f => path.join(this.root, f))].map(f => process.platform === 'win32' ? f.toLowerCase() : f)
    if (running.has(key)) return
    if (locks.some(f => leases.has(f))) throw new Error('该文件或专项现场已有负责人，请读取进行中的回执')
    locks.forEach(f => leases.add(f))
    const signal = AbortSignal.any([this.signal, this.lifetime.signal, ...(parentSignal ? [parentSignal] : [])])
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
    let clock: AiRunClock | undefined
    const stopClock = (): void => clock?.setExecuting(false)
    let publishOnly = resume && r.status === 'ready' && !r.messages?.some(message => message.status !== 'received')
    const ownerPath = 'owners/' + (r.modelReview ? r.id : hash(r.key)) + '.json'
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
        await (r.modelReview ? this.reviewSlots : this.slots).run(signal, async () => {
          clock = new AiRunClock(randomUUID())
          this.clocks.set(r.id, clock)
          signal.addEventListener('abort', stopClock, { once: true })
          clock.setExecuting(!signal.aborted)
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
              const bytes = await content(r.modelReview ? path.join(this.base, 'review-inputs', r.id) : this.root, file)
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
            if (resume && r.revisionFeedback) {
              for (const file of r.outputs.filter(name => /\.bbmodel$/i.test(name))) {
                const prior = await content(snapshot, file)
                if (prior) automaticModels.set(file, hash(prior))
              }
            }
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
            const context: SpecialistContext = { ...r, pauseClock: () => clock?.pause(), bindInput: channel.bind, ...(r.fileMode === 'project' ? { projectFile } : {}) }
            const result = await this.run(context, workspace, workerSignal, r.model, checkpoint).catch(error => {
              if (draftSummary && !signal.aborted) return { summary: draftSummary, draftOnly: false, usage: undefined }
              throw error
            }).finally(() => { acceptingFiles = false; return pending })
            if (!await channel.finish()) throw new Error('专项有补充未送达，请读取 messages 并核对草稿后继续')
            signal.throwIfAborted()
            r.summary = result.summary.slice(0,4000); r.usage = result.usage
            if (r.modelReview) r.verdict = reviewVerdict(result.summary)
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
              if (!result.draftOnly && r.skill === 'modmind-image-assets' && r.fileMode === 'project' &&
                  /\.png$/i.test(file) && r.projectWrites?.[file]?.next !== hash(draft)) throw new Error('尚未确认专员写入约定贴图：' + file)
              if (hash(draft) !== r.before[file]) changedDrafts.push(file)
              if (!draftSummary) await writeFile(snapshot, file, draft)
            }
            r.draftFiles = [...r.outputs]
            if (result.draftOnly && !draftSummary) {
              r.draftFiles = r.outputs.filter(file => savedModels.has(file) || changedDrafts.includes(file))
              if (!r.draftFiles.length) throw new Error('专员未保存新草稿')
            }
            if (typeof this.requireFinalModelReview === 'object' && !this.firstModelDraft && r.skill === 'modmind-blockbench-modeling' &&
              r.outputs.some(file => /\.bbmodel$/i.test(file))) {
              r.awaitingModelReview = true
              r.status = 'draft'
              r.summary = '待主代理验收。用 inspect-model 打开本版材料。\n' + r.summary
              return
            }
            if (result.draftOnly && !draftSummary) {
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
              if (this.requireFinalModelReview && !this.firstModelDraft && r.skill === 'modmind-blockbench-modeling') {
                const version = await this.acceptedModelVersion(r, file, draft, true)
                if (!version) {
                  r.status = 'draft'
                  r.awaitingModelReview = typeof this.requireFinalModelReview === 'object'
                  r.summary = r.awaitingModelReview ? '模型或贴图已变化，请主代理重新验收。' : '此版本尚未通过独立验收，已保留可编辑草稿。'
                  return
                }
                r.publishedModelVersions ??= {}
                r.publishedModelVersions[file] = version
              }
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
        if (clock) {
          signal.removeEventListener('abort', stopClock)
          clock.close()
          r.elapsedMs = clock.elapsedMs()
          this.clocks.delete(r.id)
        } else delete r.elapsedMs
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
    this.ownedReceiptIds.add(r.id)
    // Return only after a recoverable receipt exists, before the first paid call.
    void job.catch(() => undefined)
    await prepared
  }
  async collectUnread(): Promise<string | undefined> {
    const unread = [...this.results.values()].filter(r => this.ownedReceiptIds.has(r.id) && r.finishedAt && this.deliveredReceipts.get(r.id) !== r.finishedAt)
    const summaries = []
    for (const receipt of unread) {
      const view = await this.view(receipt, true)
      if (!view.sealed) summaries.push({ taskId: view.taskId, key: view.key, status: view.status, outputs: view.outputs, messages: view.messages?.map(m => ({ text: m.text.slice(0, 240), status: m.status })),
        summary: view.summary?.slice(0, 600), error: view.error?.slice(0, 400) })
    }
    if (summaries.length) return '专员工单已结束，下面是尚未收取的回执。结合验收结果答复；需要详情可用原 taskId 查询。\n' + JSON.stringify(summaries)
  }

  async settle() {
    while (this.owned.size) await Promise.all(this.owned.values())
  }
  pendingModelReviews(): string[] {
    return [...this.results.values()].filter(r => (r.turn === this.turn || this.ownedReceiptIds.has(r.id)) && r.awaitingModelReview && r.status === 'draft')
      .map(r => '主代理用 inspect-model 查看并验收工单 ' + r.id + ' 的模型 ' + r.outputs.filter(file => /\.bbmodel$/i.test(file)).join('、'))
  }
  /** Check from the project back to the receipt as well. A turn can write a file
   * through another editor or finish without ever opening a modeling order. */
  async modelDeliveryIssues(changedFiles: string[], current: Map<string, string>): Promise<string[]> {
    const issues = this.pendingModelReviews()
    if (typeof this.requireFinalModelReview !== 'object' || !this.skills.includes('modmind-blockbench-modeling')) return issues
    const models = changedFiles.filter(file => /\.bbmodel$/i.test(file) && current.has(file))
    const completed = [...this.results.values()].filter(r => (r.turn === this.turn || this.ownedReceiptIds.has(r.id)) &&
      r.skill === 'modmind-blockbench-modeling' && r.status === 'completed')
    if (!models.length && !completed.length) return issues
    const key = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file
    const hashes = new Map([...current].map(([file, digest]) => [key(file), digest]))
    const owners = new Map<string, { order: Receipt; file: string }>()
    for (const order of completed.sort((a, b) => (a.finishedAt ?? '').localeCompare(b.finishedAt ?? ''))) {
      for (const file of order.files.filter(f => /\.bbmodel$/i.test(f))) owners.set(key(file), { order, file })
    }
    for (const file of models) {
      if (!owners.has(key(file))) issues.push('模型 ' + file + ' 缺少本轮建模交付回执。用 modmind_workflow_delegate 派给建模专员，或收取已有工单。')
    }
    for (const { order, file } of owners.values()) {
      const saved = await content(path.join(this.base, 'drafts', order.id), file)
      if (!saved || hash(saved) !== hashes.get(key(file))) {
        issues.push('项目里的 ' + file + ' 与建模专员交付的版本不一致，请对当前模型重新派工验收。')
        continue
      }
      if (this.firstModelDraft) continue
      try {
        const version = await this.acceptedModelVersion(order, file, saved, 'published')
        const released = order.publishedModelVersions?.[file]
        if (!version || released && released !== version) issues.push('模型 ' + file + ' 的当前贴图或验收版本已变化，请重新验收。')
      } catch (error) {
        this.signal.throwIfAborted()
        issues.push('请重新核对模型 ' + file + ' 的交付材料：' + (error instanceof Error ? error.message : String(error)))
      }
    }
    return issues
  }
  async restoreTurn() {
    for (const r of await this.storedReceipts()) {
      if (r.turn === this.turn) this.results.set(r.id, r)
    }
  }
  async close() { this.lifetime.abort(); await this.settle() }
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
