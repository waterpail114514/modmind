import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, BookOpen, CircleAlert, Laptop, Pencil, Plus, RotateCw, Search, Trash2, Users } from 'lucide-react'
import { parseFeatureKnowledgeEntry, parseFeatureKnowledgeSnapshot, type FeatureKnowledgeEntry, type FeatureKnowledgeSnapshot, type FeatureKnowledgeSource } from '../../../shared/featurePlugins'
import type { InspirationNote } from '../../../shared/inspirationKnowledge'
import { useConfirmDialog } from './InteractionDialogs'
import { ReplyMarkdown } from './ReplyImages'
import './project-knowledge.css'

type Entry = FeatureKnowledgeEntry & { key: string; source: string; scope?: string; providerKey?: string }
type Draft = { entry?: Entry; title: string; content: string }
type Collection = { content: string }
export type KnowledgeProvider = FeatureKnowledgeSource & { id: string; version: string }
type ProviderResult = { key: string; data?: FeatureKnowledgeSnapshot | null; error?: string }
const baseFilters = [{ id: 'all', label: '全部' }, { id: 'local', label: '本机' }]
const updatedDate = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const formatDate = (value: string): string => Number.isFinite(Date.parse(value)) ? updatedDate.format(new Date(value)) : ''
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)
const collectionDraft = (collection?: Collection): Draft => ({ title: collection ? '收藏方案' : '', content: collection?.content ?? '' })

export default function ProjectKnowledgePage({ projectPath, visible, origin, collection, providers, accountKey, onBack }: {
  projectPath: string
  visible: boolean
  origin: 'workspace' | 'inspiration'
  collection?: Collection
  providers: KnowledgeProvider[]
  accountKey: string
  onBack: () => void
}): React.JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null)
  const titleInput = useRef<HTMLInputElement>(null)
  const { confirm, dialog } = useConfirmDialog()
  const [local, setLocal] = useState<InspirationNote[] | null>(null)
  const [localError, setLocalError] = useState('')
  const [localAttempt, setLocalAttempt] = useState(0)
  const [providerResults, setProviderResults] = useState<Record<string, ProviderResult>>({})
  const [providerAttempt, setProviderAttempt] = useState(0)
  const [sourceFilter, setFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selectedKey, setSelectedKey] = useState('')
  const [storedDraft, setDraft] = useState<Draft | null>(() => collection ? collectionDraft(collection) : null)
  const [handledCollection, setHandledCollection] = useState(collection)
  const [preview, setPreview] = useState(false)
  const [mutationError, setMutationError] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!visible) return
    let active = true
    let changed = false
    const api = window.modmind.inspiration
    const accept = (notes: InspirationNote[]): void => { setLocal(notes); setLocalError('') }
    const unsubscribe = api.onKnowledgeChanged(change => {
      if (change.projectPath !== projectPath) return
      changed = true
      accept(change.notes)
    })
    void api.readKnowledge(projectPath).then(notes => {
      if (active && !changed) accept(notes)
    }, error => { if (active && !changed) setLocalError(errorText(error)) })
    return () => { active = false; unsubscribe() }
  }, [projectPath, visible, localAttempt])

  useEffect(() => {
    if (!visible) return
    let active = true
    setProviderResults(current => Object.fromEntries(providers.flatMap(provider => {
      const result = current[provider.id]
      return result?.key === JSON.stringify([provider.id, provider.version, accountKey]) ? [[provider.id, result]] : []
    })))
    const stops = providers.map(provider => {
      const key = JSON.stringify([provider.id, provider.version, accountKey])
      let latest = 0
      const refresh = () => {
        const request = ++latest
        const accept = (result: ProviderResult) => {
          if (active && request === latest) setProviderResults(current => ({ ...current, [provider.id]: result }))
        }
        void window.modmind.featurePlugins.invoke(provider.id, provider.read, { audience: 'page' }, projectPath)
          .then(value => accept({ key, data: parseFeatureKnowledgeSnapshot(value) })).catch(error => accept({ key, error: errorText(error) }))
      }
      refresh()
      return provider.changeEvent ? window.modmind.featurePlugins.onEvent(provider.id, provider.changeEvent, refresh) : () => {}
    })
    return () => { active = false; stops.forEach(stop => stop()) }
  }, [projectPath, visible, providers, accountKey, providerAttempt])

  const sources = useMemo(() => providers.map(provider => ({ ...provider,
    result: providerResults[provider.id]?.key === JSON.stringify([provider.id, provider.version, accountKey]) ? providerResults[provider.id] : undefined
  })), [providers, providerResults, accountKey])
  const filters = [...baseFilters, ...sources.filter(source => source.result?.data)]
  const filter = filters.some(item => item.id === sourceFilter) ? sourceFilter : 'all'
  useEffect(() => {
    if (sourceFilter !== filter) setFilter(filter)
  }, [sourceFilter, filter])
  const draftEntry = storedDraft?.entry
  const draftResult = sources.find(source => source.id === draftEntry?.source)?.result
  const staleDraft = draftEntry?.scope && (draftResult?.key !== draftEntry.providerKey
    || draftResult?.data?.scope !== draftEntry.scope
    || !draftResult.data.entries.some(entry => entry.id === draftEntry.id))
  const draft = staleDraft ? null : storedDraft
  useEffect(() => {
    if (staleDraft) {
      setDraft(null)
      setMutationError('')
    }
  }, [staleDraft])
  const pendingCollection = collection && collection !== handledCollection ? collection : undefined
  useEffect(() => {
    if (!pendingCollection || draft) return
    setHandledCollection(pendingCollection)
    setDraft(collectionDraft(pendingCollection))
    setFilter(current => current === 'local' ? 'local' : 'all')
    setPreview(false)
    setMutationError('')
  }, [pendingCollection, draft])

  const editing = Boolean(draft && !preview)
  useEffect(() => {
    if (visible) (editing ? titleInput.current : heading.current)?.focus()
  }, [visible, editing])

  const entries = useMemo(() => {
    const combined: Entry[] = [
      ...(local ?? []).map(note => ({ ...note, key: 'local:' + note.id, source: 'local' })),
      ...sources.flatMap(source => (source.result?.data?.entries ?? []).map(note => ({
        ...note, key: source.id + ':' + note.id, source: source.id, scope: source.result!.data!.scope, providerKey: source.result!.key
      })))
    ]
    return combined.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }, [local, sources])
  const matching = useMemo(() => {
    const search = query.trim().toLocaleLowerCase()
    return entries.filter(entry => (filter === 'all' || entry.source === filter)
      && (!search || entry.title.toLocaleLowerCase().includes(search) || entry.content?.toLocaleLowerCase().includes(search)))
  }, [entries, filter, query])
  const selected = matching.find(entry => entry.key === selectedKey) ?? matching[0]
  const dirty = draft && (draft.title !== (draft.entry?.title ?? '') || draft.content !== (draft.entry?.content ?? ''))
  const localLoading = !local && !localError
  const visibleSources = sources.filter(source => filter === 'all' || filter === source.id)
  const canEdit = (entry?: Entry) => !entry || entry.source === 'local' || (entry.content !== undefined && Boolean(entry.revision) && Boolean(
    sources.some(source => source.id === entry.source && source.update && source.result?.data?.writable)))
  const canEditDraft = canEdit(draft?.entry)
  const retryProvider = () => setProviderAttempt(value => value + 1)

  const startDraft = (next: Draft | null): void => {
    setDraft(next)
    if (next && !next.entry) setFilter(current => current === 'local' ? 'local' : 'all')
    setPreview(false)
    setMutationError('')
  }

  const discard = (): Promise<boolean> => dirty
    ? confirm({ title: '放弃这次编辑？', message: '当前条目有未保存的内容。', confirmLabel: '放弃编辑' })
    : Promise.resolve(true)

  const pickEntry = async (entry: Entry): Promise<void> => {
    if (draft?.entry?.key === entry.key || !await discard()) return
    setSelectedKey(entry.key)
    startDraft(null)
  }

  const save = async (): Promise<void> => {
    if (!draft || !canSave) return
    const { entry, title, content } = draft
    setBusy(true)
    setMutationError('')
    try {
      if (entry && entry.source !== 'local') {
        const source = sources.find(candidate => candidate.id === entry.source)
        const result = source?.result
        if (!source?.update || !result?.data?.writable) throw new Error('当前知识来源暂时无法编辑')
        const note = parseFeatureKnowledgeEntry(await window.modmind.featurePlugins.invoke(source.id, source.update, {
          id: entry.id, scope: result.data.scope, revision: entry.revision, title, content
        }, projectPath))
        setProviderResults(current => {
          const latest = current[source.id]
          if (latest?.key !== result.key || latest.data?.scope !== result.data?.scope || !latest.data) return current
          const entries = latest.data.entries.map(item => item.id === note.id && item.revision === entry.revision ? note : item)
          return { ...current, [source.id]: { ...latest, data: { ...latest.data, entries } } }
        })
        setSelectedKey(entry.key)
      } else {
        const notes = await window.modmind.inspiration.updateKnowledge(projectPath, {
          id: entry?.id, expectedUpdatedAt: entry?.updatedAt, title, content
        })
        setLocal(notes)
        setSelectedKey('local:' + (entry?.id ?? notes[0]?.id))
        if (filter !== 'all' && filter !== 'local') setFilter('all')
      }
      setQuery('')
      startDraft(null)
    } catch (error) { setMutationError(errorText(error)) }
    finally { setBusy(false) }
  }

  const remove = async (entry: Entry): Promise<void> => {
    if (entry.source !== 'local' || !await confirm({
      title: '删除知识条目？', message: `将从本机删除「${entry.title}」。`, confirmLabel: '删除条目', tone: 'danger'
    })) return
    setBusy(true)
    setMutationError('')
    try {
      const notes = await window.modmind.inspiration.updateKnowledge(projectPath, {
        id: entry.id, expectedUpdatedAt: entry.updatedAt, remove: true
      })
      setLocal(notes)
      setSelectedKey('')
    } catch (error) { setMutationError(errorText(error)) }
    finally { setBusy(false) }
  }

  const selectedSource = draft ? draft.entry?.source ?? 'local' : selected?.source
  const selectedDate = selected && !draft ? formatDate(selected.updatedAt) : ''
  const sourceLabel = filters.find(item => item.id === selectedSource)?.label ?? '本机'
  const titleLimit = selectedSource === 'local' ? 120 : 160
  const canSave = Boolean(draft && canEditDraft && !busy && draft.title.trim() && draft.content.trim()
    && draft.title.length <= titleLimit && draft.content.length <= 20000)
  const backLabel = origin === 'workspace' ? '返回工作台' : '返回灵感台'
  const initialLoading = (filter === 'all' || filter === 'local') && localLoading || visibleSources.some(source => !source.result)
  const emptyMessage = initialLoading ? '正在载入项目知识…' : query.trim() ? '没有找到相关条目'
    : filter !== 'all' ? `暂无${filters.find(item => item.id === filter)?.label}知识` : '还没有知识条目'

  return <section className="project-knowledge-page" aria-labelledby="project-knowledge-title" hidden={!visible}>
    <header className="knowledge-page-header">
      <div><button type="button" className="icon-button knowledge-back" aria-label={backLabel} title={backLabel} onClick={onBack}><ArrowLeft size={19} /></button>
        <h1 id="project-knowledge-title" ref={heading} tabIndex={-1}>项目知识</h1></div>
      <button type="button" className="primary-button" disabled={busy || localLoading || Boolean(localError)} onClick={async () => {
        if (await discard()) startDraft(collectionDraft())
      }}><Plus size={15} />新建条目</button>
    </header>
    <div className="knowledge-layout">
      <aside className="knowledge-index" aria-label="知识条目">
        <div className="knowledge-index-controls">
          <label className="knowledge-search"><Search size={15} aria-hidden="true" /><input type="search" value={query} aria-label="搜索知识" placeholder="搜索知识" onChange={event => { setQuery(event.target.value); setMutationError('') }} /></label>
          {filters.length > baseFilters.length && <div className="knowledge-segment" role="group" aria-label="知识来源">{filters.map(item =>
            <button key={item.id} type="button" aria-pressed={filter === item.id} onClick={() => { setFilter(item.id); setMutationError('') }}>{item.label}</button>
          )}</div>}
        </div>
        <div className="knowledge-list" aria-label="搜索结果">
          {matching.map(entry => {
            const active = draft ? draft.entry?.key === entry.key : selected?.key === entry.key
            const SourceIcon = entry.source === 'local' ? Laptop : Users
            return <button key={entry.key} type="button" className="knowledge-row" title={entry.title} aria-current={active ? 'true' : undefined} disabled={busy} onClick={() => void pickEntry(entry)}>
              <SourceIcon size={15} aria-hidden="true" /><span><strong>{entry.title}</strong><small>{filters.find(item => item.id === entry.source)?.label}</small></span>
            </button>
          })}
        </div>
        {(filter === 'all' || filter === 'local') && localError ? <div className="knowledge-source-status" role="status"><CircleAlert size={14} /><span title={localError}>本机知识读取失败</span><button className="icon-button" type="button" aria-label="重试读取本机知识" title="重试读取本机知识" onClick={() => setLocalAttempt(value => value + 1)}><RotateCw size={14} /></button></div> : null}
        {visibleSources.map(source => {
          const result = source.result
          const status = !result ? `正在读取${source.label}知识…` : result.error ? `${source.label}知识加载失败` : result.data?.status
          const detail = result?.error ?? result?.data?.detail
          return status ? <div key={source.id} className="knowledge-source-status" role="status"><Users size={14} /><span title={detail}>{status}</span>
            {detail ? <button className="icon-button" type="button" aria-label={`刷新${source.label}知识`} title={`刷新${source.label}知识`} onClick={retryProvider}><RotateCw size={14} /></button> : null}
          </div> : null
        })}
      </aside>
      <div className="knowledge-document">
        {pendingCollection && draft ? <div className="knowledge-inline-status" role="status"><BookOpen size={15} /><span>有一份新收藏待编辑</span><button type="button" className="secondary-button compact" disabled={busy} onClick={async () => {
          if (!await discard()) return
          setHandledCollection(pendingCollection)
          startDraft(collectionDraft(pendingCollection))
        }}>打开收藏</button></div> : null}
        {draft || selected ? <>
          <div className="knowledge-document-toolbar">
            <span className="knowledge-document-source">{selectedSource === 'local' ? <Laptop size={14} /> : <Users size={14} />}{sourceLabel}知识{selectedDate ? <span className="knowledge-updated"> · {selectedDate}</span> : null}</span>
            {draft ? <div className="knowledge-segment" role="group" aria-label="内容视图">
              <button type="button" aria-pressed={!preview} onClick={() => setPreview(false)}>编辑</button>
              <button type="button" aria-pressed={preview} disabled={!draft.content.trim()} onClick={() => setPreview(true)}>预览</button>
            </div> : selected && canEdit(selected) ? <div className="knowledge-document-actions">
              {selected.source === 'local' ? <button type="button" className="icon-button" aria-label="删除条目" title="删除条目" disabled={busy} onClick={() => void remove(selected)}><Trash2 size={15} /></button> : null}
              <button type="button" className="secondary-button" disabled={busy} onClick={() => startDraft({ entry: selected, title: selected.title, content: selected.content ?? '' })}><Pencil size={14} />编辑</button>
            </div> : null}
          </div>
          {mutationError && <div className="knowledge-inline-status knowledge-error" role="alert"><CircleAlert size={15} /><span>{mutationError}</span>
            {draft?.entry?.scope ? <button type="button" className="secondary-button compact" onClick={retryProvider}>刷新知识</button> : null}
          </div>}
          {draft && !preview ? <form className="knowledge-editor" onSubmit={event => { event.preventDefault(); void save() }}>
            <label>标题<input ref={titleInput} value={draft.title} maxLength={titleLimit} placeholder="为这条知识命名" onChange={event => setDraft({ ...draft, title: event.target.value })} disabled={busy} required /></label>
            <label>内容<textarea aria-label="内容" value={draft.content} maxLength={20000} placeholder="记录项目约定、方案或参考资料，支持 Markdown" onChange={event => setDraft({ ...draft, content: event.target.value })} disabled={busy} required /></label>
          </form> : <article className="knowledge-article" aria-label="知识正文" key={draft ? 'preview' : selected?.key} tabIndex={0}>
            <h2>{(draft ? draft.title : selected?.title) || '未命名条目'}</h2>
            {draft ? <ReplyMarkdown content={draft.content} /> : selected?.content !== undefined ? <ReplyMarkdown content={selected.content} />
              : <div className="knowledge-inline-status" role="status"><CircleAlert size={15} /><span>{selected?.contentError || '知识正文暂不可用'}</span>
                <button type="button" className="secondary-button compact" onClick={retryProvider}>重试</button></div>}
          </article>}
          {draft ? <footer className="knowledge-editor-footer">
            <span role="status">{canEditDraft ? draft.content.length > 20000 ? '正文最多 20000 字符' : '' : '当前无法保存此条目'}</span>
            <button type="button" className="secondary-button" disabled={busy} onClick={async () => { if (await discard()) startDraft(null) }}>取消</button>
            <button type="button" className="primary-button" disabled={!canSave} onClick={() => void save()}>{busy ? '保存中…' : '保存'}</button>
          </footer> : null}
        </> : <div className="knowledge-document-empty"><BookOpen size={26} /><span>{emptyMessage}</span></div>}
      </div>
    </div>
    {visible ? dialog : null}
  </section>
}
