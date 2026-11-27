import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CreationFeedbackService } from './creationFeedbackService'
import { externalAgentAttemptPrompt } from './externalAgents'
import type { ProjectInfo } from '../shared/types'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }))) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'inspiration-workbench-sync-')); roots.push(root)
  return new CreationFeedbackService({ name: 'Sync', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'test', createdAt: '' } as ProjectInfo)
}
const completed = { status: 'completed' as const, changedFiles: ['src/Skill.java'], buildVerified: true, runtimeVerified: false, warnings: ['等待游戏内验收'] }

it('automatically includes persisted workbench results in both native follow-ups and lost-session fallback', async () => {
  const service = await fixture()
  await service.begin('skill', '制作左键技能', 'workbench-a')
  await service.delivery('skill', { status: 'awaiting-verification', remaining: ['在游戏中确认左键触发'], evidenceIds: [] })
  await service.finish('skill', completed, '已完成左键技能实现并构建')
  const reopened = new CreationFeedbackService(service.project)
  const prompts = await reopened.inspirationPrompts('接下来做什么？', '灵感台之前的讨论\n接下来做什么？')
  for (const prompt of [prompts.prompt, prompts.fallbackPrompt]) {
    expect(prompt).toContain('已完成左键技能实现并构建')
    expect(prompt).toContain('"status":"completed"')
    expect(prompt).toContain('"buildVerified":true')
    expect(prompt).toContain('"runtimeVerified":false')
    expect(prompt).toContain('在游戏中确认左键触发')
    expect(prompt).toContain('src/Skill.java')
  }
  const fallback = externalAgentAttemptPrompt(prompts, 2, false)
  expect(fallback.prompt).toContain('已完成左键技能实现并构建')
  expect(fallback.prompt).toContain('灵感台之前的讨论')
  const snapshot = await fs.readFile(path.join(service.root, 'state.json'), 'utf8')
  await reopened.inspirationPrompts('还有什么建议？')
  expect(await fs.readFile(path.join(service.root, 'state.json'), 'utf8')).toBe(snapshot)
})

it('isolates project records while including work from different workbench conversations', async () => {
  const first = await fixture(); const other = await fixture()
  await first.begin('a', '同一项目的第一个任务', 'workbench-a')
  await first.finish('a', completed, '第一个结果')
  await first.begin('b', '同一项目的第二个任务', 'workbench-b')
  await first.finish('b', completed, '第二个结果')
  await other.begin('private', '其他项目的私人任务', 'workbench-a')
  await other.finish('private', completed, '其他项目的私人结果')
  const prompts = await first.inspirationPrompts('现在进度如何？')
  expect(prompts.prompt).toContain('第一个结果')
  expect(prompts.prompt).toContain('第二个结果')
  expect(prompts.prompt).not.toContain('私人')
})

it('scopes workspace discussion summaries to the selected conversation on native and fallback turns', async () => {
  const service = await fixture()
  await service.begin('own', '本对话的任务', 'a')
  await service.begin('other', '另一个对话的任务', 'b')
  await service.begin('legacy', '历史无归属的任务')
  const scoped = await service.inspirationPrompts('继续', '已有对话', 'a')
  for (const prompt of [scoped.prompt, scoped.fallbackPrompt]) {
    expect(prompt).toContain('本对话的任务')
    expect(prompt).not.toContain('另一个对话的任务')
    expect(prompt).not.toContain('历史无归属的任务')
  }
  expect(await service.inspirationPrompts('新问题', '历史', 'new')).toEqual({ prompt: '新问题', fallbackPrompt: '历史' })
})

it('preserves failures and cancellations without presenting partial writes as completed work', async () => {
  const service = await fixture()
  await service.begin('failed', '完成技能', 'a')
  await service.finish('failed', { ...completed, status: 'failed', buildVerified: false, error: '构建失败，缺少依赖' })
  await service.begin('cancelled', '继续制作', 'b')
  await service.finish('cancelled', { ...completed, status: 'cancelled', buildVerified: false, error: '用户已停止' })
  const prompts = await service.inspirationPrompts('下一步？')
  expect(prompts.prompt).toContain('"status":"failed"')
  expect(prompts.prompt).toContain('"status":"cancelled"')
  expect(prompts.prompt).toContain('构建失败，缺少依赖')
  expect(prompts.prompt).toContain('用户已停止')
  expect((await service.state()).tasks.every(task => !task.answer)).toBe(true)
})

it('clears the previous terminal state when the same workbench task resumes', async () => {
  const service = await fixture()
  await service.begin('same', '制作技能', 'a')
  await service.finish('same', completed, '旧的一轮回答')
  await service.begin('same', '制作技能', 'a')
  const running = await service.inspirationPrompts('进度？')
  expect(running.prompt).toContain('"status":"terminal-state-unrecorded"')
  expect(running.prompt).not.toContain('旧的一轮回答')
  await service.finish('same', completed, '恢复后的最新回答')
  expect((await service.inspirationPrompts('进度？')).prompt).toContain('恢复后的最新回答')
  expect((await service.state()).tasks).toHaveLength(1)
})

it('keeps legacy replies distinct from terminal outcomes and leaves empty projects untouched', async () => {
  const service = await fixture()
  expect(await service.inspirationPrompts('讨论', '历史')).toEqual({ prompt: '讨论', fallbackPrompt: '历史' })
  expect(await fs.stat(service.root).catch(() => null)).toBeNull()
  await service.begin('legacy', '历史任务', 'a')
  await service.mutate(state => { state.tasks[0].answer = '旧版记录中的回答' })
  const prompts = await service.inspirationPrompts('继续')
  expect(prompts.prompt).toContain('"status":"historical-answer"')
  expect(prompts.prompt).toContain('旧版记录中的回答')
})

it('bounds automatic context while keeping a route to the full records', async () => {
  const service = await fixture()
  for (let i = 0; i < 12; i++) {
    await service.begin(`task-${i}`, `任务 ${i}：${'内容'.repeat(2000)}`, 'a')
    await service.finish(`task-${i}`, { ...completed, changedFiles: Array.from({ length: 200 }, (_, index) => `src/${index}-${'path'.repeat(100)}.java`),
      warnings: Array(20).fill('警告'.repeat(1000)) }, '结果'.repeat(3000))
  }
  await service.mutate(state => { state.tasks.forEach((task, index) => { task.outcome!.finishedAt = new Date(Date.UTC(2026, 10, 15, 0, index)).toISOString() }) })
  const prompts = await service.inspirationPrompts('继续')
  expect(prompts.prompt.length).toBeLessThan(18_000)
  expect(prompts.prompt).toContain('"id":"task-11"')
  expect(prompts.prompt).not.toContain('"id":"task-0"')
  expect(prompts.prompt).toContain('modmind_creation_context')
  expect((await service.view()).tasks).toHaveLength(12)
})
