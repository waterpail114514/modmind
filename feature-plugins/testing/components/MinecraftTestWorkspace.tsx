import { reportClientFailure } from "../../../src/renderer/src/lib/clientFailure"
import { isExpectedCancellation } from "../../../src/shared/diagnostics"
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Box,
  CircleAlert,
  Cpu,
  Download,
  Gamepad2,
  Hammer,
  HardDrive,
  LoaderCircle,
  PackagePlus,
  Play,
  RefreshCw,
  Square,
  Sparkles,
  TerminalSquare,
} from 'lucide-react'
import {
  appendMinecraftRuntimeEvent,
  type MinecraftRuntimeEvent,
  type MinecraftRuntimeState,
  type MinecraftManagedMod
} from "../../../src/shared/minecraft"
import type { DualClientState } from '../../../src/shared/gameControl'
import "../minecraft-test.css"

const initialState: MinecraftRuntimeState = {
  stage: 'idle',
  minecraftVersion: '',
  installed: false,
  running: false,
  message: '正在读取测试实例',
  mods: []
}

function formatBytes(value: number): string {
  if (value < 1024 * 1024) return `${Math.max(1, Math.round(value / 1024))} KB`
  return `${(value / 1024 / 1024).toFixed(1)} MB`
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(value))
}

function sameProject(left: string, right: string): boolean {
  return left.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() === right.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
}

export default function MinecraftTestWorkspace({ projectPath, modpack = false, dualSupported = false, onManageRelationships }: { projectPath: string; modpack?: boolean; dualSupported?: boolean; onManageRelationships?: () => void }): React.JSX.Element {
  const [state, setState] = useState<MinecraftRuntimeState>(initialState)
  const [events, setEvents] = useState<MinecraftRuntimeEvent[]>([])
  const [username, setUsername] = useState(() => localStorage.getItem('modmind.minecraft.username') || 'ModMindDev')
  const [memory, setMemory] = useState(() => Number(localStorage.getItem('modmind.minecraft.memory')) || 4096)
  const [launchMode, setLaunchMode] = useState<'project' | 'clean' | 'dual'>(() => localStorage.getItem('modmind.minecraft.launchMode') === 'clean' ? 'clean' : 'project')
  const [secondUsername, setSecondUsername] = useState('PlayerB')
  const [dualState, setDualState] = useState<DualClientState>({ active: false })
  const [windowWidth, setWindowWidth] = useState(() => Number(localStorage.getItem('modmind.minecraft.windowWidth')) || 1280)
  const [windowHeight, setWindowHeight] = useState(() => Number(localStorage.getItem('modmind.minecraft.windowHeight')) || 720)
  const [disableNarrator, setDisableNarrator] = useState(() => localStorage.getItem('modmind.minecraft.disableNarrator') !== 'false')
  const [jvmArgsText, setJvmArgsText] = useState(() => localStorage.getItem('modmind.minecraft.jvmArgs') || '')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [progressClock, setProgressClock] = useState(() => Date.now())
  const [repairOutput, setRepairOutput] = useState('')
  const repairSessionRef = useRef('')
  const repairCancelledRef = useRef(false)
  const dualMode = dualSupported && (launchMode === 'dual' || dualState.active)
  const launchSettingsLocked = state.running || dualState.active || busy === 'dual-start'

  useEffect(() => {
    if (!dualSupported) return
    let current = true
    let timer: number | undefined
    const refresh = async (): Promise<void> => {
      try {
        const next = await window.modmind.featurePlugins.invoke('testing', 'dual_client', { operation: 'state' }, projectPath) as DualClientState
        if (!current) return
        setDualState(next)
        if (next.active) timer = window.setTimeout(() => void refresh(), 1000)
      } catch { /* User actions report invocation errors. */ }
    }
    void refresh()
    return () => { current = false; window.clearTimeout(timer) }
  }, [dualSupported, projectPath, dualState.active, busy])

  const applyProjectState = (next: MinecraftRuntimeState): void => {
    if (!next.projectPath || sameProject(next.projectPath, projectPath)) setState(next)
  }

  useEffect(() => {
    setState(initialState)
    setEvents([])
    setRepairOutput('')
    repairSessionRef.current = ''
    repairCancelledRef.current = false
    void window.modmind.minecraft.getState().then(applyProjectState).catch((error: unknown) => setNotice(reportClientFailure(error)))
    const removeState = window.modmind.minecraft.onState(applyProjectState)
    const removeEvent = window.modmind.minecraft.onEvent((event) => {
      if (event.projectPath && !sameProject(event.projectPath, projectPath)) return
      setEvents((current) => appendMinecraftRuntimeEvent(current, event, 250))
    })
    const removeAiOutput = window.modmind.ai.onOutput((event) => {
      if (!repairSessionRef.current || event.sessionId !== repairSessionRef.current) return
      if (event.projectPath && !sameProject(event.projectPath, projectPath)) return
      if (event.kind === 'start') {
        setRepairOutput(event.content)
      } else if (event.kind === 'stream-start') {
        setRepairOutput((current) => `${current}\n\n[${event.content}]\n`)
      } else if (event.kind === 'delta') {
        setRepairOutput((current) => current + event.content)
      } else if (event.kind === 'error') {
        setRepairOutput((current) => `${current}\n\n[错误]\n${event.content}`)
      }
    })
    return () => {
      removeState()
      removeEvent()
      removeAiOutput()
    }
  }, [projectPath])

  useEffect(() => {
    localStorage.setItem('modmind.minecraft.username', username)
  }, [username])

  useEffect(() => {
    localStorage.setItem('modmind.minecraft.memory', String(memory))
  }, [memory])

  useEffect(() => {
    if (launchMode !== 'dual') localStorage.setItem('modmind.minecraft.launchMode', launchMode)
    localStorage.setItem('modmind.minecraft.windowWidth', String(windowWidth))
    localStorage.setItem('modmind.minecraft.windowHeight', String(windowHeight))
    localStorage.setItem('modmind.minecraft.disableNarrator', String(disableNarrator))
    localStorage.setItem('modmind.minecraft.jvmArgs', jvmArgsText)
  }, [launchMode, windowWidth, windowHeight, disableNarrator, jvmArgsText])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 3200)
    return () => window.clearTimeout(timer)
  }, [notice])

  const run = async (name: string, action: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(name)
    setNotice('')
    try {
      await action()
      applyProjectState(await window.modmind.minecraft.getState())
    } catch (error) {
      const message = reportClientFailure(error)
      if (!isExpectedCancellation(error)) setNotice(message)
    } finally {
      setBusy((current) => current === name ? '' : current)
    }
  }

  const controlPreparation = async (name: 'cancel-prepare' | 'restart-prepare'): Promise<void> => {
    setBusy(name)
    setNotice('')
    try {
      const next = name === 'cancel-prepare'
        ? await window.modmind.minecraft.cancelPreparation()
        : await window.modmind.minecraft.restartPreparation()
      applyProjectState(next)
    } catch (error) {
      const message = reportClientFailure(error)
      if (!isExpectedCancellation(error)) setNotice(message)
    } finally {
      setBusy((current) => current === name ? '' : current)
    }
  }

  const launchGame = (): void => {
    if (dualMode) {
      void run('dual-start', async () => {
        const next = await window.modmind.featurePlugins.invoke('testing', 'dual_client', {
          operation: 'start', username: username.trim(), secondUsername: secondUsername.trim(),
          maxMemoryMb: memory, width: windowWidth, height: windowHeight
        }, projectPath) as DualClientState
        setDualState(next)
      })
      return
    }
    void run('launch', async () => {
      if (modpack) await window.modmind.minecraft.syncModpack()
      return window.modmind.minecraft.launch({
        username, maxMemoryMb: memory, width: windowWidth, height: windowHeight,
        withoutProjectMod: !modpack && launchMode === 'clean', disableNarrator,
        extraJVMArgs: jvmArgsText.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
      })
    })
  }

  const syncKubeJsServerScripts = (): void => {
    void run('sync-kubejs', async () => {
      const result = await window.modmind.minecraft.syncKubeJsServerScripts()
      setNotice(result.reloadRequired
        ? `已同步 ${result.copied.length} 个 KubeJS 服务端脚本；请在游戏内执行 /reload`
        : result.copied.length || result.removed.length
          ? `KubeJS 服务端脚本已更新：${result.copied.length} 个更新，${result.removed.length} 个移除`
          : 'KubeJS 服务端脚本没有变化')
      return result.state
    })
  }

  const runHeadlessSmokeTest = (): void => {
    void run('headless', async () => {
      const result = await window.modmind.minecraft.headlessSmokeTest()
      setNotice(`${result.message}，日志：${result.transcriptPath}`)
      return result
    })
  }

  const exportCrashLogs = (): void => {
    void run('export-crash-logs', async () => {
      const target = await window.modmind.diagnostics.exportLogs()
      if (target) setNotice(`崩溃日志已导出：${target}`)
    })
  }

  const stopRepair = (): void => {
    repairCancelledRef.current = true
    const sessionId = repairSessionRef.current
    if (sessionId) void window.modmind.ai.cancelCode(sessionId, projectPath)
    void window.modmind.minecraft.stop().catch(() => undefined)
  }

  const repairCrash = (): void => {
    const crash = state.lastCrash
    if (!crash) return
    void run('repair-crash', async () => {
      let failure = crash.summary
      const sessionId = `runtime-repair-${Date.now()}`
      repairSessionRef.current = sessionId
      repairCancelledRef.current = false
      for (let round = 1; round <= 3; round += 1) {
        if (repairCancelledRef.current) return
        setRepairOutput(`正在进行运行期修复 ${round}/3…`)
        await window.modmind.ai.createCode(
          `Minecraft launched successfully but the current mod crashed during runtime initialization. Fix the runtime crash while preserving the requested behavior. Use APIs valid for this exact Minecraft version. This is an iterative agent session: inspect the previous applied-change memory and do not repeat an approach that already produced the same crash.\n\nCRASH SUMMARY\n${failure}`,
          sessionId,
          undefined,
          'standard',
          {surface: 'workspace', projectPath}
        )
        if (repairCancelledRef.current) return
        try {
          await window.modmind.minecraft.buildProject(projectPath)
        } catch (error) {
          failure = reportClientFailure(error)
          if (round === 3) throw error
          setRepairOutput((current) => `${current}\n\n构建仍失败，错误已转交下一轮 AI 修复`)
          continue
        }
        if (repairCancelledRef.current) return
        setRepairOutput((current) => `${current}\n\n构建通过，正在启动 Minecraft 并观察 20 秒…`)
        const test = await window.modmind.minecraft.testLaunch({ username, maxMemoryMb: memory, width: 1280, height: 720 })
        if (repairCancelledRef.current) return
        applyProjectState(test.state)
        if (test.success) {
          setRepairOutput((current) => `${current}\n\nMinecraft 已稳定运行 20 秒，运行期修复通过`)
          return
        }
        failure = test.crash?.summary ?? test.state.message
        setRepairOutput((current) => `${current}\n\nMinecraft 再次崩溃，新的根因已转交下一轮 AI 修复。\n${failure}`)
      }
      throw new Error('已完成 3 轮运行期修复，但 Minecraft 仍未通过 20 秒启动验证。最后一次崩溃已保留')
    }).finally(() => {
      repairSessionRef.current = ''
      repairCancelledRef.current = false
    })
  }

  const dependencies = useMemo(() => state.mods.filter((mod) => !mod.projectArtifact), [state.mods])
  const projectMod = state.mods.find((mod) => mod.projectArtifact)
  const preparing = ['preparing', 'downloading-java', 'downloading-game', 'installing-loader', 'installing-fabric', 'building-mod', 'syncing-mod'].includes(state.stage)
  const activeDownload = [...events].reverse().find((event) => event.stage === state.stage)
  const progressFresh = activeDownload ? progressClock - Date.parse(activeDownload.time) < 2_000 : false
  const progress = progressFresh && activeDownload?.total && activeDownload.progress !== undefined
    ? Math.max(0, Math.min(100, (activeDownload.progress / activeDownload.total) * 100))
    : undefined
  const preparationActive = ['preparing', 'downloading-java', 'downloading-game', 'installing-loader', 'installing-fabric'].includes(state.stage)
    || busy === 'prepare'
    || busy === 'restart-prepare'

  useEffect(() => {
    if (!preparing) return
    setProgressClock(Date.now())
    const timer = window.setInterval(() => setProgressClock(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [preparing])

  return (
    <div className="mc-test-page">
      <header className="mc-test-header">
        <div className="mc-test-title">
          <h1 className="visually-hidden">Minecraft 测试</h1><span className="toolbar-context">{state.minecraftVersion || '项目版本'} · {state.loader ? state.loader === 'fabric' ? 'Fabric' : state.loader === 'quilt' ? 'Quilt' : state.loader === 'forge' ? 'Forge' : 'NeoForge' : 'Loader'} {state.loaderVersion || '待安装'}</span>
        </div>
        <div className="mc-test-actions">
          <button className="secondary-button" disabled={Boolean(busy) || state.running} onClick={() => void run('prepare', () => window.modmind.minecraft.prepare())}>
            {busy === 'prepare' || preparing ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}
            准备实例
          </button>
          {preparationActive ? <button className="secondary-button" disabled={busy === 'cancel-prepare' || busy === 'restart-prepare'} onClick={() => void controlPreparation('restart-prepare')}>
            {busy === 'restart-prepare' ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}重启下载
          </button> : null}
          {preparationActive ? <button className="danger-button" disabled={busy === 'cancel-prepare' || busy === 'restart-prepare'} onClick={() => void controlPreparation('cancel-prepare')}>
            {busy === 'cancel-prepare' ? <LoaderCircle className="spin" size={16} /> : <Square size={15} />}停止下载
          </button> : null}
          {modpack ? <button className="secondary-button" disabled={Boolean(busy) || state.running} onClick={() => void run('sync-pack', () => window.modmind.minecraft.syncModpack())}>
            {busy === 'sync-pack' ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}同步整合包
          </button> : <button className="secondary-button" disabled={Boolean(busy) || state.running} onClick={() => void run('build', () => window.modmind.minecraft.buildProject())}>
            {busy === 'build' ? <LoaderCircle className="spin" size={16} /> : <Hammer size={16} />}构建并同步
          </button>}
          {modpack ? <button className="secondary-button" title="只同步 kubejs/server_scripts/*.js；运行中的游戏还需执行 /reload" disabled={Boolean(busy)} onClick={syncKubeJsServerScripts}>
            {busy === 'sync-kubejs' ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}KubeJS 热同步
          </button> : null}
          {!modpack ? <button className="secondary-button" title="需要在 HeadlessMC 中配置正版 Minecraft 账号" disabled={Boolean(busy) || state.running} onClick={runHeadlessSmokeTest}>
            {busy === 'headless' ? <LoaderCircle className="spin" size={16} /> : <TerminalSquare size={16} />}无头冒烟
          </button> : null}
          {!modpack ? <button className="secondary-button" title="打开 HeadlessMC 官方登录控制台" disabled={Boolean(busy) || state.running} onClick={() => void run('headless-login', async () => {
            await window.modmind.minecraft.openHeadlessMcLogin()
            setNotice('已打开 HeadlessMC 登录控制台')
          })}><TerminalSquare size={16} />配置 HMC 账号</button> : null}
          {busy === 'headless' ? <button className="danger-button" onClick={() => void window.modmind.minecraft.stop()}><Square size={15} />停止无头测试</button> : null}
          {dualMode && dualState.active ? (
            <button className="danger-button" disabled={Boolean(busy)} onClick={() => void run('dual-stop', async () => {
              setDualState(await window.modmind.featurePlugins.invoke('testing', 'dual_client', { operation: 'stop' }, projectPath) as DualClientState)
            })}><Square size={15} />停止双开</button>
          ) : state.running ? (
            <button className="danger-button" disabled={Boolean(busy)} onClick={() => void run('stop', () => window.modmind.minecraft.stop())}><Square size={15} />停止游戏</button>
          ) : (
            <button className="primary-button" disabled={Boolean(busy) || !username.trim() || dualMode && !secondUsername.trim()} onClick={launchGame}>
              {busy === 'launch' || busy === 'dual-start' ? <LoaderCircle className="spin" size={16} /> : <Play size={16} />}{dualMode ? '启动双开' : !modpack && launchMode === 'clean' ? '仅启动游戏' : '启动测试'}
            </button>
          )}
        </div>
      </header>

      {preparing ? (
        <div className="mc-download-strip"><span className={progress === undefined ? 'indeterminate' : ''} style={progress === undefined ? undefined : { width: `${progress}%` }} /><p>{activeDownload?.message ?? state.message}<strong>{progress === undefined ? '处理中' : `${progress.toFixed(0)}%`}</strong></p></div>
      ) : null}

      <div className="mc-test-layout">
        <aside className="mc-instance-panel">
          <section>
            <h2>启动设置</h2>
            {!modpack ? <div className={`mc-launch-mode${dualSupported ? ' mc-launch-mode-dual' : ''}`} role="group" aria-label="启动方式">
              <button type="button" aria-pressed={!dualMode && launchMode !== 'clean'} onClick={() => setLaunchMode('project')} disabled={launchSettingsLocked}>{dualSupported ? '测试 Mod' : '测试项目 Mod'}</button>
              <button type="button" aria-pressed={!dualMode && launchMode === 'clean'} onClick={() => setLaunchMode('clean')} disabled={launchSettingsLocked}>{dualSupported ? '仅游戏' : '仅启动游戏'}</button>
              {dualSupported ? <button type="button" aria-pressed={dualMode} onClick={() => setLaunchMode('dual')} disabled={launchSettingsLocked}>同服双开</button> : null}
            </div> : null}
            <label>{dualMode ? '玩家 1' : '用户名'}<input value={username} maxLength={16} onChange={(event) => setUsername(event.target.value)} disabled={launchSettingsLocked} /></label>
            {dualMode ? <label>玩家 2<input value={secondUsername} maxLength={16} onChange={(event) => setSecondUsername(event.target.value)} disabled={launchSettingsLocked} /></label> : null}
            <label>{dualMode ? '每个客户端的最大内存' : '最大内存'}<select value={memory} onChange={(event) => setMemory(Number(event.target.value))} disabled={launchSettingsLocked}>
              <option value={2048}>2 GB</option><option value={4096}>4 GB</option><option value={6144}>6 GB</option><option value={8192}>8 GB</option><option value={12288}>12 GB</option>
            </select></label>
            <div className="mc-window-size"><label>窗口宽度<input type="number" min={640} max={3840} value={windowWidth} onChange={event => setWindowWidth(Number(event.target.value))} disabled={launchSettingsLocked} /></label><label>窗口高度<input type="number" min={360} max={2160} value={windowHeight} onChange={event => setWindowHeight(Number(event.target.value))} disabled={launchSettingsLocked} /></label></div>
            {dualMode ? <p className="mc-dual-status" role={dualState.error ? 'alert' : 'status'}>{dualState.error || dualState.message}</p> : <>
              <label className="mc-narrator-setting"><input type="checkbox" checked={disableNarrator} onChange={event => setDisableNarrator(event.target.checked)} disabled={state.running} /><span>关闭旁白和首次提示</span></label>
              <details className="mc-launch-advanced"><summary>高级启动参数</summary><label>附加 JVM 参数（每行一项）<textarea value={jvmArgsText} maxLength={4000} rows={3} onChange={event => setJvmArgsText(event.target.value)} disabled={state.running} placeholder="-Dexample=value" /></label></details>
            </>}
          </section>
          <section className="mc-instance-facts">
            <h2>实例</h2>
            <dl>
              <div><dt><HardDrive size={13} />游戏文件</dt><dd>{state.installed ? '已就绪' : '按需下载'}</dd></div>
              <div><dt><Cpu size={13} />Java</dt><dd>{state.javaPath ? '托管运行时' : '待准备'}</dd></div>
              <div><dt><Box size={13} />{modpack ? '整合包 Mod' : '项目 Mod'}</dt><dd>{!modpack && launchMode === 'clean' ? '本次不加载' : modpack ? `${state.mods.length} 个已同步` : projectMod ? formatBytes(projectMod.size) : '未同步'}</dd></div>
            </dl>
          </section>
          <div className={`mc-runtime-message ${state.stage === 'error' ? 'error' : ''}`}><i />{state.message}</div>
        </aside>

        <main className="mc-test-main">
          {state.lastCrash ? (
            <section className="mc-crash-panel">
              <div className="mc-crash-heading">
                <span><CircleAlert size={17} /></span>
                <div><h2>检测到 Mod 运行期崩溃</h2><p>退出代码 {state.lastCrash.exitCode ?? '-'} · {state.lastCrash.reportPath || '未生成崩溃报告'}</p></div>
                <div className="mc-crash-actions">
                  <button className="secondary-button" disabled={Boolean(busy)} onClick={exportCrashLogs}>
                    <Download size={15} />导出崩溃日志
                  </button>
                  {busy === 'repair-crash' ? (
                    <button className="danger-button" onClick={stopRepair}><Square size={15} />停止 AI 诊断</button>
                  ) : (
                    <button className="primary-button" onClick={repairCrash}>
                      <Sparkles size={15} />AI 诊断
                    </button>
                  )}
                </div>
              </div>
              <pre>{repairOutput || state.lastCrash.summary}</pre>
            </section>
          ) : null}
          <section className="mc-mods-section">
            <div className="mc-section-heading">
              <div><h2>{!modpack && launchMode === 'clean' ? '本次启动' : '测试模组'}</h2>{!modpack && launchMode === 'clean' ? null : <p>{state.mods.length} 个 JAR · {dependencies.length} 个前置</p>}</div>
              <div>
                <button className="icon-button" title={modpack ? '同步整合包' : '同步项目构建'} disabled={Boolean(busy) || state.running} onClick={() => void run('sync', () => modpack ? window.modmind.minecraft.syncModpack() : window.modmind.minecraft.syncProjectMod())}><RefreshCw size={15} /></button>
                {!modpack ? <button className="secondary-button compact" disabled={Boolean(busy) || state.running} onClick={onManageRelationships}><PackagePlus size={14} />管理前置与联动</button> : null}
              </div>
            </div>
            <div className="mc-mod-list">
              {!modpack && launchMode === 'clean' ? <div className="mc-clean-game-row"><Gamepad2 size={17} /><span>仅启动 Minecraft，不加载项目 Mod</span></div> : !modpack && projectMod ? <ModRow mod={projectMod} /> : !modpack ? (
                <div className="mc-project-missing"><Box size={17} /><span><strong>项目构建产物</strong></span></div>
              ) : null}
              {modpack || launchMode === 'project' ? dependencies.map((mod) => <ModRow key={mod.name} mod={mod} />) : null}
              {(modpack || launchMode === 'project') && !dependencies.length ? <div className="mc-mod-empty">没有额外前置模组</div> : null}
            </div>
          </section>

          <section className="mc-console-section">
            <div className="mc-section-heading"><div><h2><TerminalSquare size={15} />运行日志</h2><p>{events.length} 条事件</p></div><button onClick={() => setEvents([])}>清空</button></div>
            <div className="mc-console">
              {events.length ? events.map((event, index) => (
                <div className={`mc-console-line ${event.level ?? 'info'}`} key={`${event.time}-${index}`}><time>{formatTime(event.time)}</time><span>{event.message}</span></div>
              )) : <div className="mc-console-empty">等待下载或启动任务</div>}
            </div>
          </section>
        </main>
      </div>
      {notice ? <div className="toast">{notice}</div> : null}
    </div>
  )
}

function ModRow({ mod }: { mod: MinecraftManagedMod }): React.JSX.Element {
  return (
    <div className="mc-mod-row">
      <span className={`mc-mod-icon ${mod.projectArtifact ? 'project' : ''}`}><Box size={15} /></span>
      <span><strong>{mod.name}</strong><small>{formatBytes(mod.size)} · {mod.projectArtifact ? '当前项目' : '前置模组'}</small></span>
      <em>{mod.projectArtifact ? '自动更新' : '统一管理'}</em>
    </div>
  )
}
