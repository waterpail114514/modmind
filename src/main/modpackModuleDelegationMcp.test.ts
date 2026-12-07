import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { delegateModpackModule, ModpackModuleTasks } from './modpackModuleDelegation'
import { inspectModpackModules } from './modpackModuleTools'
import { createModpackTemplate, addModpackModule } from './modpackService'
import type { ProjectInfo } from '../shared/types'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

function rpc(child: ChildProcessWithoutNullStreams, id: number, method: string, params?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const clean = (): void => { clearTimeout(timer); child.stdout.off('data', data); child.off('close', closed) }
    const closed = (): void => { clean(); reject(new Error('MCP process closed')) }
    const timer = setTimeout(() => { clean(); reject(new Error('MCP response timeout')) }, 10_000)
    const data = (chunk: Buffer): void => {
      buffer += chunk.toString()
      while (buffer.includes('\n')) {
        const end = buffer.indexOf('\n'), line = buffer.slice(0, end); buffer = buffer.slice(end + 1)
        try {
          const message = JSON.parse(line)
          if (message.id === id) { clean(); resolve(message); return }
        } catch (error) { clean(); reject(error); return }
      }
    }
    child.stdout.on('data', data); child.once('close', closed)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

it('discovers, cancels, persists and restores module work over stdio MCP with read-only and project boundaries', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'module-recovery-mcp-')))
  const bridges: ModMindBridge[] = [], children: ChildProcessWithoutNullStreams[] = []
  const owners: ModpackModuleTasks<{ changedFiles: string[]; summary: string }>[] = []
  const checkpoint = path.join(root, 'checkpoint.json')
  const project: ProjectInfo = { kind: 'modpack', path: path.join(root, 'pack'), name: 'Pack', namespace: 'pack', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
  const module: ProjectInfo = { ...project, kind: 'mod', path: path.join(root, 'module'), name: 'Cards', namespace: 'cards' }
  let ready!: () => void
  const childReady = new Promise<void>(resolve => { ready = resolve })
  const run = vi.fn(async (input: Record<string, unknown>, signal: AbortSignal, context: { bindInput: import('./delegatedMessages').BindDelegatedInput; attachChild: (value: { projectPath: string; conversationId: string; turnId: string; sessionId: string }) => Promise<void> }) => delegateModpackModule(project, input, {
    signal, run: async selected => {
      context.bindInput(async message => { expect(message).toContain('保留透明度') })
      await context.attachChild({ projectPath: selected.path, conversationId: 'child-conversation', turnId: 'child-turn', sessionId: 'child-session' })
      await fs.writeFile(path.join(selected.path, 'src/Card.java'), input.request === 'slow' ? 'class Card { int value = 2; }' : 'class Card { int value = 5; }')
      signal.throwIfAborted()
      if (input.request === 'slow') await new Promise<void>(resolve => {
        signal.addEventListener('abort', () => resolve(), { once: true }); ready()
      })
      return { changedFiles: ['src/Card.java'], summary: 'saved source change' }
    }
  }))
  const persist = async (state: unknown): Promise<void> => { await fs.writeFile(checkpoint, JSON.stringify(state)) }
  let tasks = new ModpackModuleTasks(new AbortController().signal, run, { onChange: persist }); owners.push(tasks)
  let sequence = 0
  const start = async (boundProject: ProjectInfo, owned: () => typeof tasks, readOnly = false) => {
    const handlers = {
      projectInfo: boundProject,
      modpackModules: (input: Record<string, unknown>) => inspectModpackModules(boundProject, input, {
        slugify: value => value.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'mod',
        writeProjectTemplate: async created => {
          await fs.mkdir(path.join(created.path, 'src'), { recursive: true })
          await fs.writeFile(path.join(created.path, 'modmind.project.json'), JSON.stringify(created))
        }
      }),
      modpackDelegateModule: async (input: Record<string, unknown>) => { const task = owned().start(input); await owned().flush(); return task },
      modpackModuleTask: (input: Record<string, unknown>) => owned().read(input),
      build: async () => { owned().assertCollected(); return { success: true } }
    } as unknown as ExternalAgentBridgeHandlers
    const bridge = new ModMindBridge(boundProject, handlers, 'test', undefined, readOnly, randomUUID()); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    return {
      list: () => rpc(child, ++sequence, 'tools/list'),
      call: async (name: string, args: object) => {
        const reply = await rpc(child, ++sequence, 'tools/call', { name, arguments: args })
        const error = reply.result?.isError === true || Boolean(reply.error)
        const text = reply.result?.content?.[0]?.text
        return { error, value: text ? error ? text : JSON.parse(text) : reply.error }
      }
    }
  }
  try {
    await fs.mkdir(project.path); await createModpackTemplate(project)
    await fs.mkdir(path.join(module.path, 'src'), { recursive: true })
    await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify(module))
    await addModpackModule(project, { namespace: 'cards', name: 'Cards', path: module.path, linked: true, createdAt: '' })
    const api = await start(project, () => tasks)
    const discovery = await api.list()
    expect(discovery.result.tools.find((tool: { name: string }) => tool.name === 'modmind_modpack_module_task').inputSchema.properties.operation.enum).toEqual(['get', 'list', 'cancel', 'message'])
    expect(discovery.result.tools.find((tool: { name: string }) => tool.name === 'modmind_modpack_modules').inputSchema.properties.operation.enum).toEqual(['list', 'create', 'update-side', 'remove', 'info', 'files', 'read', 'search'])
    const createdModule = await api.call('modmind_modpack_modules', { operation: 'create', name: '农业核心', namespace: 'farming_core' })
    expect(createdModule.error).toBe(false)
    expect(createdModule.value).toMatchObject({ created: true, module: { name: '农业核心', namespace: 'farming_core', path: 'modules/farming_core' } })
    const listedModules = await api.call('modmind_modpack_modules', { operation: 'list' })
    expect(listedModules.error).toBe(false)
    expect(listedModules.value.modules).toEqual(expect.arrayContaining([expect.objectContaining({ namespace: 'farming_core', editable: true })]))
    expect((await api.call('modmind_modpack_modules', { operation: 'create', name: '农业核心', namespace: 'farming_core' })).error).toBe(true)
    const pending = await api.call('modmind_modpack_delegate_module', { namespace: 'cards', request: 'slow' })
    expect(pending.error).toBe(false)
    await childReady
    const note = { operation: 'message', taskId: pending.value.taskId, message: '保留透明度' }
    const reader = await start(project, () => tasks, true)
    expect((await reader.call('modmind_modpack_module_task', note)).error).toBe(true)
    expect((await api.call('modmind_modpack_module_task', note)).value).toMatchObject({ message: { status: 'received' } })
    expect((await api.call('modmind_modpack_module_task', { operation: 'list' })).value.tasks).toMatchObject([{ taskId: pending.value.taskId, child: { conversationId: 'child-conversation' } }])
    expect(() => tasks.assertCollected()).toThrow('本轮已暂停')
    expect((await api.call('modmind_modpack_module_task', { operation: 'cancel', taskId: pending.value.taskId, waitSeconds: 1 })).value).toMatchObject({ status: 'cancelled', success: false })
    expect(await fs.readFile(path.join(module.path, 'src/Card.java'), 'utf8')).toContain('value = 2')

    const done = await api.call('modmind_modpack_delegate_module', { namespace: 'cards', request: 'finish remaining work' })
    await vi.waitFor(() => expect(tasks.snapshot().find(task => task.id === done.value.taskId)?.status).toBe('completed'))
    await tasks.close()
    const callsBeforeRecovery = run.mock.calls.length
    tasks = new ModpackModuleTasks(new AbortController().signal, run, { restore: JSON.parse(await fs.readFile(checkpoint, 'utf8')), onChange: persist }); owners.push(tasks)
    const list = await api.call('modmind_modpack_module_task', { operation: 'list' })
    expect(list.value.tasks).toEqual(expect.arrayContaining([expect.objectContaining({ taskId: done.value.taskId, status: 'completed', collected: false })]))
    expect(() => tasks.assertCollected()).toThrow('未读取结果')
    const restored = await api.call('modmind_modpack_module_task', { taskId: done.value.taskId })
    expect(restored.value).toMatchObject({ status: 'completed', result: { changedFiles: ['src/Card.java'] }, child: { conversationId: 'child-conversation' } })
    expect(run).toHaveBeenCalledTimes(callsBeforeRecovery)
    expect(await fs.readFile(path.join(module.path, 'src/Card.java'), 'utf8')).toContain('value = 5')
    expect((await api.call('modmind_build_project', {})).value.success).toBe(true)
    expect((await api.call('modmind_modpack_module_task', { operation: 'cancel', taskId: done.value.taskId, waitSeconds: 21 })).error).toBe(true)

    const readOnly = await start(project, () => tasks, true)
    expect((await readOnly.call('modmind_modpack_modules', { operation: 'list' })).error).toBe(false)
    expect((await readOnly.call('modmind_modpack_modules', { operation: 'create', name: 'Blocked Mod', namespace: 'blocked_mod' })).error).toBe(true)
    expect((await readOnly.call('modmind_modpack_module_task', { operation: 'list' })).error).toBe(false)
    expect((await readOnly.call('modmind_modpack_module_task', { operation: 'cancel', taskId: done.value.taskId })).error).toBe(true)
    const foreign = new ModpackModuleTasks(new AbortController().signal, run); owners.push(foreign)
    const otherProject = { ...project, path: path.join(root, 'other-pack') }; await fs.mkdir(otherProject.path)
    const other = await start(otherProject, () => foreign)
    expect((await other.call('modmind_modpack_module_task', { operation: 'cancel', taskId: done.value.taskId })).error).toBe(true)
    expect((await other.call('modmind_modpack_module_task', { operation: 'list' })).value.tasks).toEqual([])
  } finally {
    await Promise.all(owners.map(owner => owner.close()))
    for (const child of children) if (child.exitCode === null) {
      const exited = new Promise<void>(resolve => child.once('close', () => resolve())); child.kill(); await exited
    }
    await Promise.all(bridges.map(bridge => bridge.stop()))
    await fs.rm(root, { recursive: true, force: true })
  }
}, 30_000)
