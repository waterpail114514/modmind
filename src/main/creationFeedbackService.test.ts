import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CreationFeedbackService } from './creationFeedbackService'
import { summarizeLog } from '../shared/creationFeedback'
import type { ProjectInfo } from '../shared/types'

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'creation-feedback-')); roots.push(root)
  return new CreationFeedbackService({ path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'test' } as ProjectInfo)
}
it('groups repeated full causal chains without dropping prose or independent errors', async () => {
  const service = await fixture()
  const chain = 'java.lang.IllegalStateException: failed\n    at test.Skill.run(Skill.java:12)\nCaused by: java.lang.IllegalArgumentException: bad\n    at test.API.call(API.java:2)'
  const text = '左键后没有效果，请保留声音\n' + Array.from({ length: 64 }, (_, i) => `[12:34:${String(i % 60).padStart(2, '0')} ERROR] ${chain}`).join('\n') + '\njava.io.IOException: separate\n    at test.Other.run(Other.java:3)\n仍然不行'
  const digest = summarizeLog(text)
  expect(digest.issues).toHaveLength(2)
  expect(digest.issues[0].count).toBe(64)
  expect(digest.issues[0].stack).toContain('Caused by:')
  expect(digest.observations).toContain('请保留声音')
  const result = await service.evidence(text, 'user')
  expect(result.prompt.length).toBeLessThan(text.length / 5)
  expect((await service.read(result.id, 1, 300)).text).toContain('Skill.java:12')
  await expect(service.read('../state')).rejects.toThrow()
})
it('uses the original first request and restores only prior tasks or retained branch history', async () => {
  const service = await fixture()
  await service.begin('other', '另一条对话', 'b')
  const first = await service.begin('first', '解释下面的内容\r\n\r\n    保留缩进', 'a')
  expect(await service.recover(first, 'a', undefined, 'first')).toBe('解释下面的内容\r\n\r\n    保留缩进')
  const branch = await service.recover(first, 'a', '此前确认的分支方案', 'first')
  expect(branch).toContain('旧会话/分支记录证据')
  expect(branch).not.toContain('近期任务')
  const second = await service.begin('second', '给出另一个例子', 'a')
  const recovery = await service.recover(second, 'a', undefined, 'second')
  expect(recovery).toContain('保留缩进')
  expect(recovery.split(second)).toHaveLength(2)
  expect(recovery).not.toContain('另一条对话')
})
it('can recover the middle of a long single-line requirement from its excerpt', async () => {
  const service = await fixture()
  const middle = '保留原存档'
  await service.begin('long', 'x'.repeat(41000) + middle + 'z'.repeat(7000), 'a')
  const { originalRequest } = JSON.parse(await service.recallRequirements('long', []))
  const page = await service.read(originalRequest.evidenceId, 1, 100, 41000)
  expect(page.text.startsWith(middle)).toBe(true)
  expect(page.nextOffset).toBe(47000)
})
it('preserves changed requirements, failures, raw evidence and conversation boundaries on recovery', async () => {
  const service = await fixture()
  await service.begin('first', '禁止假人', 'a')
  let state = await service.state()
  await service.requirement(state.revision, { id: 'old', text: '禁止假人', sourceMessageId: 'first', author: 'user', status: 'active' })
  await service.begin('second', '允许视觉假人，但不修改真实玩家位移', 'a')
  state = await service.state()
  await service.requirement(state.revision, { id: 'new', text: '允许视觉假人，但不修改真实玩家位移', sourceMessageId: 'second', replaces: 'old', author: 'user', status: 'active' })
  await service.begin('other', '不相关的另一个对话', 'b')
  await service.begin('failed1', '还是不行', 'a'); await service.begin('failed2', '还是不行', 'a')
  const restored = await new CreationFeedbackService(service.project).recover('继续', 'a', '早期旧记录')
  expect(restored).toContain('允许视觉假人')
  expect(restored).not.toContain('不相关的另一个对话')
  expect((await service.state()).tasks.filter(task => task.failure)).toHaveLength(2)
  // A stale revision from the model is absorbed instead of bounced back to the user.
  await service.requirement(0, { id: 'bad', text: 'bad', sourceMessageId: 'first', author: 'user', status: 'active' })
  expect((await service.state()).requirements.some(item => item.id === 'bad')).toBe(true)
})
it('ties checks to explicit builds without promoting compilation to gameplay success', async () => {
  const service = await fixture(); const file = path.join(service.project.path, 'test.jar')
  await fs.writeFile(file, 'artifact'); await service.built({ path: file })
  let state = await service.state()
  expect(state.builds[0].sha256).toHaveLength(64)
  expect(state.checks).toEqual([])
  await service.check({ stage: 'interaction', passed: false, detail: '点击没有生效', buildId: state.builds[0].id })
  state = await service.state()
  expect(state.checks[0]).toMatchObject({ passed: false, stage: 'interaction', buildId: state.builds[0].id })
})
it('keeps explicit partial delivery after a final answer and across later turns', async () => {
  const service = await fixture()
  await service.begin('cards', '制作七套可玩的卡组', 'a')
  await service.delivery('cards', { status: 'partial', remaining: ['实现七套卡表与展开'], evidenceIds: [] })
  await service.mutate(state => { state.tasks[0].answer = '已完成预览框架，玩法未完成' })
  for (let i = 0; i < 7; i++) { await service.begin(`later-${i}`, '其他修改', 'a'); await service.mutate(state => { state.tasks.at(-1)!.answer = '完成' }) }
  expect(await service.recover('继续', 'a')).toContain('实现七套卡表与展开')
  await expect(service.delivery('cards', { status: 'complete', remaining: ['还未实现'], evidenceIds: [] })).rejects.toThrow()
  await service.delivery('cards', { status: 'complete', remaining: [], evidenceIds: [] })
  expect(await service.recover('继续', 'a')).not.toContain('实现七套卡表与展开')
})

it('retries an occupied state read without losing the previous task or replaying the mutation', async () => {
  const service = await fixture()
  await service.begin('existing', '已有任务', 'c')
  vi.spyOn(fs, 'readFile').mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
  const change = vi.fn()
  const state = await service.mutate(change)
  expect(change).toHaveBeenCalledTimes(1)
  expect(state.tasks.map(task => task.id)).toEqual(['existing'])
  expect((await service.state()).revision).toBe(state.revision)
})

it('retries transient state rename locks and leaves no temporary file behind', async () => {
  const service = await fixture()
  const originalRename = fs.rename.bind(fs)
  let calls = 0
  const rename = vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    calls += 1
    if (calls < 3) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${from}' -> '${to}'`), { code: 'EPERM', syscall: 'rename' })
    return originalRename(from, to)
  })
  await service.begin('retry-task', '重试后应当写入状态', 'c')
  expect(rename).toHaveBeenCalledTimes(3)
  expect((await service.state()).tasks.map(task => task.id)).toContain('retry-task')
  expect((await fs.readdir(service.root)).filter(name => name.endsWith('.tmp'))).toEqual([])
})

it('keeps the previous state and removes temporary files when state replacement stays locked', async () => {
  const service = await fixture()
  await service.begin('existing', '原有任务', 'c')
  const statePath = path.join(service.root, 'state.json')
  const before = await fs.readFile(statePath, 'utf8')
  const rename = vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM', syscall: 'rename' }))
  await expect(service.begin('locked', '被占用时保持旧状态', 'c')).rejects.toMatchObject({ code: 'EPERM' })
  expect(rename).toHaveBeenCalledTimes(8)
  expect(await fs.readFile(statePath, 'utf8')).toBe(before)
  expect((await fs.readdir(service.root)).filter(name => name.endsWith('.tmp'))).toEqual([])
}, 10_000)

it('requires a build belonging to the requested task with the same inputs and artifact', async () => {
  const service = await fixture()
  const jar = path.join(service.project.path, 'build', 'test.jar')
  await fs.mkdir(path.dirname(jar))
  await fs.writeFile(jar, 'artifact')
  await service.build(async () => ({ path: jar }), undefined, { taskId: 'a', runId: 'run-a' })
  expect(await service.verifyLatestBuild('b')).toBe(false)
  expect(await service.verifyLatestBuild('a')).toBe(true)
  await fs.writeFile(jar, 'replacement')
  expect(await service.verifyLatestBuild('a')).toBe(false)
})
