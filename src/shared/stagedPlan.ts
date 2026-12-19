/**
 * Staged plan ("待办工程"): user-authored prompts for later phases.
 * Each stage runs in a fresh conversation; the host advances to the next stage
 * only after the current stage is delivered and reviewed.
 */

export const STAGED_PLAN_VERSION = 1
export const MAX_STAGED_STAGES = 20
export const MAX_STAGE_TITLE = 200
export const MAX_STAGE_PROMPT = 20_000
export const MAX_STAGE_ACCEPTANCE = 2_000
export const MAX_STAGE_REVIEWS = 5

export const STAGED_STAGE_STATUSES = ['pending', 'running', 'reviewing', 'repairing', 'done', 'held', 'skipped'] as const
export type StagedStageStatus = typeof STAGED_STAGE_STATUSES[number]

/** Allowed forwards transitions. `done` is terminal; `skipped` can be restored to `pending`. */
export const STAGE_TRANSITIONS: Record<StagedStageStatus, readonly StagedStageStatus[]> = {
  pending: ['running', 'skipped'],
  running: ['reviewing', 'held', 'skipped'],
  reviewing: ['done', 'repairing', 'held'],
  repairing: ['reviewing', 'held'],
  held: ['running', 'pending', 'skipped'],
  done: [],
  skipped: ['pending']
}

export interface StagedPlanReview {
  verdict: 'pass' | 'hold'
  reason: string
  at: string
  /** 1-based review round for this stage. */
  attempt: number
}

export interface StagedPlanStage {
  id: string
  title: string
  prompt: string
  /** Optional acceptance points the reviewer checks against. */
  acceptance?: string
  /** Wait for the user to click "start" after a passing review. */
  confirmBeforeStart?: boolean
  /** Prepend the previous stage's review summary and changed files to the fresh conversation's first input. */
  carrySummary?: boolean
  status: StagedStageStatus
  /** Conversation that executes this stage, once started. */
  conversationId?: string
  startedAt?: string
  finishedAt?: string
  reviews?: StagedPlanReview[]
  pausedReason?: string
  /** Passed-stage digest attached to the next stage's first input when `carrySummary` is set. */
  summary?: string
}

export interface StagedPlan {
  version: typeof STAGED_PLAN_VERSION
  id: string
  title: string
  stages: StagedPlanStage[]
  /** Global switch: when off, a passing review never starts the next stage on its own. */
  autoAdvance: boolean
  createdAt: string
  updatedAt: string
}

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]{7,63}$/i
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const onlyKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).every(key => keys.includes(key))
const bounded = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max
const filled = (value: unknown, max: number): value is string => bounded(value, max) && Boolean(value.trim())
const timestamp = (value: unknown): value is string => typeof value === 'string' && !Number.isNaN(Date.parse(value))
const idText = (value: unknown): value is string => typeof value === 'string' && ID_PATTERN.test(value)

const STAGE_KEYS = ['id', 'title', 'prompt', 'acceptance', 'confirmBeforeStart', 'carrySummary', 'status', 'conversationId', 'startedAt', 'finishedAt', 'reviews', 'pausedReason', 'summary'] as const
const PLAN_KEYS = ['version', 'id', 'title', 'stages', 'autoAdvance', 'createdAt', 'updatedAt'] as const
const REVIEW_KEYS = ['verdict', 'reason', 'at', 'attempt'] as const

function normalizeReview(value: unknown): StagedPlanReview {
  if (!object(value)) throw new Error('阶段审核记录无效')
  const { verdict, reason, at, attempt } = value
  if (!onlyKeys(value, REVIEW_KEYS) || (verdict !== 'pass' && verdict !== 'hold')
    || !filled(reason, 4000) || !timestamp(at) || !Number.isInteger(attempt) || (attempt as number) < 1) throw new Error('阶段审核记录无效')
  return { verdict, reason, at, attempt: attempt as number }
}

function normalizeStage(value: unknown): StagedPlanStage {
  if (!object(value)) throw new Error('阶段定义无效')
  const { id, title, prompt, acceptance, confirmBeforeStart, carrySummary, status, conversationId, startedAt, finishedAt, reviews, pausedReason, summary } = value
  if (!onlyKeys(value, STAGE_KEYS)
    || !idText(id) || !filled(title, MAX_STAGE_TITLE) || !filled(prompt, MAX_STAGE_PROMPT)
    || !STAGED_STAGE_STATUSES.includes(status as StagedStageStatus)
    || (acceptance !== undefined && !bounded(acceptance, MAX_STAGE_ACCEPTANCE))
    || (confirmBeforeStart !== undefined && typeof confirmBeforeStart !== 'boolean')
    || (carrySummary !== undefined && typeof carrySummary !== 'boolean')
    || (conversationId !== undefined && !filled(conversationId, 200))
    || (startedAt !== undefined && !timestamp(startedAt))
    || (finishedAt !== undefined && !timestamp(finishedAt))
    || (pausedReason !== undefined && !bounded(pausedReason, 4000))
    || (reviews !== undefined && (!Array.isArray(reviews) || reviews.length > MAX_STAGE_REVIEWS))
    || (summary !== undefined && !bounded(summary, 4000))) throw new Error('阶段定义无效')
  return {
    id, title, prompt, status: status as StagedStageStatus,
    ...(acceptance ? { acceptance } : {}),
    ...(confirmBeforeStart ? { confirmBeforeStart: true } : {}),
    ...(carrySummary ? { carrySummary: true } : {}),
    ...(conversationId ? { conversationId } : {}),
    ...(startedAt ? { startedAt } : {}),
    ...(finishedAt ? { finishedAt } : {}),
    ...(pausedReason ? { pausedReason } : {}),
    ...(summary ? { summary } : {}),
    ...(reviews?.length ? { reviews: reviews.map(normalizeReview) } : {})
  }
}

export function normalizeStagedPlan(value: unknown): StagedPlan {
  if (!object(value)) throw new Error('待办工程数据无效')
  const { version, id, title, stages, autoAdvance, createdAt, updatedAt } = value
  if (!onlyKeys(value, PLAN_KEYS)
    || version !== STAGED_PLAN_VERSION || !idText(id) || !filled(title, MAX_STAGE_TITLE)
    || !Array.isArray(stages) || !stages.length || stages.length > MAX_STAGED_STAGES
    || typeof autoAdvance !== 'boolean' || !timestamp(createdAt) || !timestamp(updatedAt)) throw new Error('待办工程数据无效')
  const normalized = stages.map(normalizeStage)
  if (new Set(normalized.map(stage => stage.id)).size !== normalized.length) throw new Error('阶段 id 重复')
  return { version: STAGED_PLAN_VERSION, id, title, stages: normalized, autoAdvance, createdAt, updatedAt }
}

/** Index of the first stage that is neither done nor skipped; -1 when the plan is finished. */
export function currentStageIndex(plan: Pick<StagedPlan, 'stages'>): number {
  return plan.stages.findIndex(stage => stage.status !== 'done' && stage.status !== 'skipped')
}

export function currentStage(plan: Pick<StagedPlan, 'stages'>): StagedPlanStage | undefined {
  const index = currentStageIndex(plan)
  return index >= 0 ? plan.stages[index] : undefined
}

export function stageProgress(plan: Pick<StagedPlan, 'stages'>): { done: number; total: number } {
  return { done: plan.stages.filter(stage => stage.status === 'done' || stage.status === 'skipped').length, total: plan.stages.length }
}

export function canTransitionStage(from: StagedStageStatus, to: StagedStageStatus): boolean {
  return STAGE_TRANSITIONS[from].includes(to)
}
