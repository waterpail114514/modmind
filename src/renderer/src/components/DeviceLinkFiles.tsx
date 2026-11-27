import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { LinkDeviceOverview, LinkExchangeView, LinkPackagePreview, LinkReceivedPreview } from '../../../shared/deviceLink'
import ProjectPicker from './ProjectPicker'
import './device-link.css'

function bytes(count: number): string {
  if (count < 1024) return count + ' B'
  const [scale, unit] = count < 1024 ** 2 ? [1024, 'KiB'] : [1024 ** 2, 'MiB']
  return (count / Number(scale)).toLocaleString(undefined, { maximumFractionDigits: 2 }) + ' ' + unit
}
const date = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString() : ''
const storageLabels: Record<string, string> = { ready: '可恢复', complete: '可恢复', available: '可恢复', uploaded: '可恢复', verified: '可恢复', pending: '待上传', uploading: '待上传', deleted: '已删除', expired: '已过期' }

function makeKey(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export default function DeviceLinkFilesDialog({ onClose }: { onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [overview, setOverview] = useState<LinkDeviceOverview>()
  const [error, setError] = useState('')

  useEffect(() => {
    dialog.current?.showModal()
    let current = true
    void window.modmind.remote.overview(true).then(value => { if (current) setOverview(value) })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : '暂时无法连接联动服务') })
    return () => { current = false }
  }, [])

  return <dialog ref={dialog} className="dialog device-link-files-dialog" aria-labelledby="device-link-files-title" onClose={onClose}>
    <div className="dialog-header">
      <h2 id="device-link-files-title">云端备份</h2>
      <button className="icon-button" type="button" aria-label="关闭" onClick={onClose}><X size={16}/></button>
    </div>
    {error ? <p role="alert">{error}</p> : overview?.deviceId ? <DeviceLinkFiles overview={overview}/> :
      <p>{overview ? '在账号中连接设备后即可使用。' : '正在获取云端工程…'}</p>}
  </dialog>
}

export function DeviceLinkFiles({ overview, refreshToken = 0, onChanged, integrated = false }: { overview: LinkDeviceOverview; refreshToken?: number; onChanged?(): void; integrated?: boolean }) {
  const api = window.modmind.remote.exchange
  const [view, setView] = useState<LinkExchangeView>()
  const [local, setLocal] = useState<Pick<LinkExchangeView, 'packages' | 'received'>>({ packages: [], received: [] })
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([])
  const [chats, setChats] = useState<{ id: string; title: string }[]>([])
  const [project, setProject] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [pending, setPending] = useState<LinkPackagePreview>()
  const [received, setReceived] = useState<LinkReceivedPreview>()
  const [confirmApply, setConfirmApply] = useState(false)
  const [destination, setDestination] = useState<'private' | 'backup'>('backup')
  const [key, setKey] = useState('')
  const [days, setDays] = useState(14)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [progress, setProgress] = useState<LinkExchangeView['progress']>()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [sort, setSort] = useState('newest')
  const operation = useRef(false)
  const packageSelection = useRef(0)

  const report = (error: unknown) => setStatus(error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '文件操作未完成')

  const refresh = async () => {
    const next = await api.overview()
    setView(next)
    setLocal(next)
    setPending(current => current && (next.packages.find(item => item.id === current.id) ?? current))
  }
  const run = async (action: () => Promise<void>) => {
    if (operation.current) return
    operation.current = true
    setBusy(true)
    setStatus('')
    setProgress(undefined)
    try { await action() } catch (error) { report(error) }
    finally { operation.current = false; setBusy(false) }
  }

  useEffect(() => {
    let active = true
    const initial = api.overview()
    void initial.then(next => { if (active) { setView(next); setLocal(next) } }).catch(error => { if (active) report(error) })
    void api.projects().then(value => { if (active) setProjects(value) }).catch(error => { if (active) report(error) })
    return () => { active = false }
  }, [api, overview.deviceId, refreshToken])

  useEffect(() => {
    let active = true
    setSelected([])
    setChats([])
    if (project) void api.conversations(project).then(items => { if (active) setChats(items) }).catch(error => { if (active) report(error) })
    return () => { active = false }
  }, [api, project])

  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void api.progress().then(setProgress).catch(() => undefined), 500)
    return () => clearInterval(timer)
  }, [api, busy])

  const usePending = (item: LinkPackagePreview) => {
    setPending(item)
    if (item.action === 'private' || item.action === 'backup') setDestination(item.action)
  }

  const versions = (view?.versions ?? []).filter(version => (kind === 'all' || version.kind === kind) &&
    (!query.trim() || [version.label, version.projectId, version.id].some(value => value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))))
    .sort((a, b) => sort === 'size' ? b.sizeBytes - a.sizeBytes : (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))
  return <div className={`device-link-file-list${integrated ? ' cloud-files' : ''}`}>
    {integrated ? <div className="cloud-files-heading"><h3>工程备份与恢复</h3></div> : null}
    <p className="device-link-status" role="status">{status || (busy && progress ? bytes(progress.done) + ' / ' + bytes(progress.total) : busy ? '正在处理文件…' : '选择工程或恢复云端版本')}</p>
    <div className="device-link-actions">
      {!integrated ? <><button type="button" className="secondary-button compact" disabled={busy} onClick={() => void run(refresh)}>刷新云端版本</button>
      <button type="button" className="text-button" onClick={() => void api.openStorage().catch(report)}>官网管理空间</button></> : null}
      {busy ? <button type="button" className="text-button" onClick={() => void api.pause().catch(report)}>暂停文件操作</button> : null}
    </div>
    <div className="device-link-list device-link-files-scroll">
      <div className="device-link-row">
        <div className="device-link-project-field"><span>工程</span><ProjectPicker projects={projects} value={project} onChange={value => { packageSelection.current++; setProject(value); setPending(undefined); setKey('') }}/></div>
        <button type="button" className={`${pending ? 'secondary-button' : 'primary-button'} compact`} disabled={busy || !project} onClick={() => void run(async () => {
          const selection = packageSelection.current
          const item = await api.prepare(project, selected)
          setLocal(current => ({ ...current, packages: [item, ...current.packages.filter(entry => entry.id !== item.id)] }))
          if (packageSelection.current === selection) setPending(item)
          else setStatus(`工程包“${item.name}”已准备，可在列表中选择`)
        })}>准备工程包</button>
      </div>
      {chats.length ? <details className="device-link-details">
        <summary>随工程保存对话{selected.length ? '（' + selected.length + '）' : ''}</summary>
        <div className="device-link-chat-list">{chats.map(chat => <label key={chat.id}>
          <input type="checkbox" checked={selected.includes(chat.id)} onChange={event => {
            setSelected(previous => event.target.checked ? [...previous, chat.id] : previous.filter(id => id !== chat.id))
          }}/>{chat.title}
        </label>)}</div>
      </details> : null}
      {local.packages.length ? <label className="device-link-row">已准备的工程包 <select value={pending?.id ?? ''} onChange={event => {
        packageSelection.current++
        setKey('')
        const item = local.packages.find(candidate => candidate.id === event.target.value)
        if (item) usePending(item)
        else setPending(undefined)
      }}>
        <option value="">选择已准备的包</option>
        {pending && !local.packages.some(item => item.id === pending.id) ? <option value={pending.id}>{pending.name}</option> : null}
        {local.packages.map(item => <option value={item.id} key={item.id}>{item.name} · {bytes(item.sizeBytes)}</option>)}
      </select></label> : null}
      {pending ? <div className="device-link-group">
        <strong>{pending.name}</strong>
        <span>{pending.fileCount} 个文件 · {pending.conversationCount} 段对话 · {bytes(pending.sizeBytes)}</span>
        <label>保存到 <select value={destination} disabled={busy || !!pending.action} onChange={event => setDestination(event.target.value as typeof destination)}>
          <option value="private">账号私有空间</option>
          <option value="backup">平台托管备份</option>
        </select></label>
          {destination === 'backup' ? <label>保留天数 <input type="number" value={days} min={1} max={30} disabled={busy} onChange={event => setDays(Number(event.target.value))}/></label> : null}
          <label>恢复密钥 <input type="password" value={key} onChange={event => setKey(event.target.value.trim())} autoComplete="off"/></label>
          <div className="device-link-actions">
            <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
              const value = makeKey()
              setKey(value)
              await navigator.clipboard.writeText(value)
              setStatus('密钥已复制，请保存以便恢复')
            })}>生成并复制密钥</button>
            <button type="button" className="primary-button compact" disabled={busy || !key || !view?.storage} onClick={() => void run(async () => {
              const version = await api.saveStorage(pending.id, destination, key, destination === 'backup' ? days : undefined)
              setPending(current => current?.id === pending.id ? undefined : current)
              setStatus(version.warning ?? '已上传加密版本，恢复密钥已在本机安全保存')
              await refresh()
              onChanged?.()
            })}>上传加密版本</button>
          </div>
        <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
          await api.removeLocal(pending.id)
          setPending(current => current?.id === pending.id ? undefined : current)
          setLocal(await api.localPackages())
        })}>移除暂存备份包</button>
      </div> : null}
      {local.received.length ? <label className="device-link-row">已校验的工程 <select value={received?.id ?? ''} disabled={busy} onChange={event => {
        const id = event.target.value
        setConfirmApply(false)
        if (!id) setReceived(undefined)
        else void run(async () => setReceived(await api.previewReceived(id)))
      }}>
        <option value="">选择待安装的工程</option>
        {received && !local.received.some(item => item.id === received.id) ? <option value={received.id}>{received.name}</option> : null}
        {local.received.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label> : null}
      {received ? <div className="device-link-group">
        <strong>{received.name} · 已校验</strong>
        <span>{received.fileCount} 个文件 · 解包大小 {bytes(received.sizeBytes)}</span>
        {received.localRevision ? <details>
          <summary>{received.totalChanges} 个文件有差异</summary>
          <ul className="device-link-changes">{received.changes.map(change => <li key={change.path}>
            {change.before ? change.after ? '修改' : '移除' : '新增'} {change.path}
          </li>)}</ul>
        </details> : null}
        {confirmApply && received.canApply ? <span>将按收到的版本更新原工程，并在原工程旁保留恢复点。</span> : null}
        <div className="device-link-actions">
          <button type="button" className="primary-button compact" disabled={busy || confirmApply} onClick={() => void run(async () => {
            const result = await api.installCopy(received.id)
            setStatus('已安装 ' + result.name + '，可从最近工程打开')
            setReceived(undefined)
            setLocal(await api.localPackages())
            setProjects(await api.projects())
          })}>安装为{received.localRevision ? '副本' : '工程'}</button>
          {received.canApply ? <button type="button" className="secondary-button compact" disabled={busy} onClick={() => {
            if (!confirmApply) setConfirmApply(true)
            else void run(async () => {
              const result = await api.apply(received.id, received.localRevision!)
              setStatus('已应用，恢复点在 ' + result.recovery)
              setConfirmApply(false)
              setReceived(undefined)
              setLocal(await api.localPackages())
            })
          }}>{confirmApply ? '确认应用并保留恢复点' : '应用到原工程'}</button> : null}
          {confirmApply ? <button type="button" className="text-button" onClick={() => setConfirmApply(false)}>返回</button> : null}
          {!confirmApply ? <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
            await api.removeLocal(received.id)
            setReceived(undefined)
            setLocal(await api.localPackages())
          })}>移除暂存恢复包</button> : null}
        </div>
      </div> : null}
      {!integrated && view?.spaces.map(space => <div className="device-link-group" key={space.kind}>
        <strong>{space.kind === 'backup' ? '托管备份' : '账号私有空间'}</strong>
        {space.usedBytes !== undefined ? <span>已用 {bytes(space.usedBytes)}{space.reservedBytes ? ' · 预留 ' + bytes(space.reservedBytes) : ''}</span> : null}
        {space.remainingDownloadBytes !== undefined ? <span>剩余下载授权额度 {bytes(space.remainingDownloadBytes)}</span> : null}
        {space.expiresAt ? <span>写入截止 {date(space.expiresAt)}</span> : null}
        {space.retrieveUntil ? <span>取回截止 {date(space.retrieveUntil)}</span> : null}
      </div>)}
      {view?.versions.length ? <div className="device-link-group">
        <strong>云端版本</strong>
        {integrated ? <div className="cloud-version-filters"><input type="search" aria-label="搜索云端版本" placeholder="搜索工程或版本" value={query} onChange={event => setQuery(event.target.value)}/><select aria-label="筛选空间" value={kind} onChange={event => setKind(event.target.value)}><option value="all">全部空间</option><option value="private">私有空间</option><option value="backup">托管备份</option></select><select aria-label="版本排序" value={sort} onChange={event => setSort(event.target.value)}><option value="newest">最近备份</option><option value="size">文件大小</option></select></div> : null}
        <label>恢复密钥 <input type="password" value={key} onChange={event => setKey(event.target.value.trim())} autoComplete="off"/></label>
        <div className={integrated ? 'cloud-version-list' : undefined}>{versions.map(version => <div className={integrated ? 'cloud-version-row' : 'device-link-row'} key={version.id}>
          <div className="device-link-object">
            <strong>{version.label ?? '工程备份'}</strong>
            <small>{bytes(version.sizeBytes)} · {version.kind === 'backup' ? '托管备份' : '私有空间'} · {storageLabels[version.status] ?? version.status}{version.createdAt ? ' · ' + date(version.createdAt) : ''}{version.expiresAt ? ' · ' + date(version.expiresAt) : ''}</small>
          </div>
          <button type="button" className="secondary-button compact" disabled={busy || !key || storageLabels[version.status] !== '可恢复'} onClick={() => void run(async () => {
            setReceived(await api.restoreStorage(version.id, key))
            setStatus('版本已下载并校验，等待安装')
            try { await window.modmind.remote.cloud.rememberKey(version.projectId, key, version.id) }
            catch { setStatus('版本已下载并校验；恢复密钥未能保存到本机，请保留密钥。') }
            onChanged?.()
          })}>取回版本</button>
        </div>)}</div>
        {versions.length === 0 ? <p>没有匹配的云端版本</p> : null}
      </div> : null}
      {view && view.versions.length === 0 ? <p>暂无云端版本。选择工程后可创建备份。</p> : null}
    </div>
  </div>
}
