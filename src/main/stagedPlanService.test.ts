import { afterEach, describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { StagedPlanService } from './stagedPlanService'
import { currentStage, normalizeStagedPlan, stageProgress } from '../shared/stagedPlan'

const roots: string[] = []
const stageInputs = [
  { title: '阶段一', prompt: '实现配方 a' },
  { title: '阶段二', prompt: '实现配方 b' }
]

async function workspace(): Promise<{ root: string; service: StagedPlanService }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-staged-plan-'))
  roots.push(root)
  return { root, service: new StagedPlanService(root) }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

describe('staged plans: storage', () => {
  it('creates a plan with pending stages and persists it under .modmind/plans', async () => {
    const { root, service } = await workspace()
    const plan = await service.create({ title: '季度计划', stages: stageInputs })
    expect(plan.stages.map(stage => stage.status)).toEqual(['pending', 'pending'])
    expect(plan.stages.map(stage => stage.title)).toEqual(['阶段一', '阶段二'])
    expect(plan.autoAdvance).toBe(true)
    const file = path.join(root, '.modmind', 'plans', plan.id + '.json')
    await expect(fs.stat(file)).resolves.toBeTruthy()
    const reloaded = await new StagedPlanService(root).get(plan.id)
    expect(reloaded).toEqual(plan)
  })

  it('rejects invalid stage input', async () => {
    const { service } = await workspace()
    await expect(service.create({ stages: [] })).rejects.toThrow('请提供 1 至 20 个阶段')
    await expect(service.create({ stages: [{ title: 'x', prompt: '   ' }] })).rejects.toThrow('阶段定义无效')
    await expect(service.create({ stages: [{ title: 'x', prompt: 'p', acceptance: 'a'.repeat(2001) }] })).rejects.toThrow('阶段定义无效')
  })

  it('lists plans newest first and skips damaged files', async () => {
    const { root, service } = await workspace()
    const first = await service.create({ title: 'A', stages: stageInputs })
    await new Promise(resolve => setTimeout(resolve, 5))
    const second = await service.create({ title: 'B', stages: stageInputs })
    await fs.mkdir(path.join(root, '.modmind', 'plans'), { recursive: true })
    await fs.writeFile(path.join(root, '.modmind', 'plans', 'broken.json'), '{nope', 'utf8')
    const listed = await service.list()
    expect(listed.map(plan => plan.id)).toEqual([second.id, first.id])
  })

  it('rejects unsafe plan ids before touching the filesystem', async () => {
    const { service } = await workspace()
    await expect(service.get('../../etc/passwd')).rejects.toThrow('待办工程 id 无效')
    await expect(service.remove('..')).rejects.toThrow('待办工程 id 无效')
  })

  it('removes a plan file', async () => {
    const { root, service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    await service.remove(plan.id)
    await expect(service.get(plan.id)).resolves.toBeUndefined()
    await expect(fs.stat(path.join(root, '.modmind', 'plans', plan.id + '.json'))).rejects.toThrow()
  })

  it('rejects unknown fields or versions in stored data', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    expect(() => normalizeStagedPlan({ ...plan, version: 2 })).toThrow('待办工程数据无效')
    expect(() => normalizeStagedPlan({ ...plan, extra: true })).toThrow('待办工程数据无效')
    expect(() => normalizeStagedPlan({ ...plan, stages: [{ ...plan.stages[0], unknown: 1 }] })).toThrow('阶段定义无效')
  })
})

describe('staged plans: edits', () => {
  it('edits only pending stages', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const [first] = plan.stages
    const updated = await service.updateStage(plan.id, first.id, {
      title: '新标题', acceptance: '配方可合成', carrySummary: true, confirmBeforeStart: true
    })
    expect(updated.stages[0]).toMatchObject({
      title: '新标题', acceptance: '配方可合成', carrySummary: true, confirmBeforeStart: true
    })
    await service.transition(plan.id, first.id, 'running', { conversationId: 'conv-1' })
    await expect(service.updateStage(plan.id, first.id, { prompt: '改' })).rejects.toThrow('只能编辑尚未开始的阶段')
    await expect(service.updateStage(plan.id, 'missing', { prompt: '改' })).rejects.toThrow('阶段不存在')
  })

  it('adds stages after a pending stage, reorders and removes only pending ones', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const added = await service.addStage(plan.id, { title: '插入', prompt: 'p' }, plan.stages[0].id)
    expect(added.stages.map(stage => stage.title)).toEqual(['阶段一', '插入', '阶段二'])

    const moved = await service.moveStage(plan.id, added.stages[2].id, 0)
    expect(moved.stages.map(stage => stage.title)).toEqual(['阶段二', '阶段一', '插入'])

    await service.transition(plan.id, moved.stages[1].id, 'running')
    await expect(service.moveStage(plan.id, moved.stages[0].id, 2)).rejects.toThrow('只能调整尚未开始的阶段')
    await expect(service.removeStage(plan.id, moved.stages[1].id)).rejects.toThrow('只能删除尚未开始的阶段')
    await expect(service.addStage(plan.id, { title: '尾', prompt: 'p' }, moved.stages[1].id)).rejects.toThrow('只能在尚未开始的阶段之后插入')

    const removed = await service.removeStage(plan.id, moved.stages[0].id)
    expect(removed.stages).toHaveLength(2)

    const single = await service.create({ stages: [{ title: 'only', prompt: 'p' }] })
    await expect(service.removeStage(single.id, single.stages[0].id)).rejects.toThrow('至少保留一个阶段')
  })

  it('keeps the plan-level autoAdvance switch', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs, autoAdvance: false })
    expect(plan.autoAdvance).toBe(false)
    const on = await service.setAutoAdvance(plan.id, true)
    expect(on.autoAdvance).toBe(true)
  })

  it('serializes concurrent mutations on the same plan', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const target = plan.stages[0].id
    await Promise.all([
      service.updateStage(plan.id, target, { title: 'T1' }),
      service.updateStage(plan.id, target, { prompt: 'P1' }),
      service.addStage(plan.id, { title: '新增', prompt: 'P2' })
    ])
    const stored = await service.get(plan.id)
    expect(stored?.stages[0]).toMatchObject({ title: 'T1', prompt: 'P1' })
    expect(stored?.stages).toHaveLength(3)
  })
})

describe('staged plans: transitions', () => {
  it('rejects transitions outside the state machine', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stage = plan.stages[0]
    await expect(service.transition(plan.id, stage.id, 'done')).rejects.toThrow('阶段状态不能从 pending 变为 done')
    await service.transition(plan.id, stage.id, 'running')
    await expect(service.transition(plan.id, stage.id, 'pending')).rejects.toThrow('阶段状态不能从 running 变为 pending')
    await expect(service.transition(plan.id, 'missing', 'running')).rejects.toThrow('阶段不存在')
  })

  it('records hold reviews, pauses and resumes with the original conversation', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stageId = plan.stages[0].id

    const running = await service.transition(plan.id, stageId, 'running', { conversationId: 'conv-a' })
    expect(running.stages[0]).toMatchObject({ status: 'running', conversationId: 'conv-a' })
    expect(running.stages[0].startedAt).toBeTruthy()

    await service.transition(plan.id, stageId, 'reviewing')
    await expect(service.transition(plan.id, stageId, 'done', { review: { verdict: 'hold', reason: 'x' } }))
      .rejects.toThrow('通过审核才能完成阶段')

    const repairing = await service.transition(plan.id, stageId, 'repairing', { review: { verdict: 'hold', reason: '缺少配方验证' } })
    expect(repairing.stages[0].reviews).toEqual([
      { verdict: 'hold', reason: '缺少配方验证', at: expect.any(String), attempt: 1 }
    ])

    await service.transition(plan.id, stageId, 'reviewing')
    const held = await service.transition(plan.id, stageId, 'held', { review: { verdict: 'hold', reason: '仍缺验证' }, reason: '修复后仍未通过' })
    expect(held.stages[0]).toMatchObject({ status: 'held', pausedReason: '修复后仍未通过' })
    expect(held.stages[0].reviews?.map(review => review.attempt)).toEqual([1, 2])

    const resumed = await service.transition(plan.id, stageId, 'running')
    expect(resumed.stages[0]).toMatchObject({ status: 'running', conversationId: 'conv-a' })
    expect(resumed.stages[0].pausedReason).toBeUndefined()

    await service.transition(plan.id, stageId, 'reviewing')
    const done = await service.transition(plan.id, stageId, 'done', { review: { verdict: 'pass', reason: '通过' } })
    expect(done.stages[0].status).toBe('done')
    expect(done.stages[0].finishedAt).toBeTruthy()
    expect(done.stages[0].reviews?.at(-1)).toMatchObject({ verdict: 'pass', attempt: 3 })
  })

  it('clears run fields when a held stage returns to pending', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stageId = plan.stages[0].id
    await service.transition(plan.id, stageId, 'running', { conversationId: 'conv-a' })
    await service.transition(plan.id, stageId, 'held', { reason: '人工暂停' })
    const reset = await service.transition(plan.id, stageId, 'pending')
    expect(reset.stages[0]).toMatchObject({ status: 'pending' })
    expect(reset.stages[0].conversationId).toBeUndefined()
    expect(reset.stages[0].startedAt).toBeUndefined()
    expect(reset.stages[0].pausedReason).toBeUndefined()
  })

  it('derives the active stage and progress from statuses', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    expect(currentStage(plan)?.title).toBe('阶段一')
    expect(stageProgress(plan)).toEqual({ done: 0, total: 2 })

    const firstStage = plan.stages[0].id
    await service.transition(plan.id, firstStage, 'running')
    await service.transition(plan.id, firstStage, 'reviewing')
    const done = await service.transition(plan.id, firstStage, 'done', { review: { verdict: 'pass', reason: 'ok' } })
    expect(currentStage(done)?.title).toBe('阶段二')
    expect(stageProgress(done)).toEqual({ done: 1, total: 2 })

    const skipped = await service.transition(plan.id, done.stages[1].id, 'skipped')
    expect(currentStage(skipped)).toBeUndefined()
    expect(stageProgress(skipped)).toEqual({ done: 2, total: 2 })
  })

  it('advances along the shortest legal path and applies review metadata on the final step only', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stageId = plan.stages[0].id
    await service.transition(plan.id, stageId, 'running', { conversationId: 'conv-a' })
    const done = await service.advanceStage(plan.id, stageId, 'done', {
      review: { verdict: 'pass', reason: '验收通过' }, summary: '上一阶段摘要'
    })
    expect(done.stages[0]).toMatchObject({ status: 'done', summary: '上一阶段摘要' })
    expect(done.stages[0].reviews?.map(review => review.verdict)).toEqual(['pass'])
    expect(done.stages[0].finishedAt).toBeTruthy()
    // Being already at the target is a no-op.
    expect((await service.advanceStage(plan.id, stageId, 'done')).stages[0].status).toBe('done')
    // done is terminal.
    await expect(service.advanceStage(plan.id, stageId, 'pending')).rejects.toThrow('阶段状态不能从 done 到达 pending')
  })

  it('advances from reviewing to repairing with a hold review in one call', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stageId = plan.stages[0].id
    await service.advanceStage(plan.id, stageId, 'reviewing')
    const repairing = await service.advanceStage(plan.id, stageId, 'repairing', { review: { verdict: 'hold', reason: '缺少验证' } })
    expect(repairing.stages[0].status).toBe('repairing')
    expect(repairing.stages[0].reviews?.[0]).toMatchObject({ verdict: 'hold', reason: '缺少验证', attempt: 1 })
    // A pass verdict cannot reach a hold destination.
    await expect(service.advanceStage(plan.id, stageId, 'held', { review: { verdict: 'pass', reason: 'ok' } })).rejects.toThrow('未通过审核才能进入修复或暂停')
  })

  it('finds the running stage for a conversation', async () => {
    const { service } = await workspace()
    const plan = await service.create({ stages: stageInputs })
    const stageId = plan.stages[0].id
    expect(await service.findByConversation('conv-a')).toBeUndefined()
    await service.transition(plan.id, stageId, 'running', { conversationId: 'conv-a' })
    const found = await service.findByConversation('conv-a')
    expect(found).toMatchObject({ index: 0, stage: { id: stageId } })
    expect(found?.plan.id).toBe(plan.id)
    // A finished stage no longer owns the conversation.
    await service.advanceStage(plan.id, stageId, 'done', { review: { verdict: 'pass', reason: 'ok' } })
    expect(await service.findByConversation('conv-a')).toBeUndefined()
  })
})
