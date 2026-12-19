import { describe, expect, it } from 'vitest'
import {
  StageReviewFlow, buildStageSummary, hardCheckStageDelivery, shouldAutoStart, stageRepairPrompt,
  stageReviewPrompt, stageStartPrompt, type StageFlowContext
} from './stagedPlanFlow'
import type { StagedPlan } from '../shared/stagedPlan'

const ctx: StageFlowContext = { planTitle: '季度计划', stageTitle: '阶段一', stageIndex: 0, stageTotal: 3, acceptance: '配方可合成' }
const okCheck = hardCheckStageDelivery({ delivery: { status: 'complete', remaining: [] }, needsBuild: true, buildVerified: true, needsRuntime: false, runtimeVerified: false })

describe('stage hard check', () => {
  it('accepts a complete delivery', () => {
    expect(okCheck).toEqual({ ok: true, reasons: [] })
  })

  it('rejects an absent or incomplete delivery record', () => {
    expect(hardCheckStageDelivery({ needsBuild: false, buildVerified: false, needsRuntime: false, runtimeVerified: false }).ok).toBe(false)
    const partial = hardCheckStageDelivery({ delivery: { status: 'partial', remaining: ['x'] }, needsBuild: false, buildVerified: false, needsRuntime: false, runtimeVerified: false })
    expect(partial.ok).toBe(false)
    expect(partial.reasons[0]).toContain('partial')
  })

  it('requires requested build and runtime verification to pass', () => {
    const build = hardCheckStageDelivery({ delivery: { status: 'complete' }, needsBuild: true, buildVerified: false, needsRuntime: false, runtimeVerified: false })
    expect(build.ok).toBe(false)
    expect(build.reasons.join('')).toContain('构建验证未通过')
    const runtime = hardCheckStageDelivery({ delivery: { status: 'complete' }, needsBuild: false, buildVerified: false, needsRuntime: true, runtimeVerified: false })
    expect(runtime.reasons.join('')).toContain('游戏内验证未通过')
  })
})

describe('stage review flow', () => {
  it('asks for review, then accepts a pass verdict', () => {
    const flow = new StageReviewFlow(ctx)
    const asked = flow.decide(okCheck)
    expect(asked.kind).toBe('ask-review')
    expect(asked.kind === 'ask-review' && asked.followUp).toContain('modmind_stage_review')
    flow.submitReview({ verdict: 'pass', reason: '配方与验收点一致' })
    expect(flow.decide(okCheck)).toEqual({ kind: 'pass', review: { verdict: 'pass', reason: '配方与验收点一致' } })
  })

  it('runs one repair round after hold, then pauses on a second hold', () => {
    const flow = new StageReviewFlow(ctx)
    flow.decide(okCheck)
    flow.submitReview({ verdict: 'hold', reason: '缺少配方验证' })
    const repair = flow.decide(okCheck)
    expect(repair.kind).toBe('repair')
    expect(repair.kind === 'repair' && repair.followUp).toContain('阶段修复')
    expect(repair.kind === 'repair' && repair.review).toEqual({ verdict: 'hold', reason: '缺少配方验证' })

    expect(flow.decide(okCheck).kind).toBe('ask-review')
    flow.submitReview({ verdict: 'hold', reason: '仍未通过' })
    expect(flow.decide(okCheck)).toEqual({ kind: 'hold', review: { verdict: 'hold', reason: '仍未通过' } })
  })

  it('treats a hard-check failure as a hold and allows the same single repair round', () => {
    const failed = hardCheckStageDelivery({ needsBuild: true, buildVerified: false, needsRuntime: false, runtimeVerified: false })
    const flow = new StageReviewFlow(ctx)
    const repair = flow.decide(failed)
    expect(repair.kind).toBe('repair')
    expect(repair.kind === 'repair' && repair.review.verdict).toBe('hold')
    expect(flow.decide(failed).kind).toBe('hold')
  })

  it('discards a stale verdict when the hard check fails', () => {
    const failed = hardCheckStageDelivery({ delivery: { status: 'partial' }, needsBuild: false, buildVerified: false, needsRuntime: false, runtimeVerified: false })
    const flow = new StageReviewFlow(ctx)
    flow.decide(okCheck)
    flow.submitReview({ verdict: 'pass', reason: 'ok' })
    expect(flow.decide(failed).kind).toBe('repair')
    expect(flow.decide(okCheck).kind).toBe('ask-review')
  })

  it('pauses when the agent never answers the review', () => {
    const flow = new StageReviewFlow(ctx)
    expect(flow.decide(okCheck).kind).toBe('ask-review')
    expect(flow.decide(okCheck).kind).toBe('ask-review')
    const paused = flow.decide(okCheck)
    expect(paused.kind).toBe('hold')
    expect(paused.kind === 'hold' && paused.review.reason).toContain('未给出结论')
  })

  it('validates submitted verdicts', () => {
    const flow = new StageReviewFlow(ctx)
    expect(() => flow.submitReview({ verdict: 'hold', reason: '   ' })).toThrow('必须填写理由')
    expect(() => flow.submitReview({ verdict: 'maybe' as unknown as 'pass', reason: 'x' })).toThrow('必须是 pass 或 hold')
  })
})

describe('stage prompts and summaries', () => {
  it('builds review and repair prompts with the stage identity and acceptance', () => {
    expect(stageReviewPrompt(ctx)).toContain('阶段一')
    expect(stageReviewPrompt(ctx)).toContain('配方可合成')
    expect(stageReviewPrompt({ ...ctx, acceptance: undefined })).toContain('未填写验收点')
    expect(stageRepairPrompt(ctx, '缺少验证')).toContain('缺少验证')
  })

  it('summarizes a passed stage and bounds the file list', () => {
    const stage = { id: 's1', title: '阶段一', prompt: 'p', status: 'done' as const }
    const summary = buildStageSummary(stage, { verdict: 'pass', reason: '达标' }, Array.from({ length: 40 }, (_, i) => `file-${i}.java`))
    expect(summary).toContain('阶段一')
    expect(summary).toContain('共 40 个')
    expect(summary.split('、').length).toBeLessThanOrEqual(30)
  })

  it('prepends the previous summary only when carrySummary is set', () => {
    const base = { version: 1, id: 'p1', title: '季度计划', autoAdvance: true, createdAt: '', updatedAt: '' } as unknown as StagedPlan
    const plan: StagedPlan = {
      ...base,
      stages: [
        { id: 's1', title: '阶段一', prompt: '实现 a', status: 'done', summary: '上一阶段摘要' },
        { id: 's2', title: '阶段二', prompt: '实现 b', status: 'pending', carrySummary: true },
        { id: 's3', title: '阶段三', prompt: '实现 c', status: 'pending' }
      ]
    }
    expect(stageStartPrompt(plan, 1)).toMatch(/^上一阶段摘要[\s\S]*实现 b/)
    expect(stageStartPrompt(plan, 1)).toContain('modmind_creation_context')
    expect(stageStartPrompt(plan, 2)).not.toContain('上一阶段摘要')
    expect(stageStartPrompt(plan, 2)).toContain('实现 c')
  })

  it('auto-starts only a pending stage with autoAdvance and no confirmation guard', () => {
    const plan = (autoAdvance: boolean, confirm: boolean): Pick<StagedPlan, 'autoAdvance' | 'stages'> => ({
      autoAdvance,
      stages: [
        { id: 's1', title: '一', prompt: 'p', status: 'done' },
        { id: 's2', title: '二', prompt: 'p', status: 'pending', ...(confirm ? { confirmBeforeStart: true } : {}) },
        { id: 's3', title: '三', prompt: 'p', status: 'completed' as never }
      ] as never
    })
    expect(shouldAutoStart(plan(true, false))).toBe(1)
    expect(shouldAutoStart(plan(true, true))).toBeUndefined()
    expect(shouldAutoStart(plan(false, false))).toBeUndefined()
    expect(shouldAutoStart({ autoAdvance: true, stages: [{ id: 's1', title: '一', prompt: 'p', status: 'done' }] })).toBeUndefined()
  })
})
