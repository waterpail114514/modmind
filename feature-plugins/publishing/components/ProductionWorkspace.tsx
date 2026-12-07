import { useEffect, useId, useRef, useState } from 'react'
import { Boxes, Check, CircleAlert, CloudUpload, Download, Flame, Github, LoaderCircle, Save, Settings2, ShieldCheck, Sparkles, X } from 'lucide-react'
import type { ReleasePreflightResult, ReleasePublishResult, ReleaseSettings } from '../../../src/shared/production'
import type { ProjectInfo } from '../../../src/shared/types'
import { reportClientFailure as errorMessage } from '../../../src/renderer/src/lib/clientFailure'
import { useConfirmDialog } from '../../../src/renderer/src/components/InteractionDialogs'
import { ModMindStarInvite, useProjectStarInvite } from '../../../src/renderer/src/components/ModMindStar'
import { defaultRelease, RELEASE_SETTINGS_CHANGED } from '../../../src/renderer/src/components/releaseSettings'
import { useReleaseDraft } from '../../../src/renderer/src/components/useReleaseDraft'
import { CommunityProjectPublish } from '../../../src/renderer/src/components/CommunityPublishDialog'
import './publishing-workspace.css'

type PublishTarget = 'modrinth' | 'curseforge' | 'github'

function ReleasePane({ project, active, onOpenSettings }: { project: ProjectInfo; active: boolean; onOpenSettings: () => void }): React.JSX.Element {
  const { confirm: requestConfirm, dialog: confirmDialog } = useConfirmDialog()
  const { settings, update: updateDraft, save: saveDraft, loading, error, dirty } = useReleaseDraft(project, active)
  const [targets, setTargets] = useState<PublishTarget[]>([])
  const [preflight, setPreflight] = useState<ReleasePreflightResult | null>(null)
  const [results, setResults] = useState<ReleasePublishResult[]>([])
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [noticeTone, setNoticeTone] = useState<'success' | 'error'>('success')
  const statusId = useId()
  const preflightRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const invalidate = (): void => setPreflight(null)
    invalidate()
    window.addEventListener(RELEASE_SETTINGS_CHANGED, invalidate)
    return () => window.removeEventListener(RELEASE_SETTINGS_CHANGED, invalidate)
  }, [active])

  const update = <K extends keyof ReleaseSettings>(key: K, value: ReleaseSettings[K]): void => {
    updateDraft(key, value)
    setPreflight(null)
    setResults([])
    setNotice('')
  }

  const save = async (): Promise<void> => {
    setBusy('save')
    setPreflight(null)
    setNotice('')
    try {
      await saveDraft()
      setNoticeTone('success')
      setNotice('草稿已保存')
    } catch (error) {
      setNoticeTone('error')
      setNotice(errorMessage(error))
    } finally {
      setBusy('')
    }
  }

  const check = async (): Promise<void> => {
    setBusy('check')
    setResults([])
    setPreflight(null)
    setNotice('')
    try {
      await saveDraft()
      setPreflight(await window.modmind.production.release.preflight())
    } catch (error) {
      setNoticeTone('error')
      setNotice(errorMessage(error))
    } finally {
      setBusy('')
    }
  }

  const publish = async (): Promise<void> => {
    if (!preflight?.ready) {
      setNoticeTone('error')
      setNotice('请先完成预检并修复失败项')
      return
    }
    if (!targets.length || !await requestConfirm({ title: `确认发布 ${settings.version}？`, message: `目标：${targets.join('、')}\n\n这是不可自动撤销的外部操作`, confirmLabel: '确认发布', tone: 'danger', actionIcon: 'continue' })) return
    setBusy('publish')
    setResults([])
    setNotice('')
    try {
      setResults(await window.modmind.production.release.publish({ targets, confirmed: true }))
    } catch (error) {
      setNoticeTone('error')
      setNotice(errorMessage(error))
    } finally {
      setBusy('')
    }
  }

  const toggle = (target: PublishTarget): void => {
    setTargets(current => current.includes(target) ? current.filter(item => item !== target) : [...current, target])
    setResults([])
  }

  const platforms = [
    { id: 'modrinth' as const, label: 'Modrinth', icon: Boxes, binding: settings.modrinthProjectId, configured: Boolean(settings.modrinthProjectId && settings.hasModrinthToken) },
    { id: 'curseforge' as const, label: 'CurseForge', icon: Flame, binding: settings.curseForgeProjectId, configured: Boolean(settings.curseForgeProjectId && settings.hasCurseForgeToken) },
    { id: 'github' as const, label: 'GitHub', icon: Github, binding: settings.githubRepository, configured: Boolean(settings.githubRepository && settings.hasGithubToken) }
  ]
  const status = loading ? '正在读取配置…' : error ? '读取配置失败' : busy === 'check' ? '正在保存并预检…' : busy === 'publish' ? '正在发布…' : busy === 'save' ? '正在保存草稿…'
    : results.length ? results.every(result => result.success) ? '发布完成' : '发布未全部成功' : dirty ? '未保存，预检时保存' : !targets.length ? '请选择发布平台' : !preflight ? '请先完成预检' : !preflight.ready ? '预检未通过' : '可以发布'

  return <div className="publishing-workspace">
    <h2 className="visually-hidden">发布</h2>
    <div className="publishing-layout">
      <div className="publishing-editor">
        <div className="publishing-section-heading"><h3>版本信息</h3><button className="publishing-text-button" type="button" disabled={loading || Boolean(error) || Boolean(busy)} onClick={() => void save()}>{busy === 'save' ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}保存草稿<span className="publishing-dirty" data-dirty={dirty} title={dirty ? '有未保存的修改' : undefined} aria-hidden="true" /></button></div>
        <fieldset className="publishing-fields" disabled={loading || Boolean(error) || Boolean(busy)}>
          <label className="publishing-field-wide">显示名称<input value={settings.displayName} onChange={event => update('displayName', event.target.value)} /></label>
          <label>版本号<input value={settings.version} onChange={event => update('version', event.target.value)} /></label>
          <label>发布通道<select aria-label="发布通道" value={settings.channel} onChange={event => update('channel', event.target.value as ReleaseSettings['channel'])}><option value="release">正式版 · Release</option><option value="beta">测试版 · Beta</option><option value="alpha">预览版 · Alpha</option></select></label>
          <label className="publishing-field-wide publishing-changelog">更新日志<textarea aria-label="更新日志" placeholder="记录这个版本的新增内容、改进和修复…" value={settings.changelog} onChange={event => update('changelog', event.target.value)} /></label>
          <details className="publishing-summary publishing-field-wide"><summary>摘要</summary><label><span className="visually-hidden">摘要</span><textarea aria-label="摘要" value={settings.summary ?? ''} onChange={event => update('summary', event.target.value)} /></label></details>
        </fieldset>
        {error || notice ? <div className={`publishing-feedback ${error ? 'error' : noticeTone}`} role={error || noticeTone === 'error' ? 'alert' : 'status'}>{error || noticeTone === 'error' ? <CircleAlert size={15} /> : <Check size={15} />}<span>{error || notice}</span>{error ? <button className="publishing-text-button" type="button" onClick={() => window.dispatchEvent(new Event(RELEASE_SETTINGS_CHANGED))}>重新读取</button> : null}</div> : null}
        {preflight ? <section ref={preflightRef} className="publishing-preflight" aria-label="预检结果" tabIndex={-1}>
          <div className="publishing-section-heading"><h3>预检结果</h3><span className={preflight.ready ? 'publishing-check-state success' : 'publishing-check-state error'}>{preflight.ready ? <Check size={14} /> : <CircleAlert size={14} />}{preflight.ready ? '已通过' : '需要处理'}</span></div>
          <div className="publishing-checks">{preflight.checks.map(item => <div className={item.status} key={item.id}>
            <span title={item.status === 'pass' ? '通过' : item.status === 'fail' ? '失败' : '提示'}>{item.status === 'pass' ? <Check size={15} /> : <CircleAlert size={15} />}</span><div><strong>{item.label}</strong><p>{item.detail}</p></div>
          </div>)}</div>
        </section> : null}
        {results.length ? <section className="publishing-results" aria-label="发布结果"><div className="publishing-section-heading"><h3>发布结果</h3></div>{results.map(result => <div className={`publishing-result ${result.success ? 'success' : 'error'}`} key={result.target}>{result.success ? <Check size={16} /> : <X size={16} />}<div><strong>{platforms.find(platform => platform.id === result.target)?.label ?? result.target}</strong><p>{result.detail}</p></div>{result.url ? <a href={result.url} target="_blank" rel="noreferrer">查看发布</a> : null}</div>)}</section> : null}
      </div>
      <aside className="publishing-sidebar">
        <section aria-label="发布平台">
          <div className="publishing-section-heading"><h3>发布到</h3><button className="publishing-text-button" type="button" disabled={Boolean(busy)} onClick={onOpenSettings}><Settings2 size={14} />平台设置</button></div>
          <div className="publishing-platforms">{platforms.map(platform => <label className={targets.includes(platform.id) ? 'selected' : ''} key={platform.id}>
            <span className="publishing-platform-icon" aria-hidden="true"><platform.icon size={19} /></span>
            <span className="publishing-platform-info"><strong>{platform.label}</strong><span title={platform.configured ? platform.binding : undefined}>{platform.configured ? platform.binding : '未配置'}</span></span>
            <input type="checkbox" aria-label={platform.label} checked={targets.includes(platform.id)} disabled={loading || Boolean(error) || Boolean(busy)} onChange={() => toggle(platform.id)} />
          </label>)}</div>
        </section>
        <div className="publishing-submit">
          <CommunityProjectPublish projectPath={project.path} beforePrepare={saveDraft} disabled={loading || Boolean(error) || Boolean(busy)} />
          <div className="publishing-status-row"><span id={statusId} className="publishing-status" role="status">{busy || loading ? <LoaderCircle className="spin" size={16} /> : preflight?.ready ? <ShieldCheck size={16} /> : <CircleAlert size={16} />}{status}</span>{preflight ? <button className="publishing-text-button" type="button" aria-label="查看预检结果" disabled={Boolean(busy)} onClick={() => { preflightRef.current?.focus({ preventScroll: true }); preflightRef.current?.scrollIntoView({ block: 'start' }) }}>查看</button> : null}</div>
          <button className="secondary-button" disabled={loading || Boolean(error) || Boolean(busy)} onClick={() => void check()}>{busy === 'check' ? <LoaderCircle className="spin" size={16} /> : <ShieldCheck size={16} />}保存并预检</button>
          <button className="primary-button" aria-describedby={statusId} disabled={loading || Boolean(error) || !targets.length || Boolean(busy) || !preflight?.ready} onClick={() => void publish()}>{busy === 'publish' ? <LoaderCircle className="spin" size={16} /> : <CloudUpload size={16} />}发布版本</button>
        </div>
      </aside>
    </div>
    {confirmDialog}
  </div>
}

function ModpackDeliveryPane({ project, active }: { project: ProjectInfo; active: boolean }): React.JSX.Element {
  const [busy, setBusy] = useState<'' | 'summary' | 'pack' | 'server'>('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [settings, setSettings] = useState<ReleaseSettings>(() => defaultRelease(project))
  const { showStarInvite, offerAfterExport, dismissStarInvite } = useProjectStarInvite(active ? project.path : undefined)
  const disabled = loading || Boolean(loadError) || Boolean(busy)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setLoadError('')
    void window.modmind.production.release.getSettings().then(value => { if (!cancelled) setSettings(value) })
      .catch(error => { if (!cancelled) setLoadError(errorMessage(error)) })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [project.path, loadAttempt])

  const update = <K extends keyof ReleaseSettings>(key: K, value: ReleaseSettings[K]): void => setSettings((current) => ({ ...current, [key]: value }))

  const suggestSummary = async (): Promise<void> => {
    if (disabled) return
    dismissStarInvite()
    setBusy('summary')
    setNotice('')
    try {
      const draft = await window.modmind.production.release.suggestSummary()
      setSettings((current) => ({ ...current, summary: draft.summary, changelog: draft.changelog || current.changelog }))
      setNotice(draft.generatedBy === 'ai' ? 'AI 已生成可编辑的摘要和更新日志草稿' : '已根据本地整合包内容生成摘要草稿；连接 AI 后可获得更精炼的文案')
    } catch (error) {
      setNotice(`生成摘要失败：${errorMessage(error)}`)
    } finally {
      setBusy('')
    }
  }

  const exportPack = async (): Promise<void> => {
    if (disabled) return
    dismissStarInvite()
    setBusy('pack')
    setNotice(settings.modpackExportMode === 'download' ? '正在导出下载包…' : '正在打包模组、资源和配置…')
    try {
      await window.modmind.production.release.saveSettings(settings)
      const target = await window.modmind.project.exportArtifact()
      if (target) {
        setSettings(await window.modmind.production.release.getSettings())
        setNotice(`整合包已导出到 ${target}`)
        offerAfterExport()
      } else setNotice('')
    } catch (error) {
      setNotice(`导出失败：${errorMessage(error)}`)
    } finally {
      setBusy('')
    }
  }

  const exportServerPack = async (): Promise<void> => {
    if (disabled) return
    dismissStarInvite()
    setBusy('server')
    setNotice('')
    try {
      const target = await window.modmind.featurePlugins.invoke('publishing', 'exportServerPack', {}, project.path) as string | null
      if (target) {
        setNotice(`服务端包已导出：${target}`)
        offerAfterExport()
      }
    } catch (error) {
      setNotice(`服务端包导出失败：${errorMessage(error)}`)
    } finally {
      setBusy('')
    }
  }

  return <div className="production-page publishing-page">
    <h1 className="visually-hidden">交付</h1>
    <section className="publishing-workspace">
      <div className="publishing-layout">
        <div className="publishing-editor">
          <div className="publishing-section-heading"><h3>版本信息</h3></div>
          <fieldset className="publishing-fields" disabled={disabled}>
            <label className="publishing-field-wide">显示名称<input value={settings.displayName} onChange={(event) => update('displayName', event.target.value)} /></label>
            <label>版本号<input value={settings.version} onChange={(event) => update('version', event.target.value)} /></label>
            <label>递增幅度<select value={settings.bumpMode ?? 'patch'} onChange={(event) => update('bumpMode', event.target.value as NonNullable<ReleaseSettings['bumpMode']>)}><option value="patch">修订号 · Patch</option><option value="minor">次版本 · Minor</option><option value="major">主版本 · Major</option></select></label>
            <label className="publishing-check-label publishing-field-wide"><input type="checkbox" checked={settings.autoBump !== false} onChange={(event) => update('autoBump', event.target.checked)} />导出成功后自动递增</label>
            <div className="publishing-field-wide publishing-summary-editor"><div className="publishing-section-heading"><label htmlFor="modpack-release-summary">摘要</label><button className="publishing-text-button" type="button" disabled={disabled} onClick={() => void suggestSummary()}>{busy === 'summary' ? <LoaderCircle className="spin" size={14} /> : <Sparkles size={14} />}AI 草拟摘要</button></div><textarea id="modpack-release-summary" aria-label="摘要" value={settings.summary ?? ''} onChange={(event) => update('summary', event.target.value)} /></div>
            <label className="publishing-field-wide publishing-changelog">更新日志<textarea aria-label="更新日志" value={settings.changelog} onChange={(event) => update('changelog', event.target.value)} placeholder="记录这个版本的新增内容、改进和修复…" /></label>
          </fieldset>
        </div>
        <aside className="publishing-sidebar">
          <section><div className="publishing-section-heading"><h3>导出设置</h3></div>
            <label className="publishing-export-field">导出方式<select aria-label="导出方式" disabled={disabled} value={settings.modpackExportMode ?? 'bundled'} onChange={(event) => update('modpackExportMode', event.target.value as NonNullable<ReleaseSettings['modpackExportMode']>)}><option value="bundled">完整包</option><option value="download">下载包</option></select></label>
            <p className="publishing-export-hint">{settings.modpackExportMode === 'download' ? '保留配置、自制内容及没有可靠下载来源的文件；其余模组与资源在导入启动器时下载。' : '模组、资源和配置随包提供，无需再次下载这些内容。'}</p>
          </section>
          <div className="publishing-submit">
            <CommunityProjectPublish projectPath={project.path} beforePrepare={() => window.modmind.production.release.saveSettings(settings)} disabled={disabled} />
            <button className="secondary-button" disabled={disabled} onClick={() => void exportServerPack()}>{busy === 'server' ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}导出服务端包</button>
            <button className="primary-button" disabled={disabled} onClick={() => void exportPack()}>{busy === 'pack' ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}导出整合包</button>
            {loading ? <span className="publishing-status" role="status"><LoaderCircle className="spin" size={15} />正在读取配置…</span> : null}
            {loadError ? <div className="publishing-feedback error" role="alert"><CircleAlert size={15} /><span>{loadError}</span><button className="publishing-text-button" type="button" onClick={() => setLoadAttempt(value => value + 1)}>重新读取</button></div> : null}
            {notice ? <div className="publishing-feedback" role="status"><CircleAlert size={15} /><span>{notice}</span></div> : null}
            {showStarInvite ? <ModMindStarInvite onDismiss={dismissStarInvite} /> : null}
          </div>
        </aside>
      </div>
    </section>
  </div>
}

export default function ProductionWorkspace({ project, active = true, onOpenSettings }: { project: ProjectInfo; active?: boolean; onOpenSettings: () => void }): React.JSX.Element {
  if (project.kind === 'modpack') return <ModpackDeliveryPane project={project} active={active} />
  return <div className="production-page publishing-page"><ReleasePane project={project} active={active} onOpenSettings={onOpenSettings} /></div>
}
