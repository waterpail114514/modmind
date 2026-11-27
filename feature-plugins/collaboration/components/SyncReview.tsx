import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, GitPullRequest, LoaderCircle } from 'lucide-react'
import { collaborationBytes } from '../../../src/shared/collaboration'
import FeatureFilePreview from '../../sdk/FeatureFilePreview'
import type { ProjectInfo, UiMode } from '../../../src/shared/types'
import type { FilePreview, SyncChoice, SyncFilePreview, SyncPage, SyncRow, SyncSide } from './syncReviewTypes'

const kindLabel = { local: '本机改动', cloud: '云端改动', same: '双方一致', conflict: '待处理' }
const sideLabel = { local: '保留本机', cloud: '采用云端' }

function Source({ label, preview, project, path, uiMode }: { label: string; preview: FilePreview; project: ProjectInfo | null; path: string; uiMode: UiMode }) {
  const highlight = new Set(preview.kind === 'text' ? preview.changedLines : undefined)
  const lines = preview.kind === 'text' && highlight.size ? preview.text.split('\n') : undefined
  return <section className="co-sync-source" aria-label={label}>
    <h3>{label}</h3>
    {project && preview.kind === 'text' && <FeatureFilePreview file={{ project, path, content: preview.text, origin: 'review' }} uiMode={uiMode} />}
    {preview.kind === 'text' && (preview.text ? <pre tabIndex={0}>{lines ? lines.map((line, index) =>
      <span key={index} className={highlight.has(index) ? 'changed' : undefined}>{line || '\u00a0'}</span>) : preview.text}</pre> : <p>空文件</p>)}
    {preview.kind === 'missing' && <p>无此文件</p>}
    {preview.kind === 'unsupported' && <p>二进制文件或超出 64 KiB 文本预览上限</p>}
  </section>
}

type Request = <T>(operation: string, input: Record<string, unknown>) => Promise<T>

export function SyncReview({ project, uiMode, request, busy, applying, error, progress, mode, close, cancel, apply }: {
  project: ProjectInfo | null
  uiMode: UiMode
  request: Request
  busy: boolean
  applying: boolean
  error: string
  progress?: string
  mode: 'pull' | 'submit'
  close(): void
  cancel(): void
  apply(reviewId: string, choices: SyncChoice[], conflictFallback?: SyncSide): void
}) {
  const [reviewId, setReviewId] = useState<string>(), [page, setPage] = useState<SyncPage>()
  const [query, setQuery] = useState({ search: '', offset: 0, conflictsOnly: false }), [attempt, setAttempt] = useState(0)
  const [selected, setSelected] = useState<SyncRow>(), [detail, setDetail] = useState<SyncFilePreview>()
  const [choices, setChoices] = useState(new Map<string, { choice: SyncChoice; row: SyncRow }>())
  const [fallback, setFallback] = useState<SyncSide>()
  const [loading, setLoading] = useState(true), [reading, setReading] = useState(false)
  const [listError, setListError] = useState(''), [fileError, setFileError] = useState('')
  const problem = error || listError || fileError
  const picked = [...choices.values()]
  const pickedConflicts = picked.filter(item => item.row.kind === 'conflict')
  const remaining = (page?.conflicts ?? 0) - pickedConflicts.length
  const batch = remaining > 0 ? fallback : undefined
  const pendingCloudBytes = (page?.conflictCloudBytes ?? 0) - pickedConflicts.reduce((sum, { row }) => sum + (row.cloud ?? 0), 0)
  const download = picked.reduce((sum, { row, choice }) => sum + (row.cloud ?? 0) * (Number(choice.source === 'cloud') - Number(row.kind === 'cloud')),
    (page?.suggestedCloudBytes ?? 0) + (batch === 'cloud' ? pendingCloudBytes : 0))
  const current = selected ? choices.get(selected.path)?.choice : undefined

  useEffect(() => {
    let active = true
    setLoading(true); setListError('')
    const timer = window.setTimeout(() => {
      void request<SyncPage>('syncPreview', { ...query, ...(reviewId ? { reviewId } : {}) }).then(next => {
        if (!active) return
        setReviewId(next.reviewId); setPage(next)
        setSelected(previous => next.files.find(row => row.path === previous?.path) ?? next.files[0])
      }).catch(err => { if (active) setListError(String(err.message ?? err)) }).finally(() => { if (active) setLoading(false) })
    }, 140)
    return () => { active = false; window.clearTimeout(timer) }
  }, [query, attempt, request])

  useEffect(() => {
    setDetail(undefined); setFileError(''); setReading(false)
    if (!reviewId || !selected) return
    let active = true
    setReading(true)
    void request<SyncFilePreview>('syncFile', { reviewId, path: selected.path }).then(file => {
      if (active) setDetail(file)
    }).catch(err => { if (active) setFileError(String(err.message ?? err)) }).finally(() => { if (active) setReading(false) })
    return () => { active = false }
  }, [selected?.path, reviewId, request])

  function choose(choice: SyncChoice) {
    if (!selected) return
    setChoices(previous => new Map(previous).set(choice.path, { choice, row: selected }))
  }
  function reload() {
    setChoices(new Map()); setPage(undefined); setReviewId(undefined); setSelected(undefined)
    setFallback(undefined)
    setQuery({ search: '', offset: 0, conflictsOnly: false }); setAttempt(value => value + 1)
  }
  let suggestion = ''
  if (selected && detail) suggestion = detail.merged ?? (detail.local.kind === 'text' ? detail.local.text : detail.cloud.kind === 'text' ? detail.cloud.text : '')
  const choiceLabel = (row: SyncRow) => {
    const choice = choices.get(row.path)?.choice.source
    if (choice) return choice === 'text' ? '合并稿' : sideLabel[choice]
    if (row.kind === 'conflict' && batch) return `批量${sideLabel[batch]}`
    if (row.kind === 'cloud') return row.cloud === null ? '将移除' : '将采用云端'
    if (row.kind === 'local') return row.local === null ? '保持本机无文件' : '将保留本机'
    return kindLabel[row.kind]
  }
  return <>
    <div className="co-sync-summary" role="status">
      {page ? `${page.total} 个变更 · ${batch ? `${remaining} 个冲突将批量${sideLabel[batch]}` : `${remaining} 个冲突待处理`}` : loading ? '正在比较本机和云端正式版本…' : '审查加载失败'}
      {page && !page.baseKnown && <span>找不到上次同步版本，双方不同的文件均列为冲突。</span>}
    </div>
    {page && page.conflicts > 0 && <div className="co-sync-batch">
      <label>其余 {remaining} 个冲突<select aria-label="批量处理未选择的冲突" value={fallback ?? ''} disabled={busy || loading || remaining === 0} onChange={event => {
        const source = event.target.value
        setFallback(source === 'local' || source === 'cloud' ? source : undefined)
      }}><option value="">逐项选择</option><option value="local">批量保留本机</option><option value="cloud">批量采用云端</option></select></label>
      <span>{batch === 'cloud' ? '含各页未单独选择的冲突，云端已删除的同名文件也会移除。' : '含各页未单独选择的冲突，单项选择优先。'}</span>
    </div>}
    {problem && <div className="co-alert" role="alert"><span>{problem}</span><button type="button" className="text-button" disabled={busy} onClick={reload}>重新比较</button></div>}
    {page && page.total > 0 ? <div className="co-sync-workspace">
      <aside className="co-sync-files">
        <div className="co-sync-filters"><input aria-label="搜索变更文件" placeholder="搜索文件" maxLength={240} value={query.search} disabled={busy} onChange={event => setQuery({ ...query, search: event.target.value, offset: 0 })} />
          <label className="co-checkbox"><input type="checkbox" checked={query.conflictsOnly} disabled={busy} onChange={event => setQuery({ ...query, conflictsOnly: event.target.checked, offset: 0 })} />仅冲突</label></div>
        <div className="co-sync-file-list" aria-label="变更文件" aria-busy={loading}>{page.files.map(row => <button type="button" key={row.path} disabled={busy} aria-pressed={selected?.path === row.path} onClick={() => setSelected(row)}>
          <code title={row.path}>{row.path}</code><small>{choiceLabel(row)}</small>
        </button>)}{!page.files.length && <p>没有匹配的文件</p>}</div>
        {page.matching > page.limit && <div className="co-sync-pagination"><button type="button" className="icon-button" aria-label="上一页" disabled={busy || loading || page.offset === 0} onClick={() => setQuery({ ...query, offset: Math.max(0, page.offset - page.limit) })}><ChevronLeft size={16} /></button><span>{page.offset + 1}–{page.offset + page.files.length} / {page.matching}</span><button type="button" className="icon-button" aria-label="下一页" disabled={busy || loading || page.offset + page.limit >= page.matching} onClick={() => setQuery({ ...query, offset: page.offset + page.limit })}><ChevronRight size={16} /></button></div>}
      </aside>
      <div className="co-sync-detail" aria-busy={reading}>
        {selected && <>
          <div className="co-sync-file-title"><code>{selected.path}</code><span>{choiceLabel(selected)}</span></div>
          {reading && <p className="co-detail-loading" role="status"><LoaderCircle className="co-spin" size={16} />正在读取文件…</p>}
          {detail && <>
            <div className="co-sync-comparison"><Source label="本机" preview={detail.local} project={project} path={selected.path} uiMode={uiMode} key={selected.path + ':local'} /><Source label="云端正式版" preview={detail.cloud} project={project} path={selected.path} uiMode={uiMode} key={selected.path + ':cloud'} /></div>
            {detail.base && <details><summary>查看共同基础</summary><Source label="上次同步版" preview={detail.base} project={project} path={selected.path} uiMode={uiMode} key={selected.path + ':base'} /></details>}
            <div className="co-sync-file-actions">
              <button type="button" className="secondary-button" aria-pressed={current?.source === 'local'} disabled={busy} onClick={() => choose({ path: selected.path, source: 'local' })}>{selected.local === null ? '保持本机无文件' : '保留本机'}</button>
              <button type="button" className="secondary-button" aria-pressed={current?.source === 'cloud'} disabled={busy} onClick={() => choose({ path: selected.path, source: 'cloud' })}>{selected.cloud === null ? '按云端移除' : '采用云端'}</button>
              {detail.editable && <button type="button" className="secondary-button" aria-pressed={current?.source === 'text'} disabled={busy} onClick={() => { if (current?.source !== 'text') choose({ path: selected.path, source: 'text', text: suggestion }) }}>{detail.merged !== undefined ? '查看并编辑合并建议' : '编辑合并稿'}</button>}
            </div>
            {current?.source === 'text' && <label className="co-sync-editor">合并稿<textarea aria-label="合并稿" spellCheck={false} disabled={busy} maxLength={65536} value={current.text} onChange={event => choose({ path: selected.path, source: 'text', text: suggestion.includes('\r\n') ? event.target.value.replace(/\n/g, '\r\n') : event.target.value })} /></label>}
          </>}
        </>}
      </div>
    </div> : page && <div className="co-empty co-sync-empty"><GitPullRequest size={26} /><strong>本机和云端文件一致</strong></div>}
    <div className="co-sync-footer">
      <span role="status">{progress || (page ? `${download >= 1024 ** 2 ? `云端文件约 ${collaborationBytes(String(download))}。` : ''}被替换的文件会保留恢复点。` : '')}</span>
      {applying ? <button className="secondary-button" type="button" onClick={cancel}>取消应用</button> : <button className="secondary-button" type="button" disabled={busy} onClick={close}>关闭</button>}
      <button className="primary-button" type="button" disabled={busy || loading || !page || (remaining > 0 && !batch) || !!listError} onClick={() => { if (page) apply(page.reviewId, picked.map(item => item.choice), batch) }}>
        {busy && <LoaderCircle className="co-spin" size={15} />}{mode === 'submit' ? '应用并返回提交' : '应用审查结果'}
      </button>
    </div>
  </>
}
