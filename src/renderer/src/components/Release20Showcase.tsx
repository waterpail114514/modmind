import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, ChevronDown, Cloud, Compass, Cpu, LayoutGrid, PackageCheck, RotateCcw, SkipForward, Unplug, X } from 'lucide-react'
import { appChangelogGuide, type AppChangelogRelease, type AppChangelogSnapshot, type AppChangelogTarget } from '../../../shared/appChangelog'
import type { AgentSettings } from '../../../shared/types'
import modmindLogo from '../assets/logo.png'
import introVideoUrl from '../assets/changelog/release-2-0-intro.webm'
import './release-2-0-showcase.css'

type CinemaPhase = 'waiting' | 'video' | 'emblem' | 'rotate' | 'doors' | 'done'
type ChangelogSettingKey = 'allowAutomaticFeatureInstall' | 'smartWorkflow'
type ChangelogSettings = Pick<AgentSettings, 'allowAutomaticFeatureInstall' | 'smartWorkflow'>

export function isWindowInForeground(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState === 'visible' && document.hasFocus()
}

function ReleaseDetails({ release, showVersion = false }: { release: AppChangelogRelease; showVersion?: boolean }): React.JSX.Element {
  return <section className="r20-release">
    {showVersion ? <h3>{release.version}</h3> : null}
    {release.sections.map(section => <div className="r20-section" key={section.title}>
      <h4>{section.title}</h4>
      <ul>{section.items.map(item => <li key={item}>{item}</li>)}</ul>
    </div>)}
  </section>
}

function HistoricalRelease({ release }: { release: AppChangelogRelease }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <section className="r20-release">
    <h3>{release.version}</h3>
    {!expanded ? <ul className="r20-summary-list">{release.summary.map(item => <li key={item}>{item}</li>)}</ul> : null}
    <button className="r20-toggle" type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>
      <ChevronDown size={15} aria-hidden="true" />{expanded ? '收起完整更新' : '展开完整更新'}
    </button>
    <div id={id} hidden={!expanded} className="r20-details">{expanded ? <ReleaseDetails release={release} /> : null}</div>
  </section>
}

function settingEnabled(setting: ChangelogSettingKey, settings: ChangelogSettings | null): boolean | null {
  if (!settings) return null
  if (setting === 'smartWorkflow') return settings.smartWorkflow !== false
  const installPolicy = settings.allowAutomaticFeatureInstall ?? true
  return !(installPolicy === false || installPolicy === 'beginner')
}

export default function Release20Showcase({
  snapshot,
  settings,
  onNavigate,
  onToggleSetting,
  onStartTour,
  onClose,
  onPresented,
  onCurtainReady,
  immediateOverlay = false,
  open = true
}: {
  snapshot: AppChangelogSnapshot
  settings: ChangelogSettings | null
  onNavigate: (target: AppChangelogTarget) => void
  onToggleSetting?: (setting: ChangelogSettingKey, enabled: boolean) => Promise<void> | void
  onStartTour?: () => void
  onClose: () => void
  onPresented?: () => void
  onCurtainReady?: () => void
  immediateOverlay?: boolean
  open?: boolean
}): React.JSX.Element | null {
  const id = useId()
  const overlayRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef(0)
  const presentedRef = useRef(onPresented)
  presentedRef.current = onPresented
  const curtainReadyRef = useRef(onCurtainReady)
  curtainReadyRef.current = onCurtainReady
  const hasPresentedRef = useRef(false)

  const prefersReduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const [replayNonce, setReplayNonce] = useState(0)
  const [phase, setPhase] = useState<CinemaPhase>(() => {
    if (prefersReduced) return 'done'
    return isWindowInForeground() ? 'video' : 'waiting'
  })
  const [gridVisible, setGridVisible] = useState(() => prefersReduced)
  const [videoFadeOut, setVideoFadeOut] = useState(false)
  const [exiting, setExiting] = useState<'close' | 'tour' | null>(null)
  const exitTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const [expanded, setExpanded] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [toggling, setToggling] = useState<ChangelogSettingKey | null>(null)

  const guide = appChangelogGuide(snapshot)

  const requestExit = (kind: 'close' | 'tour'): void => {
    if (exiting) return
    const finish = (): void => {
      if (kind === 'tour' && onStartTour) onStartTour()
      else onClose()
    }
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      finish()
      return
    }
    setExiting(kind)
    clearTimeout(exitTimerRef.current)
    exitTimerRef.current = setTimeout(finish, 280)
  }

  useEffect(() => () => clearTimeout(exitTimerRef.current), [])
  useEffect(() => {
    if (open) setExiting(null)
  }, [open])

  const skipIntro = (): void => {
    setGridVisible(true)
    setVideoFadeOut(true)
    setPhase('done')
  }

  const replayIntro = (): void => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    setGridVisible(false)
    setVideoFadeOut(false)
    setPhase('video')
    setReplayNonce(value => value + 1)
  }

  // Signal App as soon as the dark 2.0 curtain has committed so the white HTML loading splash can yield cleanly.
  useLayoutEffect(() => {
    if (!open) return
    curtainReadyRef.current?.()
  }, [open])

  // Hold the opening animation in 'waiting' while ModMind is in the background; start at frame 0 the instant it comes to the foreground.
  useEffect(() => {
    if (!open || phase !== 'waiting') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      skipIntro()
      return
    }
    const video = videoRef.current
    if (video) {
      video.pause()
      try { video.currentTime = 0 } catch { /* Video metadata not ready yet */ }
    }
    const wake = (): void => {
      if (document.visibilityState === 'visible') setPhase('video')
    }
    const checkForeground = (): void => {
      if (isWindowInForeground()) setPhase('video')
    }
    if (isWindowInForeground()) {
      setPhase('video')
      return
    }
    const poll = window.setInterval(checkForeground, 200)
    window.addEventListener('focus', wake)
    document.addEventListener('visibilitychange', checkForeground)
    window.addEventListener('pointerdown', wake, true)
    window.addEventListener('keydown', wake, true)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener('focus', wake)
      document.removeEventListener('visibilitychange', checkForeground)
      window.removeEventListener('pointerdown', wake, true)
      window.removeEventListener('keydown', wake, true)
    }
  }, [open, phase])

  // Orchestrate Act 1 (line-art) -> Act 2 (sparks + 2.0 emblem) -> Act 3 (90° rotate) -> Act 4 (twin doors)
  useEffect(() => {
    if (!open || phase === 'done' || phase === 'waiting') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      skipIntro()
      return
    }
    const timers: Array<ReturnType<typeof setTimeout>> = []
    if (phase === 'video') {
      const video = videoRef.current
      if (video) {
        video.currentTime = 0
        void video.play().catch(() => undefined)
      }
      // Crisp 4x opening (~1.26s video): grid rises as hands clasp, instant handoff into 2.0 emblem
      timers.push(setTimeout(() => setGridVisible(true), 680))
      timers.push(setTimeout(() => setVideoFadeOut(true), 920))
      timers.push(setTimeout(() => setPhase('emblem'), 1080))
    } else if (phase === 'emblem') {
      timers.push(setTimeout(() => setPhase('rotate'), 1350))
    } else if (phase === 'rotate') {
      timers.push(setTimeout(() => setPhase('doors'), 440))
    } else if (phase === 'doors') {
      timers.push(setTimeout(() => setPhase('done'), 640))
    }
    return () => timers.forEach(clearTimeout)
  }, [open, phase, replayNonce])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const background = Array.from(document.querySelectorAll<HTMLElement>('.app-body'))
    const inertValues = background.map(element => element.inert)
    background.forEach(element => { element.inert = true })
    if (bodyRef.current) bodyRef.current.scrollTop = scrollRef.current
    const body = bodyRef.current
    return () => {
      scrollRef.current = body?.scrollTop ?? 0
      background.forEach((element, index) => { element.inert = inertValues[index] })
      if (previous?.isConnected) previous.focus()
    }
  }, [open])

  useEffect(() => {
    if (!open || phase === 'waiting' || hasPresentedRef.current) return
    hasPresentedRef.current = true
    presentedRef.current?.()
  }, [open, phase])

  useEffect(() => {
    if (open && phase === 'done') primaryRef.current?.focus({ preventScroll: true })
  }, [open, phase])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (phase !== 'done') skipIntro()
        else requestExit('close')
      } else if (phase !== 'done' && (event.key === ' ' || event.key === 'Enter')) {
        event.preventDefault()
        skipIntro()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, phase, exiting, onClose])

  if (!open) return null

  const smartWorkflowOn = settingEnabled('smartWorkflow', settings)
  const autoInstallOn = settingEnabled('allowAutomaticFeatureInstall', settings)

  const handleToggle = async (setting: ChangelogSettingKey, enabled: boolean): Promise<void> => {
    if (!onToggleSetting || toggling) return
    setToggling(setting)
    try { await onToggleSetting(setting, enabled) }
    finally { setToggling(null) }
  }

  return createPortal(
    <div
      ref={overlayRef}
      className="r20-overlay"
      data-phase={phase}
      data-grid={gridVisible ? 'on' : 'off'}
      data-video-fade={videoFadeOut ? 'out' : 'in'}
      data-immediate={immediateOverlay ? 'true' : undefined}
      data-exiting={exiting ? 'true' : undefined}
      role="presentation"
    >
      <div className="r20-window-drag" aria-hidden="true" />
      <div className="r20-page-wrap" role="dialog" aria-modal="true" aria-label="ModMind 2.0 正式版发布说明">
        <header className="r20-hero">
          <div className="r20-hero-brand">
            <div className="r20-hero-mark" aria-hidden="true">
              <img src={modmindLogo} alt="" draggable={false} />
            </div>
            <div className="r20-hero-copy">
              <div className="r20-hero-title-row">
                <h2>ModMind <span className="r20-hero-numeral">2.0</span></h2>
              </div>
              <p className="r20-hero-sub">全新极窄侧栏、智能工作流与模块化功能生态正式到来。</p>
            </div>
          </div>
          <div className="r20-hero-actions">
            {!prefersReduced ? (
              <button className="r20-ghost-button" type="button" onClick={replayIntro}>
                <RotateCcw size={13} aria-hidden="true" />重播开场
              </button>
            ) : null}
            <button className="r20-close-button" type="button" aria-label="关闭发布说明" title="关闭发布说明" onClick={() => requestExit('close')}>
              <X size={18} />
            </button>
          </div>
        </header>

        <div ref={bodyRef} className="r20-body" tabIndex={0} aria-label="2.0 核心更新内容">
          <div className="r20-pillars">
            <article className="r20-pillar">
              <div className="r20-pillar-head">
                <span className="r20-pillar-icon" aria-hidden="true"><LayoutGrid size={17} /></span>
                <h3>全新侧栏与跨项目对话流</h3>
              </div>
              <p>账户、登录、设置与深浅主题统一移至左下角头像；「工作」与「灵感」合一，支持跨项目搜索、置顶、归档对话与固定常用工具。</p>
            </article>

            <article className="r20-pillar">
              <div className="r20-pillar-head">
                <span className="r20-pillar-icon" data-tone="gold" aria-hidden="true"><Cpu size={17} /></span>
                <h3>智能工作流与多角色评审</h3>
              </div>
              <p>工作台由主代理分工验收、专员并行改源码与回放；灵感台支持按需召集多角色独立评审大方案；付费额度支持快速 / 均衡 / 精工三档托管选模。</p>
              <div className="r20-pillar-controls">
                {smartWorkflowOn !== null ? (
                  <span className="r20-status-group">
                    <Check size={14} aria-hidden="true" />
                    <span>{smartWorkflowOn ? '工作流：已开启' : '工作流：已关闭'}</span>
                    {onToggleSetting ? (
                      <button className="r20-inline-toggle" type="button" disabled={toggling === 'smartWorkflow'} onClick={() => void handleToggle('smartWorkflow', !smartWorkflowOn)}>
                        {smartWorkflowOn ? '关闭' : '开启'}
                      </button>
                    ) : null}
                  </span>
                ) : null}
                <button className="r20-link" type="button" onClick={() => onNavigate('ai-models')}>AI 模型设置<ArrowUpRight size={13} aria-hidden="true" /></button>
              </div>
            </article>

            <article className="r20-pillar">
              <div className="r20-pillar-head">
                <span className="r20-pillar-icon" aria-hidden="true"><PackageCheck size={17} /></span>
                <h3>模块化功能包与云空间备份</h3>
              </div>
              <p>各项创作工具拆分为按需安装更新的功能包并支持自制扩展；新增桌面云空间加密备份、版本差异对比与副本恢复。</p>
              <div className="r20-pillar-controls">
                {autoInstallOn !== null ? (
                  <span className="r20-status-group">
                    <Check size={14} aria-hidden="true" />
                    <span>{autoInstallOn ? '自动安装：已允许' : '自动安装：已关闭'}</span>
                    {onToggleSetting ? (
                      <button className="r20-inline-toggle" type="button" disabled={toggling === 'allowAutomaticFeatureInstall'} onClick={() => void handleToggle('allowAutomaticFeatureInstall', !autoInstallOn)}>
                        {autoInstallOn ? '关闭' : '允许'}
                      </button>
                    ) : null}
                  </span>
                ) : null}
                <button className="r20-link" type="button" onClick={() => onNavigate('cloud')}><Cloud size={13} aria-hidden="true" />连接云空间<ArrowUpRight size={13} aria-hidden="true" /></button>
              </div>
            </article>

            <article className="r20-pillar">
              <div className="r20-pillar-head">
                <span className="r20-pillar-icon" data-tone="gold" aria-hidden="true"><Unplug size={17} /></span>
                <h3>灵感台联动、自定义 API 与外观</h3>
              </div>
              <p>灵感台支持结构化问答、项目知识库沉淀与工作台自动承接；支持保存多组自定义 API 连接与四张离线内置外观背景。</p>
              <div className="r20-pillar-controls">
                <button className="r20-link" type="button" onClick={() => onNavigate('custom-api')}>管理自定义 API<ArrowUpRight size={13} aria-hidden="true" /></button>
                <button className="r20-link" type="button" onClick={() => onNavigate('appearance')}>选择外观背景<ArrowUpRight size={13} aria-hidden="true" /></button>
              </div>
            </article>
          </div>

          <div className="r20-disclosures">
            {guide.releases.length > 0 ? <>
              <button className="r20-toggle" type="button" aria-expanded={expanded} aria-controls={id + '-details'} onClick={() => setExpanded(value => !value)}>
                <ChevronDown size={15} aria-hidden="true" />{expanded ? '收起完整更新' : '查看完整更新'}
              </button>
              <div id={id + '-details'} hidden={!expanded} className="r20-details">
                {expanded ? guide.releases.map(release => <ReleaseDetails key={release.version} release={release} showVersion={guide.releases.length > 1 || release.version !== snapshot.currentVersion} />) : null}
              </div>
            </> : null}

            {guide.history.length > 0 ? <>
              <button className="r20-toggle" type="button" aria-expanded={historyOpen} aria-controls={id + '-history'} onClick={() => setHistoryOpen(value => !value)}>
                <ChevronDown size={15} aria-hidden="true" />{historyOpen ? '收起历史版本' : '查看历史版本'}
              </button>
              <div id={id + '-history'} hidden={!historyOpen} className="r20-details">
                {historyOpen ? guide.history.map(release => <HistoricalRelease key={release.version} release={release} />) : null}
              </div>
            </> : null}
          </div>
        </div>

        <footer className="r20-footer">
          <span className="r20-footer-meta">ModMind {snapshot.currentVersion}</span>
          <div className="r20-footer-actions">
            <button className="r20-secondary-cta" type="button" onClick={() => requestExit('close')}>直接开始创作</button>
            {onStartTour ? (
              <button ref={primaryRef} className="r20-primary-cta" type="button" onClick={() => requestExit('tour')}>
                <Compass size={16} aria-hidden="true" />带我认一圈新入口
              </button>
            ) : (
              <button ref={primaryRef} className="r20-primary-cta" type="button" onClick={() => requestExit('close')}>开始使用</button>
            )}
          </div>
        </footer>
      </div>

      {phase !== 'done' ? (
        <div className="r20-cinema" aria-hidden="true">
          <div className="r20-door r20-door-left"><div className="r20-door-grid" /></div>
          <div className="r20-door r20-door-right"><div className="r20-door-grid" /></div>

          <video
            key={replayNonce}
            ref={videoRef}
            className="r20-intro-video"
            src={introVideoUrl}
            muted
            playsInline
            autoPlay={phase === 'video'}
            preload="auto"
          />

          <div className="r20-ripple" />

          <div className="r20-beam-rig">
            <div className="r20-beam-line" />
            <span className="r20-spark r20-spark-left" />
            <span className="r20-spark r20-spark-right" />
          </div>

          <div className="r20-emblem">
            <div className="r20-emblem-orbit">
              <svg className="r20-orbit-svg" viewBox="0 0 320 320">
                {/* Cardinal precision ticks aligned with horizontal & vertical beam */}
                <line className="r20-orbit-tick" x1="160" y1="2" x2="160" y2="14" />
                <line className="r20-orbit-tick" x1="160" y1="306" x2="160" y2="318" />
                <line className="r20-orbit-tick" x1="2" y1="160" x2="14" y2="160" />
                <line className="r20-orbit-tick" x1="306" y1="160" x2="318" y2="160" />
                {/* Mathematically concentric circles centered at (160, 160) */}
                <circle className="r20-orbit-outer" cx="160" cy="160" r="148" />
                <circle className="r20-orbit-inner" cx="160" cy="160" r="120" />
                <circle
                  className="r20-orbit-arc"
                  cx="160"
                  cy="160"
                  r="134"
                  strokeDasharray="560 282"
                  strokeDashoffset="40"
                />
                {/* Twin gold accent diamonds placed on exact r=134 polar orbit */}
                <rect className="r20-orbit-diamond" x="249" y="60" width="10" height="10" rx="2" transform="rotate(45 254 65)" />
                <rect className="r20-orbit-diamond" x="266" y="47" width="6" height="6" rx="1.5" transform="rotate(45 269 50)" />
              </svg>
              <div className="r20-emblem-core">
                <span className="r20-emblem-number">2.0</span>
              </div>
            </div>
            <div className="r20-emblem-meta">
              <img className="r20-emblem-logo" src={modmindLogo} alt="" draggable={false} />
              <span className="r20-emblem-brand">MODMIND</span>
              <span className="r20-emblem-dot" />
              <span className="r20-emblem-tag">EDITION 2.0</span>
            </div>
          </div>

          {phase !== 'doors' && phase !== 'waiting' ? (
            <button className="r20-skip-btn" type="button" onClick={skipIntro}>
              <SkipForward size={13} aria-hidden="true" />跳过动画
            </button>
          ) : null}
        </div>
      ) : null}
    </div>,
    document.body
  )
}
