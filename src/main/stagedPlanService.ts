import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import {
  MAX_STAGE_ACCEPTANCE, MAX_STAGE_PROMPT, MAX_STAGE_TITLE, MAX_STAGED_STAGES, MAX_STAGE_REVIEWS,
  STAGED_PLAN_VERSION, STAGE_TRANSITIONS, normalizeStagedPlan,
  type StagedPlan, type StagedPlanStage, type StagedStageStatus
} from '../shared/stagedPlan'

/** Plan ids are file names; only the generated format is accepted. */
const PLAN_ID = /^[a-z0-9][a-z0-9_-]{7,63}$/i

export interface StagedStageInput {
  title: string
  prompt: string
  acceptance?: string
  confirmBeforeStart?: boolean
  carrySummary?: boolean
}

export interface StagedPlanInput {
  title?: string
  stages: StagedStageInput[]
  autoAdvance?: boolean
}

export interface StagedStagePatch {
  title?: string
  prompt?: string
  acceptance?: string
  confirmBeforeStart?: boolean
  carrySummary?: boolean
}

export interface StagedReviewInput {
  verdict: 'pass' | 'hold'
  reason: string
}

export interface StageTransitionMeta {
  /** Conversation that runs the stage; recorded when the stage starts. */
  conversationId?: string
  /** Why the stage was paused. */
  reason?: string
  /** Review outcome recorded with `reviewing → done/repairing/held`. */
  review?: StagedReviewInput
  /** Digest stored with `reviewing → done`, used by a later stage that carries the summary. */
  summary?: string
}

function newStage(input: StagedStageInput): StagedPlanStage {
  if (!input || typeof input !== 'object') throw new Error('阶段定义无效')
  return {
    id: randomUUID(),
    title: input.title,
    prompt: input.prompt,
    ...(input.acceptance ? { acceptance: input.acceptance } : {}),
    ...(input.confirmBeforeStart ? { confirmBeforeStart: true } : {}),
    ...(input.carrySummary ? { carrySummary: true } : {}),
    status: 'pending'
  }
}

/**
 * Project-local storage for staged plans: `.modmind/plans/<planId>.json`.
 * All mutations go through a per-file FIFO so concurrent updates never overwrite each other.
 */
export class StagedPlanService {
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(private readonly root: string) {}

  private directory(): string { return path.join(this.root, '.modmind', 'plans') }

  private file(id: string): string {
    if (!PLAN_ID.test(id)) throw new Error('待办工程 id 无效')
    return path.join(this.directory(), id + '.json')
  }

  private async queued<T>(file: string, operation: () => Promise<T>): Promise<T> {
    const task = (this.queues.get(file) ?? Promise.resolve()).catch(() => undefined).then(operation)
    this.queues.set(file, task)
    try { return await task }
    finally { if (this.queues.get(file) === task) this.queues.delete(file) }
  }

  private async read(file: string): Promise<StagedPlan> {
    return normalizeStagedPlan(JSON.parse(await fs.readFile(file, 'utf8')))
  }

  private async write(plan: StagedPlan): Promise<StagedPlan> {
    const file = this.file(plan.id)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temporary = `${file}.${randomUUID()}.tmp`
    try { await fs.writeFile(temporary, JSON.stringify(plan), 'utf8'); await fs.rename(temporary, file) }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    return plan
  }

  private async update(id: string, change: (plan: StagedPlan) => StagedPlan): Promise<StagedPlan> {
    const file = this.file(id)
    return this.queued(file, async () => {
      const current = await this.read(file).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') throw new Error('待办工程不存在')
        throw error
      })
      const next = { ...change(current), updatedAt: new Date().toISOString() }
      return this.write(normalizeStagedPlan(next))
    })
  }

  async list(): Promise<StagedPlan[]> {
    const names = await fs.readdir(this.directory()).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[]
      throw error
    })
    const plans: StagedPlan[] = []
    for (const name of names) {
      if (!name.endsWith('.json') || name.endsWith('.tmp.json')) continue
      try { plans.push(await this.read(path.join(this.directory(), name))) } catch { /* Skip damaged or foreign files. */ }
    }
    return plans.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  async get(id: string): Promise<StagedPlan | undefined> {
    try { return await this.read(this.file(id)) } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  async create(input: StagedPlanInput): Promise<StagedPlan> {
    if (!input || typeof input !== 'object' || !Array.isArray(input.stages)
      || !input.stages.length || input.stages.length > MAX_STAGED_STAGES) {
      throw new Error('请提供 1 至 ' + MAX_STAGED_STAGES + ' 个阶段')
    }
    const now = new Date().toISOString()
    const id = randomUUID()
    const plan: StagedPlan = {
      version: STAGED_PLAN_VERSION,
      id,
      title: typeof input.title === 'string' && input.title.trim() ? input.title : '待办工程',
      stages: input.stages.map(newStage),
      autoAdvance: input.autoAdvance !== false,
      createdAt: now,
      updatedAt: now
    }
    return this.queued(this.file(id), () => this.write(normalizeStagedPlan(plan)))
  }

  async remove(id: string): Promise<void> {
    const file = this.file(id)
    await this.queued(file, () => fs.rm(file, { force: true }))
  }

  async addStage(planId: string, input: StagedStageInput, afterStageId?: string): Promise<StagedPlan> {
    return this.update(planId, plan => {
      if (plan.stages.length >= MAX_STAGED_STAGES) throw new Error('阶段数量已达上限')
      const stage = newStage(input)
      if (afterStageId === undefined) return { ...plan, stages: [...plan.stages, stage] }
      const index = plan.stages.findIndex(item => item.id === afterStageId)
      if (index < 0) throw new Error('阶段不存在')
      if (plan.stages[index].status !== 'pending') throw new Error('只能在尚未开始的阶段之后插入')
      const stages = [...plan.stages]
      stages.splice(index + 1, 0, stage)
      return { ...plan, stages }
    })
  }

  async updateStage(planId: string, stageId: string, patch: StagedStagePatch): Promise<StagedPlan> {
    return this.update(planId, plan => {
      const index = plan.stages.findIndex(item => item.id === stageId)
      if (index < 0) throw new Error('阶段不存在')
      const stage = plan.stages[index]
      if (stage.status !== 'pending') throw new Error('只能编辑尚未开始的阶段')
      const next: StagedPlanStage = { ...stage }
      if (patch.title !== undefined) next.title = patch.title
      if (patch.prompt !== undefined) next.prompt = patch.prompt
      if (patch.acceptance !== undefined) { if (patch.acceptance) next.acceptance = patch.acceptance; else delete next.acceptance }
      if (patch.confirmBeforeStart !== undefined) { if (patch.confirmBeforeStart) next.confirmBeforeStart = true; else delete next.confirmBeforeStart }
      if (patch.carrySummary !== undefined) { if (patch.carrySummary) next.carrySummary = true; else delete next.carrySummary }
      const stages = [...plan.stages]
      stages[index] = next
      return { ...plan, stages }
    })
  }

  async removeStage(planId: string, stageId: string): Promise<StagedPlan> {
    return this.update(planId, plan => {
      const index = plan.stages.findIndex(item => item.id === stageId)
      if (index < 0) throw new Error('阶段不存在')
      if (plan.stages[index].status !== 'pending') throw new Error('只能删除尚未开始的阶段')
      if (plan.stages.length <= 1) throw new Error('至少保留一个阶段')
      return { ...plan, stages: plan.stages.filter(item => item.id !== stageId) }
    })
  }

  async moveStage(planId: string, stageId: string, toIndex: number): Promise<StagedPlan> {
    return this.update(planId, plan => {
      const from = plan.stages.findIndex(item => item.id === stageId)
      if (from < 0) throw new Error('阶段不存在')
      if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= plan.stages.length) throw new Error('目标位置无效')
      if (from === toIndex) return plan
      const first = Math.min(from, toIndex)
      const last = Math.max(from, toIndex)
      for (let index = first; index <= last; index++) {
        if (plan.stages[index].status !== 'pending') throw new Error('只能调整尚未开始的阶段')
      }
      const stages = [...plan.stages]
      const [moved] = stages.splice(from, 1)
      stages.splice(toIndex, 0, moved)
      return { ...plan, stages }
    })
  }

  /** The plan and stage currently executing (or being reviewed) in a conversation, if any. */
  async findByConversation(conversationId: string): Promise<{ plan: StagedPlan; stage: StagedPlanStage; index: number } | undefined> {
    for (const plan of await this.list()) {
      const index = plan.stages.findIndex(stage => stage.conversationId === conversationId
        && (stage.status === 'running' || stage.status === 'reviewing' || stage.status === 'repairing'))
      if (index >= 0) return { plan, stage: plan.stages[index], index }
    }
    return undefined
  }

  async setAutoAdvance(planId: string, enabled: boolean): Promise<StagedPlan> {
    return this.update(planId, plan => ({ ...plan, autoAdvance: enabled === true }))
  }

  /**
   * The only way a stage changes state. Rejects transitions not in `STAGE_TRANSITIONS`,
   * and ties review verdicts to their destination (pass → done, hold → repairing/held).
   */
  async transition(planId: string, stageId: string, to: StagedStageStatus, meta: StageTransitionMeta = {}): Promise<StagedPlan> {
    const now = new Date().toISOString()
    return this.update(planId, plan => applyStageTransition(plan, stageId, to, meta, now))
  }

  /**
   * Moves a stage to `to` along the shortest allowed path (e.g. running → reviewing → done),
   * applying `meta` only on the final step. Being already in `to` is a no-op.
   */
  async advanceStage(planId: string, stageId: string, to: StagedStageStatus, meta: StageTransitionMeta = {}): Promise<StagedPlan> {
    const now = new Date().toISOString()
    return this.update(planId, plan => {
      const stage = plan.stages.find(item => item.id === stageId)
      if (!stage) throw new Error('阶段不存在')
      if (stage.status === to) return plan
      const path = stagePath(stage.status, to)
      if (!path) throw new Error(`阶段状态不能从 ${stage.status} 到达 ${to}`)
      let next = plan
      for (let index = 0; index < path.length; index++) {
        next = applyStageTransition(next, stageId, path[index], index === path.length - 1 ? meta : {}, now)
      }
      return next
    })
  }
}

function stagePath(from: StagedStageStatus, to: StagedStageStatus): StagedStageStatus[] | undefined {
  if (from === to) return []
  const queue: Array<{ status: StagedStageStatus; path: StagedStageStatus[] }> = [{ status: from, path: [] }]
  const seen = new Set<StagedStageStatus>([from])
  while (queue.length) {
    const item = queue.shift()!
    for (const next of STAGE_TRANSITIONS[item.status]) {
      if (seen.has(next)) continue
      const step = [...item.path, next]
      if (next === to) return step
      seen.add(next)
      queue.push({ status: next, path: step })
    }
  }
  return undefined
}

function applyStageTransition(plan: StagedPlan, stageId: string, to: StagedStageStatus, meta: StageTransitionMeta, now: string): StagedPlan {
  const index = plan.stages.findIndex(item => item.id === stageId)
  if (index < 0) throw new Error('阶段不存在')
  const stage = plan.stages[index]
  if (!STAGE_TRANSITIONS[stage.status].includes(to)) throw new Error(`阶段状态不能从 ${stage.status} 变为 ${to}`)
  const next: StagedPlanStage = { ...stage, status: to }
  if (meta.review) {
    if (to === 'done' && meta.review.verdict !== 'pass') throw new Error('通过审核才能完成阶段')
    if ((to === 'repairing' || to === 'held') && meta.review.verdict !== 'hold') throw new Error('未通过审核才能进入修复或暂停')
    if (!meta.review.reason.trim()) throw new Error('审核理由不能为空')
    next.reviews = [...(stage.reviews ?? []), {
      verdict: meta.review.verdict,
      reason: meta.review.reason.trim().slice(0, 4000),
      at: now,
      attempt: (stage.reviews?.length ?? 0) + 1
    }].slice(-MAX_STAGE_REVIEWS)
  }
  if (to === 'running') {
    if (meta.conversationId) next.conversationId = meta.conversationId
    next.startedAt ??= now
    delete next.pausedReason
  } else if (to === 'done' || to === 'skipped') {
    next.finishedAt = now
    delete next.pausedReason
    if (to === 'done' && meta.summary?.trim()) next.summary = meta.summary.trim().slice(0, 4000)
  } else if (to === 'held') {
    next.pausedReason = meta.reason?.trim().slice(0, 4000) || (stage.status === 'reviewing' ? '审核未通过' : '任务已暂停')
  } else if (to === 'pending') {
    delete next.conversationId
    delete next.startedAt
    delete next.finishedAt
    delete next.pausedReason
  }
  const stages = [...plan.stages]
  stages[index] = next
  return { ...plan, stages }
}

export { MAX_STAGE_ACCEPTANCE, MAX_STAGE_PROMPT, MAX_STAGE_TITLE }
