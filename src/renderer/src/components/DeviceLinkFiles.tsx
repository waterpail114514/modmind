import { useCallback, useEffect, useRef, useState } from 'react'
import { CloudDownload, RefreshCw } from 'lucide-react'
import type { LinkExchangeView, LinkPackagePreview, LinkReceivedPreview, LinkSpaceView, LinkStorageVersionView } from '../../../shared/deviceLink'
import type { ProjectInfo } from '../../../shared/types'
import CloudVersionMenu, { useCloudVersionDelete } from './CloudVersionMenu'
import { useConfirmDialog } from './InteractionDialogs'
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

function writeStatus(space: LinkSpaceView | undefined): string {
  if (!space) return '该空间尚未开通'
  const expiry = Date.parse(space.expiresAt ?? '')
  if (expiry <= Date.now()) return '写入已截止' + (space.retrieveUntil ? ' · 取回截止 ' + date(space.retrieveUntil) : '')
  return space.expiresAt ? '写入截止 ' + date(space.expiresAt) : ''
}

export function DeviceLinkFiles({ projectPath, projectBusy = false, onManage, onInstalled, saveBeforeRestore, onRestored, managedRecovery }: {
  projectPath?: string
  projectBusy?: boolean
  onManage?: () => void
  onInstalled?: () => void
  saveBeforeRestore?: () => Promise<void>
  onRestored?: (project: ProjectInfo) => void
  managedRecovery?: boolean
}) {
  const api = window.modmind.remote.exchange
  const [view, setView] = useState<LinkExchangeView>()
  const [local, setLocal] = useState<Pick<LinkExchangeView, 'packages' | 'received'>>({ packages: [], received: [] })
  const [chats, setChats] = useState<{ id: string; title: string }[]>([])
  const [projectId, setProjectId] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [pending, setPending] = useState<LinkPackagePreview>()
  const [received, setReceived] = useState<LinkReceivedPreview>()
  const [confirmApply, setConfirmApply] = useState(false)
  const [destination, setDestination] = useState<'private' | 'backup'>('backup')
  const [key, setKey] = useState('')
  const [restoreKey, setRestoreKey] = useState('')
  const [days, setDays] = useState(14)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)
  const [progress, setProgress] = useState<LinkExchangeView['progress']>()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('all')
  const [sort, setSort] = useState('newest')
  const operation = useRef(false)
  const request = useRef(0)
  const receivePanel = useRef<HTMLDivElement>(null)
  const { requestDelete, dialog: deleteDialog } = useCloudVersionDelete()
  const { confirm: confirmRestore, dialog: restoreDialog } = useConfirmDialog()

  const report = (error: unknown) => setStatus(error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '文件操作未完成')

  const refresh = useCallback(async () => {
    const id = ++request.current
    setLoading(true)
    setLoadError('')
    try {
      const [next, idForPath] = await Promise.all([api.overview(), projectPath ? api.projectId(projectPath) : ''])
      if (id !== request.current) return
      setView(next)
      setLocal(next)
      setProjectId(idForPath)
      setPending(current => current && next.packages.find(item => item.id === current.id))
    } catch (error) {
      if (id === request.current) setLoadError(error instanceof Error
        ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '云端备份读取失败')
    } finally {
      if (id === request.current) setLoading(false)
    }
  }, [api, projectPath])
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
    void refresh()
    return () => { request.current++ }
  }, [refresh])

  useEffect(() => {
    if (received) receivePanel.current?.focus()
  }, [received])

  useEffect(() => {
    let active = true
    setSelected([])
    setChats([])
    if (projectId) void api.conversations(projectId).then(items => { if (active) setChats(items) }).catch(error => { if (active) report(error) })
    return () => { active = false }
  }, [api, projectId])

  useEffect(() => {
    if (!busy) return
    const timer = setInterval(() => void api.progress().then(setProgress).catch(() => undefined), 500)
    return () => clearInterval(timer)
  }, [api, busy])

  const usePending = (item: LinkPackagePreview) => {
    setPending(item)
    if (item.action === 'private' || item.action === 'backup') setDestination(item.action)
  }

  const restoreVersion = (version: LinkStorageVersionView) => run(async () => {
    const secret = version.managedRecovery ? undefined : restoreKey
    const preview = await api.restoreStorage(version.id, secret, projectPath)
    setReceived(preview)
    setConfirmApply(false)
    setRestoreKey('')
    setStatus('版本已下载并校验')
    if (secret) {
      try { await window.modmind.remote.cloud.rememberKey(version.projectId, secret, version.id) }
      catch { setStatus('版本已下载并校验；恢复密钥未能保存到本机，请保留密钥。') }
    }
  })

  const removeVersion = async (version: LinkStorageVersionView) => {
    if (operation.current || !await requestDelete(version)) return
    await run(async () => {
      await api.deleteStorageVersion(version.id)
      setView(current => current && { ...current, versions: current.versions.filter(item => item.id !== version.id) })
      setStatus('已删除此备份')
      await refresh()
    })
  }

  const restoreHere = async () => {
    if (!projectPath || !received?.localRevision || !received.canApply || projectBusy || operation.current) return
    if (!await confirmRestore({ title: '恢复到当前项目？', message: '将以这份备份替换项目文件。本机上独有的项目文件也会移入恢复点。',
      detail: projectPath, confirmLabel: '恢复到当前项目', actionIcon: 'restore' })) return
    await run(async () => {
      await saveBeforeRestore?.()
      const preview = await api.previewReceived(received.id, projectPath)
      if (!preview.canApply || preview.localRevision !== received.localRevision) {
        setReceived(preview)
        setStatus('本机文件有变化，请核对差异后再次恢复。')
        return
      }
      const result = await api.applyStorage(preview.id, received.localRevision!, projectPath)
      onRestored?.(result.project)
      setStatus('已恢复到当前项目。恢复点在 ' + result.recovery)
      setReceived(undefined)
      onInstalled?.()
      setLocal(await api.localPackages())
    })
  }

  const space = view?.spaces.find(item => item.kind === destination)
  const blocked = !space || Date.parse(space.expiresAt ?? '') <= Date.now()
  const packages = local.packages.filter(item => item.projectId === projectId && item.action !== 'handoff')
  const staged = local.received.filter(item => !projectPath || item.projectId === projectId)
  const projectVersions = (view?.versions ?? []).filter(version => !version.recoveryPending && version.status !== 'deleted' && (!projectPath || version.projectId === projectId))
  const versions = projectVersions.filter(version => (kind === 'all' || version.kind === kind) &&
    (!query.trim() || [version.label, version.projectId, version.id].some(value => value?.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))))
    .sort((a, b) => sort === 'size' ? b.sizeBytes - a.sizeBytes : (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))
  return <div className="device-link-file-list cloud-files">
    <div className="cloud-backup-actions">
      <p className="device-link-status" role="status">{busy ? progress ? bytes(progress.done) + ' / ' + bytes(progress.total) : '正在处理备份…' : status}</p>
      {busy ? <button type="button" className="text-button" onClick={() => void api.pause().catch(report)}>暂停文件操作</button> : null}
      <button type="button" className="icon-button" disabled={busy || loading} title="刷新云端备份" aria-label="刷新云端备份" onClick={() => void refresh()}><RefreshCw size={16} /></button>
    </div>
    {loadError ? <p className="device-link-feedback" role="alert">{loadError} <button type="button" className="text-button" onClick={() => void refresh()}>重试</button></p> : null}
    {loading && !view ? <p role="status">正在读取云端备份…</p> : null}
    <div className="device-link-list device-link-files-scroll">
      {projectPath && view?.storage && managedRecovery ? <div className="device-link-row cloud-backup-create">
        <span className="device-link-feedback">{writeStatus(view.spaces.find(item => item.kind === 'backup'))}</span>
        <div className="device-link-actions">
          {blocked && onManage ? <button type="button" className="text-button" onClick={onManage}>管理空间</button> : null}
          <button type="button" className="primary-button compact" disabled={busy || projectBusy || loading || Boolean(loadError) || blocked} onClick={() => void run(async () => {
            const result = await window.modmind.remote.cloud.uploadProject(projectPath)
            setStatus(result.state === 'current' ? '云端已是最新版本' : '已上传到云端项目')
            await refresh()
          })}>备份到云端</button>
        </div>
      </div> : null}
      {projectId && view?.storage && !managedRecovery ? <>
      <div className="device-link-row cloud-backup-create">
        <label>保存到 <select value={destination} disabled={busy || !!pending?.action} onChange={event => setDestination(event.target.value as typeof destination)}>
          <option value="backup">托管备份</option>
          <option value="private">私有空间</option>
        </select></label>
        <div className="device-link-actions">
          <span className="device-link-feedback">{writeStatus(space)}</span>
          {blocked && onManage ? <button className="text-button" type="button" onClick={onManage}>管理空间</button> : null}
          <button type="button" className="primary-button compact" disabled={busy || loading || Boolean(loadError) || projectBusy || blocked || !!pending} onClick={() => void run(async () => {
            if (!space || Date.parse(space.expiresAt ?? '') <= Date.now()) {
              setStatus('该空间已停止写入，请在账号中续期或选择其他空间。')
              return
            }
            const item = await api.prepare(projectId, selected)
            setLocal(current => ({ ...current, packages: [item, ...current.packages.filter(entry => entry.id !== item.id)] }))
            setPending(item)
          })}>备份到云端</button>
        </div>
      </div>
      {chats.length ? <details className="device-link-details">
        <summary>随工程保存对话{selected.length ? '（' + selected.length + '）' : ''}</summary>
        <div className="device-link-chat-list">{chats.map(chat => <label key={chat.id}>
          <input type="checkbox" checked={selected.includes(chat.id)} onChange={event => {
            setSelected(previous => event.target.checked ? [...previous, chat.id] : previous.filter(id => id !== chat.id))
          }}/>{chat.title}
        </label>)}</div>
      </details> : null}
      {packages.length ? <label className="device-link-row">已准备的工程包 <select value={pending?.id ?? ''} disabled={busy} onChange={event => {
        setKey('')
        const item = packages.find(candidate => candidate.id === event.target.value)
        if (item) usePending(item)
        else setPending(undefined)
      }}>
        <option value="">选择已准备的包</option>
        {packages.map(item => <option value={item.id} key={item.id}>{item.name} · {bytes(item.sizeBytes)}</option>)}
      </select></label> : null}
      {pending ? <div className="device-link-group">
        <strong>{pending.name}</strong>
        <span>{pending.fileCount} 个文件 · {pending.conversationCount} 段对话 · {bytes(pending.sizeBytes)}</span>
          {destination === 'backup' ? <label>保留天数 <input type="number" value={days} min={1} max={30} disabled={busy} onChange={event => setDays(Number(event.target.value))}/></label> : null}
          <label>备份密钥 <input type="password" value={key} onChange={event => setKey(event.target.value.trim())} autoComplete="off"/></label>
          <div className="device-link-actions">
            <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
              const value = makeKey()
              setKey(value)
              await navigator.clipboard.writeText(value)
              setStatus('密钥已复制，请保存以便恢复')
            })}>生成并复制密钥</button>
            <button type="button" className="primary-button compact" disabled={busy || loading || Boolean(loadError) || !key || blocked || (destination === 'backup' && (!Number.isInteger(days) || days < 1 || days > 30))} onClick={() => void run(async () => {
              if (!space || Date.parse(space.expiresAt ?? '') <= Date.now()) {
                setStatus('该空间已停止写入，请在账号中续期或选择其他空间。')
                return
              }
              const version = await api.saveStorage(pending.id, destination, key, destination === 'backup' ? days : undefined).catch(async error => {
                const next = await api.localPackages().catch(() => undefined)
                if (next) {
                  setLocal(next)
                  setPending(current => current?.id === pending.id ? next.packages.find(item => item.id === pending.id) : current)
                }
                throw error
              })
              setPending(current => current?.id === pending.id ? undefined : current)
              setKey('')
              setStatus(version.warning ?? '已上传加密版本，恢复密钥已在本机安全保存')
              await refresh()
            })}>上传加密版本</button>
          </div>
        <button type="button" className="text-button" disabled={busy} onClick={() => void run(async () => {
          await api.removeLocal(pending.id)
          setPending(current => current?.id === pending.id ? undefined : current)
          setLocal(await api.localPackages())
        })}>移除暂存备份包</button>
      </div> : null}
      </> : null}
      {staged.length ? <label className="device-link-row">已校验的工程 <select value={received?.id ?? ''} disabled={busy} onChange={event => {
        const id = event.target.value
        setConfirmApply(false)
        if (!id) setReceived(undefined)
        else void run(async () => setReceived(await api.previewReceived(id, projectPath)))
      }}>
        <option value="">选择待安装的工程</option>
        {received && !staged.some(item => item.id === received.id) ? <option value={received.id}>{received.name}</option> : null}
        {staged.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label> : null}
      {received ? <div className="device-link-group" ref={receivePanel} tabIndex={-1}>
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
          {projectPath && received.canApply ? <button type="button" className="primary-button compact" disabled={busy || projectBusy} onClick={() => void restoreHere()}>恢复到当前项目</button> : null}
          <button type="button" className={`${projectPath && received.canApply ? 'secondary-button' : 'primary-button'} compact`} disabled={busy || confirmApply} onClick={() => void run(async () => {
            const result = await api.installCopy(received.id)
            setStatus('已安装 ' + result.name + '，可从最近项目打开')
            setReceived(undefined)
            onInstalled?.()
            setLocal(await api.localPackages())
          })}>安装为{received.localRevision ? '副本' : '工程'}</button>
          {!projectPath && received.canApply ? <button type="button" className="secondary-button compact" disabled={busy} onClick={() => {
            if (!confirmApply) setConfirmApply(true)
            else void run(async () => {
              const result = await api.apply(received.id, received.localRevision!)
              setStatus('已应用，恢复点在 ' + result.recovery)
              setConfirmApply(false)
              setReceived(undefined)
              onInstalled?.()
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
      {projectVersions.length ? <div className="device-link-group">
        {projectPath ? <strong>备份历史</strong> : null}
        <div className="cloud-version-filters"><input type="search" aria-label="搜索云端版本" placeholder="搜索项目或版本" value={query} onChange={event => setQuery(event.target.value)}/><select aria-label="筛选空间" value={kind} onChange={event => setKind(event.target.value)}><option value="all">全部空间</option><option value="private">私有空间</option><option value="backup">托管备份</option></select><select aria-label="版本排序" value={sort} onChange={event => setSort(event.target.value)}><option value="newest">最近备份</option><option value="size">文件大小</option></select></div>
        {versions.some(version => !version.managedRecovery) ? <details>
          <summary>输入旧备份密钥</summary>
          <label>恢复密钥 <input type="password" value={restoreKey} onChange={event => setRestoreKey(event.target.value.trim())} autoComplete="off"/></label>
        </details> : null}
        <div className="cloud-version-list">{versions.map(version => <CloudVersionMenu className="cloud-version-row" key={version.id}
          label={version.label ?? '工程备份'} disabled={busy || loading} onDelete={() => void removeVersion(version)}
          actions={[{ label: '取回版本', icon: <CloudDownload size={14} />, run: () => void restoreVersion(version),
            disabled: storageLabels[version.status] !== '可恢复' || (!version.managedRecovery && !restoreKey) }]}>
          <div className="device-link-object">
            <strong>{version.label ?? '工程备份'}</strong>
            <small>{bytes(version.sizeBytes)} · {version.kind === 'backup' ? '托管备份' : '私有空间'} · {storageLabels[version.status] ?? version.status}{version.createdAt ? ' · ' + date(version.createdAt) : ''}{version.expiresAt ? ' · ' + date(version.expiresAt) : ''}</small>
          </div>
        </CloudVersionMenu>)}</div>
        {versions.length === 0 ? <p>没有匹配的云端版本</p> : null}
      </div> : null}
      {view && !loadError && !view.storage ? <p role="status">云端备份暂不可用，已校验的项目可继续安装。</p> : null}
      {view?.storage && !loadError && !projectVersions.length ? <p>{projectPath ? '当前项目还没有云端备份' : '账号中还没有项目备份'}</p> : null}
    </div>
    {deleteDialog}
    {restoreDialog}
  </div>
}
