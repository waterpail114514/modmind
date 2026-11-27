import { useState } from 'react'
import { Boxes, Check, CircleAlert, Flame, Github, LoaderCircle } from 'lucide-react'
import type { ProjectInfo } from '../../../src/shared/types'
import { reportClientFailure } from '../../../src/renderer/src/lib/clientFailure'
import { SecretInput } from '../../../src/renderer/src/components/SecretInput'
import { useReleaseDraft } from '../../../src/renderer/src/components/useReleaseDraft'
import { RELEASE_SETTINGS_CHANGED } from '../../../src/renderer/src/components/releaseSettings'
import './publishing-workspace.css'

export default function ReleasePlatformSettings({ project }: { project: ProjectInfo }): React.JSX.Element {
  const { settings, update, save, loading, error } = useReleaseDraft(project)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [failed, setFailed] = useState(false)
  const submit = async (): Promise<void> => {
    setBusy(true)
    setNotice('')
    setFailed(false)
    try { await save(); setNotice('平台绑定已保存，令牌使用系统加密存储') }
    catch (reason) { setFailed(true); setNotice(reportClientFailure(reason)) }
    finally { setBusy(false) }
  }
  return <div className="publishing-platform-settings">
    <fieldset disabled={loading || busy || Boolean(error)}>
      <section className="publishing-platform-setting"><div className="publishing-section-heading"><span className="publishing-platform-icon"><Boxes size={18} /></span><h3>Modrinth</h3><span>{settings.modrinthProjectId && settings.hasModrinthToken ? '已配置' : '未配置'}</span></div><div className="publishing-fields">
        <label>Modrinth 项目 ID<input value={settings.modrinthProjectId} onChange={event => update('modrinthProjectId', event.target.value)} /></label>
        <label>Modrinth Token<SecretInput aria-label="Modrinth Token" secretKey="modrinthToken" stored={Boolean(settings.hasModrinthToken)} value={settings.modrinthToken ?? ''} onChange={event => update('modrinthToken', event.target.value)} placeholder={settings.hasModrinthToken ? '已加密保存，留空保持不变' : ''} /></label>
      </div></section>
      <section className="publishing-platform-setting"><div className="publishing-section-heading"><span className="publishing-platform-icon"><Flame size={18} /></span><h3>CurseForge</h3><span>{settings.curseForgeProjectId && settings.hasCurseForgeToken ? '已配置' : '未配置'}</span></div><div className="publishing-fields">
        <label>CurseForge 项目 ID<input value={settings.curseForgeProjectId} onChange={event => update('curseForgeProjectId', event.target.value)} /></label>
        <label>CurseForge Token<SecretInput aria-label="CurseForge Token" secretKey="curseForgeToken" stored={Boolean(settings.hasCurseForgeToken)} value={settings.curseForgeToken ?? ''} onChange={event => update('curseForgeToken', event.target.value)} placeholder={settings.hasCurseForgeToken ? '已加密保存，留空保持不变' : ''} /></label>
      </div></section>
      <section className="publishing-platform-setting"><div className="publishing-section-heading"><span className="publishing-platform-icon"><Github size={18} /></span><h3>GitHub</h3><span>{settings.githubRepository && settings.hasGithubToken ? '已配置' : '未配置'}</span></div><div className="publishing-fields">
        <label>GitHub 仓库<input value={settings.githubRepository} onChange={event => update('githubRepository', event.target.value)} placeholder="owner/repository" /></label>
        <label>GitHub Token<SecretInput aria-label="GitHub Token" secretKey="githubToken" stored={Boolean(settings.hasGithubToken)} value={settings.githubToken ?? ''} onChange={event => update('githubToken', event.target.value)} placeholder={settings.hasGithubToken ? '已加密保存，留空保持不变' : ''} /></label>
      </div></section>
      <div className="publishing-settings-footer"><p>项目绑定随项目保存，令牌在本机共用并加密存储。</p><button className="primary-button" onClick={() => void submit()}>{loading || busy ? <LoaderCircle className="spin" size={15} /> : <Check size={15} />}保存平台配置</button></div>
    </fieldset>
    {error || notice ? <div className={`publishing-feedback ${error || failed ? 'error' : 'success'}`} role={error || failed ? 'alert' : 'status'}>{error || failed ? <CircleAlert size={15} /> : <Check size={15} />}<span>{error || notice}</span>{error ? <button className="publishing-text-button" type="button" onClick={() => window.dispatchEvent(new Event(RELEASE_SETTINGS_CHANGED))}>重新读取</button> : null}</div> : null}
  </div>
}
