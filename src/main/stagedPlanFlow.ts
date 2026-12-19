import { currentStageIndex, type StagedPlan, type StagedPlanStage } from '../shared/stagedPlan'

/**
 * Pure decisions for staged plan delivery: after a stage turn is accepted by the
 * completion gate, these functions decide whether the stage passed review, must
 * run one bounded repair round, or should pause.
 */

export interface StageHardCheckInput {
  /** Delivery record the agent registered for this stage turn; absent when it never registered one. */
  delivery?: { status?: string; remaining?: string[] } | undefined
  needsBuild: boolean
  buildVerified: boolean
  needsRuntime: boolean
  runtimeVerified: boolean
}

export interface StageHardCheckResult {
  ok: boolean
  reasons: string[]
}

/**
 * The rule-based part of stage review. A stage never advances on an unverified or
 * partial delivery: build/runtime checks the stage asked for must have passed and
 * the delivery record must be complete.
 */
export function hardCheckStageDelivery(input: StageHardCheckInput): StageHardCheckResult {
  const reasons: string[] = []
  if (input.delivery?.status !== 'complete') {
    reasons.push(input.delivery?.status
      ? `交付状态为 ${input.delivery.status}，未达到 complete`
      : '尚未登记交付结果（请用 modmind_creation_context 的 operation=delivery 登记）')
  }
  if (input.needsBuild && !input.buildVerified) reasons.push('本阶段要求的构建验证未通过')
  if (input.needsRuntime && !input.runtimeVerified) reasons.push('本阶段要求的游戏内验证未通过')
  return { ok: reasons.length === 0, reasons }
}

export interface StageReviewVerdict {
  verdict: 'pass' | 'hold'
  reason: string
}

export interface StageFlowContext {
  planTitle: string
  stageTitle: string
  /** 0-based stage index. */
  stageIndex: number
  stageTotal: number
  acceptance?: string
}

export type StageFlowAction =
  | { kind: 'ask-review'; followUp: string }
  | { kind: 'repair'; followUp: string; review: StageReviewVerdict }
  | { kind: 'pass'; review: StageReviewVerdict }
  | { kind: 'hold'; review: StageReviewVerdict }

/**
 * Per-turn review state machine. The host calls `decide()` every time the
 * completion gate would deliver; the agent answers through `submitReview()`.
 *
 * - Hard-check failure or a hold verdict triggers at most one repair round.
 * - A pass verdict finishes the stage.
 * - After the repair round a second hold (or no verdict after two asks) pauses.
 */
export class StageReviewFlow {
  private repairsUsed = 0
  private reviewsAsked = 0
  private pending?: StageReviewVerdict

  constructor(
    private readonly context: StageFlowContext,
    private readonly maxRepairs = 1,
    private readonly maxReviewAsks = 2
  ) {}

  /** Called by the `modmind_stage_review` tool handler. The latest verdict before `decide()` wins. */
  submitReview(verdict: StageReviewVerdict): void {
    if (verdict.verdict !== 'pass' && verdict.verdict !== 'hold') throw new Error('阶段审核结论必须是 pass 或 hold')
    const reason = verdict.reason.trim().slice(0, 2000)
    if (!reason) throw new Error('阶段审核必须填写理由')
    this.pending = { verdict: verdict.verdict, reason }
  }

  get repairs(): number { return this.repairsUsed }

  decide(hardCheck: StageHardCheckResult): StageFlowAction {
    if (!hardCheck.ok) {
      // A stale verdict from before repairs never carries over.
      this.pending = undefined
      return this.holdOrRepair(`硬校验未通过：${hardCheck.reasons.join('；')}`)
    }
    if (this.pending) {
      const verdict = this.pending
      this.pending = undefined
      if (verdict.verdict === 'pass') return { kind: 'pass', review: verdict }
      return this.holdOrRepair(verdict.reason, verdict)
    }
    if (this.reviewsAsked >= this.maxReviewAsks) {
      return { kind: 'hold', review: { verdict: 'hold', reason: '阶段审核未给出结论' } }
    }
    this.reviewsAsked += 1
    return { kind: 'ask-review', followUp: stageReviewPrompt(this.context) }
  }

  private holdOrRepair(reason: string, verdict?: StageReviewVerdict): StageFlowAction {
    const review: StageReviewVerdict = verdict?.verdict === 'hold' ? verdict : { verdict: 'hold', reason }
    if (this.repairsUsed < this.maxRepairs) {
      this.repairsUsed += 1
      this.reviewsAsked = 0
      return { kind: 'repair', followUp: stageRepairPrompt(this.context, reason), review }
    }
    return { kind: 'hold', review }
  }
}

/** Prompt sent in the stage conversation so the main agent performs the stage review. */
export function stageReviewPrompt(context: StageFlowContext): string {
  return [
    `【阶段审核】待办工程「${context.planTitle}」第 ${context.stageIndex + 1}/${context.stageTotal} 阶段「${context.stageTitle}」的交付已通过自动校验。`,
    '请对照本阶段验收点核对本轮交付，不要修改任何文件。',
    `验收点：${context.acceptance?.trim() ? context.acceptance.trim() : '（本阶段未填写验收点，按阶段提示词判断）'}`,
    '核对后必须调用 modmind_stage_review 工具给出结论：',
    '- verdict: "pass" —— 可以进入下一阶段',
    '- verdict: "hold" —— 还不能进入下一阶段，在 reason 中写清还缺什么',
    '调用后用一两句话说明审核结论，不要再执行其他操作。'
  ].join('\n')
}

/** Prompt for the single bounded repair round after a hold. */
export function stageRepairPrompt(context: StageFlowContext, reason: string): string {
  return [
    `【阶段修复】待办工程「${context.planTitle}」第 ${context.stageIndex + 1}/${context.stageTotal} 阶段「${context.stageTitle}」未通过阶段审核：${reason}`,
    '请只修复当前阶段遗留的问题，不要开始后续阶段的工作。完成后简要说明修复结果。'
  ].join('\n')
}

/** Digest of a passed stage, prepended to the next stage's prompt when `carrySummary` is set. */
export function buildStageSummary(stage: StagedPlanStage, review: StageReviewVerdict, changedFiles: readonly string[]): string {
  const files = [...new Set(changedFiles)].filter(Boolean)
  const shown = files.slice(0, 30)
  const lines = [
    `上一阶段「${stage.title}」已通过阶段审核。`,
    `审核结论：${review.reason.trim() || '通过'}`,
    ...(shown.length ? [`上一阶段改动文件（共 ${files.length} 个）：${shown.join('、')}${files.length > shown.length ? ' 等' : ''}`] : [])
  ]
  return lines.join('\n').slice(0, 4000)
}

/**
 * First input of a stage's fresh conversation: optional carried summary, the
 * user-authored prompt, and the delivery-registration reminder the hard check relies on.
 */
export function stageStartPrompt(plan: Pick<StagedPlan, 'title' | 'stages'>, index: number): string {
  const stage = plan.stages[index]
  const previous = index > 0 ? plan.stages[index - 1] : undefined
  const parts: string[] = []
  if (stage.carrySummary && previous?.summary) parts.push(previous.summary)
  parts.push(stage.prompt.trim())
  parts.push([
    `—— 待办工程「${plan.title}」第 ${index + 1}/${plan.stages.length} 阶段「${stage.title}」。`,
    `完成本阶段并收尾时，请用 modmind_creation_context(operation=delivery) 登记状态（status=complete）与证据。验收点：${stage.acceptance?.trim() || '按上述要求'}。不要提前开始后续阶段。`
  ].join(''))
  return parts.filter(Boolean).join('\n\n')
}

/** True when a pending stage may start automatically as soon as the previous one passes. */
export function shouldAutoStart(plan: Pick<StagedPlan, 'autoAdvance' | 'stages'>): number | undefined {
  const index = currentStageIndex(plan)
  if (index < 0) return undefined
  const stage = plan.stages[index]
  if (stage.status !== 'pending' || !plan.autoAdvance || stage.confirmBeforeStart) return undefined
  return index
}
