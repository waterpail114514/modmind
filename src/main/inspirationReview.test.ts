import { expect, it, vi } from 'vitest'
import { explicitlyRequestsInspirationReview, inspirationReviewOrders, runInspirationReview } from './inspirationReview'
import type { AiModelSelection } from '../shared/aiSelection'

const roles = [
  { id: 'play', name: '玩法策划', focus: '梳理回收操作' },
  { id: 'tech-audit', name: '技术可行性', focus: '核对同步条件', research: true },
  { id: 'player', name: '玩家体验', focus: '检查回收反馈' },
  { id: 'balance', name: '数值平衡', focus: '核对消耗曲线' }
]
const first: AiModelSelection = { model: 'terra', reasoningLevel: 'low' }
const third: AiModelSelection = { model: 'sol', reasoningLevel: 'high' }

it('distinguishes a review request from questions about the feature and small edits', () => {
  expect(explicitlyRequestsInspirationReview('这轮，请用多角色评审这个钩爪方案')).toBe(true)
  expect(explicitlyRequestsInspirationReview('多角色评审一下')).toBe(true)
  expect(explicitlyRequestsInspirationReview('Please run a multi-role review.')).toBe(true)
  for (const question of ['多角色讨论现在怎么分发？', '小讨论需要多角色评审吗？', '用多角色评审有什么优势？', '只把名字改成风索', '先不要用多角色评审']) {
    expect(explicitlyRequestsInspirationReview(question)).toBe(false)
  }
})

it('accepts different host-selected levels and rejects unavailable or duplicate assignments before dispatch', () => {
  const levels = { 1: first, 3: third }
  const input = { roles: [{ ...roles[0], level: 1 }, { ...roles[1], level: 3 }] }
  expect(inspirationReviewOrders(input, levels)).toEqual(input.roles)
  expect(() => inspirationReviewOrders(input, { 1: first })).toThrow('当前线路')
  expect(() => inspirationReviewOrders(input)).toThrow('手动选模')
  expect(() => inspirationReviewOrders({ roles: [roles[0], roles[0]] })).toThrow('必须唯一')
  expect(inspirationReviewOrders({ roles: roles.slice(0, 2) })).toEqual(roles.slice(0, 2))
})

it('runs independent viewpoints together and sends their concrete disagreement to one reviewer', async () => {
  const pending: Array<(report: string) => void> = []
  const run = vi.fn(async (role: { id: string }, prompt: string) => {
    if (prompt.includes('针对')) return '技术复核意见：该条件需要实测。'
    expect(prompt).toContain('钩爪')
    expect(prompt).toContain('发现工单之外有会改变方案的遗漏')
    expect(prompt).not.toContain('其它角色的具体报告')
    return new Promise<string>(resolve => pending.push(resolve))
  })
  const update = vi.fn()
  const result = runInspirationReview({ roles, question: '给钩爪加上耐久', context: 'NeoForge 1.21.1',
    signal: new AbortController().signal, run, update })
  expect(pending).toHaveLength(4)
  const reports = ['玩法报告\n复核请求: tech-audit | 同步延迟如何影响回收？', '技术报告', '玩家报告', '数值报告\n复核请求: player | 玩家能看懂耐久吗？']
  pending.forEach((resolve, index) => resolve(reports[index]))
  const synthesis = await result
  expect(run).toHaveBeenCalledTimes(5)
  expect(run.mock.calls[4][0].id).toBe('tech-audit')
  expect(run.mock.calls[4][1]).toContain('同步延迟如何影响回收')
  expect(run.mock.calls[4][1]).toContain('技术报告')
  for (const report of ['玩法报告', '技术报告', '玩家报告', '数值报告', '技术复核意见']) expect(JSON.stringify(synthesis)).toContain(report)
  expect(JSON.stringify(synthesis)).not.toContain('复核请求:')
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: 'tech-audit' }), expect.objectContaining({ status: 'completed' }), true)
})

it('continues with the available reports for the selected roles', async () => {
  const update = vi.fn()
  const run = vi.fn(async (role: { id: string }, _: string, __: AbortSignal, select: (model: string) => void) => {
    select('Sol · High')
    if (role.id === 'tech-audit') throw new Error('fixture offline')
    return '玩家报告\n复核请求: tech-audit | 目标版本是否支持？'
  })
  const synthesis = await runInspirationReview({ roles: roles.slice(1, 3), question: '评估现有流程', context: '',
    signal: new AbortController().signal, run, update })
  expect(run.mock.calls.map(([role]) => role.id)).toEqual(['tech-audit', 'player'])
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ id: 'tech-audit' }), expect.objectContaining({ status: 'failed', model: 'Sol · High' }), false)
  expect(JSON.stringify(synthesis)).toContain('该角色未返回结果')
  expect(JSON.stringify(synthesis)).toContain('玩家报告')
  expect(JSON.stringify(synthesis)).not.toContain('fixture offline')
})

it('cancels running roles with the parent turn and skips synthesis', async () => {
  const controller = new AbortController()
  const update = vi.fn()
  const run = vi.fn((_role, _prompt, signal: AbortSignal) => new Promise<string>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  const result = runInspirationReview({ roles: roles.slice(0, 3), question: '强化阴影', context: '', signal: controller.signal, run, update })
  expect(run).toHaveBeenCalledTimes(3)
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(update.mock.calls.every(([, state]) => state.status === 'running')).toBe(true)
})
