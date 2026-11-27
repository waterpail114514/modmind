import { useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { ArrowLeft, ChevronRight, Download, ExternalLink, RefreshCw, X } from 'lucide-react'
import DOMPurify from 'dompurify'
import { marked } from 'marked'
import { reportClientFailure } from '../../../src/renderer/src/lib/clientFailure'
import type { McmodCaptchaChallenge, McmodFileInfo, ModpackCatalogPlan, ModpackCatalogProject, ModpackFileOption, ProjectInfo } from '../../../src/shared/types'
import { CatalogIcon, hitKey, providerLabels, type CatalogHit } from './catalogDisplay'
import type { InstalledMods } from './ThirdPartyModsWorkspace'

type File = ModpackFileOption | (McmodFileInfo & { provider: 'mcmod' })
type Frame = { hit: CatalogHit; related: boolean; versionId?: string }
type Resource<T> = { value?: T; error?: string; loading: boolean }
const app = () => window.modmind.modpack
const errorText = (error: unknown) => reportClientFailure(error)
const identity = (file: File) => file.provider === 'mcmod' ? file.fileKey : file.versionId
const channels = { release: '正式版', beta: '测试版', alpha: '预览版' }
const relations = { required: '必需前置', optional: '可选', incompatible: '不兼容', embedded: '内含' }
const states = { installed: '已安装', new: '待安装', update: '将替换', unresolved: '待核对' }
const bytes = (value: number) => value >= 1024 ** 2 ? (value / 1024 ** 2).toFixed(1) + ' MB' : Math.ceil(value / 1024) + ' KB'

function useResource<T>(key: string, load: () => Promise<T>) {
  const [result, setResult] = useState<{ key: string; data: Resource<T> }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!key) return
    let current = true
    setResult({ key, data: { loading: true } })
    void load().then(value => {
      if (current) setResult({ key, data: { value, loading: false } })
    }).catch(error => {
      if (current) setResult({ key, data: { error: errorText(error), loading: false } })
    })
    return () => { current = false }
  }, [key, attempt])
  const data = key && result?.key === key ? result.data : { loading: Boolean(key) }
  return { ...data, retry: () => { setResult({ key, data: { loading: true } }); retry(value => value + 1) } }
}

function httpsUrl(value: string): string | undefined {
  try { const url = new URL(value); return url.protocol === 'https:' ? url.href : undefined }
  catch { return undefined }
}

function CatalogDescription({ body, format }: { body: string; format?: 'markdown' | 'html' }) {
  const safe = useMemo(() => {
    const html = format === 'html' ? body : marked.parse(body, { async: false, gfm: true })
    const fragment = DOMPurify.sanitize(html, {
      RETURN_DOM_FRAGMENT: true,
      ALLOWED_TAGS: ['p', 'h1', 'h2', 'h3', 'h4', 'strong', 'em', 's', 'del', 'br', 'hr', 'ul', 'ol', 'li', 'pre', 'code', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'a', 'img', 'details', 'summary'],
      ALLOWED_ATTR: ['href', 'src', 'alt', 'title', 'open'],
      ALLOW_DATA_ATTR: false
    })
    for (const node of fragment.querySelectorAll('a[href], img[src]')) {
      const attribute = node.tagName === 'A' ? 'href' : 'src'
      const url = httpsUrl(node.getAttribute(attribute) ?? '')
      if (!url) node.removeAttribute(attribute)
      else node.setAttribute(attribute, url)
      if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer') }
      else { node.setAttribute('loading', 'lazy'); node.setAttribute('referrerpolicy', 'no-referrer') }
    }
    const container = document.createElement('div')
    container.append(fragment)
    return container.innerHTML
  }, [body, format])
  return <div className="catalog-markdown" dangerouslySetInnerHTML={{ __html: safe }} />
}

function FetchFeedback({ resource, label }: { resource: Resource<unknown> & { retry: () => void }; label: string }) {
  if (resource.loading) return <p className="catalog-empty" role="status">{label}…</p>
  if (!resource.error) return null
  return <p className="catalog-message" role="alert">{resource.error} <button onClick={resource.retry}>重试</button></p>
}

function matchesProject(file: McmodFileInfo, project: ProjectInfo) {
  const loaders = file.loaders.map(loader => loader.toLowerCase().replace(/\s+/g, ''))
  return file.minecraftVersion.split('/').map(version => version.trim()).includes(project.minecraftVersion)
    && (!loaders.length || loaders.includes(project.loader))
}

export default function CatalogDetail({ hit, project, visible, installed, headingRef, close, transferring, setTransferring, onInstalled }: {
  hit: CatalogHit
  project: ProjectInfo
  visible: boolean
  installed: InstalledMods
  headingRef: RefObject<HTMLHeadingElement>
  close: () => void
  transferring: boolean
  setTransferring: (value: boolean) => void
  onInstalled: () => void
}) {
  const [frames, setFrames] = useState<Frame[]>([{ hit, related: false }])
  const current = frames.at(-1)!
  useEffect(() => { if (visible) headingRef.current?.focus({ preventScroll: true }) }, [current, headingRef, visible])
  function back() {
    if (transferring) return
    if (frames.length === 1) close()
    else setFrames(values => values.slice(0, -1))
  }
  function openRelated(provider: ModpackFileOption['provider'], projectId: string, name: string, versionId?: string) {
    if (transferring) return
    const index = frames.findIndex(frame => frame.hit.provider === provider && frame.hit.projectId === projectId)
    if (index >= 0) { setFrames(values => values.slice(0, index + 1)); return }
    setFrames(values => [...values, { related: true, versionId, hit: { provider, projectId, slug: projectId, name, summary: '', projectUrl: '', downloads: 0, clientSide: 'unknown', serverSide: 'unknown' } }])
  }
  useEffect(() => {
    if (!visible) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || transferring) return
      event.preventDefault()
      back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible, frames.length, transferring, close])

  return <div className="catalog-detail">
    {frames.map((frame, index) => <DetailFrame key={hitKey(frame.hit)} frame={frame} active={index === frames.length - 1} project={project}
      installed={installed} headingRef={headingRef} back={back} onInstalled={onInstalled}
      transferring={transferring} setTransferring={setTransferring} openRelated={openRelated} />)}
  </div>
}

function DetailFrame({ frame, active, project, installed, headingRef, back, onInstalled, transferring, setTransferring, openRelated }: {
  frame: Frame; active: boolean; project: ProjectInfo; installed: InstalledMods
  headingRef: RefObject<HTMLHeadingElement>; back: () => void; onInstalled: () => void
  transferring: boolean; setTransferring: (value: boolean) => void
  openRelated: (provider: ModpackFileOption['provider'], projectId: string, name: string, versionId?: string) => void
}) {
  const { hit } = frame
  const automatic = hit.provider !== 'mcmod' ? hit.provider : undefined
  const [tab, setTab] = useState<'about' | 'versions'>('versions')
  const [choice, setChoice] = useState(frame.versionId ?? '')
  const [notice, setNotice] = useState('')
  const [failure, setFailure] = useState('')
  const [showNotes, setShowNotes] = useState(false)
  const [challenge, setChallenge] = useState<McmodCaptchaChallenge | null>(null)
  const [captcha, setCaptcha] = useState('')
  const [captchaAction, setCaptchaAction] = useState('')
  const captchaInput = useRef<HTMLInputElement>(null)
  const transfer = useRef(false)

  const details = useResource<ModpackCatalogProject>(automatic && tab === 'about' ? hitKey(hit) : '', () => app().providerDetails(automatic!, hit.projectId))
  const versions = useResource<File[]>(hitKey(hit), async () => automatic ?
    app().listProviderFiles(automatic, hit.projectId) :
    (await app().listMcmodFiles(hit.projectId)).filter(file => matchesProject(file, project)).map(file => ({ ...file, provider: 'mcmod' }))
  )
  const files = useMemo(() => [...(versions.value ?? [])].sort((left, right) => {
    const rank = (file: File) => file.provider === 'mcmod' || file.channel === 'release' ? 0 : file.channel === 'beta' ? 2 : file.channel === 'alpha' ? 3 : 1
    return rank(left) - rank(right) || (('publishedAt' in right ? right.publishedAt : '') ?? '').localeCompare(('publishedAt' in left ? left.publishedAt : '') ?? '')
  }), [versions.value])
  const file = files.find(entry => identity(entry) === choice) ?? files[0]
  const fileId = file ? identity(file) : ''
  const review = useResource<ModpackCatalogPlan>(automatic && fileId ? hitKey(hit) + ':' + fileId : '', () =>
    app().plan({ required: [], catalogVersion: { provider: automatic, projectId: hit.projectId, versionId: fileId, projectPath: project.path } }) as Promise<ModpackCatalogPlan>
  )
  const notes = useResource<string>(automatic && fileId && showNotes ? fileId : '', () => app().providerReleaseNotes(automatic!, hit.projectId, fileId))
  const current = installed.get(hitKey(hit))
  const pending = review.value?.entries.filter(entry => entry.status === 'new' || entry.status === 'update') ?? []
  const size = pending.reduce((sum, entry) => sum + (entry.bytes ?? 0), 0)
  const reviewBlocked = Boolean(review.value?.issues.length || review.error)
  const replacement = review.value?.entries.some(entry => entry.id === review.value?.root && entry.status === 'update')
  const link = httpsUrl(details.value?.projectUrl ?? hit.projectUrl)
  const title = hit.localized ?? details.value?.name ?? hit.name
  useEffect(() => { if (challenge) captchaInput.current?.focus() }, [challenge?.sessionId])

  async function run(action: () => Promise<void>) {
    if (transfer.current || transferring) return
    transfer.current = true
    setTransferring(true)
    setFailure('')
    setNotice('')
    try { await action() }
    catch (error) { setFailure(errorText(error)) }
    finally { transfer.current = false; setTransferring(false); setCaptchaAction('') }
  }

  async function install() {
    if (!file) return
    setTab('versions')
    if (file.provider === 'mcmod') {
      await run(async () => {
        setCaptcha('')
        setChallenge(await app().beginMcmodDownload(file.projectId, file.fileKey))
      })
      return
    }
    const id = review.value?.catalogPlanId
    if (!id) return
    await run(async () => {
      const result = await app().applyPlan({ catalogPlanId: id }) as { installed: string[] }
      const message = '已校验并加入整合包 · ' + result.installed.length + ' 个文件'
      setNotice(message)
      onInstalled()
      review.retry()
    })
  }

  async function submitCaptcha() {
    if (!challenge || !captcha.trim()) return
    await run(async () => {
      setCaptchaAction('submit')
      const result = await app().submitMcmodCaptcha(challenge.sessionId, captcha)
      setCaptcha('')
      if (result.success) {
        setChallenge(null)
        setNotice(result.message)
        onInstalled()
      } else {
        setChallenge(result.captchaDataUrl ? { ...challenge, captchaDataUrl: result.captchaDataUrl, attemptsRemaining: result.attemptsRemaining } : null)
        setFailure(result.message)
      }
    })
  }
  const ready = Boolean(file && (file.provider === 'mcmod' || review.value?.catalogPlanId && pending.length) && !review.loading && !transferring)

  return <article className="catalog-detail-frame" hidden={!active}>
    <header className="catalog-detail-head">
      <div className="catalog-detail-title">
        <CatalogIcon hit={hit} />
        <div className="catalog-detail-identity">
          <h2 ref={active ? headingRef : undefined} tabIndex={-1} title={title}>{title}</h2>
          <p>{[hit.original, providerLabels[hit.provider], hit.author, current && (current.status === 'installed' ? '已安装 ' + current.versionName : '待核对')].filter(Boolean).join(' · ')}</p>
        </div>
        {frame.related
          ? <button type="button" className="secondary-button compact" onClick={back} disabled={transferring}><ArrowLeft size={15} />返回上一级</button>
          : <button type="button" className="icon-button" aria-label="关闭详情" title="关闭详情" onClick={back} disabled={transferring}><X size={16} /></button>}
      </div>
      <div className="catalog-detail-nav">
        <div className="catalog-tabs" role="group" aria-label="模组详情">
          <button type="button" aria-pressed={tab === 'versions'} disabled={transferring || Boolean(challenge)} onClick={() => setTab('versions')}>版本与前置</button>
          <button type="button" aria-pressed={tab === 'about'} disabled={transferring || Boolean(challenge)} onClick={() => setTab('about')}>简介</button>
        </div>
        {link && <a className="secondary-button compact" href={link} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} />平台页面</a>}
      </div>
    </header>
    {tab === 'about' && <div className="catalog-about">
      {hit.summary && <p>{hit.summary}</p>}
      {automatic && <FetchFeedback resource={details} label="正在读取简介" />}
      {details.value?.description && <CatalogDescription body={details.value.description} format={details.value.descriptionFormat} />}
      {!hit.summary && !details.loading && !details.error && !details.value?.description && <p>{details.value?.summary || '作者尚未提供简介'}</p>}
      {details.value?.license && <p className="catalog-muted">许可 · {details.value.license}</p>}
    </div>}
    <div className="catalog-versions" hidden={tab !== 'versions'}>
      <section className="catalog-releases" aria-label="兼容版本">
        <h3>兼容版本</h3>
        <FetchFeedback resource={versions} label="正在读取版本" />
        {!versions.loading && !versions.error && !files.length && <p className="catalog-empty">没有匹配 {project.minecraftVersion} · {project.loader} 的文件</p>}
        {files.map(entry => <button type="button" className="catalog-release" aria-pressed={fileId === identity(entry)} key={identity(entry)} disabled={transferring || Boolean(challenge)} onClick={() => {
          setChoice(identity(entry)); setNotice(''); setFailure(''); setShowNotes(false)
        }}>
          <strong>{entry.provider === 'mcmod' ? entry.filename : entry.versionName}</strong>
          <small>{entry.provider === 'mcmod' ? entry.minecraftVersion : [entry.channel && channels[entry.channel], entry.side === 'both' ? '客户端与服务端' : entry.side === 'client' ? '客户端' : entry.side === 'server' ? '服务端' : '', entry.publishedAt?.slice(0, 10)].filter(Boolean).join(' · ')}</small>
          <small>{entry.size ? bytes(entry.size) : ''}{entry.provider !== 'mcmod' && current?.status === 'installed' && current.versionId === entry.versionId ? ' · 已安装' : ''}</small>
        </button>)}
      </section>
      {file && <section className="catalog-review" aria-label="所选版本">
        <h3>{file.filename}</h3>
        {automatic && <>
          <details open={showNotes} onToggle={event => setShowNotes(event.currentTarget.open)}><summary>版本更新说明</summary>
            {showNotes && <><FetchFeedback resource={notes} label="正在读取更新说明" />{notes.value && <CatalogDescription body={notes.value} />}{notes.value === '' && <p className="catalog-muted">此版本未提供更新说明</p>}</>}
          </details>
          <FetchFeedback resource={review} label="正在检查版本与前置" />
          {review.value && <>
            <DependencyTree plan={review.value} open={openRelated} />
            {review.value.issues.map(issue => <p key={issue} className="catalog-message" role="alert">{issue}</p>)}
          </>}
        </>}
        {!automatic && <p className="catalog-muted">此来源需输入验证码后下载。</p>}
        {challenge && <form className="catalog-captcha" aria-label="MC 百科验证码" onSubmit={event => { event.preventDefault(); void submitCaptcha() }}>
          <div><strong>MC 百科验证码</strong><button type="button" className="icon-button" aria-label="关闭验证码" disabled={transferring} onClick={() => { setChallenge(null); setFailure('') }}><X size={15} /></button></div>
          <div><img src={challenge.captchaDataUrl} alt="验证码" /><button type="button" className="icon-button" aria-label="刷新验证码" disabled={transferring} onClick={() => void run(async () => {
            setCaptcha('')
            setChallenge(await app().refreshMcmodCaptcha(challenge.sessionId))
          })}><RefreshCw size={15} /></button></div>
          <label>验证码<input ref={captchaInput} type="text" value={captcha} maxLength={8} autoComplete="off" onChange={event => setCaptcha(event.target.value)} /></label>
          <div><span>剩余 {challenge.attemptsRemaining} 次</span><button type="submit" className="primary-button compact" disabled={!captcha.trim() || transferring}>{captchaAction === 'submit' ? '正在校验…' : '校验并下载'}</button></div>
        </form>}
      </section>}
    </div>
    <footer className="catalog-install">
      <div>{notice ? <span role="status">{notice}</span> : failure ? <span role="alert">{failure} {automatic && <button onClick={() => { setFailure(''); review.retry() }}>重新预览</button>}</span>
        : transferring ? <span role="status">正在下载并校验…</span>
        : pending.length ? <span>{pending.length} 个文件{size ? ' · ' + bytes(size) : ''}</span>
        : review.value?.catalogPlanId ? <span>此版本和必需前置已安装</span> : reviewBlocked ? <span>请先处理安装冲突</span> : <span>{project.minecraftVersion} · {project.loader}</span>}</div>
      <button className="primary-button compact" type="button" disabled={!ready || Boolean(challenge)} onClick={() => void install()}>
        <Download size={16} />{transferring ? '处理中…' : replacement ? '替换为此版本' : '加入整合包'}
      </button>
    </footer>
  </article>
}

function DependencyTree({ plan, open }: { plan: ModpackCatalogPlan; open: (provider: ModpackFileOption['provider'], projectId: string, name: string, versionId?: string) => void }) {
  const byId = new Map(plan.entries.map(entry => [entry.id, entry]))
  const byParent = new Map<string, ModpackCatalogPlan['relationships']>()
  for (const relation of plan.relationships) {
    const outgoing = byParent.get(relation.from) ?? []
    outgoing.push(relation)
    byParent.set(relation.from, outgoing)
  }
  const shown = new Set([plan.root])
  function children(id: string): React.ReactNode {
    const edges = byParent.get(id)
    if (!edges?.length) return null
    return <ul className="catalog-tree">{edges.map((edge, index) => {
      const entry = byId.get(edge.to)
      const provider = edge.to.startsWith('modrinth:') ? 'modrinth' : 'curseforge'
      const projectId = edge.to.slice(edge.to.indexOf(':') + 1)
      const name = entry?.name ?? projectId
      const descend = edge.kind === 'required' && !shown.has(edge.to)
      if (descend) shown.add(edge.to)
      return <li key={edge.to + ':' + edge.kind + ':' + index}>
        <button type="button" onClick={() => open(provider, projectId, name, entry?.versionId)}><span><strong>{name}</strong><small>{[relations[edge.kind], entry?.version, entry && states[entry.status]].filter(Boolean).join(' · ')}</small></span><ChevronRight size={15} /></button>
        {descend && children(edge.to)}
      </li>
    })}</ul>
  }
  return plan.relationships.length ? <div><h3>前置与关系</h3>{children(plan.root)}</div> : <p className="catalog-muted">此版本未声明前置</p>
}
