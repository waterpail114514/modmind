import type { ProjectInfo } from '../../../../src/shared/types'
import type { DualClientState, GameControlView } from '../../../../src/shared/gameControl'
import type { LocalServerManager } from './localServerService'
import type { PlayerTestService } from './playerTestService'

export class DualClientTest {
  private run?: {
    project: ProjectInfo
    controller: AbortController
    pending: Promise<void>
    ownedServerId?: string
    joined?: Array<{ username: string; sessionId: string }>
  }
  private stopping?: Promise<DualClientState>
  private state: DualClientState = { active: false }

  constructor(private readonly server: LocalServerManager, private readonly players: PlayerTestService) {}

  isActive(): boolean { return Boolean(this.run) }
  getState(): DualClientState { return { ...this.state } }

  async refresh(): Promise<DualClientState> {
    const run = this.run
    if (!run?.joined || this.stopping || this.state.error) return this.getState()
    const statuses = await Promise.allSettled(run.joined.map(({ sessionId }) =>
      this.players.execute(run.project, 'session', { operation: 'state', sessionId }, run.controller.signal) as Promise<GameControlView>
    ))
    if (this.run !== run || this.stopping) return this.getState()
    const exited = run.joined.filter((_, index) => {
      const status = statuses[index]
      return status.status === 'fulfilled' && status.value.running === false
    })
    if (exited.length) this.state = { active: true, error: `${exited.map(player => player.username).join('、')} 已退出。停止双开后可重新启动。` }
    return this.getState()
  }

  start(project: ProjectInfo, input: Record<string, unknown>): DualClientState {
    if (this.run || this.players.isBusy()) throw new Error('请先停止当前的客户端测试')
    const usernames = [String(input.username ?? '').trim(), String(input.secondUsername ?? '').trim()]
    if (usernames.some(name => !/^[A-Za-z0-9_]{3,16}$/.test(name))) throw new Error('玩家名需要 3–16 个字母、数字或下划线')
    if (usernames[0].toLowerCase() === usernames[1].toLowerCase()) throw new Error('两个玩家名需要不同')
    const run: NonNullable<DualClientTest['run']> = { project, controller: new AbortController(), pending: Promise.resolve() }
    this.run = run
    this.state = { active: true, message: '正在准备本机测试服' }
    run.pending = this.launch(run, usernames, input).catch(async error => {
      if (run.controller.signal.aborted) return
      const message = error instanceof Error ? error.message : String(error)
      try {
        await this.cleanup(run)
        this.state = { active: false, error: message }
      } catch (cleanupError) {
        this.state = { active: true, error: `${message}。停止失败：${String(cleanupError)}` }
      }
    })
    return this.getState()
  }

  stop(): Promise<DualClientState> {
    if (this.stopping) return this.stopping
    const run = this.run
    if (!run) return Promise.resolve(this.getState())
    run.controller.abort()
    this.state = { active: true, message: '正在停止双开' }
    this.stopping = run.pending.then(async () => {
      if (this.run === run) await this.cleanup(run)
      this.state = { active: false }
      return this.getState()
    }).catch(error => {
      this.state = { active: true, error: `停止失败：${String(error)}` }
      return this.getState()
    }).finally(() => { this.stopping = undefined })
    return this.stopping
  }

  private async launch(run: NonNullable<DualClientTest['run']>, usernames: string[], input: Record<string, unknown>): Promise<void> {
    const signal = run.controller.signal
    let server = this.server.getState()
    if (!server.running) {
      if (this.server.isBusy()) throw new Error('本机服务端正在准备，请等待完成后重试')
      const pending = this.server.start()
      run.ownedServerId = this.server.getState().sessionId
      const cancel = (): void => {
        if (run.ownedServerId && this.server.getState().sessionId === run.ownedServerId) void this.server.stop().catch(() => undefined)
      }
      signal.addEventListener('abort', cancel, { once: true })
      try { server = await pending }
      finally { signal.removeEventListener('abort', cancel) }
    }
    signal.throwIfAborted()
    if (!server.running || !server.sessionId) throw new Error(server.message || '本机测试服未就绪')
    this.state = { active: true, message: '正在启动两个客户端并确认进服' }

    const clients = usernames.map(async username => {
      const invoke = (params: Record<string, unknown>) => this.players.execute(run.project, 'session', params, signal) as Promise<GameControlView & { joinVerified?: boolean }>
      const { sessionId } = await invoke({
        operation: 'start', backend: 'background', mode: 'rendered', username, serverSessionId: server.sessionId,
        maxMemoryMb: input.maxMemoryMb, width: input.width, height: input.height
      })
      if (!sessionId) throw new Error(`${username} 启动失败`)
      while (true) {
        signal.throwIfAborted()
        const state = await invoke({ operation: 'state', sessionId, waitSeconds: 2 })
        if (state.error || ['failed', 'cancelled', 'cancelling', 'stopped'].includes(state.status ?? '')) {
          throw new Error(`${username}：${state.error || '进服失败'}`)
        }
        if (state.ready && state.joinVerified) break
        if (state.status !== 'running') await new Promise(resolve => setTimeout(resolve, 250))
      }
      await invoke({ operation: 'takeover', sessionId })
      return { username, sessionId }
    })
    run.joined = await Promise.all(clients)
    signal.throwIfAborted()
    this.state = { active: true, message: `${usernames.join('、')} 已加入本机测试服` }
  }

  private async cleanup(run: NonNullable<DualClientTest['run']>): Promise<void> {
    run.controller.abort()
    try { await this.players.stopNativeForSignal(run.controller.signal) }
    finally {
      if (run.ownedServerId && this.server.getState().sessionId === run.ownedServerId) await this.server.stop()
    }
    this.run = undefined
  }
}
