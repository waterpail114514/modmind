import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Box, ChevronRight, CloudDownload, RefreshCw } from 'lucide-react'
import type { CloudOverview } from '../../../shared/cloudStorage'
import type { LinkExchangeView, LinkStorageVersionView } from '../../../shared/deviceLink'
import type { ProjectInfo } from '../../../shared/types'
import type { FeaturePageContext } from '../featurePluginTypes'
import { DeviceLinkFiles } from './DeviceLinkFiles'
import CloudVersionMenu, { useCloudVersionDelete } from './CloudVersionMenu'
import './cloud-storage.css'

function errorText(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '云服务暂不可用'
}

function CloudProjectList({ onOpen, refreshToken, active, overview, reloadOverview }: {
  onOpen: (project: ProjectInfo) => Promise<void>
  refreshToken: number
  active: boolean
  overview: CloudOverview
  reloadOverview: () => Promise<void>
}) {
  const cloud = window.modmind.remote.cloud
  const exchange = window.modmind.remote.exchange
  const [versions, setVersions] = useState<LinkStorageVersionView[]>()
  const [error, setError] = useState('')
  const [migrationError, setMigrationError] = useState('')
  const [query, setQuery] = useState('')
  const [opening, setOpening] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(true)
  const [migrating, setMigrating] = useState(false)
  const [locked, setLocked] = useState('')
  const [secret, setSecret] = useState('')
  const [progress, setProgress] = useState<LinkExchangeView['progress']>()
  const request = useRef(0)
  const task = useRef(false)
  const canNavigate = useRef(false)
  const { requestDelete, dialog } = useCloudVersionDelete()

  const refresh = useCallback(async () => {
    const id = ++request.current
    setLoading(true)
    setError('')
    try {
      const view = await exchange.overview()
      if (request.current !== id) return
      if (!view.storage) throw new Error('云端项目暂不可用')
      setVersions(view.versions)
    } catch (reason) {
      if (request.current === id) setError(errorText(reason))
    } finally { if (request.current === id) setLoading(false) }
  }, [exchange])

  useEffect(() => {
    canNavigate.current = active
    if (active) void refresh()
    return () => { canNavigate.current = false; request.current++ }
  }, [active, refresh, refreshToken])

  useEffect(() => {
    if (!opening) return
    let current = true
    const timer = setInterval(() => {
      void exchange.progress().then(value => { if (current) setProgress(value) }).catch(() => undefined)
    }, 500)
    return () => { current = false; clearInterval(timer) }
  }, [exchange, opening])

  const open = async (version: LinkStorageVersionView, key?: string) => {
    if (task.current) return
    task.current = true
    setOpening(version.id)
    setProgress(undefined)
    setError('')
    try {
      const result = await cloud.openProject(version.id, key)
      if (result.state === 'key-required') {
        setLocked(version.id)
        if (key) setError('密钥无法解开此版本，请核对后重试')
      } else {
        setLocked('')
        setSecret('')
        if (canNavigate.current) await onOpen(result.project)
      }
    } catch (reason) { setError(errorText(reason)) }
    finally { task.current = false; setOpening('') }
  }

  const migrate = async () => {
    if (task.current) return
    task.current = true
    setMigrating(true)
    setMigrationError('')
    try { await cloud.migrateLegacyKeys(true); await reloadOverview(); await refresh() }
    catch (reason) { setMigrationError(errorText(reason)) }
    finally { task.current = false; setMigrating(false) }
  }

  const remove = async (version: LinkStorageVersionView) => {
    if (task.current || !await requestDelete(version, true) || task.current || !canNavigate.current) return
    task.current = true
    setDeleting(true)
    setError('')
    setStatus('')
    try {
      await exchange.deleteStorageVersion(version.id)
      setVersions(current => current?.filter(item => item.id !== version.id))
      setLocked('')
      setSecret('')
      setStatus('已删除最新备份')
      await refresh()
    } catch (reason) { setError(errorText(reason)) }
    finally { task.current = false; setDeleting(false) }
  }

  const projects = new Map<string, LinkStorageVersionView>()
  for (const version of [...(versions ?? [])].sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))) {
    if (version.recoveryPending || !['ready', 'complete', 'available', 'uploaded', 'verified'].includes(version.status) ||
      (version.expiresAt && Date.parse(version.expiresAt) <= Date.now())) continue
    if (!projects.has(version.projectId)) projects.set(version.projectId, version)
  }
  const filtered = [...projects.values()].filter(version => (version.label ?? '未命名项目').toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  return <div className="cloud-library">
    <div className="cloud-library-toolbar">
      <label className="project-search"><input type="search" aria-label="搜索云端项目" placeholder="搜索云端项目" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <button type="button" className="icon-button" aria-label="刷新云端项目" title="刷新云端项目" disabled={loading || !!opening || deleting} onClick={() => void refresh()}><RefreshCw size={16} /></button>
    </div>
    {error ? <p className="device-link-feedback" role="alert">{error}</p> : null}
    {status ? <p className="device-link-feedback" role="status">{status}</p> : null}
    {loading && !versions ? <p role="status">正在读取云端项目…</p> : null}
    {versions ? <div className="recent-project-list">
      {filtered.map(version => <CloudVersionMenu key={version.projectId} className="cloud-library-row" label={version.label ?? '未命名项目'} disabled={!!opening || migrating || deleting || loading}
        deleteLabel="删除最新备份…" onDelete={() => void remove(version)}>
        <button type="button" className="recent-project-main" disabled={!!opening || migrating || deleting} onClick={() => { setLocked(''); setSecret(''); void open(version) }}>
          <span className="project-launcher-icon project"><Box size={18} /></span>
          <span><strong>{version.label ?? '未命名项目'}</strong><small>{opening === version.id ? progress?.total ? `正在下载 · ${Math.min(100, Math.round(progress.done / progress.total * 100))}%` : '正在打开…' : version.createdAt ? new Date(version.createdAt).toLocaleString() : ''}</small></span>
          <ChevronRight size={17} />
        </button>
        {locked === version.id ? <form className="cloud-library-key" onSubmit={event => { event.preventDefault(); if (secret) void open(version, secret) }}>
          <label>旧备份密钥 <input type="password" autoComplete="off" value={secret} onChange={event => setSecret(event.target.value.trim())} /></label>
          <button className="secondary-button compact" type="submit" disabled={!secret || !!opening}>打开项目</button>
        </form> : null}
      </CloudVersionMenu>)}
      {!filtered.length ? <div className="recent-project-empty"><CloudDownload size={24} aria-hidden="true" /><strong>{projects.size ? '没有找到匹配的项目' : '还没有云端项目'}</strong>{projects.size ? null : <p>在「最近项目」打开项目菜单，选择「上传到云端」。</p>}</div> : null}
    </div> : null}
    {overview.managedRecovery && !overview.legacyMigration && versions?.some(version => !version.managedRecovery && version.status === 'ready') ?
      <details className="cloud-legacy-keys">
        <summary>同步旧备份密钥</summary>
        <p>允许后，已保存密钥的电脑登录此账号时，会把旧备份密钥交由 ModMind 托管。</p>
        <button type="button" className="secondary-button compact" disabled={!!opening || migrating || deleting} onClick={() => void migrate()}>{migrating ? '正在同步…' : '允许托管旧备份密钥'}</button>
        {migrationError ? <p role="alert">{migrationError}</p> : null}
      </details> : null}
    {dialog}
  </div>
}

export function ProjectBackupPanel({ projectPath, projectBusy, onManage, onInstalled, saveBeforeRestore, onRestored, onOpen, refreshToken = 0, active = true }: {
  projectPath?: string
  projectBusy?: boolean
  onManage?: () => void
  onInstalled?: () => void
  saveBeforeRestore?: () => Promise<void>
  onRestored?: (project: ProjectInfo) => void
  onOpen?: (project: ProjectInfo) => Promise<void>
  refreshToken?: number
  active?: boolean
}) {
  const api = window.modmind.remote.cloud
  const [overview, setOverview] = useState<CloudOverview>()
  const [error, setError] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [loading, setLoading] = useState(true)
  const request = useRef(0)
  const deviceId = useRef<string>()

  const load = useCallback(async (read: () => Promise<CloudOverview>) => {
    const id = ++request.current
    setLoading(true)
    setError('')
    try {
      const next = await read()
      if (request.current !== id) return
      deviceId.current = next.deviceId
      setOverview(next)
      if (!next.enabled && next.errors.length) setError(next.errors.join('；'))
    } catch (reason) {
      if (request.current === id) setError(errorText(reason))
    } finally {
      if (request.current === id) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load(api.overview)
    const unsubscribe = window.modmind.remote.onState(state => {
      if (deviceId.current === state.deviceId) return
      deviceId.current = state.deviceId
      setOverview(undefined)
      void load(api.overview)
    })
    return () => { request.current++; unsubscribe() }
  }, [api, load])

  useEffect(() => {
    if (!overview?.enrollment) return
    const timer = setInterval(() => void load(api.overview), 2500)
    return () => clearInterval(timer)
  }, [api, load, overview?.enrollment?.userCode])

  const connect = async () => {
    setConnecting(true)
    try { await load(api.connect) }
    finally { setConnecting(false) }
  }

  if (overview?.deviceId && overview.enabled && onOpen) return <CloudProjectList
    key={JSON.stringify([overview.accountId, overview.deviceId])} overview={overview} active={active} refreshToken={refreshToken}
    onOpen={onOpen} reloadOverview={() => load(api.overview)} />
  if (overview?.deviceId && overview.enabled) return <DeviceLinkFiles
    key={JSON.stringify([overview.accountId, overview.deviceId, projectPath])}
    projectPath={projectPath} projectBusy={projectBusy} onManage={onManage} onInstalled={onInstalled} saveBeforeRestore={saveBeforeRestore} onRestored={onRestored} managedRecovery={overview.managedRecovery} />

  return <div className="cloud-task-body">
    {error ? <><p className="device-link-feedback" role="alert">{error}</p><button type="button" className="secondary-button compact" disabled={loading} onClick={() => void load(api.overview)}>重试</button></>
      : overview?.enrollment ? <p role="status">请在浏览器完成授权，授权后会自动刷新。</p>
      : loading ? <p role="status">正在读取云端备份…</p>
      : overview?.deviceId ? <p role="status">云端备份暂不可用。<button className="text-button" type="button" onClick={() => void load(api.overview)}>刷新</button></p>
      : <><p>登录后即可查看云端项目。</p><button type="button" className="primary-button compact" disabled={connecting} onClick={() => void connect()}>登录云端项目</button></>}
  </div>
}

export function ProjectVersionsPage({ context, children }: { context: FeaturePageContext; children: ReactNode }) {
  const [view, setView] = useState<'local' | 'cloud'>('local')
  const [cloudVisited, setCloudVisited] = useState(false)
  const detached = new URLSearchParams(window.location.search).get('detached') === '1'
  if (!context.project || detached) return <>{children}</>

  return <div className="project-versions-page">
    <div className="cloud-version-navigation" role="group" aria-label="备份">
      <button type="button" className="text-button" aria-pressed={view === 'local'} onClick={() => setView('local')}>本地快照</button>
      <button type="button" className="text-button" aria-pressed={view === 'cloud'} onClick={() => { setCloudVisited(true); setView('cloud') }}>云端备份</button>
    </div>
    <div className="project-versions-content" hidden={view !== 'local'}>{children}</div>
    {cloudVisited ? <section className="standard-page cloud-task-page project-versions-content" hidden={view !== 'cloud'} aria-label="云端备份">
      <ProjectBackupPanel projectPath={context.project.path} projectBusy={context.projectBusy} onManage={() => context.navigate('account')} saveBeforeRestore={context.saveBeforeRestore} onRestored={context.projectRestored}
        onInstalled={() => void context.refreshRecentProjects?.().catch(error => context.setNotice(errorText(error)))} />
    </section> : null}
  </div>
}
