import type { ProjectInfo } from '../shared/types'
import { resolveAgentModpackModule } from './modpackModuleTools'
import { throwIfAborted } from './asyncControl'
import path from 'node:path'
import { randomUUID } from 'node:crypto'

import { DelegatedMessages, type BindDelegatedInput, type DelegatedMessage } from './delegatedMessages'

const activeModules = new Set<string>()

/** Hold ownership until the child has actually stopped, including cancellation cleanup. */
export async function delegateModpackModule<T>(pack: ProjectInfo, input: Record<string, unknown>, options: {
  signal: AbortSignal
  beforeRun?: (module: ProjectInfo) => Promise<void>
  run: (module: ProjectInfo, request: string, signal: AbortSignal) => Promise<T>
}): Promise<T> {
  throwIfAborted(options.signal)
  if (typeof input.request !== 'string' || !input.request.trim() || input.request.length > 32_000) throw new Error('委派需要 1–32000 字符的具体需求')
  const module = await resolveAgentModpackModule(pack, input.namespace)
  const key = process.platform === 'win32' ? path.resolve(module.path).toLowerCase() : path.resolve(module.path)
  if (activeModules.has(key)) throw new Error(`自制 Mod ${module.name} 已有委派任务正在运行`)
  activeModules.add(key)
  try {
    throwIfAborted(options.signal)
    await options.beforeRun?.(module)
    throwIfAborted(options.signal)
    const request = [
      `你是自制模组工作台，正在接收整合包工作台的委派。只在当前模组项目中实现以下需求。`,
      `来源整合包：${pack.name}；目标：Minecraft ${pack.minecraftVersion} / ${pack.loader}。`,
      `当前模组：${module.name} (${module.namespace})。保留 namespace、Loader 和游戏版本，不擅自修改整合包或其他模组。`,
      '使用当前模组的依赖、源码、资源和托管构建/测试工具完成任务。不要再次委派。完成后报告改动、构建及功能验证证据、未完成事项；整合包工作台负责最终整合测试。',
      '', '具体需求：', input.request.trim()
    ].join('\n')
    const result = await options.run(module, request, options.signal)
    throwIfAborted(options.signal)
    return result
  } finally { activeModules.delete(key) }
}

export interface ModuleChildReference {
  projectPath: string
  conversationId: string
  turnId: string
  sessionId: string
}

export interface ModpackModuleTaskSnapshot<T = unknown> {
  id: string
  namespace: string
  request: string
  status: 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  startedAt: string
  finishedAt?: string
  child?: ModuleChildReference
  result?: T
  error?: string
  messages?: DelegatedMessage[]
  collected: boolean
}

interface DelegatedTask<T> extends ModpackModuleTaskSnapshot<T> {
  controller: AbortController
  finished: Promise<void>
}

export class ModuleDelegationPendingError extends Error {
  constructor() {
    super('还有自制模组任务未完成或未读取结果，本轮已暂停。继续后可查询、取消或重新委派；已完成的修改已保留。')
    this.name = 'ModuleDelegationPendingError'
  }
}

const isActive = (task: { status: string }): boolean => ['running', 'cancelling'].includes(task.status)

/** Long agent tasks must not hold one MCP request open beyond its timeout. */
export class ModpackModuleTasks<T> {
  private readonly tasks = new Map<string, DelegatedTask<T>>()
  private readonly channels = new Map<string, DelegatedMessages>()
  private closed = false
  private pendingWrite = Promise.resolve()
  private readonly abort = (): void => { for (const task of this.tasks.values()) this.abortTask(task) }

  constructor(private readonly parentSignal: AbortSignal, private readonly run: (input: Record<string, unknown>, signal: AbortSignal, context: {
    taskId: string
    bindInput: BindDelegatedInput
    attachChild: (child: ModuleChildReference) => Promise<void>
  }) => Promise<T>, private readonly options: {
    restore?: ModpackModuleTaskSnapshot<T>[]
    onChange?: (tasks: ModpackModuleTaskSnapshot<T>[]) => Promise<void>
  } = {}) {
    // A recovered run owns no worker from the previous invocation. Never restart a writer implicitly.
    for (const saved of Array.isArray(options.restore) ? options.restore.slice(-32) : []) {
      if (!saved || typeof saved.id !== 'string' || !/^[\w-]{1,128}$/.test(saved.id)
        || typeof saved.namespace !== 'string' || !saved.namespace || saved.namespace.length > 256
        || typeof saved.request !== 'string' || !saved.request.trim() || saved.request.length > 32_000
        || !['running', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted'].includes(saved.status)
        || typeof saved.startedAt !== 'string' || this.tasks.has(saved.id)) continue
      const interrupted = isActive(saved)
      this.tasks.set(saved.id, {
        ...saved, messages: saved.messages?.map(message => message.status === 'pending' ? { ...message, status: 'undelivered' } : { ...message }), collected: interrupted ? false : saved.collected === true,
        ...(interrupted ? { status: 'interrupted', finishedAt: new Date().toISOString(), error: '上轮委派已中断，已完成的修改已保留。核对文件与子对话后，可重新委派剩余工作。', result: undefined } : {}),
        controller: new AbortController(), finished: Promise.resolve()
      })
    }
    parentSignal.addEventListener('abort', this.abort, { once: true })
    if (parentSignal.aborted) this.abort()
    if (this.tasks.size) this.changed()
  }

  snapshot(): ModpackModuleTaskSnapshot<T>[] {
    return [...this.tasks.values()].map(({ controller: _controller, finished: _finished, ...task }) => ({ ...task, ...(task.messages?.length ? { messages: task.messages.map(message => ({ ...message })) } : {}) }))
  }

  private changed(): void {
    if (!this.options.onChange) return
    const snapshot = this.snapshot()
    this.pendingWrite = this.pendingWrite.catch(() => undefined).then(() => this.options.onChange!(snapshot))
    // Settlement may happen without an MCP caller; flush() propagates persistence errors to the owner.
    void this.pendingWrite.catch(() => undefined)
  }

  async flush(): Promise<void> { await this.pendingWrite }

  private abortTask(task: DelegatedTask<T>): void {
    if (!isActive(task) || task.status === 'cancelling') return
    task.status = 'cancelling'
    task.controller.abort(this.parentSignal.reason)
    this.changed()
  }

  start(input: Record<string, unknown>) {
    throwIfAborted(this.parentSignal)
    if (this.closed) throw new Error('委派会话已关闭')
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['namespace', 'request'].includes(key))) throw new Error('委派参数包含未知字段')
    if (typeof input.namespace !== 'string' || !input.namespace || typeof input.request !== 'string' || !input.request.trim() || input.request.length > 32_000) throw new Error('委派需要模组 namespace 和具体需求')
    if (input.namespace.length > 256) throw new Error('模组 namespace 过长')
    if ([...this.tasks.values()].some(task => task.namespace === input.namespace && isActive(task))) throw new Error('该模组已有委派任务正在运行；请列出并查询现有任务，需要重派时先取消并等待清理完成')
    if (this.tasks.size >= 32) {
      const oldest = [...this.tasks.values()].find(task => !isActive(task) && task.collected)
      if (!oldest) throw new Error('委派任务已达到 32 个上限，请先读取已有结果')
      this.tasks.delete(oldest.id)
    }
    const task: DelegatedTask<T> = {
      id: randomUUID(), namespace: input.namespace, request: input.request.trim(), startedAt: new Date().toISOString(),
      status: 'running', collected: false, controller: new AbortController(), finished: Promise.resolve()
    }
    const channel = new DelegatedMessages(task.messages = [], async () => { this.changed(); await this.flush() })
    this.channels.set(task.id, channel)
    this.tasks.set(task.id, task)
    this.changed()
    task.finished = Promise.resolve().then(async () => {
      await this.flush()
      throwIfAborted(task.controller.signal)
      return this.run({ namespace: task.namespace, request: task.request }, task.controller.signal, {
        taskId: task.id, bindInput: channel.bind,
        attachChild: async child => { task.child = { ...child }; this.changed(); await this.flush() }
      })
    }).then(async result => {
      const delivered = await channel.finish()
      if (task.controller.signal.aborted) task.status = 'cancelled'
      else {
        task.result = result
        task.status = delivered ? 'completed' : 'failed'
        if (!delivered) task.error = '有补充消息未送达，请核对子对话中的成果'
      }
    }).catch(async error => {
      await channel.finish()
      task.status = task.controller.signal.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed'
      task.error = error instanceof Error ? error.message : String(error)
    }).finally(() => {
      this.channels.delete(task.id)
      task.finishedAt = new Date().toISOString(); this.changed()
    })
    return { taskId: task.id, namespace: task.namespace, status: task.status, instruction: 'Use modmind_modpack_module_task operation=get with taskId and waitSeconds<=20 until finished; read the result. operation=list finds saved tasks after recovery; operation=cancel stops only this task. Wait for cancellation cleanup before delegating again. Failed/cancelled/interrupted tasks may have partial edits.' }
  }

  async read(input: Record<string, unknown>) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['operation', 'taskId', 'waitSeconds', 'message'].includes(key))) throw new Error('委派查询参数包含未知字段')
    const operation = input.operation ?? 'get'
    if (operation !== 'message' && input.message !== undefined) throw new Error('仅 message 操作接受补充内容')
    if (operation === 'message') {
      if (input.waitSeconds !== undefined) throw new Error('message 不接受 waitSeconds')
      const channel = typeof input.taskId === 'string' ? this.channels.get(input.taskId) : undefined
      if (!channel) throw new Error('该自制模组工单已结束或不属于当前任务，请读取回执')
      return { taskId: input.taskId, message: await channel.post(input.message) }
    }
    if (typeof operation !== 'string' || !['get', 'list', 'cancel'].includes(operation)) throw new Error('委派 operation 必须是 get、list、cancel 或 message')
    if (operation === 'list') {
      if (input.taskId !== undefined || input.waitSeconds !== undefined) throw new Error('list 不接受 taskId 或 waitSeconds')
      await this.flush()
      return { tasks: this.snapshot().map(({ request, result: _result, ...task }) => ({ ...task, taskId: task.id, requestPreview: request.slice(0, 200) })) }
    }
    const seconds = input.waitSeconds ?? (operation === 'cancel' ? 20 : 0)
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0 || seconds > 20) throw new Error('waitSeconds 必须在 0–20 之间')
    const task = typeof input.taskId === 'string' ? this.tasks.get(input.taskId) : undefined
    if (!task) throw new Error('找不到当前对话的委派任务；请先用 operation=list 查询已保存任务。旧版未保存的任务请核对文件后重新委派')
    if (operation === 'cancel') this.abortTask(task)
    if (isActive(task) && seconds > 0) {
      let timer: ReturnType<typeof setTimeout> | undefined
      try { await Promise.race([task.finished, new Promise<void>(resolve => { timer = setTimeout(resolve, seconds * 1000) })]) }
      finally { if (timer) clearTimeout(timer) }
    }
    if (!isActive(task) && !task.collected) { task.collected = true; this.changed() }
    await this.flush()
    return {
      taskId: task.id, namespace: task.namespace, request: task.request, status: task.status,
      startedAt: task.startedAt, finishedAt: task.finishedAt, child: task.child, messages: task.messages?.length ? task.messages : undefined,
      ...(task.result !== undefined ? { result: task.result } : {}), ...(task.error ? { error: task.error } : {}),
      ...(['failed', 'cancelled', 'interrupted'].includes(task.status) ? { success: false, nextStep: '先核对子对话与磁盘上的部分修改，再将剩余工作交给 modmind_modpack_delegate_module。' } : {})
    }
  }

  assertCollected(): void {
    if ([...this.tasks.values()].some(task => isActive(task) || !task.collected)) throw new ModuleDelegationPendingError()
  }

  async close(): Promise<void> {
    this.closed = true
    this.parentSignal.removeEventListener('abort', this.abort)
    this.abort()
    await Promise.all([...this.tasks.values()].map(task => task.finished))
    await this.flush()
  }
}
