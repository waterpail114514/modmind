import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { MinecraftManagedMod } from '../../../../src/shared/minecraft'
import { isJavaLoader } from '../../../../src/shared/projectPlatform'
import { validateGameTestInput } from '../../../../src/shared/gameControl'
import { OwnedTestPreparation } from '../../../../src/main/ownedTestPreparation'
import { sameProjectPath } from '../../../../src/main/projectPath'
import { SerialState } from '../../../../src/main/liveConfiguration'
import { diagnosticJournal } from '../../../../src/main/diagnosticLog'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { isSafeModJarFileName } from '../../../../src/main/modpackFilename'
import { copyNativeTestInstance } from './nativeMinecraftTestService'
import { GameControlActions } from './gameControlActions'
import { gameDirectoryForLaunch } from './minecraftLaunchPreferences'
import type { MinecraftRuntimeManager } from './minecraftRuntime'
import type { LocalServerManager } from './localServerService'
import { serverTestClientProject } from './serverCoreService'

const modpackSyncReceipt = 'modmind-pack-sync.json'
const excludedModpackPaths = new Set([
  modpackSyncReceipt, '.modmind-game-control', 'runtime.json', 'options.txt', 'servers.dat', 'session.lock',
  'saves', 'logs', 'crash-reports', 'screenshots', 'launcher-console.log', 'last-clean-exit'
])
const invalidOverrideSegment = /[\\:*?"<>|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

async function copySyncedModpack(projectRoot: string, source: string, directory: string, signal: AbortSignal): Promise<void> {
  const sourceReceipt = path.join(source, modpackSyncReceipt)
  const targetReceipt = path.join(directory, modpackSyncReceipt)
  await assertContentTarget(projectRoot, sourceReceipt)
  await assertContentTarget(projectRoot, targetReceipt)
  const receiptText = await fs.readFile(sourceReceipt, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error('整合包同步未生成 modmind-pack-sync.json，无法准备隔离测试实例')
  })
  const receipt = JSON.parse(receiptText) as { files?: unknown; overrides?: unknown } | null
  if (!receipt || !Array.isArray(receipt.files) || !receipt.files.every(isSafeModJarFileName) || !Array.isArray(receipt.overrides)) {
    throw new Error('整合包同步清单无效，无法准备隔离测试实例')
  }

  const files = new Set(receipt.files.map(name => 'mods/' + name))
  for (const relative of receipt.overrides) {
    if (typeof relative !== 'string') throw new Error('整合包同步清单包含无效的客户端覆盖路径')
    const segments = relative.split('/')
    if (segments.some(part => !part || invalidOverrideSegment.test(part))) {
      throw new Error('整合包同步清单包含无效的客户端覆盖路径')
    }
    if (!excludedModpackPaths.has(segments[0].toLowerCase())) files.add(relative)
  }

  for (const relative of files) {
    signal.throwIfAborted()
    const from = path.join(source, relative)
    const to = path.join(directory, relative)
    await assertContentTarget(source, from)
    await assertContentTarget(directory, to)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      throw new Error('整合包同步实例缺少文件：' + relative)
    })
  }
  signal.throwIfAborted()
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(targetReceipt, receiptText, { flag: 'wx' })
}

type Runtime = Pick<MinecraftRuntimeManager, 'getState' | 'launch' | 'stop' | 'getBackgroundGameControl'>
interface Dependencies {
  currentProject: () => ProjectInfo | null
  build: (project: ProjectInfo, signal?: AbortSignal) => Promise<MinecraftManagedMod>
  modpackInstanceDirectory: (project: ProjectInfo) => string
  createRuntime: (project: ProjectInfo, directory: string, vanilla: boolean) => Runtime | Promise<Runtime>
  server?: () => LocalServerManager
  withResources?: (operation: () => Promise<unknown>, signal: AbortSignal) => Promise<unknown>
}
interface Session {
  id: string; project: ProjectInfo; directory: string; runtime: Runtime; controller: AbortController; owner?: AbortSignal
  actions?: GameControlActions; releaseAbort?: () => void; heartbeat?: ReturnType<typeof setInterval>; serverOwned?: boolean; serverId?: string; joinVerified?: boolean; phase: string
}
export class BackgroundMinecraftTestService {
  private readonly players = new Map<string, BackgroundPlayer>()
  private stopping?: Promise<void>
  constructor(private readonly dependencies: Dependencies) {}
  isBusy() { return [...this.players.values()].some(player => player.isBusy()) }
  hasSession(id?: unknown) { return [...this.players.values()].some(player => player.hasSession(id)) }
  assertReadyForSignal(signal: AbortSignal) { for (const player of this.players.values()) player.assertReadyForSignal(signal) }
  async stopForSignal(signal: AbortSignal) { await Promise.all([...this.players.values()].filter(player => player.owns(signal)).map(player => player.stop())) }
  async projectChanged(projectPath?: string) { await Promise.all([...this.players.values()].map(player => player.projectChanged(projectPath))) }
  stop(): Promise<void> {
    return this.stopping ??= Promise.allSettled([...this.players.values()].map(player => player.stop())).then(results => {
      const failure = results.find(result => result.status === 'rejected')
      if (failure) throw failure.reason
    }).finally(() => { this.stopping = undefined })
  }
  async execute(project: ProjectInfo, category: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!sameProjectPath(this.dependencies.currentProject()?.path ?? '', project.path)) throw new Error('后台游戏控制仅操作当前项目')
    validateGameTestInput(category, input)
    const mod = (project.kind ?? 'mod') === 'mod' && isJavaLoader(project.loader)
    if (category === 'session' && input.operation === 'capabilities') {
      const capabilities = await new BackgroundPlayer(this.dependencies).capabilities(project)
      return { ...capabilities, maxPlayers: mod ? 2 : 1, localModServer: mod && project.loaderDistribution !== 'ornithe-gen2' && Boolean(this.dependencies.server) }
    }
    if (category === 'session' && input.operation === 'start') {
      signal?.throwIfAborted()
      if (this.stopping) throw new Error('后台测试正在停止，请等待完成')
      if (input.sessionId) throw new Error('启动新玩家请使用 username，已有玩家请用 sessionId 查询 state')
      if (input.serverSessionId !== undefined && !mod) throw new Error('指定本机测试服仅适用于 Java Mod 项目')
      const username = String(input.username ?? 'ModMindTest')
      if (!/^[A-Za-z0-9_]{3,16}$/.test(username)) throw new Error('离线测试角色名需要 3–16 个字母、数字或下划线')
      const active = [...this.players.values()].filter(player => player.isBusy())
      if (active.some(player => !player.belongsTo(project.path) || !player.owns(signal))) throw new Error('已有其他会话拥有的测试任务，请等待其结束')
      const key = username.toLowerCase()
      if (mod && input.username && input.serverSessionId === undefined) {
        const server = this.dependencies.server?.().getState()
        if (server?.running && server.projectPath && sameProjectPath(project.path, server.projectPath)) input = { ...input, serverSessionId: server.sessionId }
      }
      let player = this.players.get(key)
      if (!player?.isBusy()) {
        if (active.length >= (mod ? 2 : 1)) throw new Error(mod ? '两个玩家均在运行，请按 sessionId 停止其中一个再启动' : '已有后台游戏会话，请先停止')
        if (!player && this.players.size >= 2) {
          for (const [name, candidate] of this.players) if (!candidate.isBusy()) { this.players.delete(name); break }
        }
        player = new BackgroundPlayer(this.dependencies)
        this.players.set(key, player)
      }
      return player.execute(project, category, input, signal)
    }
    const matching = [...this.players.values()].filter(player => player.belongsTo(project.path))
    let player: BackgroundPlayer | undefined
    if (input.sessionId) player = matching.find(player => player.hasSession(input.sessionId))
    else {
      const available = matching.filter(player => player.isBusy())
      if (available.length > 1) {
        if (category === 'session' && input.operation === 'state') return { mode: 'rendered', sessions: available.map(player => player.identity()) }
        throw new Error('当前有两个玩家，请传入目标玩家的 sessionId')
      }
      player = available[0] ?? matching.at(-1)
    }
    if (!player) throw new Error('测试会话已过期，请读取当前会话')
    if (signal && !player.owns(signal) && !(category === 'session' && input.operation === 'state')) throw new Error('该玩家由其他任务持有')
    return player.execute(project, category, input, signal)
  }
}

class BackgroundPlayer {
  private preparation = new OwnedTestPreparation()
  private lane = new SerialState()
  private session?: Session
  private stopping?: Promise<void>
  constructor(private readonly dependencies: Dependencies) {}
  private username?: string
  identity() { return { username: this.username, sessionId: this.preparation.id } }
  owns(signal?: AbortSignal) { return this.preparation.owns(signal) }
  belongsTo(projectPath: string) { return this.preparation.belongsTo(projectPath) }
  isBusy() { return Boolean(this.preparation.running || this.session || this.stopping) }
  hasSession(id?: unknown): boolean { return Boolean((this.session || this.preparation.id) && (!id || id === (this.session?.id ?? this.preparation.id))) }
  assertReadyForSignal(signal: AbortSignal) { this.preparation.assertReadyForSignal(signal) }
  async projectChanged(projectPath?: string) { if (this.hasSession() && !this.preparation.belongsTo(projectPath)) await this.stop() }
  private supported(project: ProjectInfo) { return isJavaLoader(project.loader) || project.kind === 'server-plugin' && ['paper', 'spigot', 'folia', 'velocity'].includes(project.loader) }
  async capabilities(project: ProjectInfo) {
      const velocityGame = project.loader === 'velocity' ? await serverTestClientProject(project).then(client => client.minecraftVersion, () => undefined) : undefined
      const supported = this.supported(project) && (project.loader !== 'velocity' || Boolean(velocityGame))
      return { supported, backend: 'background-agent', modes: supported ? ['rendered'] : [], backgroundInput: true, hiddenRendering: false, requiresControlMod: false, supportTier: 'experimental', runtimeVerified: false,
      capabilities: { screenshot: true, key: true, mouse: true, text: true, scroll: true, drag: true, combo: true, batch: true, takeover: true, semanticGui: false, semanticWorld: false },
      ...(velocityGame ? { minecraftVersion: velocityGame, topology: 'velocity-paper' } : {}),
      detail: project.loader === 'velocity' && !supported ? '自动联测需要 Velocity 4.3.1 核心，请在核心与运行配置中选择该版本。' : '按真实画面操作。后台输入不抢前台；全版本/Loader逐项运行验收另行完成。最小化、隐藏、锁屏不保证持续渲染。' }
  }
  async execute(project: ProjectInfo, category: string, input: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (category === 'session' && ['start', 'state'].includes(String(input.operation))) {
      if (input.operation === 'start') {
        if (!this.supported(project)) throw new Error('后台桥支持 Java 客户端；当前平台没有对应的受管游戏客户端')
        if (this.stopping) throw new Error('后台测试正在停止，请等待完成')
        if (input.mode !== 'rendered') throw new Error('后台桥需要 rendered 模式')
        if (input.hidden === true) throw new Error('后台操作不需要隐藏窗口；隐藏/最小化渲染尚未验收')
        for (const [name, min, max] of [['maxMemoryMb', 1024, 16384], ['width', 640, 3840], ['height', 360, 2160], ['readyTimeoutMs', 30000, 900000]] as const) if (input[name] !== undefined && (typeof input[name] !== 'number' || !Number.isInteger(input[name]) || input[name] < min || input[name] > max)) throw new Error(`${name} 需在 ${min}–${max} 之间`)
        if (input.withoutProjectMod !== undefined && typeof input.withoutProjectMod !== 'boolean') throw new Error('withoutProjectMod 无效')
        if (input.withoutProjectMod === true && project.kind === 'modpack') throw new Error('整合包测试需要保留已同步的内容')
        if (!this.preparation.id) this.username = String(input.username ?? 'ModMindTest')
      }
      const result = await this.preparation.invoke(project, input, signal,
        (id, preparationSignal) => this.lane.run(() => this.start(project, input, id, preparationSignal, signal)), () => this.snapshot())
      if (this.session?.actions && result.ready) { const current = await this.state(signal); return { ...result, ...current, status: result.status, ready: result.ready && current.ready } }
      return result
    }
    if (category === 'session' && input.operation === 'stop') {
      if (input.sessionId && !this.hasSession(input.sessionId)) throw new Error('测试会话已过期')
      const preparing = this.preparation.running, stopping = this.stop()
      if (preparing) { void stopping.catch(() => undefined); return { sessionId: this.preparation.id, status: 'cancelling', stopped: false } }
      await stopping; return { status: 'stopped', stopped: true }
    }
    const session = this.require(project, input.sessionId)
    const combined = signal ? AbortSignal.any([signal, session.controller.signal]) : session.controller.signal
    if (!session.actions || !session.runtime.getState().running) throw new Error('后台客户端尚未就绪或已退出')
    if (category === 'session') {
      const owners = { pause: 'paused', resume: 'ai', takeover: 'human' } as const
      const owner = owners[input.operation as keyof typeof owners]
      if (!owner) throw new Error('不支持的后台会话操作')
      const state = await session.actions.ownership(owner); return { ...this.snapshot(), ...state, sessionId: session.id }
    }
    if (category === 'capture') return { sessionId: session.id, backend: 'background-agent', nativeRendering: true, visualVerified: false, captures: [await session.actions.capture(combined)] }
    if (category === 'action') return { sessionId: session.id, ...await session.actions.action(input, combined) }
    if (category === 'observe') {
      if (input.operation === 'result') return { sessionId: session.id, ...session.actions.result(input.requestId) }
      if (input.operation === 'logs') return this.logs(session, input.after)
      return { sessionId: session.id, observation: await this.state(combined), semanticGui: false, instruction: 'Use test_capture to inspect the actual screen.' }
    }
    if (category === 'scenario') throw new Error('后台桥不生成游戏语义断言；请使用 test_action 的 batch，再读取真实截图判断')
    throw new Error('不支持的后台控制类别')
  }
  private require(project: ProjectInfo, id: unknown): Session {
    const session = this.session
    if (!session || !sameProjectPath(session.project.path, project.path) || id !== session.id) throw new Error('测试会话已过期，请读取当前会话')
    return session
  }
  private snapshot() {
    const session = this.session
    return { ...this.identity(), serverSessionId: session?.serverId, joinVerified: session?.joinVerified ?? false, mode: 'rendered', backend: 'background-agent', running: session?.runtime.getState().running ?? false, phase: session?.phase ?? 'preparing', supportTier: 'experimental', hiddenRendering: false, backgroundInput: true, visualVerified: false, gameplayVerified: false, currentAction: session?.actions?.active() }
  }
  private async state(signal?: AbortSignal) { const state = await this.session!.runtime.getBackgroundGameControl().status(signal); return { ...state, ...this.snapshot(), ownership: state.ownership } }
  private async phase(session: Session, phase: string) {
    session.phase = phase
    diagnosticJournal.record({ subsystem: 'minecraft', operation: 'background-session', phase, message: 'Background game session: ' + phase, data: { sessionId: session.id, projectPath: session.project.path, runtime: session.runtime.getState() } })
  }
  private async start(project: ProjectInfo, input: Record<string, unknown>, id: string, signal: AbortSignal, owner?: AbortSignal): Promise<object> {
    if (this.session) throw new Error('已有后台游戏会话，请先停止')
    const directory = path.join(project.path, project.toolDataDirectory ?? '.modmind', 'player-tests', id, 'game')
    const vanilla = project.kind === 'server-plugin'
    const target = typeof input.serverSessionId === 'string' ? input.serverSessionId : undefined
    const modServer = target ? this.dependencies.server?.() : undefined
    if (target) {
      const state = modServer?.getState()
      if (!state?.running || !state.projectPath || !sameProjectPath(project.path, state.projectPath) || state.sessionId !== target) throw new Error('指定的本机测试服已停止或更换，请查询 modmind_local_server state')
    }
    const runtime = await this.dependencies.createRuntime(project, directory, vanilla)
    const controller = new AbortController(), combined = AbortSignal.any([signal, controller.signal])
    const launchDirectory = gameDirectoryForLaunch(directory, !vanilla && input.withoutProjectMod === true)
    const session: Session = { id, project: { ...project }, directory: launchDirectory, runtime, controller, owner, phase: 'preparing' }
    this.session = session
    const abort = () => { controller.abort(); void this.stop().catch(() => undefined) }
    owner?.addEventListener('abort', abort, { once: true }); session.releaseAbort = () => owner?.removeEventListener('abort', abort)
    try {
      if (!vanilla && input.withoutProjectMod !== true) {
        await this.phase(session, 'building')
        const prepare = async () => {
          if (modServer && target) {
            await copyNativeTestInstance(modServer.modClientSnapshot(target), directory)
            return
          }
          const artifact = await this.dependencies.build(project, combined)
          combined.throwIfAborted()
          if (project.kind === 'modpack') {
            await copySyncedModpack(project.path, this.dependencies.modpackInstanceDirectory(project), directory, combined)
          } else {
            await copyNativeTestInstance(path.dirname(path.dirname(artifact.path)), directory)
          }
        }
        if (this.dependencies.withResources) await this.dependencies.withResources(prepare, combined); else await prepare()
      }
      combined.throwIfAborted()
      // Only owned settings; physical user keybindings, saves and options are not copied.
      await fs.mkdir(launchDirectory, { recursive: true })
      const sharedRoomOptions = target ? 'renderDistance:6\nsimulationDistance:5\nmaxFps:40\n' : ''
      await fs.writeFile(path.join(launchDirectory, 'options.txt'), 'pauseOnLostFocus:false\nnarrator:0\nguiScale:2\n' + sharedRoomOptions)
      let serverAddress: { ip: string; port: number } | undefined
      let joinCursor: number | undefined
      if (modServer && target) {
        joinCursor = modServer.playerJoinCursor(target)
        const port = modServer.getState().port
        if (!port) throw new Error('本机测试服缺少端口')
        serverAddress = { ip: '127.0.0.1', port }
        session.serverId = target
      }
      if (vanilla) {
        if (!this.dependencies.server) throw new Error('本机测试服不可用')
        const server = this.dependencies.server()
        const prior = server.getState()
        if (prior.projectPath && !sameProjectPath(project.path, prior.projectPath) && server.isBusy()) throw new Error('本机服务端正在为其他项目运行')
        if (project.loader === 'velocity' && server.isBusy()) throw new Error('请先停止现有服务端，再启动 Velocity 联测')
        session.serverOwned = !server.isRunning()
        const cancelStart = () => { if (session.serverOwned) void server.stop().catch(() => undefined) }
        combined.addEventListener('abort', cancelStart, { once: true })
        let state: ReturnType<LocalServerManager['getState']>
        try { state = session.serverOwned ? await server.start({ acceptEula: input.acceptEula === true, onlineMode: false, localPlayerTest: true }) : server.getState() }
        finally { combined.removeEventListener('abort', cancelStart) }
        combined.throwIfAborted()
        session.serverId = state.sessionId
        if (!state.port || !state.running) throw new Error('测试服未就绪')
        serverAddress = { ip: '127.0.0.1', port: state.port }
      }
      const defaultMemory = Math.max(1024, Math.min(4096, Math.floor(Math.min(os.totalmem() * 0.5, os.freemem() * 0.75) / (256 * 1024 ** 2)) * 256))
      const username = String(input.username ?? 'ModMindTest')
      await this.phase(session, 'launching')
      const launch = () => runtime.launch({ username, maxMemoryMb: Number(input.maxMemoryMb ?? defaultMemory), width: Number(input.width ?? 1280), height: Number(input.height ?? 720), withoutProjectMod: !vanilla && input.withoutProjectMod === true, backgroundControl: true, server: serverAddress }, combined)
      if (this.dependencies.withResources) await this.dependencies.withResources(launch, combined); else await launch()
      await this.phase(session, 'connecting')
      combined.throwIfAborted()
      const bridge = runtime.getBackgroundGameControl()
      await bridge.waitUntilReady(combined, Number(input.readyTimeoutMs ?? 300_000))
      bridge.assertProject(project.path)
      if (modServer && joinCursor !== undefined) {
        await this.phase(session, 'joining')
        await modServer.waitForTestPlayer(username, target, combined, joinCursor)
        session.joinVerified = true
      }
      if (project.loader === 'velocity') await this.dependencies.server!().waitForTestPlayer(username, session.serverId, combined)
      session.actions = new GameControlActions(bridge, path.dirname(directory))
      session.heartbeat = setInterval(() => { if (!controller.signal.aborted) void bridge.status().catch(() => undefined) }, 2000); session.heartbeat.unref()
      await this.phase(session, 'ready')
      return this.snapshot()
    } catch (error) { await this.phase(session, combined.aborted ? 'cancelled' : 'failed'); await this.cleanup(); throw error }
  }
  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.preparation.cancel(); this.session?.controller.abort()
    void this.session?.actions?.cancel().catch(() => undefined)
    const request = this.lane.run(() => this.cleanup()); this.stopping = request
    void request.finally(() => { if (this.stopping === request) this.stopping = undefined }).catch(() => undefined)
    return request
  }
  private async cleanup(): Promise<void> {
    const session = this.session; if (!session) return
    if (session.heartbeat) clearInterval(session.heartbeat)
    await session.actions?.cancel().catch(() => undefined)
    await session.runtime.stop()
    if (session.serverOwned && this.dependencies.server) { const server = this.dependencies.server(); if (server.getState().sessionId === session.serverId) await server.stop() }
    session.releaseAbort?.(); this.session = undefined
  }
  private async logs(session: Session, after: unknown) {
    if (after !== undefined && (typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0)) throw new Error('日志游标无效')
    const file = path.join(session.directory, 'logs', 'latest.log')
    const handle = await fs.open(file, 'r').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return fs.open(path.join(session.directory, 'launcher-console.log'), 'r')
    })
    try { const stat = await handle.stat(); const start = Math.max(0, Math.min(Number(after ?? 0), stat.size), stat.size - 65536); const bytes = Buffer.alloc(Math.min(65536, stat.size - start)); const read = await handle.read(bytes, 0, bytes.length, start); return { sessionId: session.id, logs: { text: bytes.subarray(0, read.bytesRead).toString('utf8'), cursor: start + read.bytesRead, truncated: start > Number(after ?? 0) } } }
    finally { await handle.close() }
  }
}
