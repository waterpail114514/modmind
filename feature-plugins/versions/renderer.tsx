import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRightLeft, ChevronRight, CircleAlert, GitBranch, History, LoaderCircle, PackageOpen, Plus, Search, X } from 'lucide-react'
import type { LoaderKind, LoaderVersionOption, ProjectMigrationPreview, SnapshotInfo, SnapshotStorageInfo } from '../../src/shared/types'
import { isJavaLoader, platformLabel } from '../../src/shared/projectPlatform'
import GitWorkspace from './components/GitWorkspace'
import { ServerPluginMigration } from '../../src/renderer/src/components/ServerPluginTools'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { reportClientFailure as errorMessage } from '../../src/renderer/src/lib/clientFailure'
import { anyProject, registerFeature, type FeaturePageContext } from '../sdk/renderer'
import SnapshotList from '../../src/renderer/src/components/SnapshotList'
function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(
    new Date(value)
  )
}

function formatStorageBytes(value: number): string {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  return `${Math.ceil(value / 1024)} KB`
}


function Versions(context: FeaturePageContext): React.JSX.Element | null {
  const { project, setNotice } = context
  const [snapshots, setSnapshots] = useState<SnapshotInfo[]>([])
  const [snapshotsLoading, setSnapshotsLoading] = useState(false)
  const [snapshotsError, setSnapshotsError] = useState('')
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)
  const [snapshotStorage, setSnapshotStorage] = useState<SnapshotStorageInfo | null>(null)
  const [snapshotStorageError, setSnapshotStorageError] = useState('')
  const [restoringSnapshotId, setRestoringSnapshotId] = useState('')
  const [restoreFeedback, setRestoreFeedback] = useState<{ path: string; text: string; error?: boolean } | null>(null)
  const [deletingSnapshotId, setDeletingSnapshotId] = useState('')
  const projectPathRef = useRef(project?.path ?? '')
  const visibleRef = useRef(context.visible)
  const mountedPathRef = useRef('')
  const snapshotRequestsRef = useRef(new Map<string, { promise: Promise<void>; revision: number }>())
  const snapshotMutationsRef = useRef(new Map<string, { kind: 'create' | 'restore' | 'delete'; id?: string }>())
  const snapshotListRevisionRef = useRef(0)
  projectPathRef.current = project?.path ?? ''
  visibleRef.current = context.visible
  const isActiveProject = (path: string): boolean => Boolean(path && visibleRef.current && projectPathRef.current === path && mountedPathRef.current === path)
  const { confirm: requestConfirm, dialog: confirmDialog } = useConfirmDialog()
  const currentSnapshotStorage = snapshotStorage?.projectPath === project?.path ? snapshotStorage : null
  const snapshotStorageWarning = Boolean(currentSnapshotStorage?.warning)
  const restoreBlocked = context.snapshotRestoreBuildBusy ?? context.projectBusy
  const refreshSnapshots = (): Promise<void> => {
    const path = project?.path ?? ''
    if (!isActiveProject(path)) return Promise.resolve()
    const running = snapshotRequestsRef.current.get(path)
    if (running) return running.revision === snapshotListRevisionRef.current ? running.promise : running.promise.catch(() => undefined).then(() => refreshSnapshots())
    setSnapshotsLoading(true)
    setSnapshotsError('')
    const revision = snapshotListRevisionRef.current
    const request = window.modmind.snapshots.list(path).then(value => {
      if (isActiveProject(path) && revision === snapshotListRevisionRef.current) setSnapshots(value)
    }).catch(error => {
      if (isActiveProject(path) && revision === snapshotListRevisionRef.current) setSnapshotsError(`版本列表加载失败：${errorMessage(error)}`)
      throw error
    }).finally(() => {
      if (snapshotRequestsRef.current.get(path)?.promise === request) snapshotRequestsRef.current.delete(path)
      if (isActiveProject(path)) setSnapshotsLoading(false)
    })
    snapshotRequestsRef.current.set(path, { promise: request, revision })
    return request
  }
  const refreshSnapshotStorage = async (): Promise<void> => {
    const path = project?.path ?? ''
    if (!isActiveProject(path)) return
    setSnapshotStorageError('')
    try {
      const value = await window.modmind.snapshots.storage(path)
      if (isActiveProject(path)) setSnapshotStorage(value)
    } catch (error) {
      if (isActiveProject(path)) setSnapshotStorageError(errorMessage(error))
    }
  }
  useEffect(() => {
    if (!project || !context.visible) return
    let active = true
    const path = project.path
    mountedPathRef.current = path
    snapshotListRevisionRef.current += 1
    setSnapshots([])
    setSnapshotsError('')
    setSnapshotStorage(null)
    setSnapshotStorageError('')
    const mutation = snapshotMutationsRef.current.get(path)
    setCreatingSnapshot(mutation?.kind === 'create')
    setRestoringSnapshotId(mutation?.kind === 'restore' ? mutation.id ?? '' : '')
    setDeletingSnapshotId(mutation?.kind === 'delete' ? mutation.id ?? '' : '')
    void refreshSnapshots().catch(() => undefined)
    const accept = (value: SnapshotStorageInfo): void => { if (active && isActiveProject(path) && value.projectPath === path) { setSnapshotStorage(value); setSnapshotStorageError(''); void refreshSnapshots().catch(() => undefined) } }
    const unsubscribe = window.modmind.snapshots.onStorageChanged(accept)
    void refreshSnapshotStorage()
    return () => { active = false; if (mountedPathRef.current === path) mountedPathRef.current = ''; unsubscribe() }
  }, [project?.path, context.visible])
  const createSnapshot = async (): Promise<void> => {
    const path = project?.path ?? ''
    if (!isActiveProject(path) || context.projectBusy || snapshotMutationsRef.current.has(path)) return
    snapshotMutationsRef.current.set(path, { kind: 'create' })
    setCreatingSnapshot(true)
    try {
      const result = await window.modmind.snapshots.create('手动快照', path)
      if (!isActiveProject(path)) return
      snapshotListRevisionRef.current += 1
      setSnapshots(current => [result, ...current.filter(snapshot => snapshot.id !== result.id)])
      setNotice(`已保存 ${result.fileCount} 个文件`)
    } catch (error) { if (isActiveProject(path)) setNotice(`快照失败：${errorMessage(error)}`) }
    finally { snapshotMutationsRef.current.delete(path); if (isActiveProject(path)) setCreatingSnapshot(false) }
  }
  const restoreSnapshot = async (snapshot: SnapshotInfo): Promise<void> => {
    const path = project?.path ?? ''
    if (!isActiveProject(path) || snapshotMutationsRef.current.has(path) || restoreBlocked) return
    snapshotMutationsRef.current.set(path, { kind: 'restore', id: snapshot.id })
    setRestoringSnapshotId(snapshot.id)
    try {
      const handlesAiTasks = context.snapshotRestoreBuildBusy !== undefined
      const state = handlesAiTasks ? await window.modmind.ai.getProjectTaskState(path) : undefined
      const workspaceRuns = state?.runs?.filter(run => run.surface === 'workspace') ?? []
      if (!isActiveProject(path)) return
      const confirmed = await requestConfirm({
        title: `恢复快照“${snapshot.label}”？`,
        message: '将先保存编辑器修改并备份当前文件，再恢复所选快照。',
        detail: workspaceRuns.length ? '将先停止本项目正在运行的工作台任务。恢复成功后，未完成的任务将结束，对话记录会保留。'
          : handlesAiTasks ? '如果本项目有未完成的 AI 任务，恢复成功后会结束这些任务，并保留对话记录。' : undefined,
        confirmLabel: workspaceRuns.length ? '停止任务并恢复快照' : '恢复快照', actionIcon: 'restore'
      })
      if (!confirmed || !isActiveProject(path)) return
      setRestoreFeedback(null)
      if (workspaceRuns.length) {
        const stopped = await Promise.all(workspaceRuns.map(run => window.modmind.ai.cancelCode(run.sessionId, path, run.conversationId, run.runId)))
        if (stopped.some(result => result.status === 'timed_out' || result.remaining > 0)) throw new Error('工作台任务仍在停止，请稍后重试')
        if (!isActiveProject(path)) return
      }
      await context.saveBeforeRestore()
      if (!isActiveProject(path)) return
      const result = await window.modmind.snapshots.restore(snapshot.id, path)
      if (!isActiveProject(path)) return
      snapshotListRevisionRef.current += 1
      setRestoreFeedback({ path, text: `已恢复“${result.snapshot.label}”。恢复前的文件已自动备份。` })
      context.projectRestored(result.project)
      await snapshotRequestsRef.current.get(path)?.promise.catch(() => undefined)
      await refreshSnapshots().catch(() => undefined)
    } catch (error) { if (isActiveProject(path)) setRestoreFeedback({ path, error: true, text: `恢复“${snapshot.label}”失败：${errorMessage(error)}` }) }
    finally { snapshotMutationsRef.current.delete(path); if (isActiveProject(path)) setRestoringSnapshotId('') }
  }
  const deleteSnapshot = async (snapshot: SnapshotInfo): Promise<void> => {
    const path = project?.path ?? ''
    if (!isActiveProject(path) || snapshotMutationsRef.current.has(path)) return
    if (!await requestConfirm({ title: `永久删除快照“${snapshot.label}”？`, message: '删除后无法从 ModMind 恢复', confirmLabel: '永久删除', tone: 'danger' })) return
    if (!isActiveProject(path) || snapshotMutationsRef.current.has(path)) return
    snapshotMutationsRef.current.set(path, { kind: 'delete', id: snapshot.id })
    setDeletingSnapshotId(snapshot.id)
    try {
      const next = await window.modmind.snapshots.delete(snapshot.id, path)
      if (isActiveProject(path)) { snapshotListRevisionRef.current += 1; setSnapshots(next); setNotice(`已删除快照“${snapshot.label}”`) }
    } catch (error) { if (isActiveProject(path)) setNotice(`删除快照失败：${errorMessage(error)}`) }
    finally { snapshotMutationsRef.current.delete(path); if (isActiveProject(path)) setDeletingSnapshotId('') }
  }
  const deleteSnapshots = async (selected: SnapshotInfo[]): Promise<import('../../src/shared/types').SnapshotBatchDeleteResult | undefined> => {
    const path = project?.path ?? ''
    if (!selected.length || !isActiveProject(path) || snapshotMutationsRef.current.has(path)) return
    if (!await requestConfirm({ title: '永久删除所选 ' + selected.length + ' 个快照？', message: '仅删除所选快照，不修改当前项目文件。删除后无法从 ModMind 恢复。', confirmLabel: '永久删除 ' + selected.length + ' 个快照', tone: 'danger' })) return
    if (!isActiveProject(path) || snapshotMutationsRef.current.has(path)) return
    snapshotMutationsRef.current.set(path, { kind: 'delete', id: '__batch__' })
    setDeletingSnapshotId('__batch__')
    try {
      const result = await window.modmind.snapshots.deleteMany(selected.map(snapshot => snapshot.id), path)
      if (isActiveProject(path)) { snapshotListRevisionRef.current += 1; setSnapshots(result.snapshots); setNotice('已删除 ' + result.deletedIds.length + ' 个快照' + (result.failed.length ? '，' + result.failed.length + ' 个未删除' : '')) }
      return result
    } finally { snapshotMutationsRef.current.delete(path); if (isActiveProject(path)) setDeletingSnapshotId('') }
  }
  if (!project) return null
  return <>
              <div className="standard-page snapshot-page">
                <div className="content-toolbar">
                  <h1 className="visually-hidden">备份</h1>
                  {restoreFeedback?.path === project.path
                    ? <span className={`snapshot-restore-result${restoreFeedback.error ? ' error' : ''}`} role={restoreFeedback.error ? 'alert' : 'status'}>{restoreFeedback.text}</span>
                    : <span className="toolbar-context">{platformLabel(project.loader)} · {project.minecraftVersion}</span>}
                  <button className="primary-button" disabled={creatingSnapshot || Boolean(restoringSnapshotId) || Boolean(deletingSnapshotId) || context.projectBusy} onClick={() => void createSnapshot()}>{creatingSnapshot ? <LoaderCircle className="spin" size={16} /> : <Plus size={16} />}创建快照</button>
                </div>
                <div className={`snapshot-storage ${snapshotStorageWarning ? 'warning' : ''} ${snapshotStorageError ? 'error' : ''}`} role={snapshotStorageError ? 'alert' : snapshotStorageWarning ? 'status' : undefined}>
                  {currentSnapshotStorage ? <>
                    <strong>{snapshotStorageWarning ? '备份占用偏大' : '备份占用'}</strong>
                    <span>磁盘去重估算 {formatStorageBytes(currentSnapshotStorage.uniqueBytes)} · 按文件累计 {formatStorageBytes(currentSnapshotStorage.logicalBytes)}</span>
                    {snapshotStorageWarning ? <p>{currentSnapshotStorage.incomplete ? '文件过多，统计未完成。' : ''}历史运行数据不会自动删除；可在下方移除不再需要的快照。</p> : null}
                  </> : snapshotStorageError ? <><strong>无法统计备份占用</strong><span>{snapshotStorageError}</span><button className="secondary-button compact" type="button" onClick={() => void refreshSnapshotStorage()}>重试</button></> : <span>正在统计备份占用…</span>}
                </div>
                <SnapshotList key={project.path} snapshots={snapshots} loading={snapshotsLoading} error={snapshotsError} onRetry={() => void refreshSnapshots().catch(() => undefined)} restoringId={restoringSnapshotId} deletingId={deletingSnapshotId} disabled={creatingSnapshot || Boolean(restoringSnapshotId) || Boolean(deletingSnapshotId)} restoreDisabled={restoreBlocked} onRestore={snapshot => void restoreSnapshot(snapshot)} onDelete={snapshot => void deleteSnapshot(snapshot)} onDeleteMany={deleteSnapshots} formatDate={formatDate} />
              </div>
  {confirmDialog}</>
}
function ProjectMigration(context: FeaturePageContext): React.JSX.Element | null {
  const { project, setNotice } = context
  const pathRef = useRef(project?.path)
  pathRef.current = project?.path
  const [loaderCatalog, setLoaderCatalog] = useState<LoaderVersionOption[]>([])
  const [migrationLoader, setMigrationLoader] = useState<LoaderKind>('fabric')
  const [migrationVersion, setMigrationVersion] = useState('')
  const [migrationPreview, setMigrationPreview] = useState<ProjectMigrationPreview | null>(null)
  const [migrationBusy, setMigrationBusy] = useState(false)
  const migrationVersions = loaderCatalog.filter(option => option.loader === migrationLoader)
  const selectedMigrationVersion = migrationVersion || migrationVersions[0]?.minecraftVersion || ''
  useEffect(() => {
    if (project?.kind !== 'mod' || !isJavaLoader(project.loader)) return
    let active = true
    setMigrationLoader(project.loader)
    setMigrationVersion('')
    setMigrationPreview(null)
    void window.modmind.project.listLoaderVersions().then(value => { if (active) setLoaderCatalog(value) }).catch(() => undefined)
    return () => { active = false }
  }, [project?.path, project?.kind, project?.loader])
  const previewMigration = async (): Promise<void> => {
    if (!project || context.projectBusy || migrationBusy || !selectedMigrationVersion) return
    setMigrationBusy(true)
    try {
      const preview = await window.modmind.project.previewMigration({ loader: migrationLoader, minecraftVersion: selectedMigrationVersion })
      if (pathRef.current === project.path) setMigrationPreview(preview)
    } catch (error) { if (pathRef.current === project.path) setNotice(`迁移预检失败：${errorMessage(error)}`) }
    finally { setMigrationBusy(false) }
  }
  const runMigration = async (): Promise<void> => {
    if (!project || context.projectBusy || migrationBusy || !migrationPreview || migrationPreview.blockers.length) return
    setMigrationBusy(true)
    try {
      const result = await window.modmind.project.migrate({ loader: migrationPreview.target.loader, minecraftVersion: migrationPreview.target.minecraftVersion })
      if (result && pathRef.current === project.path) {
        context.openProject(result.project)
        setNotice(`迁移项目已生成，报告：${result.reportPath}`)
      }
    } catch (error) { if (pathRef.current === project.path) setNotice(`迁移失败：${errorMessage(error)}`) }
    finally { setMigrationBusy(false) }
  }
  if (!project) return null
  return <div className="standard-page">
    <div className="content-toolbar"><h1 className="visually-hidden">版本迁移</h1><span className="toolbar-context">{platformLabel(project.loader)} · {project.minecraftVersion}</span></div>
    {project.kind === 'server-plugin' ? <ServerPluginMigration project={project} onPlan={value => context.sendToWorkbench(value)} /> : <section className="migration-band">
                  <div className="section-title-row"><h2>迁移目标</h2><span>生成到新目录</span></div>
                  <div className="migration-controls">
                    <div className="segmented-control">
                      {(['fabric', 'quilt', 'forge', 'neoforge'] as const).map((loader) => <button key={loader} className={migrationLoader === loader ? 'active' : ''} onClick={() => { setMigrationLoader(loader); setMigrationVersion(''); setMigrationPreview(null) }}>{loader === 'fabric' ? 'Fabric' : loader === 'quilt' ? 'Quilt' : loader === 'forge' ? 'Forge' : 'NeoForge'}</button>)}
                    </div>
                    <select value={selectedMigrationVersion} onChange={(event) => { setMigrationVersion(event.target.value); setMigrationPreview(null) }}>
                      {migrationVersions.map((option) => <option key={`${option.loader}-${option.minecraftVersion}`} value={option.minecraftVersion}>{option.minecraftVersion}</option>)}
                    </select>
                    <button className="secondary-button" disabled={migrationBusy || context.projectBusy || !selectedMigrationVersion} onClick={() => void previewMigration()}>{migrationBusy ? <LoaderCircle className="spin" size={15} /> : <Search size={15} />}预检</button>
                  </div>
                  {migrationPreview ? <div className="migration-preview">
                    <div><strong>{migrationPreview.source.loader} {migrationPreview.source.minecraftVersion}</strong><ChevronRight size={15} /><strong>{migrationPreview.target.loader} {migrationPreview.target.minecraftVersion}</strong>{migrationPreview.target.supportTier === 'stable' ? <span className="migration-tier stable">稳定</span> : null}</div>
                    {migrationPreview.warnings.map((warning) => <p key={warning}><CircleAlert size={14} />{warning}</p>)}
                    {migrationPreview.blockers.map((blocker) => <p className="error" key={blocker}><X size={14} />{blocker}</p>)}
                    <button className="primary-button" disabled={migrationBusy || context.projectBusy || Boolean(migrationPreview.blockers.length)} onClick={() => void runMigration()}>{migrationBusy ? <LoaderCircle className="spin" size={15} /> : <PackageOpen size={15} />}生成迁移项目</button>
                  </div> : null}
                </section>}
  </div>
}

function GitPage(context: FeaturePageContext): React.JSX.Element | null {
  if (!context.project) return null
  return <div className="standard-page git-history-page">
    <div className="content-toolbar"><button type="button" className="secondary-button compact" onClick={() => context.navigate('code')}><ArrowLeft size={14} />返回代码</button></div>
    <GitWorkspace project={context.project} onFilesChanged={context.filesChanged} />
  </div>
}

registerFeature('versions', { apiVersion: 2, pages: [
  { id: 'snapshots', label: '备份', group: '项目', icon: History, supports: anyProject, component: Versions },
  { id: 'project-migration', label: '版本迁移', group: '项目', icon: ArrowRightLeft,
    supports: project => !!project && (project.kind === 'server-plugin' || project.kind === 'mod' && isJavaLoader(project.loader)), component: ProjectMigration },
  { id: 'project-git', label: 'Git', group: '开发', icon: GitBranch, supports: anyProject, component: GitPage }
] })
