import { describeClientFailure } from '../../../shared/clientFailure'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDownUp, CheckCircle2, CircleAlert, Download, LoaderCircle, RotateCcw, Square, Trash2, Upload, X } from 'lucide-react'
import type { DownloadActivity, DownloadActivitySnapshot } from '../../../shared/types'

function bytesLabel(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const unit = Math.min(Math.floor(Math.log(value) / Math.log(1024)), units.length - 1)
  const scaled = value / 1024 ** unit
  return `${scaled >= 100 || unit === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[unit]}`
}

function progressLabel(activity: DownloadActivity): string {
  const verb = activity.direction === 'upload' ? '上传' : activity.direction === 'sync' ? '同步' : '下载'
  if (activity.status === 'failed') return verb + '失败'
  if (activity.status === 'cancelled') return verb + '已停止'
  if (activity.status === 'completed') return verb + '完成'
  if (activity.progressUnit === 'files') return activity.totalBytes ? `${activity.downloadedBytes} / ${activity.totalBytes} 个文件` : ''
  if (activity.totalBytes && activity.totalBytes > 0) return `${bytesLabel(activity.downloadedBytes)} / ${bytesLabel(activity.totalBytes)}`
  return activity.downloadedBytes > 0 ? `已${verb} ${bytesLabel(activity.downloadedBytes)}` : activity.detail ? '' : '正在连接'
}

function ActivityIcon({ status }: { status: DownloadActivity['status'] }): React.JSX.Element {
  if (status === 'failed') return <CircleAlert size={17} />
  if (status === 'cancelled') return <Square size={15} />
  if (status === 'completed') return <CheckCircle2 size={17} />
  return <LoaderCircle className="spin" size={17} />
}

export default function GlobalDownloadIndicator(): React.JSX.Element | null {
  const [snapshot, setSnapshot] = useState<DownloadActivitySnapshot>({ activities: [] })
  const [open, setOpen] = useState(false)
  const hostRef = useRef<HTMLDivElement>(null)
  const activities = snapshot.activities
  const active = activities.filter(activity => activity.status === 'downloading')
  const hasFailed = activities.some((activity) => activity.status === 'failed')
  const hasStopped = activities.some((activity) => activity.status === 'cancelled')
  const hasActive = active.length > 0
  const finishedCount = activities.length - active.length
  const directions = new Set(active.map(activity => activity.direction ?? 'download'))
  const ActiveIcon = directions.size > 1 || directions.has('sync') ? ArrowDownUp : directions.has('upload') ? Upload : Download
  const activityStatus = hasActive ? '传输进行中' : hasFailed ? '有传输失败' : hasStopped ? '有传输已停止' : '传输完成'
  const activeProgress = useMemo(() => {
    const known = activities.filter((activity) => activity.status === 'downloading')
    if (known.some(activity => !activity.totalBytes || activity.progressUnit !== known[0]?.progressUnit)) return undefined
    const downloaded = known.reduce((total, activity) => total + Math.min(activity.downloadedBytes, activity.totalBytes!), 0)
    const total = known.reduce((sum, activity) => sum + activity.totalBytes!, 0)
    return total > 0 ? Math.max(0, Math.min(1, downloaded / total)) : undefined
  }, [activities])

  useEffect(() => {
    let mounted = true
    let updated = false
    const unsubscribe = window.modmind.downloads.onChanged((value) => {
      updated = true
      if (mounted) setSnapshot(value)
    })
    void window.modmind.downloads.list().then((value) => { if (mounted && !updated) setSnapshot(value) }).catch(() => undefined)
    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (!activities.length) setOpen(false)
  }, [activities.length])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent): void => {
      if (!hostRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  if (!activities.length) return null

  return (
    <div ref={hostRef} className="global-download-host">
      <section className="global-download-popover" data-open={open} aria-hidden={!open} aria-label="传输任务">
        <header className="global-download-header">
          <div><strong>传输任务</strong><span>{hasActive ? `${active.length} 项进行中` : activityStatus}</span></div>
          <div>
            {finishedCount ? <button type="button" title="清理已结束任务" aria-label="清理已结束任务" onClick={() => void window.modmind.downloads.clearFinished().then(setSnapshot)}><Trash2 size={15} /></button> : null}
            <button type="button" title="收起" aria-label="收起传输任务" onClick={() => setOpen(false)}><X size={16} /></button>
          </div>
        </header>
        <div className="global-download-list">
          {activities.map((activity) => {
            const fraction = activity.totalBytes && activity.totalBytes > 0 ? Math.max(0, Math.min(1, activity.downloadedBytes / activity.totalBytes)) : undefined
            const count = progressLabel(activity)
            return (
              <article key={activity.id} className={`global-download-row ${activity.status}`}>
                <span className="global-download-status"><ActivityIcon status={activity.status} /></span>
                <div className="global-download-copy">
                  <div>
                    <strong title={activity.label}>{activity.label}</strong>
                    <span className="global-download-actions">
                      {activity.status === 'downloading' && activity.restartable ? <button type="button" title="停止当前连接并从缓存重启" aria-label={`重启 ${activity.label}`} onClick={() => void window.modmind.downloads.restart(activity.id).then(setSnapshot)}><RotateCcw size={14} /></button> : null}
                      {activity.status === 'downloading' && activity.cancellable ? <button type="button" title="停止任务" aria-label={`停止 ${activity.label}`} onClick={() => void window.modmind.downloads.cancel(activity.id).then(setSnapshot)}><Square size={13} /></button> : null}
                      {activity.status !== 'downloading' && activity.retryable && !hasActive ? <button type="button" title="校验已有缓存并重试" aria-label={`重试 ${activity.label}`} onClick={() => void window.modmind.downloads.retry(activity.id).then(setSnapshot)}><RotateCcw size={14} /></button> : null}
                      {activity.status !== 'downloading' ? (
                      <button type="button" title="移除此任务" aria-label={`移除 ${activity.label}`} onClick={() => void window.modmind.downloads.dismiss(activity.id).then(setSnapshot)}><X size={14} /></button>
                      ) : null}
                    </span>
                  </div>
                  {activity.detail ? <small>{activity.detail}</small> : null}
                  {activity.error ? <p>{describeClientFailure(activity.error)}</p> : null}
                  {count ? <span>{count}</span> : null}
                  {activity.status === 'downloading' ? <i role="progressbar" aria-label={activity.label} aria-valuenow={fraction === undefined ? undefined : Math.round(fraction * 100)} className={fraction === undefined ? 'indeterminate' : ''}><b key={fraction === undefined ? 'pending' : 'measured'} style={fraction === undefined ? undefined : { transform: `scaleX(${fraction})` }} /></i> : null}
                </div>
              </article>
            )
          })}
        </div>
      </section>
      <button
        type="button"
        className={`global-download-ball${hasFailed && !hasActive ? ' failed' : ''}`}
        aria-label="查看传输任务"
        aria-expanded={open}
        title={activityStatus}
        onClick={() => setOpen((value) => !value)}
      >
        {hasActive ? <ActiveIcon size={23} /> : hasFailed ? <CircleAlert size={23} /> : hasStopped ? <Square size={20} /> : <CheckCircle2 size={23} />}
        {activities.length > 1 ? <span>{activities.length > 99 ? '99+' : activities.length}</span> : null}
        {activeProgress !== undefined ? <i style={{ transform: `scaleX(${activeProgress})` }} /> : null}
      </button>
    </div>
  )
}
