import { describe, expect, it } from 'vitest'
import { WorkbenchCompletionGate, WorkbenchTaskPausedError, type CompletionOutcome, type CompletionSnapshot } from './workbenchCompletion'
import { describeAiFailureForUser } from '../shared/aiFailure'

const snapshot: CompletionSnapshot = { answer: '交付完成', todo: [], missing: [], hasResult: true, engineering: true, evidenceFingerprint: 'file-a' }
const complete = { status: 'complete' as const, remaining: [], evidenceIds: [] }

/** A delivered outcome has no follow-up text; these cases assert on the retry prompt. */
const followUpOf = (outcome: CompletionOutcome): string => outcome.kind === 'continue' ? outcome.followUp : ''

describe('workbench delivery', () => {
  it('adds delivery instructions for requested or recognized engineering work', () => {
    const question = new WorkbenchCompletionGate('请用一句话解释物品注册有什么用途')
    expect(question.guidance()).toBe('')
    expect(new WorkbenchCompletionGate('只要方案，解释怎么实现').guidance()).toBe('')
    expect(new WorkbenchCompletionGate('创建 first.json 和 second.json').guidance()).toContain('modmind_update_todo')
    expect(new WorkbenchCompletionGate('继续').guidance(true)).toContain('modmind_creation_context')
  })
  it('continues after a stage-only reply and accepts the second deliverable', () => {
    const gate = new WorkbenchCompletionGate('无人值守，创建 a.json 和 b.json')
    expect(gate.outputFiles).toEqual(['a.json', 'b.json'])
    expect(gate.evaluate({ ...snapshot, answer: '第一阶段已完成。', missing: ['b.json'] })).toMatchObject({ followUp: expect.stringContaining('b.json') })
    expect(gate.evaluate({ ...snapshot, delivery: complete, evidenceFingerprint: 'a+b' })).toEqual({ kind: 'delivered' })
  })
  it('accepts the requested plan and an ordinary question without file evidence', () => {
    for (const request of ['只做第一阶段', '先给方案，解释怎么实现无人值守', '什么是无人值守？', '此处是如何实现的？']) {
      const gate = new WorkbenchCompletionGate(request)
      expect(gate.evaluate({ ...snapshot, engineering: false, hasResult: false, answer: '这份设计列出了下一步。' })).toEqual({ kind: 'delivered' })
    }
  })
  it('does not treat a report about both completed phases as a request to continue', () => {
    expect(new WorkbenchCompletionGate('做个整合包').evaluate({ ...snapshot, answer: '第一阶段完成，第二阶段也已完成。' })).toEqual({ kind: 'delivered' })
  })
  it('treats a turn that wrote files as a finished delivery instead of a pause', () => {
    const gate = new WorkbenchCompletionGate('修复菜单')
    expect(gate.evaluate({ ...snapshot, wrote: true, delivery: { ...complete, status: 'partial' } })).toEqual({ kind: 'delivered' })
    // A request that explicitly asks for a build is still owed one.
    const verifying = new WorkbenchCompletionGate('修复菜单并构建验证')
    const followUp = verifying.reviewProject({
      root: '/project', before: new Map([['menu.ts', 'old']]), current: new Map([['menu.ts', 'new']]), targets: [], todo: [], engineering: true,
      answer: '改好了', buildVerified: false, buildCount: 0, runtimeVerified: false,
      task: { id: 't', createdAt: '2026-11-24', requestEvidence: 'request', observations: '', failure: false, delivery: complete },
      checks: []
    })
    expect(followUp).toMatchObject({ followUp: expect.stringContaining('构建验证') })
  })
  it('pauses after one correction with no new execution evidence, even if the agent rewrites the remaining work', () => {
    const gate = new WorkbenchCompletionGate('修复菜单')
    expect(followUpOf(gate.evaluate({ ...snapshot, hasResult: false }))).toContain('1/2')
    expect(() => gate.evaluate({ ...snapshot, hasResult: false, missing: ['再修一次'] })).toThrow('没有新的进展')
  })
  it('does not accept clearing the to-do list alone as execution evidence', () => {
    const gate = new WorkbenchCompletionGate('制作两个模型')
    expect(followUpOf(gate.evaluate({ ...snapshot, todo: [{ id: '2', title: '验证第二个模型', status: 'pending' }] }))).toContain('第二个模型')
    expect(() => gate.evaluate(snapshot)).toThrow(WorkbenchTaskPausedError)
  })
  it('stops after two continuations even when the agent keeps producing new evidence', () => {
    const gate = new WorkbenchCompletionGate('制作整合包')
    for (const evidenceFingerprint of ['1', '2']) expect(followUpOf(gate.evaluate({ ...snapshot, missing: ['服务端包'], evidenceFingerprint }))).toContain('/2')
    expect(() => gate.evaluate({ ...snapshot, missing: ['服务端包'], evidenceFingerprint: '3' })).toThrow('已自动续跑两次')
  })
  it('preserves an actionable authorization blocker through the renderer error translation', () => {
    const gate = new WorkbenchCompletionGate('安装整合包')
    const blocker = { kind: 'authorization' as const, attempt: '读取私有模组时返回 HTTP 403', nextAction: '授权访问私有模组' }
    let paused: unknown
    try { gate.evaluate({ ...snapshot, delivery: { ...complete, status: 'blocked', blocker } }) } catch (error) { paused = error }
    expect(paused).toMatchObject({ name: 'WorkbenchTaskPausedError', needsUser: true })
    expect(describeAiFailureForUser(paused)).toContain('需要你：授权访问私有模组')
  })
  it('checks requested verification and ignores checks predating this task', () => {
    const gate = new WorkbenchCompletionGate('修改配置并构建验证，进游戏测试')
    const input: Parameters<typeof gate.reviewProject>[0] = {
      root: '/project', before: new Map(), current: new Map([['settings.json', 'new']]), targets: [], todo: [], engineering: true,
      answer: '完成', buildVerified: false, buildCount: 0, runtimeVerified: false,
      task: { id: 't', createdAt: '2026-11-24', requestEvidence: 'request', observations: '', failure: false, delivery: { ...complete, evidenceIds: ['old'] } },
      checks: [{ id: 'old', createdAt: '2026-11-23', passed: true, stage: 'interaction', detail: '前一单' }]
    }
    const followUp = gate.reviewProject(input)
    expect(followUp).toMatchObject({ kind: 'continue', followUp: expect.stringContaining('构建验证') })
    expect(JSON.stringify(followUp)).toContain('游戏内验证')
    expect(gate.reviewProject({ ...input, buildVerified: true, buildCount: 1, runtimeVerified: true })).toEqual({ kind: 'delivered' })
  })
  it('allows a verified managed operation without a source change, while polling and failed calls give no credit', () => {
    const gate = new WorkbenchCompletionGate('安装依赖')
    const input: Parameters<typeof gate.reviewProject>[0] = { root: '/p', task: { id: 't', createdAt: 'today', requestEvidence: 'request', observations: '', failure: false },
      before: new Map(), current: new Map(), targets: [], checks: [], todo: [], engineering: true, buildCount: 0, buildVerified: false, runtimeVerified: false, answer: '完成' }
    gate.recordToolResult('update_todo', {}, { success: true })
    gate.recordToolResult('dependency_install', { id: 'x' }, { success: false })
    expect(JSON.stringify(gate.reviewProject(input))).toContain('回读目标产物')
    gate.recordToolResult('dependency_install', { id: 'x' }, { success: true })
    expect(gate.reviewProject(input)).toEqual({ kind: 'delivered' })
  })
  it('honors an explicitly limited phase and waived build', () => {
    const gate = new WorkbenchCompletionGate('只做第一阶段，创建 first.json，不要构建验证')
    expect(gate.needsBuild).toBe(false)
    expect(gate.outputFiles).toEqual(['first.json'])
    expect(gate.evaluate({ ...snapshot, answer: '第一阶段已完成。' })).toEqual({ kind: 'delivered' })
  })
  it('keeps a submitted model pending even when the turn also wrote other project files', () => {
    const gate = new WorkbenchCompletionGate('制作模型')
    const input: Parameters<typeof gate.reviewProject>[0] = {
      root: '/p', task: { id: 't', createdAt: 'today', requestEvidence: 'request', observations: '', failure: false },
      before: new Map(), current: new Map([['skin.png', 'new']]), targets: [], checks: [], todo: [], engineering: true,
      buildCount: 0, buildVerified: false, runtimeVerified: false, answer: '已交付'
    }
    expect(followUpOf(gate.reviewProject({ ...input, pendingModelReviews: ['主代理查看本版模型'] }))).toContain('主代理查看本版模型')
    expect(gate.reviewProject({ ...input, current: new Map([...input.current, ['bike.bbmodel', 'accepted']]) })).toEqual({ kind: 'delivered' })
  })
  it('can add a missing delivery receipt for already verified work without redoing it', () => {
    const gate = new WorkbenchCompletionGate('无人值守完成修改')
    expect(followUpOf(gate.evaluate(snapshot))).toContain('登记交付结果')
    expect(gate.evaluate({ ...snapshot, delivery: complete })).toEqual({ kind: 'delivered' })
  })
  it('keeps open items when an unattended plan is updated', () => {
    const gate = new WorkbenchCompletionGate('无人值守，全部完成')
    const pending = { id: '2', title: '生成服务端包', status: 'pending' as const }
    expect(() => gate.assertPlanUpdate([pending], [])).toThrow('生成服务端包')
    expect(() => gate.assertPlanUpdate([pending], [{ ...pending, status: 'completed' }])).not.toThrow()
    expect(() => gate.assertPlanUpdate([{ ...pending, status: 'completed' }], [])).not.toThrow()
  })
  it('delivers the work when a requested game test could not run in this environment', () => {
    // The user's report: the task finished, the game would not start, and the queue
    // behind it never moved. An unavailable check must not read as an unfinished task.
    const gate = new WorkbenchCompletionGate('修改配置并进游戏测试')
    const attempt = { outcome: 'unavailable' as const, passed: false, detail: 'HeadlessMC 找不到当前 Minecraft 所需的 Java 运行时', time: '2026-11-26' }
    const outcome = gate.reviewProject({
      root: '/project', before: new Map(), current: new Map([['settings.json', 'new']]), targets: [], todo: [], engineering: true,
      answer: '配置已改好', buildVerified: false, buildCount: 0, runtimeVerified: false, verification: { runtime: attempt },
      task: { id: 't', createdAt: '2026-11-26', requestEvidence: 'request', observations: '', failure: false },
      checks: []
    })
    expect(outcome).toMatchObject({ kind: 'delivered', verification: { status: 'awaiting-verification' } })
    expect(outcome.kind === 'delivered' && outcome.verification?.remaining.join(' ')).toContain('游戏内验证')
  })
  it('still asks for a requested check that was never attempted', () => {
    const gate = new WorkbenchCompletionGate('修改配置并进游戏测试')
    const outcome = gate.reviewProject({
      root: '/project', before: new Map(), current: new Map([['settings.json', 'new']]), targets: [], todo: [], engineering: true,
      answer: '配置已改好', buildVerified: false, buildCount: 0, runtimeVerified: false,
      task: { id: 't', createdAt: '2026-11-26', requestEvidence: 'request', observations: '', failure: false }, checks: []
    })
    expect(outcome).toMatchObject({ kind: 'continue' })
    expect(outcome.kind === 'continue' && outcome.followUp).toContain('游戏内验证')
  })
  it('does not reopen an accepted unverified delivery on the next turn', () => {
    // Before this, awaiting-verification remaining items were re-read as outstanding
    // work, so every later turn paused on a game run this machine cannot do.
    const gate = new WorkbenchCompletionGate('修改配置')
    const delivery = { status: 'awaiting-verification' as const, remaining: ['游戏内验证未完成：找不到 Java'], evidenceIds: [] }
    expect(gate.evaluate({ ...snapshot, delivery, wrote: true })).toEqual({ kind: 'delivered' })
  })
  it('keeps a game run that started and failed as missing work', () => {
    const gate = new WorkbenchCompletionGate('修改配置并进游戏测试')
    const outcome = gate.reviewProject({
      root: '/project', before: new Map(), current: new Map([['settings.json', 'new']]), targets: [], todo: [], engineering: true,
      answer: '配置已改好', buildVerified: false, buildCount: 0, runtimeVerified: false,
      verification: { runtime: { outcome: 'finished', passed: false, detail: '客户端启动后崩溃', time: '2026-11-26' } },
      task: { id: 't', createdAt: '2026-11-26', requestEvidence: 'request', observations: '', failure: false }, checks: []
    })
    expect(outcome).toMatchObject({ kind: 'continue' })
  })
  it('does not let a stale green run stand in for current verification', () => {
    // A passed run only counts while the tree still matches it. Recording the
    // attempt in history is not a promise that the code was never changed.
    const gate = new WorkbenchCompletionGate('修改配置并进游戏测试')
    gate.recordVerificationAttempt('runtime', 'finished', true, '服务器联机验证通过')
    expect(followUpOf(gate.reviewProject({
      root: '/project', before: new Map(), current: new Map([['settings.json', 'new']]), targets: [], todo: [], engineering: true,
      answer: '改好了', buildVerified: false, buildCount: 0, runtimeVerified: false,
      task: { id: 't', createdAt: '2026-11-26', requestEvidence: 'request', observations: '', failure: false }, checks: []
    }))).toContain('游戏内验证')
  })
  it('rechecks a legacy blocker and an external outage before pausing', () => {
    for (const blocker of [undefined, { kind: 'external-service' as const, attempt: '下载超时', nextAction: '恢复镜像服务' }]) {
      const gate = new WorkbenchCompletionGate('安装整合包')
      const state = { ...snapshot, delivery: { ...complete, status: 'blocked' as const, remaining: ['下载模组'], blocker } }
      expect(followUpOf(gate.evaluate(state))).toContain('下载模组')
      expect(() => gate.evaluate(state)).toThrow('下载模组')
    }
  })
})
