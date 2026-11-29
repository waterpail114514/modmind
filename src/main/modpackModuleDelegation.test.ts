import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { createModpackTemplate, addModpackModule } from './modpackService'
import { delegateModpackModule, ModpackModuleTasks } from './modpackModuleDelegation'
import { inspectModpackModules } from './modpackModuleTools'
import { CreationFeedbackService } from './creationFeedbackService'
import { configureAgentProtection } from './agentProtection'

const roots: string[] = []
afterEach(async () => {
  configureAgentProtection([])
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})
async function fixture(linked = false) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'module-delegation-'))); roots.push(root)
  const pack: ProjectInfo = { kind: 'modpack', path: path.join(root, 'pack'), name: 'Pack', namespace: 'pack', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
  await fs.mkdir(pack.path)
  await createModpackTemplate(pack)
  const module: ProjectInfo = { ...pack, kind: 'mod', namespace: 'cards', name: 'Cards', path: linked ? path.join(root, 'external') : path.join(pack.path, 'modules/cards') }
  await fs.mkdir(path.join(module.path, 'src'), { recursive: true })
  await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify(module))
  await fs.writeFile(path.join(module.path, 'src/Card.java'), 'class Card { int power = 1; }')
  await addModpackModule(pack, { name: module.name, namespace: module.namespace, path: linked ? module.path : 'modules/cards', linked, createdAt: '' })
  return { pack, module }
}

it('delivers mid-run instructions only to the selected module and exposes its receipt', async () => {
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const received = vi.fn(async (_message: string) => {})
  const tasks = new ModpackModuleTasks(new AbortController().signal, async (_input, _signal, context) => {
    const release = context.bindInput(received)
    try { await done; return '已保留透明度' } finally { release() }
  })
  try {
    const { taskId } = tasks.start({ namespace: 'club', request: '改色' })
    const message = { operation: 'message', taskId, message: '保留透明度' }
    await expect(tasks.read({ ...message, taskId: 'foreign' })).rejects.toThrow('工单')
    await tasks.read(message)
    await vi.waitFor(() => expect(received).toHaveBeenCalledOnce())
    await expect(tasks.read(message)).resolves.toMatchObject({ message: { status: 'received' } })
    finish()
    await expect(tasks.read({ operation: 'get', taskId, waitSeconds: 1 })).resolves.toMatchObject({
      status: 'completed', result: '已保留透明度', messages: [{ text: '保留透明度', status: 'received' }]
    })
    expect(received).toHaveBeenCalledOnce()
  } finally { finish(); await tasks.close() }
})

it('reports an undelivered supplement when the child exits before accepting input', async () => {
  let finish!: () => void
  const done = new Promise<void>(resolve => { finish = resolve })
  const tasks = new ModpackModuleTasks(new AbortController().signal, async () => { await done; return 'partial result' })
  try {
    const { taskId } = tasks.start({ namespace: 'club', request: 'inspect model' })
    await expect(tasks.read({ operation: 'message', taskId, message: 'check texture' })).resolves.toMatchObject({ message: { status: 'pending' } })
    finish()
    await expect(tasks.read({ operation: 'get', taskId, waitSeconds: 1 })).resolves.toMatchObject({
      status: 'failed', result: 'partial result', messages: [{ status: 'undelivered' }]
    })
  } finally { finish(); await tasks.close() }
})

it.each([false, true])('delegates to the actual module and records its changes (linked=%s)', async linked => {
  const { pack, module } = await fixture(linked)
  const feedback = new CreationFeedbackService(pack)
  await feedback.begin('parent', '修改卡牌效果')
  const run = vi.fn(async (selected: ProjectInfo, request: string) => {
    expect(selected.path).toBe(module.path)
    expect(selected.kind).toBe('mod')
    expect(request).toContain('Minecraft 1.21.1 / fabric')
    expect(request).toContain('将卡牌伤害改为 5')
    await fs.writeFile(path.join(selected.path, 'src/Card.java'), 'class Card { int power = 5; }')
    return { summary: '已修改', tests: ['build passed'] }
  })
  const result = await delegateModpackModule(pack, { namespace: 'cards', request: '将卡牌伤害改为 5' }, {
    signal: new AbortController().signal,
    beforeRun: async selected => { await feedback.target('parent', selected.path) }, run
  })
  expect(result.summary).toBe('已修改')
  expect(run).toHaveBeenCalledOnce()
  expect((await feedback.finishTargets('parent'))[0].changedFiles).toEqual(['src/Card.java'])
  expect(await inspectModpackModules(pack, { operation: 'read', namespace: 'cards', path: 'src/Card.java' })).toMatchObject({ content: 'class Card { int power = 5; }' })
  expect(pack.kind).toBe('modpack')
})

it('rejects unknown modules, empty tasks, incompatible projects and protected roots before starting a child', async () => {
  const { pack, module } = await fixture(true)
  const run = vi.fn(async () => 'unexpected')
  const options = { signal: new AbortController().signal, run }
  await expect(delegateModpackModule(pack, { namespace: '../external', request: 'change' }, options)).rejects.toThrow('找不到')
  await expect(delegateModpackModule(pack, { namespace: 'cards', request: ' ' }, options)).rejects.toThrow('具体需求')
  await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify({ ...module, minecraftVersion: '1.20.1' }))
  await expect(delegateModpackModule(pack, { namespace: 'cards', request: 'change' }, options)).rejects.toThrow('目标版本已改变')
  await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify(module))
  configureAgentProtection([module.path])
  await expect(delegateModpackModule(pack, { namespace: 'cards', request: 'change' }, options)).rejects.toThrow('internal')
  expect(run).not.toHaveBeenCalled()
})

it('holds the module lock through cancellation cleanup and releases it after a failed child', async () => {
  const { pack } = await fixture()
  const controller = new AbortController()
  let release!: () => void
  let started!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const running = new Promise<void>(resolve => { started = resolve })
  const input = { namespace: 'cards', request: 'change' }
  const first = delegateModpackModule(pack, input, { signal: controller.signal, run: async (_module, _request, signal) => {
    expect(signal).toBe(controller.signal)
    started()
    await gate
    throw Object.assign(new Error('cancelled child'), { name: 'AbortError' })
  } })
  const failure = expect(first).rejects.toThrow('cancelled child')
  await running
  controller.abort()
  const run = vi.fn(async () => 'second result')
  await expect(delegateModpackModule(pack, input, { signal: new AbortController().signal, run })).rejects.toThrow('正在运行')
  expect(run).not.toHaveBeenCalled()
  release()
  await failure
  await expect(delegateModpackModule(pack, input, { signal: new AbortController().signal, run })).resolves.toBe('second result')
  await expect(delegateModpackModule(pack, input, { signal: controller.signal, run })).rejects.toThrow()
  expect(run).toHaveBeenCalledOnce()
})

it('rejects module directory junctions and file traversal', async () => {
  const { pack, module } = await fixture()
  await expect(inspectModpackModules(pack, { operation: 'read', namespace: 'cards', path: '../../modmind.pack.json' })).rejects.toThrow('inside')
  const renamed = path.join(pack.path, 'actual-source')
  await fs.rename(module.path, renamed)
  await fs.symlink(renamed, module.path, process.platform === 'win32' ? 'junction' : 'dir')
  const run = vi.fn(async () => ({}))
  await expect(delegateModpackModule(pack, { namespace: 'cards', request: 'change' }, { signal: new AbortController().signal, run })).rejects.toThrow('符号链接')
  expect(run).not.toHaveBeenCalled()
})

it('returns immediately, requires result collection and reports child failures without losing the task', async () => {
  let finish!: (value: string) => void
  const gate = new Promise<string>(resolve => { finish = resolve })
  const tasks = new ModpackModuleTasks(new AbortController().signal, async input => {
    if (input.namespace === 'broken') throw new Error('构建失败')
    return gate
  })
  try {
    const started = tasks.start({ namespace: 'cards', request: 'implement cards' })
    expect(started.status).toBe('running')
    expect(() => tasks.assertCollected()).toThrow('未完成')
    expect(() => tasks.start({ namespace: 'cards', request: 'duplicate' })).toThrow('正在运行')
    expect(await tasks.read({ taskId: started.taskId })).toMatchObject({ status: 'running' })
    finish('verified child result')
    expect(await tasks.read({ taskId: started.taskId, waitSeconds: 1 })).toMatchObject({ status: 'completed', result: 'verified child result' })
    expect(() => tasks.assertCollected()).not.toThrow()
    const failed = tasks.start({ namespace: 'broken', request: 'repair' })
    expect(await tasks.read({ taskId: failed.taskId, waitSeconds: 1 })).toMatchObject({ status: 'failed', error: '构建失败' })
    await expect(tasks.read({ taskId: 'other-run' })).rejects.toThrow('找不到')
    await expect(tasks.read({ taskId: failed.taskId, waitSeconds: 30 })).rejects.toThrow('0–20')
  } finally { await tasks.close() }
})

it('cancels child work when the parent stops and waits for cleanup before closing', async () => {
  const controller = new AbortController()
  let started!: () => void
  const ready = new Promise<void>(resolve => { started = resolve })
  let stopped = false
  const tasks = new ModpackModuleTasks(controller.signal, (_input, signal) => new Promise(resolve => {
    signal.addEventListener('abort', () => { stopped = true; resolve('cancelled') }, { once: true })
    started()
  }))
  const task = tasks.start({ namespace: 'cards', request: 'implement' })
  await ready
  controller.abort()
  await tasks.close()
  expect(stopped).toBe(true)
  expect(await tasks.read({ taskId: task.taskId })).toMatchObject({ status: 'cancelled' })
  expect(() => tasks.start({ namespace: 'cards', request: 'again' })).toThrow()
})

it('cancels only the selected task, holds its slot during cleanup, and permits replacement afterwards', async () => {
  let release!: () => void
  let ready!: () => void
  const started = new Promise<void>(resolve => { ready = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  const aborted: string[] = []
  const tasks = new ModpackModuleTasks(new AbortController().signal, async (input, signal) => {
    if (input.request === 'replacement') return 'replacement completed'
    signal.addEventListener('abort', () => { aborted.push(String(input.namespace)) }, { once: true })
    ready()
    await gate
    return input.namespace
  })
  try {
    const cards = tasks.start({ namespace: 'cards', request: 'first' })
    const other = tasks.start({ namespace: 'other', request: 'second' })
    await started
    await new Promise(resolve => setImmediate(resolve))
    expect(await tasks.read({ operation: 'cancel', taskId: cards.taskId, waitSeconds: 0 })).toMatchObject({ status: 'cancelling' })
    expect(aborted).toEqual(['cards'])
    expect(await tasks.read({ taskId: other.taskId })).toMatchObject({ status: 'running' })
    expect(() => tasks.start({ namespace: 'cards', request: 'replacement' })).toThrow('清理完成')
    release()
    expect(await tasks.read({ taskId: cards.taskId, waitSeconds: 1 })).toMatchObject({ status: 'cancelled', success: false })
    expect(await tasks.read({ taskId: other.taskId, waitSeconds: 1 })).toMatchObject({ status: 'completed', result: 'other' })
    const replacement = tasks.start({ namespace: 'cards', request: 'replacement' })
    expect(await tasks.read({ taskId: replacement.taskId, waitSeconds: 1 })).toMatchObject({ status: 'completed' })
  } finally { release(); await tasks.close() }
})

it('persists child identity and terminal results, and restores the same task IDs without restarting writers', async () => {
  const saved: unknown[] = []
  const tasks = new ModpackModuleTasks(new AbortController().signal, async (_input, _signal, context) => {
    await context.attachChild({ projectPath: '/fixture/module', conversationId: 'child-conversation', turnId: 'child-turn', sessionId: 'child-session' })
    return { summary: 'done', changedFiles: ['src/Card.java'] }
  }, { onChange: async state => { saved.push(JSON.parse(JSON.stringify(state))) } })
  const original = tasks.start({ namespace: 'cards', request: 'implement' })
  await new Promise(resolve => setImmediate(resolve))
  await tasks.flush()
  expect(saved).toEqual(expect.arrayContaining([expect.arrayContaining([expect.objectContaining({ status: 'running' })])]))
  expect(() => tasks.assertCollected()).toThrow('未读取结果')
  await tasks.close()
  const run = vi.fn(async () => ({ summary: 'unexpected', changedFiles: [] as string[] }))
  const restored = new ModpackModuleTasks(new AbortController().signal, run, { restore: tasks.snapshot() })
  try {
    const list = await restored.read({ operation: 'list' })
    expect(list).toMatchObject({ tasks: [{ taskId: original.taskId, status: 'completed', collected: false, child: { conversationId: 'child-conversation' } }] })
    expect(JSON.stringify(list)).not.toContain('src/Card.java')
    expect(() => restored.assertCollected()).toThrow('未读取结果')
    expect(await restored.read({ taskId: original.taskId })).toMatchObject({ status: 'completed', result: { changedFiles: ['src/Card.java'] } })
    expect(() => restored.assertCollected()).not.toThrow()
    expect(run).not.toHaveBeenCalled()
  } finally { await restored.close() }
})

it('restores interrupted work with partial-edit guidance and a child reference rather than a phantom running task', async () => {
  const run = vi.fn(async () => 'unexpected')
  const tasks = new ModpackModuleTasks(new AbortController().signal, run, { restore: [{
    id: 'saved-task', namespace: 'cards', request: 'unfinished request', status: 'running', collected: false,
    startedAt: '2026-11-15T11:00:00Z', child: { projectPath: '/fixture/module', conversationId: 'child', turnId: 'turn', sessionId: 'session' }
  }] })
  try {
    expect(await tasks.read({ operation: 'list' })).toMatchObject({ tasks: [{ taskId: 'saved-task', status: 'interrupted', collected: false }] })
    expect(await tasks.read({ taskId: 'saved-task' })).toMatchObject({ status: 'interrupted', success: false, child: { conversationId: 'child' }, error: expect.stringContaining('已完成的修改已保留') })
    expect(run).not.toHaveBeenCalled()
    const replacement = tasks.start({ namespace: 'cards', request: 'only remaining work' })
    expect(await tasks.read({ taskId: replacement.taskId, waitSeconds: 1 })).toMatchObject({ status: 'completed' })
  } finally { await tasks.close() }
})

it('surfaces checkpoint failure before starting a child writer', async () => {
  const run = vi.fn(async () => 'unexpected')
  const tasks = new ModpackModuleTasks(new AbortController().signal, run, {
    onChange: async () => { throw new Error('disk full') }
  })
  tasks.start({ namespace: 'cards', request: 'implement' })
  await expect(tasks.flush()).rejects.toThrow('disk full')
  await expect(tasks.close()).rejects.toThrow('disk full')
  expect(run).not.toHaveBeenCalled()
})

it('bounds retained tasks, preserves unread results, and validates operations before side effects', async () => {
  const tasks = new ModpackModuleTasks(new AbortController().signal, async () => 'done')
  try {
    for (let i = 0; i < 32; i++) tasks.start({ namespace: `module${i}`, request: 'implement' })
    await new Promise(resolve => setImmediate(resolve))
    expect(() => tasks.start({ namespace: 'extra', request: 'implement' })).toThrow('先读取')
    const first = tasks.snapshot()[0]
    await expect(tasks.read({ operation: 'list', taskId: first.id })).rejects.toThrow('list 不接受')
    await expect(tasks.read({ operation: 'cancel', taskId: first.id, waitSeconds: 21 })).rejects.toThrow('0–20')
    await expect(tasks.read({ operation: 'delete', taskId: first.id })).rejects.toThrow('operation')
    await expect(tasks.read({ operation: ['cancel'], taskId: first.id })).rejects.toThrow('operation')
    await expect(tasks.read({ taskId: first.id, projectPath: 'other' })).rejects.toThrow('未知字段')
    await tasks.read({ taskId: first.id })
    const next = tasks.start({ namespace: 'extra', request: 'implement' })
    expect(tasks.snapshot()).toHaveLength(32)
    expect(await tasks.read({ taskId: next.taskId, waitSeconds: 1 })).toMatchObject({ status: 'completed' })
  } finally { await tasks.close() }
})
