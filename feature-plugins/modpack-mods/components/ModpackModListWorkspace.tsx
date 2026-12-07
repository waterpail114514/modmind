import MoreActions from '../../../src/renderer/src/components/MoreActions'
import ImportModpackModule from './ImportModpackModule'
import { reportClientFailure } from '../../../src/renderer/src/lib/clientFailure'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownAZ, ArrowUpAZ, Binary, Box, CheckCircle2, CircleAlert, Download, ExternalLink, FileArchive, FolderOpen, HardDriveDownload, LoaderCircle, RefreshCw, Search, ShieldCheck, Trash2, Upload, Wrench } from 'lucide-react'
import type { ModpackManifest, ModpackModuleSide, ModpackImportStatus, ProjectInfo } from '../../../src/shared/types'
import { useConfirmDialog } from '../../../src/renderer/src/components/InteractionDialogs'

import type { ModpackDependencyReport } from '../../../src/shared/modpackDependencies'

type SortMode = 'name' | 'size' | 'added'
type AuditState = { success: boolean; checked: number; errors: string[] } | null
type LockDependency = { provider?: 'modrinth' | 'curseforge'; projectId?: string; versionId?: string; kind?: string }
type LockMod = { fileName?: string; sha256?: string; size?: number; dependencies?: LockDependency[] }
type LockState = { mods?: LockMod[]; repairNeeded?: boolean } | null

const readListState = () => Promise.allSettled([window.modmind.modpack.refreshMods(), window.modmind.modpack.readLock(), window.modmind.modpack.importStatus()])

function formatBytes(value: number): string {
  if (!value) return '大小未知'
  if (value >= 1024 * 1024) return (value / 1024 / 1024).toFixed(1) + ' MB'
  return Math.ceil(value / 1024) + ' KB'
}
function errorMessage(error: unknown): string { return reportClientFailure(error) }
const moduleSides: Array<{ value: ModpackModuleSide; label: string }> = [
  { value: 'both', label: '双端' },
  { value: 'server', label: '服务端' },
  { value: 'client', label: '客户端' },
  { value: 'unknown', label: '未设置' }
]

export default function ModpackModListWorkspace({ project, onOpenModule, onDecompile }: { project: ProjectInfo; onOpenModule?: (module: ProjectInfo) => void; onDecompile?: (jarPath: string) => void }): React.JSX.Element {
  const [manifest, setManifest] = useState<ModpackManifest | null>(null)
  const [importStatus, setImportStatus] = useState<ModpackImportStatus | null>(null)
  const [lock, setLock] = useState<LockState>(null)
  const [audit, setAudit] = useState<AuditState>(null)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [dependencies, setDependencies] = useState<ModpackDependencyReport | null>(null)
  const dependencyRequest = useRef(0)
  const [moduleName, setModuleName] = useState('')
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<SortMode>('name')
  const [descending, setDescending] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const { confirm: requestConfirm, dialog: confirmDialog } = useConfirmDialog()

  const showState = (result: Awaited<ReturnType<typeof readListState>>): void => {
    if (result[0].status === 'fulfilled') setManifest(result[0].value)
    setLock(result[1].status === 'fulfilled' ? result[1].value as LockState : null)
    if (result[2].status === 'fulfilled') setImportStatus(result[2].value)
    setSelected(new Set()); setAudit(null)
    const errors = result.flatMap((entry) => entry.status === 'rejected' ? [errorMessage(entry.reason)] : [])
    const repairNeeded = result[1].status === 'fulfilled' && (result[1].value as LockState)?.repairNeeded
    setNotice(errors.length ? [...new Set(errors)].join('；') : repairNeeded ? '发现重复模组锁记录，可在更多操作中修复' : '')
  }

  const load = async (): Promise<void> => {
    setBusy('refresh'); setNotice(''); setDependencies(null)
    try {
      showState(await readListState())
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const repairLock = async (): Promise<void> => {
    if (busy) return
    setBusy('repair'); setNotice('')
    try {
      const result = await window.modmind.modpack.manageLock('repair', project.path)
      if (!result.success) { setNotice(result.errors.map((error) => `${error.fileName}：${error.message}`).join('；')); return }
      showState(await readListState())
      setNotice(result.repaired ? '已修复模组锁，原锁已备份，JAR 文件保持不变' : '模组锁核验通过，无需修复')
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const runAudit = async (): Promise<void> => {
    if (busy) return
    setBusy('audit'); setNotice('')
    try {
      const result = await window.modmind.modpack.auditLock() as AuditState
      setAudit(result)
      if (result?.success) setNotice('锁定审计通过，已检查 ' + result.checked + ' 个 Mod')
      else if (result) setNotice('发现 ' + result.errors.length + ' 个文件问题，请检查列表中的异常项')
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const checkDependencies = async (): Promise<void> => {
    if (busy) return
    const request = ++dependencyRequest.current
    setBusy('dependencies'); setNotice(''); setDependencies(null)
    try {
      const result = await window.modmind.modpack.plan({ required: [], scanInstalled: true }) as ModpackDependencyReport
      if (request === dependencyRequest.current) setDependencies(result)
    } catch (error) { if (request === dependencyRequest.current) setNotice(errorMessage(error)) }
    finally { if (request === dependencyRequest.current) setBusy('') }
  }
  const fillDependencies = async (): Promise<void> => {
    if (busy || !dependencies?.canInstall) return
    const request = ++dependencyRequest.current
    setBusy('fill-dependencies'); setNotice('')
    try {
      const result = await window.modmind.modpack.applyPlan({ dependencyScanId: dependencies.dependencyScanId }) as ModpackDependencyReport
      if (request !== dependencyRequest.current) return
      showState(await readListState()); setDependencies(result)
      setNotice('已补齐 ' + result.installed.length + ' 个必需前置')
    } catch (error) { if (request === dependencyRequest.current) { setNotice(errorMessage(error)); setDependencies(current => current ? { ...current, canInstall: false } : null) } }
    finally { if (request === dependencyRequest.current) setBusy('') }
  }
  const importMods = async (): Promise<void> => {
    if (busy) return
    const request = ++dependencyRequest.current
    setBusy('import'); setNotice(''); setDependencies(null)
    try {
      const imported = await window.modmind.modpack.importMods()
      if (request !== dependencyRequest.current) return
      if (JSON.stringify(imported.mods) === JSON.stringify(manifest?.mods)) return
      setManifest(imported); setLock(await window.modmind.modpack.readLock() as LockState); setAudit(null)
      setBusy('dependencies'); setNotice('导入已完成，正在检查前置…')
      const result = await window.modmind.modpack.plan({ required: [], scanInstalled: true }) as ModpackDependencyReport
      if (request === dependencyRequest.current) { setDependencies(result); setNotice('') }
    } catch (error) { if (request === dependencyRequest.current) setNotice(errorMessage(error)) } finally { if (request === dependencyRequest.current) setBusy('') }
  }
  const resumeImport = async (): Promise<void> => {
    if (busy) return
    setBusy('resume'); setNotice('')
    try {
      const updated = await window.modmind.modpack.resumeImport()
      setManifest(updated); setLock(await window.modmind.modpack.readLock() as LockState)
      setNotice(updated.source?.unresolvedDependencies ? `仍有 ${updated.source.unresolvedDependencies} 个必需文件未完成，请查看下载活动中的原因` : '原清单必需文件已全部安装并校验')
    } catch (error) { setNotice(errorMessage(error)); setManifest(await window.modmind.modpack.refreshMods()) }
    finally { setBusy(''); void window.modmind.modpack.importStatus().then(setImportStatus).catch(error => setNotice(errorMessage(error))) }
  }
  const removeMods = async (fileNames: string[]): Promise<void> => {
    if (busy || !fileNames.length) return
    const label = fileNames.length === 1 ? fileNames[0] : fileNames.length + ' 个 Mod'
    if (!await requestConfirm({ title: '移除整合包模组？', message: '此操作会删除本地 JAR，并同步更新锁定清单', detail: label, confirmLabel: '移除模组', cancelLabel: '保留模组', tone: 'danger' })) return
    setBusy('remove'); setNotice(''); setDependencies(null)
    try {
      let next = manifest
      for (const fileName of fileNames) next = await window.modmind.featurePlugins.invoke('modpack-mods', 'removeMod', { fileName }, project.path) as ModpackManifest
      setManifest(next); setLock(await window.modmind.modpack.readLock() as LockState); setSelected(new Set()); setAudit(null); setNotice('已移除 ' + label + '')
    } catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const createModule = async (): Promise<void> => {
    const name = moduleName.trim()
    if (!name || busy) return
    setBusy('module'); setNotice('')
    try { setManifest(await window.modmind.modpack.createModule(name)); setModuleName('') }
    catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const updateModuleSide = async (namespace: string, side: ModpackModuleSide): Promise<void> => {
    if (busy) return
    setBusy('module-side'); setNotice('')
    try { setManifest(await window.modmind.modpack.updateModuleSide(namespace, side)); setNotice('已更新自制模组端标注') }
    catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const removeModule = async (module: NonNullable<typeof manifest>['modules'][number]): Promise<void> => {
    if (busy) return
    if (!await requestConfirm({
      title: '移除自制模组？',
      message: module.linked ? '将从整合包中解除关联，外部模组工程会保留。' : '将从整合包中移除，并把整合包内的源码目录移到回收站。',
      detail: module.name,
      confirmLabel: '移除模组',
      cancelLabel: '保留模组',
      tone: 'danger'
    })) return
    setBusy(`module-remove:${module.namespace}`); setNotice('')
    try { setManifest(await window.modmind.modpack.removeModule(module.namespace)); setNotice(`已从整合包移除 ${module.name}`) }
    catch (error) { setNotice(errorMessage(error)); void window.modmind.modpack.refreshMods().then(setManifest).catch(() => undefined) }
    finally { setBusy('') }
  }
  useEffect(() => {
    let active = true
    setBusy('initial')
    setManifest(null); setLock(null); setImportStatus(null); setNotice(''); setDependencies(null)
    dependencyRequest.current++
    void readListState().then((result) => {
      if (!active) return
      showState(result)
    }).catch((error) => { if (active) setNotice(errorMessage(error)) }).finally(() => { if (active) setBusy('') })
    return () => { active = false; dependencyRequest.current++ }
  }, [project.path])

  const modsDirectory = manifest?.source?.layout === 'archive' ? 'overrides/mods' : 'mods'
  const mods = manifest?.mods ?? []
  const modules = manifest?.modules ?? []
  const manifestFiles = useMemo(() => new Set(mods.map((mod) => mod.fileName.toLowerCase())), [mods])
  const lockFiles = useMemo(() => new Set((lock?.mods ?? []).filter(entry => mods.some(mod => mod.fileName.toLowerCase() === entry.fileName?.toLowerCase() && mod.sha256 === entry.sha256 && mod.size === entry.size)).map(entry => entry.fileName!.toLowerCase())), [lock, mods])
  const filteredMods = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return mods.filter((mod) => !needle || mod.fileName.toLowerCase().includes(needle)).sort((left, right) => {
      const value = sort === 'size' ? left.size - right.size : sort === 'added' ? left.addedAt.localeCompare(right.addedAt) : left.fileName.localeCompare(right.fileName)
      return (descending ? -1 : 1) * (value || left.fileName.localeCompare(right.fileName))
    })
  }, [mods, query, sort, descending])
  const totalSize = mods.reduce((sum, mod) => sum + mod.size, 0)
  const selectedVisible = filteredMods.filter((mod) => selected.has(mod.fileName))
  const toggleSelected = (fileName: string): void => setSelected((current) => { const next = new Set(current); if (next.has(fileName)) next.delete(fileName); else next.add(fileName); return next })
  const toggleAll = (): void => setSelected((current) => { const next = new Set(current); const allSelected = filteredMods.length > 0 && filteredMods.every((mod) => next.has(mod.fileName)); filteredMods.forEach((mod) => allSelected ? next.delete(mod.fileName) : next.add(mod.fileName)); return next })
  const installDependency = async (dependency: LockDependency): Promise<void> => {
    if (!dependency.provider || !dependency.projectId || !dependency.versionId || busy) return
    setBusy(`dependency:${dependency.provider}:${dependency.projectId}`); setNotice('')
    try { await window.modmind.modpack.installProviderFile(dependency.provider, dependency.projectId, dependency.versionId); await load(); setNotice('前置模组已下载并加入整合包') }
    catch (error) { setNotice(errorMessage(error)) } finally { setBusy('') }
  }
  const dependencyUrl = (dependency: LockDependency): string | null => dependency.provider && dependency.projectId
    ? `${dependency.provider === 'modrinth' ? 'https://modrinth.com/mod/' : 'https://www.curseforge.com/minecraft/mc-mods/'}${encodeURIComponent(dependency.projectId)}` : null

  return <div className="modpack-mod-list-page">
    {importStatus?.compatibilityWarnings.length ? <details className="modpack-mod-list-notice"><summary>原包兼容性提示（{importStatus.compatibilityWarnings.length}）</summary>{importStatus.compatibilityWarnings.map(message => <p key={message}>{message}</p>)}</details> : null}
    {importStatus ? <details className="modpack-mod-list-notice"><summary>原清单文件：已安装 {importStatus.installed} / {importStatus.total} · 必需待安装 {importStatus.requiredPending}</summary>{importStatus.failures.map(file => <p key={`${file.projectId}:${file.fileId}`}>{file.path ?? `${file.projectId}/${file.fileId}`} · {file.required ? '必需' : '可选'} · {file.error ?? '待安装'}</p>)}</details> : null}
    {manifest?.source?.format === 'curseforge' ? <div className="modpack-mod-list-notice" role="status"><span>{manifest.source.unresolvedDependencies ? `依赖未完成：${manifest.source.unresolvedDependencies} 个必需文件待安装，补齐后才能测试或导出。` : 'CurseForge 原清单已安装，可重新核对文件。'}</span><button className="secondary-button compact" disabled={Boolean(busy)} onClick={() => void resumeImport()}>{busy === 'resume' ? '正在安装…' : manifest.source.unresolvedDependencies ? '继续安装 / 核对手工补入文件' : '核对原清单'}</button>{busy === 'resume' ? <button className="secondary-button compact" onClick={() => void window.modmind.modpack.cancelImport()}>停止下载</button> : null}</div> : null}
    <header className="content-toolbar modpack-mod-list-toolbar"><h1 className="visually-hidden">模组列表</h1><div className="modpack-mod-list-actions"><button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void checkDependencies()}>{busy === 'dependencies' ? <LoaderCircle className="spin" size={15} /> : <ShieldCheck size={15} />}检查前置</button><MoreActions label="模组列表更多操作"><button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void runAudit()}>{busy === 'audit' ? <LoaderCircle className="spin" size={15} /> : <ShieldCheck size={15} />}审计锁定</button><button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void repairLock()}>{busy === 'repair' ? <LoaderCircle className="spin" size={15} /> : <Wrench size={15} />}修复模组锁</button><button className="icon-button" type="button" title="刷新模组列表" aria-label="刷新模组列表" disabled={Boolean(busy)} onClick={() => void load()}>{busy === 'refresh' ? <LoaderCircle className="spin" size={15} /> : <RefreshCw size={15} />}</button></MoreActions><button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void importMods()}>{busy === 'import' ? <LoaderCircle className="spin" size={15} /> : <Upload size={15} />}导入 Mod</button></div></header>
    <div className="modpack-mod-list-summary" aria-label="模组统计"><div><HardDriveDownload size={16} /><span>第三方模组</span><strong>{mods.length}</strong></div><div><Download size={16} /><span>占用空间</span><strong>{formatBytes(totalSize)}</strong></div><div className={audit?.success ? 'is-ok' : audit ? 'is-warning' : ''}><ShieldCheck size={16} /><span>锁定状态</span><strong>{audit?.success ? '已通过' : audit ? '需检查' : lockFiles.size + ' 项'}</strong></div><div><Box size={16} /><span>自制模组</span><strong>{modules.length}</strong></div></div>
    {dependencies ? <section className="modpack-dependency-report" aria-label="前置检查结果"><div className="modpack-dependency-summary" role="status"><span>{dependencies.missing.length ? '发现 ' + dependencies.missing.length + ' 个必需前置' : dependencies.unresolved.length || dependencies.conflicts.length ? '部分前置待核对' : '必需前置已齐全'} · 已识别 {dependencies.identified} / {dependencies.scanned} 个 Mod</span>{dependencies.canInstall ? <button className="primary-button compact" disabled={Boolean(busy)} onClick={() => void fillDependencies()}>{busy === 'fill-dependencies' ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}一键补齐 {dependencies.missing.length} 项</button> : null}</div>{dependencies.missing.map(entry => <p key={entry.provider + ':' + entry.fileName}>{entry.parent ? entry.parent + ' → ' : ''}{entry.fileName}</p>)}{dependencies.conflicts.map(message => <p className="modpack-dependency-error" key={message}>{message}</p>)}{dependencies.unresolved.length || dependencies.warnings.length ? <details><summary>待核对与提示（{dependencies.unresolved.length + dependencies.warnings.length}）</summary>{dependencies.unresolved.map((entry, index) => <p key={index}>{entry.fileName}：{entry.reason}</p>)}{dependencies.warnings.map((message, index) => <p key={index}>{message}</p>)}</details> : null}</section> : null}
    <div className="modpack-mod-list-groups"><section className="modpack-mod-list-section modpack-third-party-section"><div className="modpack-mod-list-heading"><div><HardDriveDownload size={17} /><div><h2>第三方模组</h2></div></div><span>{filteredMods.length}{query ? ' / ' + mods.length : ''}</span></div>
      <div className="modpack-list-tools"><label className="modpack-list-search"><Search size={15} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索文件名" aria-label="搜索第三方模组" /></label><label className="modpack-sort"><span>排序</span><select value={sort} onChange={(event) => setSort(event.target.value as SortMode)}><option value="name">名称</option><option value="size">大小</option><option value="added">添加时间</option></select></label><button className="icon-button" type="button" title={descending ? '改为升序' : '改为降序'} aria-label={descending ? '改为升序' : '改为降序'} onClick={() => setDescending((value) => !value)}>{descending ? <ArrowDownAZ size={15} /> : <ArrowUpAZ size={15} />}</button></div>
      {filteredMods.length ? <div className="modpack-bulk-bar"><label><input type="checkbox" checked={Boolean(filteredMods.length) && filteredMods.every((mod) => selected.has(mod.fileName))} onChange={toggleAll} />全选当前结果</label><span>{selected.size ? '已选择 ' + selected.size + ' 项' : '选择后可批量移除'}</span><button className="secondary-button compact danger" type="button" disabled={!selectedVisible.length || Boolean(busy)} onClick={() => void removeMods(selectedVisible.map((mod) => mod.fileName))}><Trash2 size={14} />移除所选</button></div> : null}
      <div className="modpack-list">{filteredMods.map((mod) => { const locked = lockFiles.has(mod.fileName.toLowerCase()); const lockMod = lock?.mods?.find((entry) => entry.fileName?.toLowerCase() === mod.fileName.toLowerCase()); const dependencies = lockMod?.dependencies ?? []; const auditError = audit?.errors.some((error) => error.includes(mod.fileName)); return <div className={'modpack-row modpack-mod-row' + (auditError ? ' has-error' : '')} key={mod.fileName + ':' + mod.sha256}><input className="modpack-row-check" type="checkbox" checked={selected.has(mod.fileName)} onChange={() => toggleSelected(mod.fileName)} aria-label={'选择 ' + mod.fileName} /><FileArchive size={16} /><span><strong>{mod.fileName}</strong><small>{formatBytes(mod.size)} · {locked ? '已锁定' : '未写入锁定清单'} · {new Date(mod.addedAt).toLocaleDateString()}</small>{dependencies.length ? <small className="modpack-dependencies"><span>前置：</span>{dependencies.map((dependency) => { const url = dependencyUrl(dependency); const key = `${dependency.provider}:${dependency.projectId}`; return <span className="modpack-dependency" key={key}>{url ? <a href={url} target="_blank" rel="noreferrer" title="打开前置平台页面"><ExternalLink size={11} />{dependency.projectId}</a> : <span>{dependency.projectId ?? '未知前置'}</span>}{dependency.provider && dependency.projectId && dependency.versionId ? <button className="icon-button" type="button" title="下载前置" aria-label={`下载前置 ${dependency.projectId}`} disabled={Boolean(busy)} onClick={() => void installDependency(dependency)}><Download size={12} /></button> : null}</span> })}</small> : null}</span><span className={'modpack-lock-state ' + (auditError ? 'error' : locked ? 'ok' : 'warning')} title={auditError ? '文件校验失败' : locked ? '已写入锁定清单' : '未找到锁定记录'}>{auditError ? <CircleAlert size={15} /> : locked ? <CheckCircle2 size={15} /> : <CircleAlert size={15} />}</span>{onDecompile ? <button className="icon-button" type="button" title="反编译查看源码" aria-label={'反编译 ' + mod.fileName} disabled={Boolean(busy)} onClick={() => onDecompile(project.path + '/' + modsDirectory + '/' + mod.fileName)}><Binary size={15} /></button> : null}<button className="icon-button" type="button" title="在文件管理器中显示" aria-label={'显示 ' + mod.fileName} disabled={Boolean(busy)} onClick={() => void window.modmind.project.reveal(modsDirectory + '/' + mod.fileName, project.path)}><FolderOpen size={15} /></button><button className="icon-button danger" type="button" title="移除 Mod" aria-label={'移除 ' + mod.fileName} disabled={Boolean(busy)} onClick={() => void removeMods([mod.fileName])}><Trash2 size={15} /></button></div> })}{!filteredMods.length ? <p className="modpack-empty">{mods.length ? '没有匹配的 Mod' : '还没有已安装的第三方模组，前往“模组下载”添加'}</p> : null}</div>
      {audit?.errors.length ? <div className="modpack-audit-errors" role="status">{audit.errors.slice(0, 4).map((error) => <span key={error}><CircleAlert size={14} />{error}</span>)}</div> : null}</section>
      <section className="modpack-mod-list-section"><div className="modpack-mod-list-heading"><div><Box size={17} /><div><h2>自制模组</h2></div></div><span>{modules.length}</span></div>
        <ImportModpackModule busy={busy} setBusy={setBusy} onImported={setManifest} onNotice={setNotice} />
        <div className="modpack-module-create"><input value={moduleName} maxLength={80} placeholder="例如：核心玩法" onChange={(event) => setModuleName(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void createModule() }} /><button className="primary-button" type="button" disabled={Boolean(busy) || !moduleName.trim()} onClick={() => void createModule()}>{busy === 'module' ? <LoaderCircle className="spin" size={15} /> : <Box size={15} />}新建自制模组</button></div>
        <div className="modpack-list">{modules.map((module) => <div className="modpack-row modpack-local-module-row" key={module.namespace}><Box size={16} /><span><strong>{module.name}</strong><small title={module.path}>{module.namespace} · {module.linked ? '直接使用' : '整合包内'} · {module.path}</small></span><label className="modpack-module-side"><span>端类型</span><select value={module.side ?? 'both'} disabled={Boolean(busy)} onChange={(event) => void updateModuleSide(module.namespace, event.target.value as ModpackModuleSide)}>{moduleSides.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label><button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void window.modmind.modpack.openModule(module.namespace).then((value) => onOpenModule?.(value)).catch((error) => setNotice(errorMessage(error)))}><FolderOpen size={14} />打开</button><button className="icon-button danger" type="button" title={`移除 ${module.name}`} aria-label={`移除 ${module.name}`} disabled={Boolean(busy)} onClick={() => void removeModule(module)}>{busy === `module-remove:${module.namespace}` ? <LoaderCircle className="spin" size={15} /> : <Trash2 size={15} />}</button></div>)}{!modules.length ? <p className="modpack-empty">暂无自制模组</p> : null}</div>
      </section></div>
    {notice ? <div className="modpack-mod-list-notice" role="status">{notice}</div> : null}
    {confirmDialog}
  </div>
}
