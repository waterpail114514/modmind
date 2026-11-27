import WorkspaceTabs from '../../../src/renderer/src/components/WorkspaceTabs'
import DevelopmentDependenciesPane from './DevelopmentDependenciesPane'
import { reportClientFailure } from '../../../src/renderer/src/lib/clientFailure'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Binary,
  Check,
  CircleAlert,
  FileArchive,
  FolderGit2,
  Link2,
  LoaderCircle,
  PackagePlus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X
} from 'lucide-react'
import type {
  AddonImportMatch,
  AddonImportReview,
  AddonImportSelection,
  AddonRelationship,
  AddonRelationshipManifest,
  AddonRelationshipRole,
  AddonSearchHit,
  AddonSearchProvider,
  AddonVersionOption
} from '../../../src/shared/production'
import type { ProjectInfo } from '../../../src/shared/types'
import { useConfirmDialog } from '../../../src/renderer/src/components/InteractionDialogs'

function errorMessage(error: unknown): string { return reportClientFailure(error) }
function formatBytes(value: number): string { return value >= 1024 * 1024 ? `${(value / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(value / 1024)} KB` }
function roleLabel(role: AddonRelationshipRole): string { return role === 'required' ? '必须安装' : role === 'optional' ? '可选联动' : '仅测试' }
function providerLabel(provider: AddonRelationship['provider'] | AddonSearchProvider): string {
  if (provider === 'modrinth') return 'Modrinth'
  if (provider === 'curseforge') return 'CurseForge'
  if (provider === 'mcmod') return 'MC百科'
  if (provider === 'modmind-project') return 'ModMind 项目'
  return '私人定制'
}

type ImportChoice = { role: AddonRelationshipRole; value: string }

function matchValue(match: Pick<AddonImportMatch, 'provider' | 'projectId' | 'versionId'>): string {
  return `${match.provider}|${match.projectId}|${match.versionId}`
}

function importMatches(review: AddonImportReview, itemId: string): AddonImportMatch[] {
  const item = review.items.find((entry) => entry.id === itemId)
  return item ? [...(item.match ? [item.match] : []), ...item.candidates] : []
}

function AddonSearchSkeleton(): React.JSX.Element {
  return <div className="addon-search-skeleton" role="status" aria-label="正在加载搜索结果">
    {Array.from({ length: 6 }, (_, index) => <div className="addon-search-skeleton-row" key={index}>
      <span className="addon-skeleton-block addon-skeleton-icon" />
      <span className="addon-skeleton-copy"><i className="addon-skeleton-block" /><i className="addon-skeleton-block" /></span>
    </div>)}
  </div>
}

type RelationshipsProps = { project: ProjectInfo; onFilesChanged?: () => void; onDecompile?: (jarPath: string) => void }

export default function AddonRelationshipsWorkspace(props: RelationshipsProps): React.JSX.Element {
  return <WorkspaceTabs key={props.project.path} label="前置与联动" sections={[
    { id: 'mods', label: '前置与联动', render: () => <ModRelationshipsPane {...props} /> },
    { id: 'development', label: '开发依赖', render: active => <DevelopmentDependenciesPane active={active} onFilesChanged={() => props.onFilesChanged?.()} /> }
  ]} />
}

function ModRelationshipsPane({ project, onFilesChanged, onDecompile }: RelationshipsProps): React.JSX.Element {
  const { confirm, dialog } = useConfirmDialog()
  const [manifest, setManifest] = useState<AddonRelationshipManifest | null>(null)
  const [providers, setProviders] = useState<Array<{ id: AddonSearchProvider; label: string }>>([])
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<AddonSearchHit[]>([])
  const [recommendations, setRecommendations] = useState<AddonSearchHit[]>([])
  const [resultsLoading, setResultsLoading] = useState(true)
  const [selected, setSelected] = useState<AddonSearchHit | null>(null)
  const [versions, setVersions] = useState<AddonVersionOption[]>([])
  const [versionId, setVersionId] = useState('')
  const [role, setRole] = useState<AddonRelationshipRole>('required')
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [queryNotice, setQueryNotice] = useState('')
  const [queryBusy, setQueryBusy] = useState<'search' | 'versions' | ''>('')
  const queryRequest = useRef(0)
  const [review, setReview] = useState<AddonImportReview | null>(null)
  const [importError, setImportError] = useState('')
  const [choices, setChoices] = useState<Record<string, ImportChoice>>({})
  const [mcmodCaptcha, setMcmodCaptcha] = useState<{ sessionId: string; captchaDataUrl: string; attemptsRemaining: number; role: AddonRelationshipRole } | null>(null)
  const [mcmodCaptchaInput, setMcmodCaptchaInput] = useState('')

  const refresh = async (initial = false): Promise<void> => {
    const request = queryRequest.current
    try {
      const [nextManifest, nextProviders] = await Promise.all([
        window.modmind.production.relationships.list(),
        window.modmind.production.relationships.providers()
      ])
      setManifest(nextManifest)
      setProviders(nextProviders)
      if (initial) {
        const recommended = await window.modmind.production.relationships.recommendations().catch(() => [])
        setRecommendations(recommended)
        if (queryRequest.current === request) setHits(recommended)
      }
    } finally {
      if (initial && queryRequest.current === request) setResultsLoading(false)
    }
  }

  useEffect(() => {
    setManifest(null); setHits([]); setRecommendations([]); setSelected(null); setVersions([]); setNotice(''); setResultsLoading(true)
    void refresh(true).catch((error) => setNotice(errorMessage(error)))
    return () => { queryRequest.current++ }
  }, [project.path])

  const direct = useMemo(() => manifest?.relationships.filter((entry) => !entry.automatic) ?? [], [manifest])
  const automatic = useMemo(() => manifest?.relationships.filter((entry) => entry.automatic) ?? [], [manifest])

  const changed = async (next: AddonRelationshipManifest, message: string): Promise<void> => {
    setManifest(next)
    setNotice(message)
    onFilesChanged?.()
  }

  const search = async (): Promise<void> => {
    if (!query.trim() || queryBusy === 'search') return
    const request = ++queryRequest.current
    setQueryBusy('search'); setQueryNotice(''); setSelected(null); setVersions([]); setResultsLoading(true)
    try {
      const result = await window.modmind.production.relationships.search(query, providers.map((entry) => entry.id))
      if (queryRequest.current !== request) return
      setHits(result)
      if (!result.length) setQueryNotice(`没有找到适配 ${project.minecraftVersion} / ${project.loader} 的模组`)
    } catch (error) {
      if (queryRequest.current === request) { setHits([]); setQueryNotice(errorMessage(error)) }
    } finally {
      if (queryRequest.current === request) { setQueryBusy(''); setResultsLoading(false) }
    }
  }

  const chooseHit = async (hit: AddonSearchHit): Promise<void> => {
    const request = ++queryRequest.current
    setSelected(hit); setVersions([]); setVersionId(''); setQueryBusy('versions'); setQueryNotice('')
    try {
      const result = await window.modmind.production.relationships.versions(hit.provider, hit.projectId)
      if (queryRequest.current !== request) return
      setVersions(result)
      setVersionId(result[0]?.versionId ?? '')
    } catch (error) {
      if (queryRequest.current === request) setQueryNotice(errorMessage(error))
    } finally {
      if (queryRequest.current === request) setQueryBusy('')
    }
  }

  const installSelected = async (): Promise<void> => {
    if (!selected || busy) return
    setBusy('install'); setNotice('')
    try {
      if (selected.provider === 'mcmod') {
        const version = versions.find((entry) => entry.versionId === versionId)
        if (!version?.fileKey) throw new Error('MC百科版本文件无效')
        setMcmodCaptcha({ ...await window.modmind.production.relationships.beginMcmodDownload(selected.projectId, version.fileKey), role })
        setMcmodCaptchaInput('')
        return
      }
      const next = await window.modmind.production.relationships.installPlatform({ provider: selected.provider, projectId: selected.projectId, versionId: versionId || undefined, name: selected.name, role })
      await changed(next, `${selected.name} 及所需前置已经准备完成`)
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const submitMcmodCaptcha = async (): Promise<void> => {
    if (!mcmodCaptcha || busy) return
    setBusy('mcmod-captcha')
    try {
      const result = await window.modmind.production.relationships.submitMcmodCaptcha(mcmodCaptcha.sessionId, mcmodCaptchaInput, mcmodCaptcha.role)
      if (!result.success) { setNotice(result.message); if (result.captchaDataUrl) setMcmodCaptcha({ ...mcmodCaptcha, captchaDataUrl: result.captchaDataUrl, attemptsRemaining: result.attemptsRemaining }); return }
      setMcmodCaptcha(null)
      await refresh()
      onFilesChanged?.()
      setNotice(result.message)
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const refreshMcmodCaptcha = async (): Promise<void> => {
    if (!mcmodCaptcha || busy) return
    setBusy('mcmod-refresh')
    try { setMcmodCaptcha({ ...await window.modmind.production.relationships.refreshMcmodCaptcha(mcmodCaptcha.sessionId), role: mcmodCaptcha.role }) } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const beginImport = async (): Promise<void> => {
    if (busy) return
    setBusy('import'); setNotice(''); setImportError('')
    try {
      const next = await window.modmind.production.relationships.beginImport()
      if (!next) return
      setReview(next)
      setChoices(Object.fromEntries(next.items.map((item) => [item.id, { role: 'required' as const, value: item.match ? matchValue(item.match) : '' }])))
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const cancelImport = async (): Promise<void> => {
    if (review) await window.modmind.production.relationships.cancelImport(review.batchId).catch(() => undefined)
    setReview(null); setChoices({}); setImportError('')
  }

  const confirmImport = async (): Promise<void> => {
    if (!review || busy) return
    const selections: AddonImportSelection[] = review.items.map((item) => {
      const choice = choices[item.id]
      if (choice?.value === 'skip') return { itemId: item.id, role: choice.role, skip: true }
      if (choice?.value === 'private') return { itemId: item.id, role: choice.role, privateMod: true }
      const match = importMatches(review, item.id).find((entry) => matchValue(entry) === choice?.value)
      return { itemId: item.id, role: choice?.role ?? 'required', ...(match ? { match } : {}) }
    })
    if (selections.some((entry) => !entry.match && !entry.privateMod && !entry.skip)) { setImportError('请处理列表中的每个 JAR'); return }
    if (selections.every(entry => entry.skip)) { setImportError('请至少选择一个要加入的模组'); return }
    setBusy('confirm-import'); setNotice(''); setImportError('')
    try {
      const next = await window.modmind.production.relationships.confirmImport(review.batchId, selections)
      setReview(null); setChoices({})
      await changed(next, `已识别并加入 ${selections.filter(entry => !entry.skip).length} 个目标模组`)
    } catch (error) { setImportError(errorMessage(error)) } finally { setBusy('') }
  }

  const linkProject = async (): Promise<void> => {
    if (busy) return
    setBusy('link'); setNotice('')
    try {
      const next = await window.modmind.production.relationships.linkProject()
      if (next) await changed(next, 'ModMind 项目已经构建并关联')
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const updateRole = async (relationship: AddonRelationship, nextRole: AddonRelationshipRole): Promise<void> => {
    setBusy(`role:${relationship.id}`); setNotice('')
    try { await changed(await window.modmind.production.relationships.setRole(relationship.id, nextRole), `${relationship.name} 已改为${roleLabel(nextRole)}`) }
    catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const remove = async (relationship: AddonRelationship): Promise<void> => {
    if (!await confirm({ title: `移除“${relationship.name}”？`, message: '会同步更新构建、成品前置声明和测试环境。自动前置会重新计算。', confirmLabel: '移除', tone: 'danger' })) return
    setBusy(`remove:${relationship.id}`); setNotice('')
    try { await changed(await window.modmind.production.relationships.remove(relationship.id), `${relationship.name} 已移除`) }
    catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const importSource = async (relationship: AddonRelationship, sourceType: 'archive' | 'folder'): Promise<void> => {
    setBusy(`source:${relationship.id}`); setNotice('')
    try {
      const next = await window.modmind.production.relationships.importSource(relationship.id, sourceType)
      if (next) await changed(next, `${relationship.name} 的源码已经关联`)
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  const audit = async (): Promise<void> => {
    setBusy('audit'); setNotice('')
    try {
      const result = await window.modmind.production.relationships.audit()
      setNotice(result.success ? `检查完成：${result.checked} 个目标可用${result.warnings.length ? `；${result.warnings.join('；')}` : ''}` : result.errors.join('；'))
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }

  return <div className="addon-relationships-page advanced">
    <header className="content-toolbar addon-relationships-toolbar">
      <h1 className="visually-hidden">前置与联动</h1>
      <div className="addon-toolbar-actions">
        <button className="secondary-button compact" disabled={Boolean(busy)} onClick={() => void audit()}>{busy === 'audit' ? <LoaderCircle className="spin" size={14} /> : <ShieldCheck size={14} />}检查</button>
        <button className="secondary-button compact" disabled={Boolean(busy)} onClick={() => void beginImport()}>{busy === 'import' ? <LoaderCircle className="spin" size={14} /> : <FileArchive size={14} />}导入 JAR</button>
        <button className="secondary-button compact" disabled={Boolean(busy)} onClick={() => void linkProject()}>{busy === 'link' ? <LoaderCircle className="spin" size={14} /> : <FolderGit2 size={14} />}关联项目</button>
      </div>
    </header>

    {notice ? <div className="addon-relationship-notice" role="status"><CircleAlert size={15} /><span>{notice}</span></div> : null}

    <section className="addon-targets-section">
      <div className="addon-section-heading"><div><h2>目标模组</h2><p>{direct.length ? `${direct.length} 个直接目标` : '尚未添加目标模组'}</p></div><span>{manifest ? `${manifest.relationships.length} 个文件` : '读取中'}</span></div>
      <div className="addon-target-list">
        {direct.map((relationship) => <article className="addon-target-row" key={relationship.id}>
          <span className={`addon-target-status ${relationship.api.sourceKind}`}><Check size={15} /></span>
          <div className="addon-target-main"><strong>{relationship.name}</strong><small>{providerLabel(relationship.provider)} · {relationship.version} · {relationship.primaryModId}</small></div>
          <div className="addon-api-state"><span>{relationship.api.sourceKind === 'project' ? '项目源码' : relationship.api.sourceKind === 'sources' ? relationship.api.sourceMatched ? '同版本源码' : '参考源码' : '读取 JAR'}</span><small>{relationship.api.classCount} 个类</small></div>
          <select aria-label={`${relationship.name} 的关系`} disabled={Boolean(busy)} value={relationship.role} onChange={(event) => void updateRole(relationship, event.target.value as AddonRelationshipRole)}><option value="required">必须安装</option><option value="optional">可选联动</option><option value="test">仅测试</option></select>
          <div className="addon-row-actions"><button className="icon-button" title="反编译查看源码" disabled={!onDecompile} onClick={() => { if (onDecompile) onDecompile(`${project.path}/${relationship.relativePath}`.replaceAll('\\', '/')) }}><Binary size={14} /></button><button className="icon-button" title="导入源码归档" disabled={Boolean(busy)} onClick={() => void importSource(relationship, 'archive')}><FileArchive size={14} /></button><button className="icon-button" title="关联源码目录" disabled={Boolean(busy)} onClick={() => void importSource(relationship, 'folder')}><FolderGit2 size={14} /></button><button className="icon-button danger" title="移除目标" disabled={Boolean(busy)} onClick={() => void remove(relationship)}>{busy === `remove:${relationship.id}` ? <LoaderCircle className="spin" size={14} /> : <Trash2 size={14} />}</button></div>
          {relationship.api.packages.length ? <details className="addon-package-details"><summary>可用代码范围</summary><div>{relationship.api.packages.slice(0, 24).map((packageName) => <code key={packageName}>{packageName}</code>)}</div></details> : null}
        </article>)}
        {!direct.length ? <div className="addon-empty"><Link2 size={22} /><span>搜索一个模组，或导入本地 JAR</span></div> : null}
      </div>
      {automatic.length ? <details className="addon-auto-dependencies"><summary>自动前置 <span>{automatic.length}</span></summary><div>{automatic.map((relationship) => <span key={relationship.id}><Check size={12} />{relationship.name} {relationship.version}</span>)}</div></details> : null}
    </section>

    <section className="addon-browser-section">
      <div className="addon-section-heading"><div><h2>{query.trim() ? '搜索结果' : '下载前置模组'}</h2><p>适配 {project.minecraftVersion} / {project.loader}</p></div></div>
      <form className="addon-search" onSubmit={(event) => { event.preventDefault(); void search() }}><Search size={16} /><input value={query} onChange={(event) => { const value = event.target.value; setQuery(value); queryRequest.current++; setQueryBusy(''); setResultsLoading(false); setQueryNotice(''); setSelected(null); setVersions([]); if (!value.trim()) setHits(recommendations) }} placeholder="搜索模组名称" maxLength={120} /><button className="primary-button compact" disabled={queryBusy === 'search' || !query.trim()}>{queryBusy === 'search' ? <LoaderCircle className="spin" size={14} /> : <Search size={14} />}搜索</button></form>
      {queryNotice && <div className="addon-relationship-notice" role="status">{queryNotice}</div>}
      <div className="addon-search-layout">
        <div className="addon-search-results" aria-busy={resultsLoading}>{resultsLoading ? <AddonSearchSkeleton /> : hits.map((hit) => <button key={`${hit.provider}:${hit.projectId}`} className={selected?.provider === hit.provider && selected.projectId === hit.projectId ? 'selected' : ''} onClick={() => void chooseHit(hit)}><span className="addon-result-icon">{hit.iconUrl ? <img src={hit.iconUrl} alt="" referrerPolicy="no-referrer" /> : <PackagePlus size={16} />}</span><span><strong>{hit.name}</strong><small>{hit.englishName && hit.englishName !== hit.name ? `${hit.englishName} · ` : ''}{providerLabel(hit.provider)} · {hit.downloads.toLocaleString()} 次下载</small></span></button>)}</div>
        {selected ? <div className="addon-version-panel"><div><span>{providerLabel(selected.provider)}</span><h3>{selected.name}</h3><p>{selected.summary}</p></div>{queryBusy === 'versions' ? <div className="addon-inline-loading"><LoaderCircle className="spin" size={16} />读取版本</div> : versions.length ? <><label>版本<select value={versionId} onChange={(event) => setVersionId(event.target.value)}>{versions.map((version) => <option value={version.versionId} key={version.versionId}>{version.versionName}</option>)}</select></label><label>关系<select value={role} onChange={(event) => setRole(event.target.value as AddonRelationshipRole)}><option value="required">必须安装</option><option value="optional">可选联动</option><option value="test">仅测试</option></select></label><button className="primary-button" disabled={Boolean(busy) || !versionId} onClick={() => void installSelected()}>{busy === 'install' ? <LoaderCircle className="spin" size={15} /> : <PackagePlus size={15} />}加入项目</button></> : <div className="addon-inline-loading">没有兼容版本</div>}</div> : null}
      </div>
    </section>

    {review ? createPortal(<div className="modal-backdrop addon-import-backdrop" role="presentation" onMouseDown={() => { if (!busy) void cancelImport() }}><div className="dialog addon-import-dialog" role="dialog" aria-modal="true" aria-labelledby="addon-import-title" onMouseDown={(event) => event.stopPropagation()}><div className="dialog-header"><div><h2 id="addon-import-title">确认导入的模组</h2><p>{review.items.length} 个 JAR 已完成批量识别</p></div><button className="icon-button" title="关闭" disabled={Boolean(busy)} onClick={() => void cancelImport()}><X size={18} /></button></div>{importError ? <div className="addon-import-error" role="alert">{importError}</div> : null}<div className="addon-import-list">{review.items.map((item) => { const available = importMatches(review, item.id); const choice = choices[item.id] ?? { role: 'required' as const, value: '' }; return <div className="addon-import-row" key={item.id}><div><strong>{item.detectedName}</strong><small>{item.fileName} · {item.detectedVersion} · {formatBytes(item.size)}</small></div><select aria-label={`${item.fileName} 的识别结果`} value={choice.value} onChange={(event) => setChoices((current) => ({ ...current, [item.id]: { ...choice, value: event.target.value } }))}><option value="">选择匹配结果</option>{available.map((match) => <option key={matchValue(match)} value={matchValue(match)}>{match.exact ? '准确匹配' : '候选'}：{match.name} {match.versionName} · {providerLabel(match.provider)}</option>)}<option value="private">私人或定制模组</option><option value="skip">本次跳过</option></select><select aria-label={`${item.fileName} 的关系`} value={choice.role} onChange={(event) => setChoices((current) => ({ ...current, [item.id]: { ...choice, role: event.target.value as AddonRelationshipRole } }))}><option value="required">主要目标</option><option value="optional">可选联动</option><option value="test">仅测试</option></select>{item.warnings.length ? <span className="addon-import-warning">{item.warnings.join('；')}</span> : <span className="addon-import-ok"><Check size={12} />{item.match?.exact ? '文件指纹已确认' : '等待确认'}</span>}</div> })}</div><div className="dialog-footer"><span>{review.items.filter(item => choices[item.id]?.value !== 'skip').length} 个将加入{review.items.some(item => choices[item.id]?.value === 'skip') ? `，${review.items.filter(item => choices[item.id]?.value === 'skip').length} 个跳过` : ''}</span><div><button className="secondary-button" disabled={Boolean(busy)} onClick={() => void cancelImport()}>取消</button><button className="primary-button" disabled={Boolean(busy) || review.items.every(item => choices[item.id]?.value === 'skip') || review.items.some((item) => !choices[item.id]?.value)} onClick={() => void confirmImport()}>{busy === 'confirm-import' ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}确认并加入</button></div></div></div></div>, document.querySelector('.app-shell') ?? document.body) : null}
    {mcmodCaptcha ? createPortal(<div className="modal-backdrop" role="presentation"><div className="dialog" role="dialog" aria-modal="true"><div className="dialog-header"><h2>MC百科验证码</h2><button className="icon-button" onClick={() => setMcmodCaptcha(null)}><X size={18} /></button></div><div className="dialog-body"><img src={mcmodCaptcha.captchaDataUrl} alt="MC百科验证码" style={{ maxWidth: '100%' }} /><input value={mcmodCaptchaInput} onChange={(event) => setMcmodCaptchaInput(event.target.value)} placeholder="输入验证码" autoFocus /><div className="dialog-footer"><span>剩余尝试 {mcmodCaptcha.attemptsRemaining} 次</span><div><button className="secondary-button" onClick={() => void refreshMcmodCaptcha()}><RefreshCw size={14} />换一张</button><button className="primary-button" disabled={!mcmodCaptchaInput.trim()} onClick={() => void submitMcmodCaptcha()}><Check size={14} />提交并加入</button></div></div></div></div></div>, document.querySelector('.app-shell') ?? document.body) : null}
    {dialog}
  </div>
}
