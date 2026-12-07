import { useEffect, useRef, useState } from 'react'
import * as icons from 'lucide-react'
import { Check, Download, LayoutGrid, LoaderCircle, PackagePlus, RefreshCw, Search, ShieldCheck, Sparkles, X } from 'lucide-react'
import { orderedFeatureGroups, type FeatureStoreEntry } from '../../../shared/featureStore'
import { featureDefinitionApplies, featurePageApplies, featureProjectStudioId } from '../../../shared/featureApplicability'
import type { ProjectInfo, UiMode } from '../../../shared/types'
import { markFeaturesSeen, useFeatureStore } from '../useFeatureStore'
import { refreshFeaturePlugins, useFeaturePlugins } from '../featurePlugins'
import { appearsInMyExtensions, canSelectFeature, featureBundles, featureInstallPlan, isLocalFeatureEntry, isOfficialCatalogEntry, isStudioEntry, isSupportEntry } from '../featureInstallPlan'
import { useConfirmDialog } from './InteractionDialogs'
import CommunityBrowser from './CommunityBrowser'
import { LegacyExtensions } from './LegacyExtensions'
import { DetailDrawer } from './DetailDrawer'
import { FeatureStatusBadge, featureStatusLabels } from './FeatureStatusBadge'
import { useTabIndicator } from './useTabIndicator'
import type { PluginRecord } from '../../../shared/plugins'
import type { CommunityInstallation } from '../../../shared/community'
import './features-page.css'

const bytes = (value: number): string => value >= 1024 * 1024 ? `${(value / (1024 * 1024)).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB`
function status(entry: FeatureStoreEntry): string {
  if (entry.withdrawn) return '已下架，保留安装'
  if (entry.builtin && entry.available) return '内置'
  return entry.incompatible ?? (entry.state === 'error' ? '加载失败' : entry.state === 'dependency-missing' ? '缺少依赖' : entry.updateAvailable ? '可更新' : entry.state === 'ready' ? '已启用' : entry.state === 'disabled' ? '已停用' : '未安装')
}
function FeatureIcon({ entry }: { entry: FeatureStoreEntry }): React.JSX.Element {
  const name = entry.manifest?.views?.[0]?.icon
  const studioIcon = entry.id === 'studio-shader' ? icons.Sun : entry.id === 'studio-modpack' ? icons.Layers : entry.id === 'studio-server-plugin' ? icons.Server : icons.Blocks
  const Icon = isStudioEntry(entry) ? studioIcon : name ? (icons as unknown as Record<string, icons.LucideIcon>)[name] ?? icons.Package : icons.Package
  return <span className="feature-store-icon"><Icon size={22} /></span>
}

type FeatureTab = 'features' | 'studios' | 'custom' | 'community'
function versionLabel(entry: FeatureStoreEntry, view: FeatureTab): string {
  const catalogVersion = entry.release?.version
  if (catalogVersion && appearsInMyExtensions(entry)) return `本地 ${entry.version} · 官方 ${catalogVersion}`
  if (view === 'studios') return entry.builtin ? '随软件提供' : entry.release ? `${entry.release.version} · ${bytes(entry.release.size)}` : entry.version
  return `${entry.installed ? entry.version : entry.release?.version ?? entry.version}${entry.updateAvailable ? ` → ${entry.release!.version}` : ''}`
}

interface FeaturesPageProps {
  project: ProjectInfo | null
  uiMode: UiMode
  plugins: PluginRecord[]
  initialTab?: FeatureTab
  noticeRequest?: number
  tutorialActive?: boolean
  onOpen: (id: string) => void
  onSettings: (id: string) => void
}

export default function FeaturesPage({ project, uiMode, plugins, initialTab = 'features', noticeRequest = 0, tutorialActive = false, onOpen, onSettings }: FeaturesPageProps): React.JSX.Element {
  const store = useFeatureStore(), local = useFeaturePlugins()
  const [view, setView] = useState<FeatureTab>(initialTab)
  const tabIndicator = useTabIndicator<HTMLDivElement>(view, 'button[aria-selected="true"]')
  const [receipts, setReceipts] = useState<CommunityInstallation[] | null>(null)
  const [receiptRevision, setReceiptRevision] = useState(0)
  const [receiptError, setReceiptError] = useState('')
  const [legacySelection, setLegacySelection] = useState<string>()
  useEffect(() => {
    if (view !== 'custom') return
    let active = true
    void window.modmind.community.installedExtensions().then(rows => {
      if (active) { setReceipts(rows); setReceiptError('') }
    }).catch(() => { if (active) { setReceipts(null); setReceiptError('扩展来源暂时读不到') } })
    return () => { active = false }
  }, [view, plugins, local.records, receiptRevision])
  const communityNative = receipts && new Set(receipts.filter(row => row.kind !== 'legacy').map(row => row.packageId))
  const communityLegacy = receipts && new Set(receipts.filter(row => row.kind === 'legacy').map(row => row.packageId))
  const [category, setCategory] = useState<string | null>(null)
  const [seenThisVisit, setSeenThisVisit] = useState<ReadonlySet<string>>(() => new Set())
  const listRef = useRef<HTMLElement>(null)
  useEffect(() => { markFeaturesSeen([...seenThisVisit]) }, [seenThisVisit])
  const [filter, setFilter] = useState<'all' | 'installed' | 'updates' | 'withdrawn'>('all')
  const [query, setQuery] = useState(''), [bundleId, setBundleId] = useState('mod')
  const [selection, setSelection] = useState<string | null>(null), [showDetail, setShowDetail] = useState(false)
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState('')
  const [checked, setChecked] = useState<string[]>([])
  const [batch, setBatch] = useState<{ total: number; completed: number; running: boolean; failed: string[]; cancelled: boolean } | null>(null)
  const cancelBatch = useRef(false)
  const { confirm, dialog } = useConfirmDialog()
  const studioId = featureProjectStudioId(project)
  const lastNoticeRequest = useRef(noticeRequest)
  useEffect(() => {
    if (lastNoticeRequest.current === noticeRequest) return
    lastNoticeRequest.current = noticeRequest
    setView('features'); setCategory('上新与更新'); setFilter('all'); setQuery(''); setShowDetail(false)
  }, [noticeRequest])
  useEffect(() => {
    setCategory(null); setSelection(null); setShowDetail(false); setChecked([])
    setBundleId(featureBundles.find(bundle => bundle.studioId === studioId)?.id ?? 'mod')
    return () => { cancelBatch.current = true }
  }, [project?.path, studioId])

  // The catalogue always lists every workbench's features; scope only marks what the current one can open.
  const workbenchEntries = store.entries.filter(isOfficialCatalogEntry)
  const listed = workbenchEntries.filter(entry => !entry.withdrawn)
  const studios = listed.filter(isStudioEntry)
  const custom = store.entries.filter(appearsInMyExtensions)
  const search = query.trim().toLowerCase()
  const legacy = plugins.filter(({ manifest }) => [manifest.id, manifest.name, manifest.description].join(' ').toLowerCase().includes(search))
  const withdrawn = workbenchEntries.filter(entry => entry.withdrawn)
  const tabWithdrawn = withdrawn.filter(entry => view === 'studios' ? isStudioEntry(entry) : !isStudioEntry(entry))
  const tools = listed.filter(entry => !isStudioEntry(entry) && !isSupportEntry(entry))
  const supports = listed.filter(isSupportEntry)
  const groups = orderedFeatureGroups(tools)
  const bundles = featureBundles.filter(bundle => !project || bundle.ids.some(id => tools.some(entry => entry.id === id)))
  const bundle = bundles.find(value => value.id === bundleId) ?? bundles[0]
  const recommended = bundle ? tools.filter(entry => bundle.ids.includes(entry.id)) : []
  const newIds = new Set([...seenThisVisit, ...store.newIds])
  const notices = listed.filter(entry => newIds.has(entry.id) || entry.updateAvailable)
  const defaultCategory = notices.length && !tutorialActive ? '上新与更新' : '推荐组合'
  const activeCategory = category === null ? defaultCategory : ['上新与更新', '推荐组合', '全部功能', '支持组件', ...groups].includes(category) ? category : '全部功能'
  useEffect(() => {
    if (category === null && (store.checkedAt || store.cached)) setCategory(defaultCategory)
  }, [category, defaultCategory, store.checkedAt, store.cached])
  const activeFilter = filter === 'withdrawn' && !tabWithdrawn.length ? 'all' : filter
  const categoryEntries = view === 'studios' ? studios : activeCategory === '上新与更新' ? notices : activeCategory === '推荐组合' ? recommended : activeCategory === '支持组件' ? supports : activeCategory === '全部功能' ? tools : tools.filter(entry => entry.groups.includes(activeCategory))
  const scoped = view === 'custom' ? custom : activeFilter === 'withdrawn' ? tabWithdrawn : categoryEntries
  const matchesFilter = (entry: FeatureStoreEntry): boolean => activeFilter === 'all' || activeFilter === 'installed' && entry.installed || activeFilter === 'updates' && entry.updateAvailable || activeFilter === 'withdrawn' && Boolean(entry.withdrawn)
  const shown = scoped.filter(entry => matchesFilter(entry) && `${entry.id} ${entry.name} ${entry.description}`.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => view === 'studios' ? Number(Boolean(a.builtin)) - Number(Boolean(b.builtin)) || a.name.localeCompare(b.name, 'zh-CN') : Number(b.updateAvailable) - Number(a.updateAvailable) || a.name.localeCompare(b.name, 'zh-CN'))
  const unreadRows = shown.filter(entry => store.newIds.has(entry.id)).map(entry => entry.id).join(',')
  useEffect(() => {
    const list = listRef.current
    if (!list || !unreadRows || showDetail || (view !== 'features' && view !== 'studios')) return
    const observer = new IntersectionObserver(records => {
      if (document.visibilityState !== 'visible') return
      const visible = records.flatMap(({ target, intersectionRatio }) => {
        const id = (target as HTMLElement).dataset.unseenFeature
        return id && intersectionRatio >= 0.5 ? [id] : []
      })
      if (visible.length) setSeenThisVisit(previous => new Set([...previous, ...visible]))
    }, { root: list, threshold: 0.5 })
    const observeRows = () => {
      observer.disconnect()
      if (document.visibilityState === 'visible') list.querySelectorAll('[data-unseen-feature]').forEach(row => observer.observe(row))
    }
    observeRows()
    document.addEventListener('visibilitychange', observeRows)
    return () => { observer.disconnect(); document.removeEventListener('visibilitychange', observeRows) }
  }, [view, unreadRows, showDetail])
  const selected = shown.find(entry => entry.id === selection)
  const loading = Boolean(store.job && ['downloading', 'installing'].includes(store.job.phase))
  const locked = busy || loading
  const pending = checked.filter(id => store.entries.some(entry => entry.id === id && canSelectFeature(entry)))
  const plan = featureInstallPlan(store.entries, pending)
  const recommendationPlan = featureInstallPlan(store.entries, recommended.filter(canSelectFeature).map(entry => entry.id))
  const selectables = shown.filter(canSelectFeature)
  const allChecked = selectables.length > 0 && selectables.every(entry => pending.includes(entry.id))
  const toggle = (id: string): void => setChecked(values => values.includes(id) ? values.filter(value => value !== id) : [...values, id])
  const run = async (operation: () => Promise<unknown>): Promise<void> => {
    setBusy(true); setNotice('')
    try { await operation(); await refreshFeaturePlugins(); setReceiptRevision(value => value + 1) }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
    finally { setBusy(false) }
  }
  const refreshCatalog = async (): Promise<void> => {
    setNotice('')
    try { await window.modmind.featurePlugins.refreshStore() }
    catch (error) { setNotice(error instanceof Error ? error.message : String(error)) }
  }
  const install = (entry: FeatureStoreEntry): void => { void run(async () => {
    if (entry.installed && entry.available && entry.updateAvailable && !await confirm({ title: `更新${entry.name}？`, message: '请先保存正在编辑的内容。更新会保留已保存的项目文件和设置。', confirmLabel: '更新功能' })) return
    await window.modmind.featurePlugins.installOfficial(entry.id)
  }) }
  const installBatch = (): void => { void run(async () => {
    if (!pending.length || plan.error) return
    if (pending.some(id => store.entries.some(entry => entry.id === id && entry.updateAvailable)) && !await confirm({ title: `安装或更新 ${pending.length} 项功能？`, message: '请先保存正在编辑的内容。已保存的项目文件和设置会保留。', confirmLabel: '开始安装' })) return
    cancelBatch.current = false
    const progress = { total: pending.length, completed: 0, running: true, failed: [] as string[], cancelled: false }
    setBatch({ ...progress })
    for (const id of pending) {
      if (cancelBatch.current) break
      try {
        const current = (await window.modmind.featurePlugins.store()).entries.find(entry => entry.id === id)
        if (!current) throw new Error('功能已从目录移除')
        if (current.installed && !current.enabled && !current.error && !current.updateAvailable) await window.modmind.featurePlugins.setEnabled(id, true)
        else if (!current.available || current.updateAvailable) await window.modmind.featurePlugins.installOfficial(id)
        setChecked(values => values.filter(value => value !== id))
      } catch (error) {
        if (!cancelBatch.current) { progress.failed.push(id); setNotice(`${store.entries.find(entry => entry.id === id)?.name ?? id}：${error instanceof Error ? error.message : String(error)}`) }
      }
      progress.completed++
      setBatch({ ...progress, failed: [...progress.failed] })
    }
    setBatch({ ...progress, running: false, cancelled: cancelBatch.current })
  }) }
  const stopBatch = (): void => { cancelBatch.current = true; void window.modmind.featurePlugins.cancelDownload().catch(error => setNotice(String(error))) }
  const change = (entry: FeatureStoreEntry, remove: boolean): void => { void run(async () => {
    if (!await confirm({ title: `${remove ? '卸载' : '停用'}${entry.name}？`, message: '请先保存正在编辑的内容。已保存的项目文件与功能设置会保留。', confirmLabel: remove ? '卸载功能' : '停用功能', tone: remove ? 'danger' : 'default' })) return
    await (remove ? window.modmind.featurePlugins.uninstall(entry.id) : window.modmind.featurePlugins.setEnabled(entry.id, false))
  }) }
  const openPage = (entry: FeatureStoreEntry): string | undefined => local.modules[entry.id]?.pages.find(page => featurePageApplies(page, project, uiMode))?.id
  const settingsSection = (entry: FeatureStoreEntry): string | undefined => local.modules[entry.id]?.settings?.find(section => featurePageApplies(section, project, uiMode))?.id
  const updateFromFile = (id: string): void => { void run(() => window.modmind.featurePlugins.install(id)) }
  const primary = (entry: FeatureStoreEntry, prominent = false): React.JSX.Element => {
    const className = prominent && !pending.length && !batch?.running ? 'primary-button compact' : 'secondary-button compact'
    if (entry.builtin) return <span className="feature-installed"><Check size={13} />{entry.available ? '内置' : '请修复软件安装'}</span>
    const page = entry.available ? openPage(entry) : undefined
    if (view === 'custom' && prominent) return <button className="primary-button compact" disabled={locked} onClick={() => updateFromFile(entry.id)}><PackagePlus size={14} />从文件更新</button>
    if (page) return <div className="feature-open-actions"><button className={className} onClick={() => onOpen(page)}>打开</button>{view !== 'custom' && entry.updateAvailable && <button className="icon-button" title={`更新至 ${entry.release?.version}`} aria-label={`更新${entry.name}`} disabled={locked} onClick={() => install(entry)}><Download size={14} /></button>}</div>
    if (entry.available && !entry.updateAvailable) return <span className="feature-installed"><Check size={13} />{entry.withdrawn ? '已下架，保留安装' : !project || featureDefinitionApplies(entry.manifest, project) ? '已安装' : '其他工作台'}</span>
    if (entry.installed && !entry.enabled && !entry.updateAvailable && !entry.error) return <button className={className} disabled={locked} onClick={() => void run(() => window.modmind.featurePlugins.setEnabled(entry.id, true))}>启用</button>
    if (entry.installed && !entry.release || view === 'custom') return <button className={className} disabled={locked} onClick={() => updateFromFile(entry.id)}>从文件修复</button>
    return <button className={className} disabled={locked || !entry.release || Boolean(entry.incompatible)} onClick={() => install(entry)} title={entry.incompatible ?? (!entry.release ? '官方功能源尚未发布此安装包' : undefined)}>{prominent && <Download size={14} />}{entry.updateAvailable ? prominent ? `更新至 ${entry.release!.version}` : '更新' : entry.installed ? '修复' : '安装'}</button>
  }
  const dependencies = (selected?.release?.dependencies ?? selected?.manifest?.dependencies ?? []).map(id => store.entries.find(entry => entry.id === id)).filter((entry): entry is FeatureStoreEntry => Boolean(entry))
  const missingDependencies = (selected?.manifest?.dependencies ?? selected?.release?.dependencies ?? []).filter(id => !store.entries.some(entry => entry.id === id))
  const statusFilters: Array<['all' | 'installed' | 'updates' | 'withdrawn', string]> = [['all', '全部'], ['installed', '已安装'], ['updates', '可更新'], ...(tabWithdrawn.length ? [['withdrawn', '已下架'] as ['withdrawn', string]] : [])]
  const error = notice || store.error
  const officialTab = view === 'features' || view === 'studios'
  const activeJob = store.job && ['downloading', 'installing', 'error'].includes(store.job.phase) ? store.job : undefined
  const showSelectionBar = Boolean(batch?.running) || pending.length > 0 && (!activeJob || tutorialActive && activeJob.phase === 'error')
  const changeView = (next: FeatureTab): void => { setView(next); setLegacySelection(undefined); setNotice(''); setFilter('all'); setQuery(''); setSelection(null); setShowDetail(false); setChecked([]) }
  const openEntry = (entry: FeatureStoreEntry, preferCustom: boolean): void => {
    const openInCustom = !isOfficialCatalogEntry(entry) || (preferCustom && appearsInMyExtensions(entry))
    changeView(openInCustom ? 'custom' : isStudioEntry(entry) ? 'studios' : 'features')
    setCategory(isSupportEntry(entry) ? '支持组件' : '全部功能')
    if (entry.withdrawn && !openInCustom) setFilter('withdrawn')
    setSelection(entry.id)
    setShowDetail(true)
  }
  const manageCommunity = (item: CommunityInstallation): void => {
    const entry = item.kind !== 'legacy' && store.entries.find(value => value.id === item.packageId)
    if (entry) { openEntry(entry, true); return }
    changeView('custom')
    if (item.kind === 'legacy') {
      if (plugins.some(plugin => plugin.manifest.id === item.packageId && plugin.scope === 'project')) {
        setNotice('当前项目有一个同 ID 的项目级扩展。切换项目后可管理全局安装的社区版本。')
      } else setLegacySelection(item.packageId)
    }
    else { setSelection(item.packageId); setShowDetail(true) }
  }
  const hasResults = shown.length > 0 || view === 'custom' && legacy.length > 0
  const emptyText = view === 'custom' ? search ? '没有匹配的扩展' : '还没有安装扩展'
    : view === 'features' && activeCategory === '上新与更新' && !notices.length ? '已看完上新，已安装的功能都是最新版'
    : '没有符合条件的' + (view === 'studios' ? '工作台' : '功能')
  const rows = !hasResults && officialTab && !store.checkedAt && !store.cached
    ? <div className="feature-store-empty" role="status">{store.error ? '功能目录暂不可用，请重试' : '正在读取功能目录…'}</div>
    : !hasResults ? <div className="feature-store-empty" role="status">{emptyText}
      {(query || filter !== 'all') && <button className="secondary-button compact" onClick={() => { setQuery(''); setFilter('all'); setCategory('全部功能') }}>清除筛选</button>}
    </div> : <div className={view === 'studios' ? 'feature-studio-grid' : undefined}>{shown.map(entry => {
      const badge = entry.updateAvailable ? 'update' : view !== 'custom' && newIds.has(entry.id) ? 'new' : undefined
      return <article data-onboarding-feature={entry.id} data-unseen-feature={store.newIds.has(entry.id) ? entry.id : undefined} className={`feature-store-row${view === 'studios' ? ' feature-studio-card' : ''}${selected?.id === entry.id ? ' selected' : ''}${pending.includes(entry.id) ? ' checked' : ''}`} key={entry.id}>
          {view === 'features' && <input className="feature-row-checkbox" type="checkbox" aria-label={`选择${entry.name}`} disabled={!canSelectFeature(entry)} checked={pending.includes(entry.id)} onChange={() => toggle(entry.id)} />}
          <button className="feature-store-select" aria-label={`查看${entry.name}`} aria-description={badge && featureStatusLabels[badge]} aria-pressed={selected?.id === entry.id} onClick={() => { setSelection(entry.id); setShowDetail(true) }}>
            <FeatureIcon entry={entry} />
            <span className="feature-store-copy">
              <span className="feature-store-name">
                {entry.name}{badge && <FeatureStatusBadge kind={badge} />}
                {view === 'studios' && <small className="feature-studio-kind">{entry.builtin ? '内置' : '扩展工作台'}</small>}
              </span>
              <span className="feature-store-description">{entry.description}</span>
              <span className="feature-store-meta">{view === 'custom' && communityNative && (communityNative.has(entry.id) ? '来自社区 · ' : '本地导入 · ')}{versionLabel(entry, view)}</span>
            </span>
          </button>
          <div className="feature-store-row-action">{primary(entry)}{view === 'features' && <span>{entry.withdrawn ? entry.enabled ? '已启用' : '已停用' : entry.incompatible ? '不兼容' : entry.available ? '已就绪' : entry.release ? bytes(entry.release.size) : status(entry)}</span>}</div>
        </article>
    })}</div>
  return <div className={`features-page${view === 'studios' ? ' feature-studios-view' : view === 'custom' ? ' feature-custom-view' : ''}`}>
    <h1 className="visually-hidden">功能与下载</h1>
    <header className="feature-store-topbar">
      <div className="feature-store-navigation">
        <div
          ref={tabIndicator.containerRef}
          className="feature-store-tabs mm-tab-bar"
          data-tab-indicator={tabIndicator.ready ? 'ready' : undefined}
          role="tablist"
          aria-label="功能与下载"
          onKeyDown={event => {
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
          const index = tabs.indexOf(event.target as HTMLButtonElement)
          if (index < 0) return
          const next = { ArrowRight: (index + 1) % tabs.length, ArrowLeft: (index + tabs.length - 1) % tabs.length, Home: 0, End: tabs.length - 1 }[event.key]
          if (next === undefined) return
          event.preventDefault()
          tabs[next].focus()
          tabs[next].click()
        }}>
          <button data-onboarding="features-tab" role="tab" tabIndex={view === 'features' ? 0 : -1} aria-selected={view === 'features'} onClick={() => changeView('features')}><LayoutGrid size={16} />功能<span>{tools.length}</span></button>
          <button data-onboarding="studios-tab" role="tab" tabIndex={view === 'studios' ? 0 : -1} aria-selected={view === 'studios'} onClick={() => changeView('studios')}><icons.PanelsTopLeft size={16} />工作台<span>{studios.length}</span></button>
          <button role="tab" tabIndex={view === 'custom' ? 0 : -1} aria-selected={view === 'custom'} onClick={() => changeView('custom')}><icons.Puzzle size={16} />我的扩展</button>
          <button role="tab" tabIndex={view === 'community' ? 0 : -1} aria-selected={view === 'community'} onClick={() => changeView('community')}><icons.Globe2 size={16} />社区</button>
          <span ref={tabIndicator.indicatorRef} className="mm-tab-indicator" aria-hidden="true" />
        </div>
      </div>
      {view !== 'community' && <label className="feature-store-search"><Search size={15} /><input data-onboarding="feature-search" aria-label={view === 'custom' ? '搜索我的扩展' : '搜索功能'} placeholder={view === 'custom' ? '搜索扩展名称或 ID' : view === 'studios' ? '搜索工作台' : '搜索功能'} value={query} onChange={event => { setQuery(event.target.value); setShowDetail(false) }} />{query && <button className="icon-button" aria-label="清除搜索" onClick={() => setQuery('')}><X size={13} /></button>}</label>}
      {officialTab && <button className="secondary-button compact" disabled={store.checking} onClick={() => void refreshCatalog()}><RefreshCw size={14} className={store.checking ? 'spin' : ''} />{store.checking ? '正在检查' : '检查更新'}</button>}
    </header>
    {view === 'community' ? <CommunityBrowser onManage={manageCommunity} /> : <>
    {view === 'custom' && receiptError && <div className="feature-store-notice" role="alert">{receiptError}<button onClick={() => setReceiptRevision(value => value + 1)}>重试</button></div>}
    {error && (view !== 'custom' || notice) && <div className="feature-store-notice" role="alert"><span>{error}</span><button disabled={!notice && store.checking} onClick={() => notice ? setNotice('') : void refreshCatalog()}>{notice ? '关闭' : '重试'}</button></div>}
    {view !== 'custom' && tabWithdrawn.length > 0 && <div className="feature-withdrawn-notice" role="status"><span>{tabWithdrawn.length} 项已安装功能已从官方目录下架。当前版本保留，可自行卸载。</span><button onClick={() => { changeView(view); setCategory('全部功能'); setFilter('withdrawn') }}>查看已下架功能</button></div>}
    <div className={`feature-store-body${showDetail && selected ? ' detail-active' : ''}`}>
      {view === 'features' && <nav className="feature-store-categories" aria-label="功能分类">
        {(notices.length > 0 || activeCategory === '上新与更新') && <button className={activeCategory === '上新与更新' ? 'active' : ''} aria-pressed={activeCategory === '上新与更新'} onClick={() => { setCategory('上新与更新'); setFilter('all'); setQuery(''); setShowDetail(false) }}><icons.Bell size={15} /><span>上新与更新</span><small>{notices.length}</small></button>}
        <button data-onboarding="recommended-features" className={activeCategory === '推荐组合' ? 'active' : ''} aria-pressed={activeCategory === '推荐组合'} onClick={() => { setCategory('推荐组合'); setShowDetail(false) }}><Sparkles size={15} /><span>推荐组合</span></button>
        <button data-onboarding="all-features" className={activeCategory === '全部功能' ? 'active' : ''} aria-pressed={activeCategory === '全部功能'} onClick={() => { setCategory('全部功能'); setShowDetail(false) }}><LayoutGrid size={15} /><span>全部功能</span><small>{tools.length}</small></button>
        <span className="feature-category-caption">分类</span>
        {groups.map(group => <button key={group} aria-pressed={activeCategory === group} className={activeCategory === group ? 'active' : ''} onClick={() => { setCategory(group); setShowDetail(false) }}><span>{group}</span><small>{tools.filter(entry => entry.groups.includes(group)).length}</small></button>)}
        <button className={`feature-support-category${activeCategory === '支持组件' ? ' active' : ''}`} aria-pressed={activeCategory === '支持组件'} onClick={() => { setCategory('支持组件'); setShowDetail(false) }}><icons.Settings2 size={14} /><span>支持组件</span><small>{supports.length}</small></button>
      </nav>}
      <section ref={listRef} className="feature-store-list" aria-label={view === 'custom' ? '我的扩展列表' : view === 'studios' ? '工作台列表' : '功能列表'}>
        {view === 'features' && activeCategory === '推荐组合' && bundle && <div data-onboarding-bundle={bundle.id} className="feature-bundle-band">
          <div className="feature-bundle-heading"><Sparkles size={17} /><strong>推荐安装</strong></div>
          <div className="feature-bundle-picker" role="group" aria-label="推荐组合">{bundles.map(value => <button data-onboarding-bundle-option={value.id} key={value.id} aria-pressed={bundle.id === value.id} onClick={() => { setBundleId(value.id); setSelection(null); setShowDetail(false); setChecked([]) }}>{value.name}</button>)}</div>
          <div className="feature-bundle-summary"><span>{recommended.length} 项功能 · {recommended.filter(entry => entry.available).length} 项已就绪 · {recommendationPlan.error ? '部分组件暂不可用' : `${bytes(recommendationPlan.bytes)}（含依赖）`}</span><button data-onboarding="bundle-select" className="secondary-button compact" disabled={!recommended.some(canSelectFeature)} onClick={() => setChecked(recommended.filter(canSelectFeature).map(entry => entry.id))}>选择组合</button></div>
        </div>}
        {view !== 'custom' && <><div className="feature-list-controls">
          <div data-onboarding="feature-filters" className="feature-store-filters" role="group" aria-label="功能状态">{statusFilters.map(([id, label]) => <button data-onboarding-filter={id} key={id} aria-pressed={activeFilter === id} className={activeFilter === id ? 'active' : ''} onClick={() => { setFilter(id); setShowDetail(false) }}>{label}<span>{id === 'withdrawn' ? tabWithdrawn.length : categoryEntries.filter(entry => id === 'all' || id === 'installed' && entry.installed || id === 'updates' && entry.updateAvailable).length}</span></button>)}</div>
        </div>
        {view === 'studios' ? <div className="feature-store-list-heading"><strong>选择你的创作工作台</strong><span>{studios.filter(entry => entry.builtin).length} 个内置 · {studios.filter(entry => !entry.builtin).length} 个扩展</span></div> : <div className="feature-store-list-heading"><label className="feature-select-all"><input type="checkbox" aria-label="选择当前列表" checked={allChecked} disabled={!selectables.length} onChange={() => setChecked(values => allChecked ? values.filter(id => !selectables.some(entry => entry.id === id)) : [...new Set([...values, ...selectables.map(entry => entry.id)])])} /><span>{activeCategory === '推荐组合' ? bundle?.name ?? '推荐组合' : activeCategory}</span></label><span>{shown.length} 项</span></div>}
        </>}
        {view === 'custom' ? <LegacyExtensions plugins={legacy} total={custom.length + plugins.length} locked={locked} selectedId={legacySelection}
          communityIds={communityLegacy} onRefresh={() => setReceiptRevision(value => value + 1)} onOpenPanel={id => onOpen('plugin:' + id)}
          confirmDelete={(id, name) => confirm({ title: '永久删除插件“' + name + '”？', message: '将删除插件目录及全部源码（' + id + '），此操作无法撤销', confirmLabel: '永久删除', tone: 'danger' })}>
          {rows}
        </LegacyExtensions> : rows}
      </section>
      <DetailDrawer data-onboarding-detail={selected?.id} className="feature-store-detail" aria-label="功能详情" open={showDetail && Boolean(selected)} itemId={selected?.id} closeOnboardingId="close-feature-detail" onDismiss={() => setShowDetail(false)} onClose={event => { if (!event.currentTarget.open) setShowDetail(false) }}>{selected && <>
        <div className="feature-store-detail-heading"><FeatureIcon entry={selected} /><div><h2>{selected.name}</h2><span><ShieldCheck size={12} />{selected.builtin ? 'ModMind 内置工作台' : !isLocalFeatureEntry(selected) ? 'ModMind 官方' : officialTab ? '官方目录 · 已安装本地版本' : communityNative?.has(selected.id) ? '来自社区' : communityNative ? '本地导入' : '已安装扩展'}</span></div></div>
        <p className="feature-store-intro">{selected.description}</p>
        <div data-onboarding="feature-primary" className="feature-store-primary">{primary(selected, true)}</div>
        {isStudioEntry(selected) && <section className="feature-studio-recommendation"><h3>配套工具</h3><div className="feature-store-tags">{featureBundles.find(value => value.studioId === selected.manifest?.studios?.[0]?.id || value.id === 'shader' && selected.id === 'studio-shader')?.ids.map(id => store.entries.find(entry => entry.id === id)).filter((entry): entry is FeatureStoreEntry => Boolean(entry)).map(entry => <span key={entry.id}>{entry.name}</span>)}</div>{featureBundles.some(value => value.studioId === selected.manifest?.studios?.[0]?.id || value.id === 'shader' && selected.id === 'studio-shader') ? <button className="secondary-button compact" onClick={() => { const preset = featureBundles.find(value => value.studioId === selected.manifest?.studios?.[0]?.id || value.id === 'shader' && selected.id === 'studio-shader')!; setView('features'); setBundleId(preset.id); setCategory('推荐组合'); setFilter('all'); setQuery(''); setSelection(null); setShowDetail(false) }}>查看推荐组合<icons.ArrowRight size={14} /></button> : <p>此工作台尚未提供推荐组合。</p>}</section>}
        <dl className="feature-store-metadata">
          <div><dt>已安装版本</dt><dd>{selected.installed ? selected.version : '未安装'}</dd></div>
          {view !== 'custom' && (selected.builtin || selected.release) && <div><dt>下载大小</dt><dd>{selected.release ? bytes(selected.release.size) : '随软件提供'}</dd></div>}
          <div><dt>当前状态</dt><dd>{status(selected)}</dd></div>
          <div><dt>功能 ID</dt><dd>{selected.id}</dd></div>
        </dl>
        {selected.withdrawn && <p className="feature-withdrawn-detail">此功能已从官方目录下架。已安装版本继续保留；是否卸载由你决定。</p>}{selected.error && <p className="feature-store-inline-error" role="alert">{selected.error}</p>}
        {view !== 'custom' && selected.release && <section><h3>本次更新</h3><div className="feature-store-release-meta">{selected.release.version}<time>{new Date(selected.release.publishedAt).toLocaleDateString('zh-CN')}</time></div>{selected.release.changelog.length ? <ul>{selected.release.changelog.map((line, index) => <li key={index}>{line}</li>)}</ul> : <p>此版本未提供更新说明。</p>}</section>}
        <section><h3>{isStudioEntry(selected) ? '支持平台' : '可以在哪里使用'}</h3><div className="feature-store-tags">{(selected.manifest?.studioIds ?? []).map(id => <span key={id}>{store.entries.flatMap(entry => entry.manifest?.studios ?? []).find(studio => studio.id === id)?.name ?? id}</span>)}{isStudioEntry(selected) ? selected.manifest?.studios?.flatMap(studio => studio.loaders).map(loader => <span key={loader}>{loader}</span>) ?? <span>安装后读取平台信息</span> : <>{(selected.manifest?.views ?? []).map(page => <span key={page.id}>{page.label}</span>)}{selected.manifest?.tools?.length ? <span>工作台 AI</span> : null}{selected.manifest?.actions?.some(action => action.surfaces?.includes('inspiration')) ? <span>灵感台</span> : null}</>}</div></section>
        <section><h3>所需组件</h3>{missingDependencies.length > 0 && <p className="feature-store-inline-error">缺少组件：{missingDependencies.join('、')}。请导入对应安装包。</p>}{dependencies.length ? <ul className="feature-store-dependencies">{dependencies.map(entry => <li key={entry.id}><button onClick={() => openEntry(entry, view === 'custom')}>{entry.name}</button><span>{entry.available ? '已就绪' : view === 'custom' ? entry.release ? '可在功能目录安装' : '需导入安装包' : '安装时自动下载'}</span></li>)}</ul> : !missingDependencies.length ? <p>无需额外下载</p> : null}</section>
        {selected.installed && !selected.builtin && <div className="feature-store-maintenance">{officialTab && isLocalFeatureEntry(selected) && <button disabled={locked} onClick={() => updateFromFile(selected.id)}>从文件更新</button>}{settingsSection(selected) && <button onClick={() => onSettings(settingsSection(selected)!)}>功能设置</button>}<button disabled={locked} onClick={() => selected.enabled ? change(selected, false) : void run(() => window.modmind.featurePlugins.setEnabled(selected.id, true))}>{selected.enabled ? '停用' : '启用'}</button><button className="feature-uninstall" disabled={locked} onClick={() => change(selected, true)}>卸载</button></div>}
      </>}</DetailDrawer>
    </div></>}
    {showSelectionBar && <div data-onboarding="feature-batch" data-onboarding-pending={pending.join(',')} data-onboarding-running={Boolean(batch?.running)} data-onboarding-completed={batch?.completed ?? 0} data-onboarding-total={batch?.total ?? 0} className={`feature-selection-bar${pending.length ? ' has-selection' : ''}`} aria-live="polite">
      {batch?.running ? <><span><LoaderCircle size={15} className="spin" />正在处理 {batch.completed + 1} / {batch.total} 项</span><button className="secondary-button compact" onClick={stopBatch}>取消剩余</button></> : <><div className="feature-selection-summary"><strong>已选 {pending.length} 项</strong><span>{plan.error ?? `${bytes(plan.bytes)}${plan.dependencies.length ? ` · 含 ${plan.dependencies.length} 个依赖组件` : ''}`}</span></div><button className="feature-clear-selection" onClick={() => setChecked([])}>清除选择</button><button data-onboarding="bundle-install" className="primary-button compact" disabled={locked || Boolean(plan.error)} onClick={installBatch}><Download size={14} />{filter === 'updates' ? '更新所选' : '安装所选'}</button></>}
    </div>}
    {activeJob && officialTab && !batch?.running && <div data-onboarding="feature-job" className={`feature-store-job ${activeJob.phase}`} role="status"><span>{loading ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}<strong>{activeJob.name}</strong>{activeJob.phase === 'downloading' ? `下载中 ${bytes(activeJob.downloaded)}${activeJob.total ? ` / ${bytes(activeJob.total)}` : ''}` : activeJob.phase === 'installing' ? '正在校验并安装' : activeJob.message}</span>{activeJob.phase === 'downloading' && <button onClick={() => void window.modmind.featurePlugins.cancelDownload()}>取消</button>}{activeJob.phase === 'error' && <button disabled={busy} onClick={() => void run(() => window.modmind.featurePlugins.installOfficial(activeJob.id))}>重试</button>}</div>}
    {dialog}
  </div>
}
