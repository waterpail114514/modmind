import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, ChevronDown, Cloud, Compass, Image, MessagesSquare, PackageCheck, ShieldCheck, SlidersHorizontal, Unplug, X } from 'lucide-react'
import { appChangelogGuide, type AppChangelogHighlight, type AppChangelogRelease, type AppChangelogSnapshot, type AppChangelogTarget } from '../../../shared/appChangelog'
import type { AgentSettings } from '../../../shared/types'
import './app-changelog-dialog.css'

const highlightIcons = { cloud: Cloud, connections: Unplug, dependencies: PackageCheck, models: SlidersHorizontal, image: Image, shield: ShieldCheck, workbench: MessagesSquare }
type ChangelogSettingKey = NonNullable<AppChangelogHighlight['setting']>
type ChangelogSettings = Pick<AgentSettings, 'allowAutomaticFeatureInstall' | 'smartWorkflow'>

function ReleaseDetails({ release, showVersion = false }: { release: AppChangelogRelease; showVersion?: boolean }): React.JSX.Element {
  return <section className="app-changelog-release">
    {showVersion && <h3>{release.version}</h3>}
    {release.sections.map(section => <div className="app-changelog-section" key={section.title}>
      <h4>{section.title}</h4>
      <ul>{section.items.map(item => <li key={item}>{item}</li>)}</ul>
    </div>)}
  </section>
}

function settingEnabled(setting: ChangelogSettingKey, settings: ChangelogSettings | null): boolean | null {
  if (!settings) return null
  if (setting === 'smartWorkflow') return settings.smartWorkflow !== false
  const installPolicy = settings.allowAutomaticFeatureInstall ?? true
  // Stored legacy value 'beginner' now means "off": there is no simplified surface left.
  return !(installPolicy === false || installPolicy === 'beginner')
}

function settingStatus(setting: ChangelogSettingKey, settings: ChangelogSettings | null): string {
  const enabled = settingEnabled(setting, settings)
  if (enabled === null) return '当前状态暂不可用'
  if (setting === 'smartWorkflow') return enabled ? '当前：已开启' : '当前：已关闭'
  return enabled ? '当前：已允许' : '当前：已关闭'
}

function Highlight({
  item, settings, toggling, onToggleSetting, onNavigate
}: {
  item: AppChangelogHighlight
  settings: ChangelogSettings | null
  toggling: boolean
  onToggleSetting?: (setting: ChangelogSettingKey, enabled: boolean) => Promise<void> | void
  onNavigate: (target: AppChangelogTarget) => void
}): React.JSX.Element {
  const Icon = highlightIcons[item.icon]
  const action = item.action
  const enabled = item.setting ? settingEnabled(item.setting, settings) : null
  return <article className={item.important ? 'app-changelog-notice' : 'app-changelog-highlight'}>
    {!item.important && <Icon size={19} aria-hidden="true" />}
    <div className="app-changelog-highlight-content">
      <div className="app-changelog-highlight-heading"><h3>{item.title}</h3>{item.defaultLabel && <span>{item.defaultLabel}</span>}</div>
      <p>{item.impact}</p>
      {(item.setting || action) && <div className="app-changelog-highlight-actions">
        {item.setting && <div className="app-changelog-setting-controls">
          <span className="app-changelog-setting-status"><Check size={14} aria-hidden="true" />{settingStatus(item.setting, settings)}</span>
          {enabled !== null && onToggleSetting ? (
            <button
              className="app-changelog-inline-toggle"
              type="button"
              disabled={toggling}
              aria-pressed={enabled}
              onClick={() => void onToggleSetting(item.setting!, !enabled)}
            >
              {enabled ? '设为关闭' : item.setting === 'smartWorkflow' ? '设为开启' : '设为允许'}
            </button>
          ) : null}
        </div>}
        {action && <button className="app-changelog-link" type="button" onClick={() => onNavigate(action.target)}>{action.label}<ArrowUpRight size={14} aria-hidden="true" /></button>}
      </div>}
    </div>
  </article>
}

function HistoricalRelease({ release }: { release: AppChangelogRelease }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const id = useId()
  return <section className="app-changelog-release">
    <h3>{release.version}</h3>
    {!expanded && <ul className="app-changelog-summary">{release.summary.map(item => <li key={item}>{item}</li>)}</ul>}
    <button className="app-changelog-toggle" type="button" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}><ChevronDown size={15} aria-hidden="true" />{expanded ? '收起完整更新' : '展开完整更新'}</button>
    <div id={id} hidden={!expanded} className="app-changelog-details">{expanded && <ReleaseDetails release={release} />}</div>
  </section>
}

export default function AppChangelogDialog({
  snapshot, settings, onNavigate, onToggleSetting, onStartTour, onClose, onPresented, open = true
}: {
  snapshot: AppChangelogSnapshot
  settings: ChangelogSettings | null
  onNavigate: (target: AppChangelogTarget) => void
  onToggleSetting?: (setting: ChangelogSettingKey, enabled: boolean) => Promise<void> | void
  onStartTour?: () => void
  onClose: () => void
  onPresented?: () => void
  open?: boolean
}): React.JSX.Element | null {
  const id = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const primaryRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef(0)
  const presentedRef = useRef(onPresented)
  const hasPresentedRef = useRef(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [togglingSetting, setTogglingSetting] = useState<ChangelogSettingKey | null>(null)
  const guide = appChangelogGuide(snapshot)

  const handleToggle = async (setting: ChangelogSettingKey, enabled: boolean): Promise<void> => {
    if (!onToggleSetting || togglingSetting) return
    setTogglingSetting(setting)
    try { await onToggleSetting(setting, enabled) }
    finally { setTogglingSetting(null) }
  }

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const background = Array.from(document.body.children).filter((element): element is HTMLElement => element instanceof HTMLElement && !element.contains(dialogRef.current))
    const inertValues = background.map(element => element.inert)
    background.forEach(element => { element.inert = true })
    primaryRef.current?.focus()
    if (bodyRef.current) bodyRef.current.scrollTop = scrollRef.current
    if (!hasPresentedRef.current) { hasPresentedRef.current = true; presentedRef.current?.() }
    const body = bodyRef.current
    return () => {
      scrollRef.current = body?.scrollTop ?? 0
      background.forEach((element, index) => { element.inert = inertValues[index] })
      if (previous?.isConnected) previous.focus()
    }
  }, [open])

  if (!open) return null
  const primarySummary = guide.releases[0]?.summary ?? []
  const showSummaryBelowHighlights = guide.highlights.length > 0 && primarySummary.length > 0
  return createPortal(<div className="modal-backdrop app-changelog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <div ref={dialogRef} className="dialog app-changelog-dialog" role="dialog" aria-modal="true" aria-label="更新日志" onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose() }
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [tabindex="0"]') ?? []).filter(element => element.getClientRects().length > 0)
        const first = controls[0], last = controls[controls.length - 1]
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
      }
    }}>
      <div className="app-changelog-header">
        <div><h2>{snapshot.automatic ? '本次更新' : '更新日志'}</h2><p className="app-changelog-current">ModMind {snapshot.currentVersion}</p></div>
        <button className="icon-button" type="button" aria-label="关闭更新日志" title="关闭更新日志" onClick={onClose}><X size={18} /></button>
      </div>
      <div ref={bodyRef} className="app-changelog-body" tabIndex={0} aria-label="版本更新内容">
        {guide.highlights.length > 0 ? <div className="app-changelog-highlights">{guide.highlights.map(item => <Highlight key={item.id} item={item} settings={settings} toggling={togglingSetting === item.setting} onToggleSetting={onToggleSetting ? handleToggle : undefined} onNavigate={onNavigate} />)}</div>
          : guide.releases[0] ? <ul className="app-changelog-summary">{primarySummary.slice(0, 5).map(item => <li key={item}>{item}</li>)}</ul>
          : <p className="app-changelog-empty">此版本尚未收录更新日志。</p>}
        {showSummaryBelowHighlights ? <div className="app-changelog-more-summary">
          <h3>本版主要变化</h3>
          <ul className="app-changelog-summary">{primarySummary.map(item => <li key={item}>{item}</li>)}</ul>
        </div> : null}
        {guide.releases.length > 0 && <div className="app-changelog-complete">
          <button className="app-changelog-toggle" type="button" aria-expanded={expanded} aria-controls={id + '-details'} onClick={() => setExpanded(value => !value)}><ChevronDown size={15} aria-hidden="true" />{expanded ? '收起完整更新' : '查看完整更新'}</button>
          <div id={id + '-details'} hidden={!expanded} className="app-changelog-details">{expanded && guide.releases.map(release => <ReleaseDetails key={release.version} release={release} showVersion={guide.releases.length > 1 || release.version !== snapshot.currentVersion} />)}</div>
        </div>}
        {guide.history.length > 0 && <div className="app-changelog-history">
          <button className="app-changelog-toggle" type="button" aria-expanded={historyOpen} aria-controls={id + '-history'} onClick={() => setHistoryOpen(value => !value)}><ChevronDown size={15} aria-hidden="true" />{historyOpen ? '收起历史版本' : '查看历史版本'}</button>
          <div id={id + '-history'} hidden={!historyOpen}>{historyOpen && guide.history.map(release => <HistoricalRelease key={release.version} release={release} />)}</div>
        </div>}
      </div>
      <div className="app-changelog-footer">
        {onStartTour ? (
          snapshot.automatic ? <>
            <button className="secondary-button" type="button" onClick={onClose}>继续工作</button>
            <button ref={primaryRef} className="primary-button" type="button" onClick={onStartTour}><Compass size={15} aria-hidden="true" />带我认一圈新入口</button>
          </> : <>
            <button className="secondary-button" type="button" onClick={onStartTour}><Compass size={15} aria-hidden="true" />重温新版入口导览</button>
            <button ref={primaryRef} className="primary-button" type="button" onClick={onClose}>关闭</button>
          </>
        ) : (
          <button ref={primaryRef} className="primary-button" type="button" onClick={onClose}>{snapshot.automatic ? '继续工作' : '关闭'}</button>
        )}
      </div>
    </div>
  </div>, document.body)
}
