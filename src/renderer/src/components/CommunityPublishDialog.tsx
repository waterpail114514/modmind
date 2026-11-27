import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, CloudUpload, LoaderCircle, Package, X } from 'lucide-react'
import type { CommunityDraft, CommunityJob, CommunitySource, CommunityWork } from '../../../shared/community'
import { communityStatus } from '../../../shared/community'
import { CommunityAccess, communityError } from './CommunityAccess'

const retryableUploadErrors = new Map([
  ['文件直传未完成。重试发布会先核对原上传结果；如文件尚未到达，请重新准备发布包', '文件直传未完成，已自动重试，请重试。'],
  ['原上传凭证已失效，重新点击上传会申请新的上传地址', '上传凭证已失效，请重试。']
])
const uploadRetryDelays = [350, 900]

export function CommunityPublishDialog({ prepare, onClose, retryUpload = false }: { prepare: () => Promise<CommunitySource | null>; onClose: () => void; retryUpload?: boolean }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { const old = document.activeElement as HTMLElement | null; dialog.current?.showModal(); return () => { dialog.current?.close(); old?.focus() } }, [])
  return createPortal(<dialog ref={dialog} className="community-publish-dialog" aria-label="上传社区" onCancel={event => { event.preventDefault(); onClose() }}><header><h2>上传社区</h2><button className="icon-button" aria-label="关闭上传社区" onClick={onClose}><X size={18} /></button></header><CommunityAccess>{() => <PublishForm prepare={prepare} onClose={onClose} retryUpload={retryUpload} />}</CommunityAccess></dialog>, document.body)
}
export function CommunityProjectPublish({ projectPath, beforePrepare, disabled = false }: { projectPath: string; beforePrepare?: () => Promise<unknown>; disabled?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  return <><button className="secondary-button" type="button" disabled={disabled} onClick={() => setOpen(true)}><CloudUpload size={16} />上传 ModMind 社区</button>{open && <CommunityPublishDialog prepare={async () => { await beforePrepare?.(); return window.modmind.community.prepareProject(projectPath) }} onClose={() => setOpen(false)} retryUpload />}</>
}
function PublishForm({ prepare, onClose, retryUpload }: { prepare: () => Promise<CommunitySource | null>; onClose: () => void; retryUpload: boolean }): React.JSX.Element {
  const [source, setSource] = useState<CommunitySource>(), [draft, setDraft] = useState<CommunityDraft>(), [result, setResult] = useState<CommunityWork>()
  const [error, setError] = useState(''), [busy, setBusy] = useState('准备发布包'), [job, setJob] = useState<CommunityJob>(), [retry, setRetry] = useState(0)
  const [retrying, setRetrying] = useState(false)
  const upload = useRef<{ controller: AbortController; inFlight: boolean }>()
  const prepareRef = useRef(prepare)
  useEffect(() => {
    let active = true; setBusy('准备发布包'); setError('')
    void prepareRef.current().then(value => {
      if (!active) return
      if (value) {
        setSource(value)
        setDraft(current => current && value.packageId && value.packageId === source?.packageId
          ? { ...current, version: value.draft.version }
          : value.draft)
      } else if (!source) onClose()
    }).catch(cause => { if (active) setError(communityError(cause)) }).finally(() => { if (active) setBusy('') })
    return () => { active = false }
  }, [retry])
  useEffect(() => window.modmind.community.onJob(setJob), [])
  useEffect(() => () => upload.current?.controller.abort(), [])
  const update = (key: keyof CommunityDraft, value: string) => setDraft(current => current ? { ...current, [key]: value } : current)
  const publish = async (source: CommunitySource, draft: CommunityDraft): Promise<void> => {
    if (upload.current) return
    const transfer = { controller: new AbortController(), inFlight: false }
    const { signal } = transfer.controller
    upload.current = transfer
    setBusy('上传并提交')
    setError('')
    try {
      for (let attempt = 0; ; attempt++) {
        if (signal.aborted) throw new Error('已取消，可重新操作')
        setJob(undefined)
        transfer.inFlight = true
        try {
          setResult(await window.modmind.community.publish(source.sourceId, draft))
          return
        } catch (cause) {
          const wait = uploadRetryDelays[attempt]
          const retryMessage = retryableUploadErrors.get(communityError(cause))
          if (signal.aborted || !retryUpload || !retryMessage) throw cause
          if (wait === undefined) throw new Error(retryMessage)
          transfer.inFlight = false
          setRetrying(true)
          await new Promise<void>(resolve => {
            const finish = (): void => {
              window.clearTimeout(timer)
              signal.removeEventListener('abort', finish)
              resolve()
            }
            const timer = window.setTimeout(finish, wait)
            signal.addEventListener('abort', finish, { once: true })
          })
          setRetrying(false)
        }
      }
    } catch (cause) { setError(communityError(cause)) }
    finally { upload.current = undefined; setBusy('') }
  }
  const cancelUpload = (): void => {
    const transfer = upload.current
    transfer?.controller.abort()
    if (transfer?.inFlight) void window.modmind.community.cancel()
  }
  if (result) return <div className="community-publish-result" role="status"><span className="community-access-icon"><Check size={24} /></span><h3>已提交 {result.name}</h3><p>{communityStatus(result)}</p><p>认证通过后，其他用户即可下载。</p><button className="primary-button" onClick={onClose}>完成</button></div>
  return <form onSubmit={event => { event.preventDefault(); if (source && draft) void publish(source, draft) }}>
    <div className="community-publish-body">
    {source && draft ? <><div className="community-package-strip"><Package size={22} /><div><strong>{source.fileName}</strong><span>{(source.bytes / 1024 / 1024).toFixed(2)} MiB · {source.workId ? '提交已有作品的新版本' : '创建新作品'}</span></div></div><fieldset disabled={Boolean(busy)} className="community-publish-fields"><label>作品名称<input aria-label="作品名称" required maxLength={80} value={draft.name} onChange={event => update('name', event.target.value)} /></label><label>版本号<input aria-label="版本号" required maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9._+\-]*" value={draft.version} onChange={event => update('version', event.target.value)} readOnly={source.category === 'PLUGIN'} /></label><label className="community-field-wide">简介<input aria-label="简介" required maxLength={200} value={draft.summary} onChange={event => update('summary', event.target.value)} /></label><label className="community-field-wide">作品说明<textarea aria-label="作品说明" required maxLength={10000} value={draft.description} onChange={event => update('description', event.target.value)} /></label><label className="community-field-wide">更新内容<textarea aria-label="更新内容" maxLength={10000} value={draft.releaseNotes ?? ''} onChange={event => update('releaseNotes', event.target.value)} /></label></fieldset></> : <div className="community-empty">{busy ? <><LoaderCircle size={20} className="spin" />正在准备发布包…</> : <button type="button" className="secondary-button" onClick={() => setRetry(value => value + 1)}>重新准备</button>}</div>}
    {error && <p className="community-error" role="alert">{error}{source?.category === 'PLUGIN' && error.startsWith('发布版本须与包内版本一致') && <button type="button" className="secondary-button compact" disabled={Boolean(busy)} onClick={() => setRetry(value => value + 1)}>重新准备发布包</button>}</p>}
    </div>
    <footer><span role="status">{busy ? <><LoaderCircle size={14} className="spin" />{retrying ? '正在重试上传…' : job?.phase === 'uploading' && job.total ? `上传 ${Math.min(100, Math.round(job.completed / job.total * 100))}%` : job?.phase === 'publishing' ? '正在提交作品' : busy}</> : source ? '提交后冻结 24 小时，需重新认证' : ''}</span>{busy === '上传并提交' ? <button type="button" className="secondary-button" onClick={cancelUpload}>取消上传</button> : <button type="button" className="secondary-button" onClick={onClose}>取消</button>}<button type="submit" className="primary-button" disabled={Boolean(busy) || !source || !draft?.summary.trim() || !draft.description.trim()}><CloudUpload size={15} />{source?.workId ? '提交新版本' : '上传社区'}</button></footer>
  </form>
}
