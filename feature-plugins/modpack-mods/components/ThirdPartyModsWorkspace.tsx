import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, ChevronLeft, ChevronRight, Search, ShieldCheck } from 'lucide-react'
import { reportClientFailure } from '../../../src/renderer/src/lib/clientFailure'
import { isJavaLoader } from '../../../src/shared/projectPlatform'
import type { ModpackDependencyReport } from '../../../src/shared/modpackDependencies'
import type { McmodManualRequirement, McmodSearchResult, ModpackCatalogCategory, ModpackCatalogSort, ModpackManifest, ModpackSearchHit, ModpackSearchResponse, ProjectInfo } from '../../../src/shared/types'
import { CatalogIcon, catalogAlias, hitKey, providerLabels, type CatalogHit } from './catalogDisplay'
import CatalogDetail from './CatalogDetail'
import './modpack-catalog.css'

type Provider = ModpackSearchHit['provider']
type AutomaticProvider = Exclude<Provider, 'mcmod'>
type Source = { loading: boolean; data?: ModpackSearchResponse; error?: string }
type Filter = { query: string; provider: 'all' | Provider; category: '' | ModpackCatalogCategory; sort: '' | ModpackCatalogSort; page: number }
type Installed = { versionId: string; versionName: string; status: 'installed' | 'review' }
type LockIdentity = { provider: Provider; projectId: string; versionId: string; versionName: string }
type LockEntry = LockIdentity & { aliases?: LockIdentity[]; fileName: string; sha256: string; size: number }
export type InstalledMods = Map<string, Installed>

const PAGE_SIZE = 20
const CATALOG_FRESH_MS = 5 * 60_000
const CATALOG_OFFLINE_MS = 7 * 24 * 60 * 60_000
const initialFilter: Filter = { query: '', provider: 'all', category: '', sort: '', page: 0 }
const categories: Array<[ModpackCatalogCategory, string]> = [
  ['optimization', '性能优化'], ['utility', '实用工具'], ['technology', '科技'], ['magic', '魔法'],
  ['adventure', '冒险'], ['worldgen', '世界生成'], ['decoration', '装饰'], ['library', '前置库']
]
const cacheKey = 'modmind.modpack.catalog.pages.v1'
type CatalogPageCache = Array<{ key: string; time: number; data: ModpackSearchResponse }>

function catalogPages(): CatalogPageCache {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(cacheKey) ?? '[]')
    return Array.isArray(data) ? data.filter(entry => entry && typeof entry.key === 'string' && typeof entry.time === 'number' && Array.isArray(entry.data?.hits)) : []
  } catch { return [] }
}

function rememberPage(key: string, data: ModpackSearchResponse) {
  if (data.error) return
  try {
    const pages = catalogPages().filter(entry => entry.key !== key).slice(0, 31)
    localStorage.setItem(cacheKey, JSON.stringify([{ key, time: Date.now(), data }, ...pages]))
  } catch { /* Local storage can be unavailable; the online catalog still works. */ }
}

const count = new Intl.NumberFormat('zh-CN', { notation: 'compact' })
const errorText = (error: unknown) => reportClientFailure(error)
const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

function fromMcmod(item: McmodSearchResult): CatalogHit {
  return { ...item, provider: 'mcmod', slug: item.projectId, projectUrl: item.pageUrl, downloads: 0, clientSide: 'unknown', serverSide: 'unknown' }
}

function localize(hit: ModpackSearchHit, translations: McmodSearchResult[]): CatalogHit {
  if (hit.provider === 'mcmod') return hit
  const curated = catalogAlias(hit.slug, hit.name)
  const keys = new Set([normalize(hit.slug), normalize(hit.name)])
  const matches = translations.filter(item => item.englishName && keys.has(normalize(item.englishName)))
  const translated = matches.length === 1 ? matches[0].name.replace(/\s*\([^)]*\)\s*$/, '').trim() : undefined
  const localized = curated?.title ?? translated
  return localized && localized !== hit.name ? { ...hit, localized, original: hit.name } : hit
}


function installedIndex(manifest: ModpackManifest | undefined, entries: LockEntry[]): InstalledMods {
  const files = new Map(manifest?.mods.map(file => [file.fileName.toLowerCase(), file]))
  const indexed: InstalledMods = new Map()
  for (const entry of entries) {
    const local = files.get(entry.fileName.toLowerCase())
    const status = local?.sha256 === entry.sha256 && local.size === entry.size ? 'installed' : 'review'
    for (const identity of [entry, ...(entry.aliases ?? [])]) indexed.set(hitKey(identity), { versionId: identity.versionId, versionName: identity.versionName, status })
  }
  return indexed
}

export default function ThirdPartyModsWorkspace({ project, visible }: { project: ProjectInfo; visible: boolean }): React.JSX.Element {
  if (!isJavaLoader(project.loader)) return <div className="catalog-empty">在线模组下载适用于 Java 整合包</div>
  return <ModCatalog project={project} visible={visible} />
}

function ModCatalog({ project, visible }: { project: ProjectInfo; visible: boolean }): React.JSX.Element {
  const [draft, setDraft] = useState('')
  const [filter, setFilter] = useState(initialFilter)
  const [providers, setProviders] = useState<AutomaticProvider[]>(['modrinth'])
  const [sources, setSources] = useState<Partial<Record<Provider, Source>>>({})
  const [translations, setTranslations] = useState<McmodSearchResult[]>([])
  const [manifest, setManifest] = useState<ModpackManifest>()
  const [lock, setLock] = useState<LockEntry[]>([])
  const [inventoryError, setInventoryError] = useState('')
  const [manual, setManual] = useState<McmodManualRequirement[]>([])
  const [scanned, setScanned] = useState<ModpackDependencyReport>()
  const [scanning, setScanning] = useState(false)
  const [scanError, setScanError] = useState('')
  const [selected, setSelected] = useState<CatalogHit>()
  const [transferring, setTransferring] = useState(false)
  const [feedback, setFeedback] = useState('')
  const started = useRef(false)
  const searchInput = useRef<HTMLInputElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<HTMLButtonElement | null>(null)
  const searches = useRef(0)
  const previousFilter = useRef('')
  const visits = useRef(new Map<Provider, { key: string; expires: number }>())
  const mcmodPages = useRef(new Map<string, { expires: number; hits: McmodSearchResult[] }>())
  const sourceRequests = useRef<Partial<Record<AutomaticProvider, number>>>({})
  const onlineAlias = useRef<{ original: string; translated: string } | undefined>(undefined)
  const inventoryRequest = useRef(0)
  const scanRequest = useRef(0)
  const detailTitle = useRef<HTMLHeadingElement>(null)
  const installed = useMemo(() => installedIndex(manifest, lock), [manifest, lock])

  async function readInventory(scan: boolean) {
    const request = ++inventoryRequest.current
    setInventoryError('')
    const inventory = await Promise.allSettled([window.modmind.modpack.readModsManifest(), window.modmind.modpack.readLock(), window.modmind.modpack.listManualMods()])
    if (request !== inventoryRequest.current) return
    const [saved, locked, requirements] = inventory
    if (saved.status === 'fulfilled') setManifest(saved.value)
    if (locked.status === 'fulfilled') {
      const value = locked.value as { mods?: LockEntry[] } | null
      setLock(value?.mods ?? [])
    }
    if (requirements.status === 'fulfilled') setManual(requirements.value)
    const errors = inventory.flatMap(result => result.status === 'rejected' ? [errorText(result.reason)] : [])
    if (errors.length) setInventoryError([...new Set(errors)].join('。'))
    if (!scan) return
    try {
      const refreshed = await window.modmind.modpack.refreshMods()
      if (request === inventoryRequest.current) setManifest(refreshed)
    } catch (error) {
      if (request === inventoryRequest.current) setInventoryError(errorText(error))
    }
  }

  useEffect(() => {
    if (!visible || started.current) return
    started.current = true
    void readInventory(true)
    void window.modmind.modpack.providers().then(result => {
      if (result.length) setProviders(result.map(provider => provider.id))
    }).catch(errorText)
  }, [visible])

  useEffect(() => window.modmind.modpack.onModsChanged(path => {
    if (path !== project.path || !started.current) return
    setScanned(undefined)
    setScanError('')
    void readInventory(false)
  }), [project.path])

  const automatic = filter.provider === 'mcmod' ? [] : filter.provider === 'all' ? providers : [filter.provider]
  const activeSources: Provider[] = [...automatic, ...(filter.provider === 'mcmod' || filter.provider === 'all' && filter.query && !filter.category && filter.page === 0 ? ['mcmod' as const] : [])]
  const alias = catalogAlias(filter.query)
  const upstreamQuery = alias?.original ?? (onlineAlias.current?.original === filter.query ? onlineAlias.current.translated : filter.query)
  const sourceList = activeSources.join(',')

  async function loadAutomatic(provider: AutomaticProvider, request: number, query: string, refresh: boolean) {
    if (request !== searches.current) return
    const key = JSON.stringify([project.minecraftVersion, project.loader, provider, query, filter.page, filter.category, filter.sort])
    const previous = visits.current.get(provider)
    if (!refresh && previous?.key === key && previous.expires > Date.now()) return
    const visit = { key, expires: Infinity }
    visits.current.set(provider, visit)
    const sourceRequest = (sourceRequests.current[provider] ?? 0) + 1
    sourceRequests.current[provider] = sourceRequest
    const currentRequest = () => request === searches.current && sourceRequests.current[provider] === sourceRequest
    const cached = catalogPages().find(entry => entry.key === key && Date.now() - entry.time < CATALOG_OFFLINE_MS)
    const saved = cached?.data
    if (!refresh && cached && Date.now() - cached.time < CATALOG_FRESH_MS) {
      visit.expires = cached.time + CATALOG_FRESH_MS
      setSources(current => ({ ...current, [provider]: { data: cached.data, loading: false } }))
      return
    }
    setSources(current => ({ ...current, [provider]: { data: saved ? { ...saved, stale: true } : current[provider]?.data, loading: true } }))
    try {
      const [data] = await window.modmind.modpack.searchProviders(query, [provider], {
        offset: filter.page * PAGE_SIZE, category: filter.category || undefined, sort: filter.sort || undefined, refresh
      })
      if (!currentRequest()) return
      visit.expires = Date.now() + (data && !data.error ? CATALOG_FRESH_MS : 5_000)
      if (data && !data.error) rememberPage(key, data)
      const failed = !data || Boolean(data.error && !data.hits.length)
      const shown = failed && saved ? { ...saved, stale: true } : data
      setSources(current => ({ ...current, [provider]: { loading: false, data: shown, error: data?.error ?? (!data ? '来源暂不可用' : undefined) } }))
    } catch (error) {
      visit.expires = Date.now() + 5_000
      if (currentRequest()) setSources(current => ({ ...current, [provider]: { ...current[provider], loading: false, error: errorText(error) } }))
    }
  }

  async function loadMcmod(request: number, refresh = false) {
    const key = filter.query
    const previous = visits.current.get('mcmod')
    if (!refresh && previous?.key === key && previous.expires > Date.now()) return
    const visit = { key, expires: Infinity }
    visits.current.set('mcmod', visit)
    const cached = mcmodPages.current.get(key)
    const fresh = !refresh && cached && cached.expires > Date.now()
    if (!fresh) setSources(current => ({ ...current, mcmod: { ...current.mcmod, loading: true, error: undefined } }))
    try {
      const hits = fresh ? cached.hits : filter.query ? await window.modmind.modpack.searchMcmod(filter.query) : await window.modmind.modpack.recommendMcmod()
      visit.expires = fresh ? cached.expires : Date.now() + CATALOG_FRESH_MS
      if (request !== searches.current || visits.current.get('mcmod') !== visit) return
      mcmodPages.current.delete(key)
      mcmodPages.current.set(key, { expires: visit.expires, hits })
      if (mcmodPages.current.size > 32) mcmodPages.current.delete(mcmodPages.current.keys().next().value!)
      setTranslations(hits)
      setSources(current => ({ ...current, mcmod: { loading: false, data: { provider: 'mcmod', total: hits.length, hits: hits.map(fromMcmod) } } }))
      if (filter.provider === 'mcmod' || alias || onlineAlias.current?.original === filter.query || !/\p{Script=Han}/u.test(filter.query)) return
      const aliases = [...new Set(hits.filter(hit => normalize(hit.name.split('(')[0]) === normalize(filter.query)).flatMap(hit => hit.englishName ? [hit.englishName] : []))]
      if (aliases.length === 1) {
        onlineAlias.current = { original: filter.query, translated: aliases[0] }
        for (const provider of automatic) void loadAutomatic(provider, request, aliases[0], false)
      }
    } catch (error) {
      visit.expires = Date.now() + 5_000
      if (request === searches.current && visits.current.get('mcmod') === visit) setSources(current => ({ ...current, mcmod: { ...current.mcmod, loading: false, error: errorText(error) } }))
    }
  }

  useEffect(() => {
    if (!visible) return
    const signature = JSON.stringify(filter)
    if (previousFilter.current !== signature) {
      searches.current++
      previousFilter.current = signature
      visits.current.clear()
      setSources({})
      setTranslations([])
    }
    const request = searches.current
    for (const provider of automatic) void loadAutomatic(provider, request, upstreamQuery, false)
    if (activeSources.includes('mcmod')) void loadMcmod(request)
  }, [visible, filter, sourceList])

  useEffect(() => () => { searches.current++; visits.current.clear() }, [])

  async function scanDependencies() {
    const request = ++scanRequest.current
    setScanning(true)
    setScanError('')
    try {
      const result = await window.modmind.modpack.plan({ required: [], scanInstalled: true }) as ModpackDependencyReport
      if (request === scanRequest.current) setScanned(result)
    } catch (error) {
      if (request === scanRequest.current) setScanError(errorText(error))
    } finally { if (request === scanRequest.current) setScanning(false) }
  }

  async function fillDependencies() {
    if (!scanned?.canInstall || scanning) return
    const request = ++scanRequest.current
    setScanning(true)
    setScanError('')
    try {
      const result = await window.modmind.modpack.applyPlan({ dependencyScanId: scanned.dependencyScanId }) as ModpackDependencyReport
      setFeedback('已补齐 ' + result.installed.length + ' 个前置')
      if (request === scanRequest.current) setScanned(result)
      void readInventory(false)
    } catch (error) { setScanError(errorText(error)) }
    finally { setScanning(false) }
  }

  const selectedKey = selected ? hitKey(selected) : undefined
  useLayoutEffect(() => {
    if (selectedKey) returnFocus.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selectedKey])

  function open(hit: CatalogHit, trigger: HTMLButtonElement) {
    if (transferring || hitKey(hit) === selectedKey) return
    returnFocus.current = trigger
    setSelected(hit)
  }
  function close() {
    setSelected(undefined)
    requestAnimationFrame(() => {
      const previous = returnFocus.current
      const target = previous?.isConnected && previous.getClientRects().length ? previous : searchInput.current
      target?.focus({ preventScroll: true })
      if (target === previous) previous?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  const sourceRows = activeSources.flatMap(source => sources[source]?.data?.hits ?? [])
  const automaticNames = new Set(sourceRows.filter(hit => hit.provider !== 'mcmod').flatMap(hit => [normalize(hit.name), normalize(hit.slug)]))
  const rows = sourceRows.filter(hit => {
    if (filter.provider !== 'all' || hit.provider !== 'mcmod') return true
    const translation = translations.find(item => item.projectId === hit.projectId)
    return !translation?.englishName || !automaticNames.has(normalize(translation.englishName))
  }).map(hit => localize(hit, translations))
  const sort = filter.sort || (filter.query ? '' : 'downloads')
  if (sort) rows.sort((left, right) => {
    if (left.provider === 'mcmod' || right.provider === 'mcmod') return Number(left.provider === 'mcmod') - Number(right.provider === 'mcmod')
    if (sort === 'downloads') return right.downloads - left.downloads
    const date = sort === 'newest' ? 'createdAt' : 'updatedAt'
    return (right[date] ?? '').localeCompare(left[date] ?? '')
  })
  const browseRows = filter.query || filter.page ? rows
    : rows.filter(hit => hitKey(hit) === selectedKey || installed.get(hitKey(hit))?.status !== 'installed')
  const hasMore = automatic.some(source => (sources[source]?.data?.total ?? 0) > (filter.page + 1) * PAGE_SIZE)
  const loading = activeSources.some(source => !sources[source] || sources[source]?.loading)
  const failed = activeSources.filter(source => sources[source]?.error)
  const showChecks = !filter.query && filter.provider === 'all' && !filter.page && !filter.category
  const manualRows = [...new Map(manual.flatMap(entry => entry.matches.map(match => [match.projectId, { match, request: entry.request }] as const))).values()]

  return <div className="modpack-catalog">
    <header className="catalog-toolbar">
      <form className="catalog-search" onSubmit={event => {
        event.preventDefault()
        setFilter(current => ({ ...current, query: draft.trim(), page: 0 }))
        scroll.current?.scrollTo({ top: 0 })
      }}>
        <Search size={16} /><input ref={searchInput} aria-label="搜索模组" type="search" value={draft} onChange={event => setDraft(event.target.value)} placeholder="搜索模组、原名或缩写" maxLength={120} />
        <button type="submit" className="secondary-button compact">搜索</button>
      </form>
      <span className="catalog-target">{project.minecraftVersion} · {project.loader}</span>
    </header>
    <div className="catalog-filters" aria-label="模组筛选">
      <label>平台<select value={filter.provider} onChange={event => {
        const provider = event.target.value as Filter['provider']
        setFilter(current => ({ ...current, provider, page: 0, ...(provider === 'mcmod' ? { category: '', sort: '' } : {}) }))
      }}>{(['all', ...providers, 'mcmod'] as const).map(provider => <option key={provider} value={provider}>{providerLabels[provider]}</option>)}</select></label>
      {filter.provider !== 'mcmod' && <>
        <label>分类<select value={filter.category} onChange={event => setFilter(current => ({ ...current, category: event.target.value as Filter['category'], page: 0 }))}><option value="">全部分类</option>{categories.map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>
        <label><ArrowDownUp size={13} />排序<select value={filter.sort} onChange={event => setFilter(current => ({ ...current, sort: event.target.value as Filter['sort'], page: 0 }))}>
          <option value="">{filter.query ? '最相关' : '下载最多'}</option>
          {filter.query && <option value="downloads">下载最多</option>}
          <option value="updated">最近更新</option><option value="newest">最新发布</option>
        </select></label>
      </>}
      <button className="secondary-button compact catalog-scan" type="button" disabled={scanning} onClick={() => void scanDependencies()}><ShieldCheck size={15} />{scanning ? '正在检查前置…' : '检查整包前置'}</button>
    </div>
    <div className="catalog-panes" data-split={Boolean(selected)}>
      <div ref={scroll} className="catalog-scroll" aria-label="模组列表">
        {inventoryError && <p className="catalog-message" role="alert">项目清单读取失败 · {inventoryError} <button onClick={() => void readInventory(true)}>重试</button></p>}
        {feedback && <p className="catalog-message" role="status">{feedback}</p>}
        {scanError && <p className="catalog-message" role="alert">{scanError} <button onClick={() => void scanDependencies()}>重新检查</button></p>}
        {(scanned || showChecks && manualRows.length) ? <section className="catalog-dependencies">
          <header><h2>{scanned?.missing.length || manualRows.length ? '缺失前置' : '前置检查'}</h2>
            {scanned?.canInstall && <button className="secondary-button compact" disabled={scanning} onClick={() => void fillDependencies()}>补齐 {scanned.missing.length} 项</button>}
          </header>
          {scanned && <p>已识别 {scanned.identified} / {scanned.scanned} 个模组{scanned.status === 'complete' ? ' · 必需前置已齐全' : ''}</p>}
          {scanned?.missing.map(entry => <p key={entry.provider + entry.fileName}><strong>{entry.fileName}</strong>{entry.parent ? ' · ' + entry.parent + ' 的前置' : ''}</p>)}
          {scanned?.conflicts.map(note => <p key={note} role="alert">{note}</p>)}
          {scanned?.unresolved.length ? <details><summary>{scanned.unresolved.length} 项待核对</summary>{scanned.unresolved.map((entry, index) => <p key={index}>{entry.fileName} · {entry.reason}</p>)}</details> : null}
          {showChecks && manualRows.map(({ match, request }) => <button type="button" className="catalog-manual" key={match.projectId} disabled={transferring} aria-pressed={selected?.provider === 'mcmod' && selected.projectId === match.projectId} onClick={event => open(fromMcmod(match), event.currentTarget)}>{match.name}<span>{request} · MC 百科手动下载</span><ChevronRight size={16} /></button>)}
        </section> : null}
        <header className="catalog-list-header">
          <h2>{filter.query ? '搜索结果' : filter.category || filter.sort ? '浏览模组' : filter.provider === 'mcmod' ? 'MC 百科热门' : '当前版本热门'}</h2>
          <span role="status">{browseRows.length ? '本页 ' + browseRows.length + ' 项' + (loading ? ' · 正在读取其他来源' : '') : loading ? '正在读取在线目录…' : ''}</span>
        </header>
        {failed.map(source => <p key={source} className="catalog-message" role="alert">
          {providerLabels[source]} {sources[source]?.data?.stale ? '显示上次结果' : '读取失败'} · {sources[source]?.error}
          <button onClick={() => { if (source === 'mcmod') void loadMcmod(searches.current, true); else void loadAutomatic(source, searches.current, onlineAlias.current?.original === filter.query ? onlineAlias.current.translated : upstreamQuery, true) }}>重试</button>
        </p>)}
        <div className="catalog-rows">
          {browseRows.map(hit => {
            const key = hitKey(hit)
            const record = installed.get(key)
            return <button type="button" className="catalog-row" key={key} aria-pressed={selectedKey === key} disabled={transferring} onClick={event => open(hit, event.currentTarget)}>
              <CatalogIcon hit={hit} />
              <span className="catalog-row-text"><strong title={hit.localized ?? hit.name}>{hit.localized ?? hit.name}</strong>{hit.original && <small className="catalog-original" title={hit.original}>{hit.original}</small>}{hit.summary && <span className="catalog-summary">{hit.summary}</span>}
                <small className="catalog-row-meta">{providerLabels[hit.provider]}{[hit.author, hit.downloads > 0 ? count.format(hit.downloads) + ' 次下载' : ''].filter(Boolean).map(value => <span className="catalog-row-extra" key={value}> · {value}</span>)}</small>
              </span>
              {record && <span className="catalog-row-state">{record.status === 'installed' ? '已安装' : '待核对'}</span>}
              <ChevronRight size={16} />
            </button>
          })}
        </div>
        {!loading && !browseRows.length && failed.length < activeSources.length && <p className="catalog-empty">{filter.query ? '没有找到匹配的模组' : '本页没有待添加的模组'}</p>}
        {filter.provider !== 'mcmod' && (filter.page > 0 || hasMore) && <nav className="catalog-pages" aria-label="搜索结果分页">
          <button className="secondary-button compact" disabled={!filter.page} onClick={() => {
            setFilter(current => ({ ...current, page: current.page - 1 }))
            scroll.current?.scrollTo({ top: 0 })
          }}><ChevronLeft size={15} />上一页</button>
          <span>第 {filter.page + 1} 页</span>
          <button className="secondary-button compact" disabled={!hasMore || filter.page >= 499} onClick={() => {
            setFilter(current => ({ ...current, page: current.page + 1 }))
            scroll.current?.scrollTo({ top: 0 })
          }}>下一页<ChevronRight size={15} /></button>
        </nav>}
      </div>
      {selected && <CatalogDetail key={selectedKey} hit={selected} project={project} visible={visible} installed={installed} headingRef={detailTitle}
        close={close} transferring={transferring} setTransferring={setTransferring} onInstalled={() => void readInventory(false)} />}
    </div>
  </div>
}
