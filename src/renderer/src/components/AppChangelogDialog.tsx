import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, Check, ChevronDown, Cloud, Image, MessagesSquare, PackageCheck, ShieldCheck, SlidersHorizontal, Unplug, X } from 'lucide-react'
import { appChangelogGuide, type AppChangelogHighlight, type AppChangelogRelease, type AppChangelogSnapshot, type AppChangelogTarget } from '../../../shared/appChangelog'
import type { AgentSettings } from '../../../shared/types'
import './app-changelog-dialog.css'

const highlightIcons = { cloud: Cloud, connections: Unplug, dependencies: PackageCheck, models: SlidersHorizontal, image: Image, shield: ShieldCheck, workbench: MessagesSquare }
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

function settingStatus(setting: NonNullable<AppChangelogHighlight['setting']>, settings: ChangelogSettings | null): string {
  if (!settings) return '当前状态暂不可用'
  if (setting === 'smartWorkflow') return settings.smartWorkflow === false ? '当前：已关闭' : '当前：已开启'
  const installPolicy = settings?.allowAutomaticFeatureInstall ?? true
  // Stored legacy value 'beginner' now means "off": there is no simplified surface left.
  return installPolicy === false || installPolicy === 'beginner' ? '当前：已关闭' : '当前：已允许'
}

function Highlight({ item, settings, onNavigate }: { item: AppChangelogHighlight; settings: ChangelogSettings | null; onNavigate: (target: AppChangelogTarget) => void }): React.JSX.Element {
  const Icon = highlightIcons[item.icon]
  const action = item.action
  return <article className={item.important ? 'app-changelog-notice' : 'app-changelog-highlight'}>
    {!item.important && <Icon size={19} aria-hidden="true" />}
    <div className="app-changelog-highlight-content">
      <div className="app-changelog-highlight-heading"><h3>{item.title}</h3>{item.defaultLabel && <span>{item.defaultLabel}</span>}</div>
      <p>{item.impact}</p>
      {(item.setting || action) && <div className="app-changelog-highlight-actions">
        {item.setting && <span className="app-changelog-setting-status"><Check size={14} aria-hidden="true" />{settingStatus(item.setting, settings)}</span>}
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

export default function AppChangelogDialog({ snapshot, settings, onNavigate, onClose, onPresented, open = true }: {
  snapshot: AppChangelogSnapshot
  settings: ChangelogSettings | null
  onNavigate: (target: AppChangelogTarget) => void
  onClose: () => void
  onPresented?: () => void
  open?: boolean
}): React.JSX.Element | null {
  const id = useId()
  const dialogRef = useRef<HTMLDivElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const closeRef = useRef<HTMLButtonElement>(null)
  const scrollRef = useRef(0)
  const presentedRef = useRef(onPresented)
  const hasPresentedRef = useRef(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const guide = appChangelogGuide(snapshot)

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const background = Array.from(document.body.children).filter((element): element is HTMLElement => element instanceof HTMLElement && !element.contains(dialogRef.current))
    const inertValues = background.map(element => element.inert)
    background.forEach(element => { element.inert = true })
    closeRef.current?.focus()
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
        {guide.highlights.length > 0 ? <div className="app-changelog-highlights">{guide.highlights.map(item => <Highlight key={item.id} item={item} settings={settings} onNavigate={onNavigate} />)}</div>
          : guide.releases[0] ? <ul className="app-changelog-summary">{guide.releases[0].summary.slice(0, 5).map(item => <li key={item}>{item}</li>)}</ul>
          : <p className="app-changelog-empty">此版本尚未收录更新日志。</p>}
        {guide.releases.length > 0 && <div className="app-changelog-complete">
          <button className="app-changelog-toggle" type="button" aria-expanded={expanded} aria-controls={id + '-details'} onClick={() => setExpanded(value => !value)}><ChevronDown size={15} aria-hidden="true" />{expanded ? '收起完整更新' : '查看完整更新'}</button>
          <div id={id + '-details'} hidden={!expanded} className="app-changelog-details">{expanded && guide.releases.map(release => <ReleaseDetails key={release.version} release={release} showVersion={guide.releases.length > 1 || release.version !== snapshot.currentVersion} />)}</div>
        </div>}
        {guide.history.length > 0 && <div className="app-changelog-history">
          <button className="app-changelog-toggle" type="button" aria-expanded={historyOpen} aria-controls={id + '-history'} onClick={() => setHistoryOpen(value => !value)}><ChevronDown size={15} aria-hidden="true" />{historyOpen ? '收起历史版本' : '查看历史版本'}</button>
          <div id={id + '-history'} hidden={!historyOpen}>{historyOpen && guide.history.map(release => <HistoricalRelease key={release.version} release={release} />)}</div>
        </div>}
      </div>
      <div className="app-changelog-footer"><button ref={closeRef} className="primary-button" type="button" onClick={onClose}>{snapshot.automatic ? '继续工作' : '关闭'}</button></div>
    </div>
  </div>, document.body)
}
