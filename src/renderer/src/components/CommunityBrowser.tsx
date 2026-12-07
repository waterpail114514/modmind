import { useEffect, useId, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CloudUpload, Download, FolderOpen, Globe2, LoaderCircle, Package, RefreshCw, Search, ShieldCheck, TriangleAlert } from 'lucide-react'
import { COMMUNITY_LARGE_DOWNLOAD_BYTES, communityDownloadBlock, communitySizeBytes, communitySizeLabel, communityStatus, type CommunityDownload, type CommunityInstallation, type CommunityJob, type CommunityOverview, type CommunityWork } from '../../../shared/community'
import { DEVELOPER_PACKAGE_MAX_BYTES } from '../../../shared/developerWorkbench'
import { CommunityAccess, communityError } from './CommunityAccess'
import { CommunityPublishDialog } from './CommunityPublishDialog'
import { DetailDrawer } from './DetailDrawer'

type ManageExtension = (installation: CommunityInstallation) => void

function fitsDevelopmentCopy(download: CommunityDownload): boolean {
  return (download.unpackedBytes ?? download.bytes) <= DEVELOPER_PACKAGE_MAX_BYTES
}

function WorkCover({ url, size }: { url?: string | null; size: number }): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  return <span className="community-work-icon" aria-hidden="true">
    {url && !failed
      ? <img src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
      : <Package size={size} />}
  </span>
}

export default function CommunityBrowser({ onBack, onImport, onManage }: { onBack?: () => void; onImport?: (id: string) => Promise<void>; onManage?: ManageExtension }): React.JSX.Element {
  return <section className="community-browser">{onBack && <header className="community-topbar"><button className="secondary-button compact" onClick={onBack}><ArrowLeft size={15} />{onImport ? '返回开发工程' : '返回功能'}</button><span><Globe2 size={16} />ModMind 社区</span></header>}<CommunityAccess>{account => <Works key={account.user.id} account={account} onImport={onImport} onManage={onManage} />}</CommunityAccess></section>
}
function Works({ account, onImport, onManage }: { account: CommunityOverview; onImport?: (id: string) => Promise<void>; onManage?: ManageExtension }): React.JSX.Element {
  const [scope, setScope] = useState<'verified' | 'mine'>('verified')
  const [input, setInput] = useState(''), [query, setQuery] = useState(''), [revision, setRevision] = useState(0)
  const [items, setItems] = useState<CommunityWork[]>([]), [cursor, setCursor] = useState<string | null>(null), [selected, setSelected] = useState<CommunityWork>()
  const [showDetail, setShowDetail] = useState(false)
  const detailId = useId()
  const selectedRow = useRef<HTMLButtonElement | null>(null)
  const detailOpen = showDetail && Boolean(selected)
  const openWork = (work: CommunityWork, row: HTMLButtonElement): void => {
    selectedRow.current = row
    setSelected(work)
    setShowDetail(true)
  }
  const closeWork = (): void => {
    setShowDetail(false)
    selectedRow.current?.focus({ preventScroll: true })
  }
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [job, setJob] = useState<CommunityJob>(), [lastDownload, setLastDownload] = useState<CommunityDownload>(), [publish, setPublish] = useState(false)
  const downloaded = lastDownload?.workId === selected?.id ? lastDownload : undefined
  const [moreBusy, setMoreBusy] = useState(false), [transferError, setTransferError] = useState('')
  const [detailRevision, setDetailRevision] = useState(0)
  const generation = useRef(0)
  const transfer = useRef(false)
  const moreRequest = useRef<number | undefined>(undefined)
  useEffect(() => { const timer = setTimeout(() => setQuery(input.trim()), 300); return () => clearTimeout(timer) }, [input])
  useEffect(() => window.modmind.community.onJob(setJob), [])
  useEffect(() => {
    const request = ++generation.current; setLoading(true); setMoreBusy(false); setItems([]); setCursor(null); setSelected(undefined); setShowDetail(false); setError('')
    void window.modmind.community.list({ scope, category: 'PLUGIN', q: query, limit: 20 }).then(page => { if (request === generation.current) { setItems(page.items); setCursor(page.nextCursor) } }).catch(cause => { if (request === generation.current) setError(communityError(cause)) }).finally(() => { if (request === generation.current) setLoading(false) })
    return () => { generation.current++ }
  }, [scope, query, revision])
  const run = async (label: string, action: () => Promise<void>) => {
    if (transfer.current) return
    transfer.current = true
    setBusy(label); setTransferError(''); setNotice('')
    try { await action() } catch (cause) { setTransferError(communityError(cause)) } finally { transfer.current = false; setBusy('') }
  }
  const more = async () => {
    const request = generation.current
    if (!cursor || moreRequest.current === request) return
    moreRequest.current = request
    setMoreBusy(true); setError('')
    try {
      const page = await window.modmind.community.list({ scope, category: 'PLUGIN', q: query, limit: 20, cursor })
      if (request !== generation.current) return
      setItems(current => [...new Map([...current, ...page.items].map(work => [work.id, work])).values()])
      setCursor(page.nextCursor)
    } catch (cause) {
      if (request === generation.current) setError(communityError(cause))
    } finally {
      if (request === generation.current) { moreRequest.current = undefined; setMoreBusy(false) }
    }
  }
  const installDownload = async (download: CommunityDownload): Promise<void> => {
    const result = await window.modmind.community.install(download.downloadId)
    if (result.status !== 'installed') return
    const { installation } = result
    if (installation.versionId !== download.versionId) {
      setLastDownload(undefined)
      setDetailRevision(value => value + 1)
    }
    const markInstalled = (work: CommunityWork): CommunityWork => work.id === download.workId ? { ...work, installation } : work
    setSelected(work => work && markInstalled(work))
    setItems(works => works.map(markInstalled))
    setNotice('已安装到我的扩展')
  }
  const downloadSelected = async (): Promise<void> => {
    if (!selected) return
    const request = generation.current
    const value = await window.modmind.community.download(selected.id).catch(cause => {
      if (request === generation.current) setDetailRevision(revision => revision + 1)
      throw cause
    })
    if (request === generation.current && value.versionId !== selected.latestVersion?.id) setDetailRevision(revision => revision + 1)
    setLastDownload(value)
    if (onImport && value.kind !== 'artifact' && (value.bytes > DEVELOPER_PACKAGE_MAX_BYTES || !fitsDevelopmentCopy(value))) {
      setNotice(fitsDevelopmentCopy(value) ? '下载完成' : '下载完成。解压后超过开发副本的 128 MiB 上限，可安装或另存为文件。')
    } else if (onImport && ['feature','studio'].includes(value.kind)) {
      await onImport(value.downloadId)
    } else if (value.kind === 'artifact') {
      const saved = await window.modmind.community.save(value.downloadId)
      if (saved) setNotice('已保存：' + saved.path)
    } else {
      await installDownload(value)
    }
  }
  return <><div className="community-controls"><div className="community-tabs" role="tablist" aria-label="社区作品范围">{(['verified','mine'] as const).map(value => <button role="tab" aria-selected={scope === value} key={value} onClick={() => setScope(value)}>{value === 'mine' ? '我的作品' : '发现作品'}</button>)}</div><label className="community-search"><Search size={16} /><input aria-label="搜索社区作品" placeholder="搜索名称、简介或作者" maxLength={100} value={input} onChange={event => setInput(event.target.value)} /></label><button className="icon-button" title="刷新社区" aria-label="刷新社区" disabled={loading} onClick={() => setRevision(value => value + 1)}><RefreshCw size={16} className={loading ? 'spin' : ''} /></button><button className="secondary-button compact" disabled={Boolean(busy) || !account.canUpload} onClick={() => setPublish(true)}><CloudUpload size={15} />上传作品</button></div>
    {error && <div className="community-banner community-error" role="alert"><span>{error}</span><button className="secondary-button compact" disabled={loading} onClick={() => setRevision(value => value + 1)}>重新读取</button></div>}
    {transferError && <div className="community-banner community-error" role="alert">{transferError}</div>}
    {notice && <div className="community-banner" role="status"><Check size={15} />{notice}</div>}
    <div className={`community-body${detailOpen ? ' has-selection' : ''}`}><section className="community-work-list" aria-label="社区作品列表" aria-busy={loading}>
      {loading ? <div className="community-empty"><LoaderCircle className="spin" size={22} />正在读取作品…</div> : !items.length ? <div className="community-empty"><Package size={28} /><strong>{error ? '作品暂未载入' : scope === 'mine' ? '还没有发布作品' : query ? '没有匹配的作品' : '暂时没有认证的功能或工作台'}</strong>{scope === 'mine' && <button className="secondary-button" onClick={() => setPublish(true)}>上传第一个作品<ArrowRight size={15} /></button>}</div> : items.map(work => <button className={`community-work-row${detailOpen && selected?.id === work.id ? ' selected' : ''}`} aria-pressed={detailOpen && selected?.id === work.id} aria-haspopup="dialog" aria-controls={detailId} key={work.id} onClick={event => openWork(work, event.currentTarget)}><WorkCover key={work.imageUrl} url={work.imageUrl} size={23} /><span className="community-work-copy"><strong>{work.name}{work.reviewStatus === 'VERIFIED' && <ShieldCheck size={13} aria-label="已认证" />}</strong><span>{work.summary}</span><small>{work.author.username}<i />{work.latestVersion?.version ?? '暂无版本'}{work.installation && <><i />{work.installation.versionId === work.latestVersion?.id ? '已安装' : '可更新'}</>}{scope === 'mine' && <><i />{communityStatus(work)}</>}</small></span><ArrowRight size={15} /></button>)}
      {cursor && <button className="secondary-button community-load-more" disabled={moreBusy} onClick={() => void more()}>{moreBusy ? '正在读取…' : '加载更多作品'}</button>}
    </section>
      <DetailDrawer id={detailId} aria-label="社区作品详情" className="community-detail" open={detailOpen} itemId={selected?.id} onDismiss={closeWork}>
        {selected && <WorkDetail key={selected.id} detailRevision={detailRevision} work={selected} downloaded={downloaded} busy={busy} onDownload={() => void run('下载社区作品', downloadSelected)} onInstall={() => void run('安装功能', () => installDownload(downloaded!))} onSave={() => void run('保存文件', async () => { const result = await window.modmind.community.save(downloaded!.downloadId); if (result) setNotice('已保存：' + result.path) })} onImport={onImport ? () => void run('导入开发副本', () => onImport(downloaded!.downloadId)) : undefined} onManage={onManage} />}
      </DetailDrawer>
    </div>
    {busy && <div className="community-transfer" role="status"><LoaderCircle size={15} className="spin" /><span>{busy}{job?.phase === 'downloading' && job.total > 0 ? ` · ${Math.min(100, Math.round(job.completed / job.total * 100))}%` : ''}</span>{job && ['downloading','uploading'].includes(job.phase) && <button className="secondary-button compact" onClick={() => void window.modmind.community.cancel()}>取消传输</button>}</div>}
    {publish && <CommunityPublishDialog prepare={() => window.modmind.community.prepareFile()} onClose={() => { setPublish(false); if (scope === 'mine') setRevision(value => value + 1) }} />}
  </>
}
function WorkDetail({ work, detailRevision, downloaded, busy, onDownload, onInstall, onSave, onImport, onManage }: { work: CommunityWork; detailRevision: number; downloaded?: CommunityDownload; busy: string; onDownload: () => void; onInstall: () => void; onSave: () => void; onImport?: () => void; onManage?: ManageExtension }): React.JSX.Element {
  const [detail, setDetail] = useState<CommunityWork>(), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    setDetail(undefined)
    setError('')
    void window.modmind.community.detail(work.id).then(value => {
      if (active) setDetail(value)
    }).catch(cause => {
      if (active) setError(communityError(cause))
    })
    return () => { active = false }
  }, [work.id, detailRevision, retry])
  const current = detail ?? work
  const cover = current.imageUrl ?? work.imageUrl
  const downloadBlock = communityDownloadBlock(current)
  const size = current.latestVersion ? communitySizeBytes(current.latestVersion.sizeBytes) : undefined
  const sizeNoticeId = useId()
  const largeDownload = !downloadBlock && size !== undefined && size > COMMUNITY_LARGE_DOWNLOAD_BYTES
  const importable = Boolean(downloaded && onImport && ['feature', 'studio'].includes(downloaded.kind) && fitsDevelopmentCopy(downloaded))
  const installation = work.installation ?? current.installation
  const manage = current.category === 'PLUGIN' && installation && onManage ? () => onManage(installation) : undefined
  const upToDate = installation && installation.versionId === current.latestVersion?.id
  const action = current.category !== 'PLUGIN' || (onImport && size !== undefined && size > DEVELOPER_PACKAGE_MAX_BYTES) ? '下载作品' : onImport ? '下载并导入' : !current.installation ? '下载安装'
    : current.installation.versionId === current.latestVersion?.id ? '重新安装' : '更新功能'
  return <>
    <div className="community-detail-heading">
      <WorkCover key={cover} url={cover} size={27} />
      <span><h2>{current.name}</h2><span>{current.author.username}</span></span>
    </div>
    <div className="community-status">{current.reviewStatus === 'VERIFIED' && <ShieldCheck size={14} />}{communityStatus(current)}</div>
    <p className="community-description">{current.summary}</p>
    <div className="community-detail-action">
      {manage && upToDate ? <>
        <button className="primary-button" disabled={Boolean(busy)} onClick={manage}>去管理<ArrowRight size={16} /></button>
        {downloaded && <button className="secondary-button" disabled={Boolean(busy)} onClick={onSave}>另存为文件</button>}
      </> : downloaded && downloaded.versionId === current.latestVersion?.id ? <>
        <button className="primary-button" disabled={Boolean(busy)} onClick={downloaded.kind === 'artifact' ? onSave : importable ? onImport : onInstall}>
          {importable ? <><FolderOpen size={16} />导入开发副本</> : downloaded.kind === 'artifact' ? <><Download size={16} />保存下载包</> : <><Check size={16} />安装功能</>}
        </button>
        {downloaded.kind !== 'artifact' && <button className="secondary-button" disabled={Boolean(busy)} onClick={onSave}>另存为文件</button>}
        {importable && <button className="secondary-button" disabled={Boolean(busy)} onClick={onInstall}>安装使用</button>}
      </> : <>
        {largeDownload && <p className="community-size-notice" id={sizeNoticeId}><TriangleAlert size={15} aria-hidden="true" />文件较大（{communitySizeLabel(size)}），请留意流量。</p>}
        <button className="primary-button" aria-describedby={largeDownload ? sizeNoticeId : undefined} disabled={Boolean(busy) || !detail || Boolean(downloadBlock)} onClick={onDownload}>
          <Download size={16} />{downloadBlock ?? action}
        </button>
      </>}
      {manage && !upToDate && <button className="secondary-button" onClick={manage}>去管理</button>}
    </div>
    <dl className="community-metadata">
      <div><dt>当前版本</dt><dd>{current.latestVersion?.version ?? '暂无'}</dd></div>
      <div><dt>下载大小</dt><dd>{size === undefined ? '—' : communitySizeLabel(size)}</dd></div>
      <div><dt>来源</dt><dd>ModMind 社区</dd></div>
    </dl>
    <section className="community-about">
      <h3>作品说明</h3>
      {error ? <p className="community-error">{error}<button className="secondary-button compact" onClick={() => setRetry(value => value + 1)}>重试</button></p>
        : !detail ? <p role="status">正在读取…</p> : <p>{detail.description || detail.summary}</p>}
    </section>
    {detail?.latestVersion?.releaseNotes && <section className="community-about"><h3>本次更新</h3><p>{detail.latestVersion.releaseNotes}</p></section>}
  </>
}
