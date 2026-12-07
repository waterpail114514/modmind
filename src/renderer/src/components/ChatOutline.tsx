import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Bookmark } from 'lucide-react'
import type { ConversationTurnAnchor, ConversationTurnPreview } from '../../../shared/types'
import type { TurnMark } from '../chatPresentation'

function readSaved(key: string): TurnMark[] {
  try { const value = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(value) ? value.filter(m => m && typeof m.id === 'string' && typeof m.title === 'string' && typeof m.excerpt === 'string') : []
  } catch { return [] }
}
const rowHeight = 19
const windowSize = 22
const emptyPrefix: ConversationTurnAnchor[] = []

export default function ChatOutline({ turns, prefix = emptyPrefix, visibleTurns, active, storageKey, jump, readPreviews }: {
  turns: TurnMark[]
  prefix?: ConversationTurnAnchor[]
  visibleTurns: TurnMark[]
  active?: string
  storageKey: string
  jump: (mark: TurnMark) => void
  readPreviews: (anchors: ConversationTurnAnchor[]) => Promise<ConversationTurnPreview[]>
}) {
  const [saved, setSaved] = useState(() => readSaved(storageKey))
  const [hover, setHover] = useState<string>()
  const [onlySaved, setOnlySaved] = useState(false)
  const [error, setError] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const previewButton = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLButtonElement | null>(null)
  const [top, setTop] = useState(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [cache, setCache] = useState(() => new Map<string, ConversationTurnPreview>())
  const prefixIndex = useMemo(() => new Map(prefix.map((mark, index) => [mark.id, index])), [prefix])
  const liveIndex = useMemo(() => new Map(turns.map((mark, index) => [mark.id, index])), [turns])
  const visible = useMemo(() => new Map(visibleTurns.map(mark => [mark.id, mark])), [visibleTurns])
  const savedIds = useMemo(() => new Map(saved.map((mark, index) => [mark.id, index])), [saved])
  const count = onlySaved ? saved.length : prefix.length + turns.length
  const start = Math.max(0, Math.min(count - windowSize, Math.floor(scrollTop / rowHeight) - 5))
  const end = Math.min(count, start + windowSize)
  const liveActive = active === undefined ? undefined : liveIndex.get(active)
  const activeIndex = active === undefined ? -1 : onlySaved ? savedIds.get(active) ?? -1
    : prefixIndex.get(active) ?? (liveActive === undefined ? -1 : prefix.length + liveActive)

  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    if (activeIndex >= 0) {
      const y = activeIndex * rowHeight
      if (y < element.scrollTop || y + rowHeight > element.scrollTop + element.clientHeight)
        element.scrollTop = y - (element.clientHeight - rowHeight) / 2
    } else element.scrollTop = 0
    setScrollTop(element.scrollTop)
  }, [activeIndex, onlySaved])

  const pending: ConversationTurnAnchor[] = []
  const shown: TurnMark[] = []
  for (let index = start; index < end; index++) {
    const bookmark = onlySaved ? saved[index] : undefined
    const oldIndex = bookmark ? prefixIndex.get(bookmark.id) : index
    if (oldIndex !== undefined && oldIndex < prefix.length) {
      const anchor = prefix[oldIndex]
      const detail = visible.get(anchor.id) ?? cache.get(anchor.id)
      if (!detail) pending.push(anchor)
      shown.push({ index: -1, title: '第 ' + (oldIndex + 1) + ' 轮提问', excerpt: '', ...(detail ?? bookmark), ...anchor })
    } else {
      const live = bookmark ? liveIndex.get(bookmark.id) : index - prefix.length
      if (live !== undefined) shown.push(turns[live])
      else if (bookmark) shown.push(bookmark)
    }
  }
  const requestKey = JSON.stringify(pending)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    setPreviewFailed(false)
    if (requestKey === '[]') return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void readPreviews(JSON.parse(requestKey) as ConversationTurnAnchor[]).then(results => {
        if (cancelled || !results.length) return
        setCache(previous => {
          const next = new Map(previous)
          for (const preview of results) next.set(preview.id, preview)
          while (next.size > 160) next.delete(next.keys().next().value!)
          return next
        })
      }).catch(() => { if (!cancelled) setPreviewFailed(true) })
    }, 45)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [requestKey, readPreviews, retry])
  const selected = shown.find(mark => mark.id === hover)
  const marked = hover !== undefined && savedIds.has(hover)
  function toggle(mark: TurnMark) {
    const next = marked ? saved.filter(m => m.id !== mark.id) : [...saved, mark]
    try { localStorage.setItem(storageKey, JSON.stringify(next)); setSaved(next); setError(''); if (!next.length) setOnlySaved(false) }
    catch { setError('书签未能保存') }
  }
  function preview(button: HTMLButtonElement, mark: TurnMark) {
    trigger.current = button
    setTop(button.offsetTop - (list.current?.scrollTop ?? 0) + button.offsetHeight / 2)
    if (previewFailed) setRetry(value => value + 1)
    setHover(mark.id)
  }
  function locate(mark: TurnMark) {
    jump(mark)
    setHover(undefined)
  }
  if (!prefix.length && !turns.length && !saved.length) return null
  return <nav className="chat-outline" aria-label="对话定位" onPointerLeave={() => setHover(undefined)}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setHover(undefined) }}
    onKeyDown={e => {
      const button = e.target instanceof HTMLButtonElement && e.target.dataset.outlineIndex
      if (button && list.current && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
        e.preventDefault()
        const index = Math.max(0, Math.min(count - 1, e.key === 'Home' ? 0 : e.key === 'End' ? count - 1
          : Number(button) + (e.key === 'ArrowUp' ? -1 : 1)))
        const element = list.current, y = index * rowHeight
        if (y < element.scrollTop || y + rowHeight > element.scrollTop + element.clientHeight) {
          element.scrollTop = y - (element.clientHeight - rowHeight) / 2
          setScrollTop(element.scrollTop)
        }
        requestAnimationFrame(() => element.querySelector<HTMLButtonElement>(`[data-outline-index="${index}"]`)?.focus({ preventScroll: true }))
        return
      }
      if (!selected) return
      if (e.key === 'ArrowRight' && list.current?.contains(e.target as Node)) {
        e.preventDefault()
        previewButton.current?.focus()
      } else if (e.key === 'Escape' || (e.key === 'ArrowLeft' && !list.current?.contains(e.target as Node))) {
        e.preventDefault()
        e.stopPropagation()
        trigger.current?.focus({ preventScroll: true })
        setHover(undefined)
      }
    }}>
    {saved.length > 0 && <button className="outline-saved" aria-label="只看收藏" title="只看收藏" aria-pressed={onlySaved} onClick={() => { setOnlySaved(!onlySaved); setHover(undefined) }}><Bookmark size={13} /></button>}
    <div className="outline-marks" ref={list} onScroll={e => { setScrollTop(e.currentTarget.scrollTop); setHover(undefined) }}>
      <div aria-hidden="true" style={{ height: start * rowHeight }} />
      {shown.map((mark, index) =>
        <button type="button" key={mark.id} data-outline-index={start + index} aria-label={'定位：' + mark.title} aria-current={active === mark.id}
          data-saved={savedIds.has(mark.id) || undefined} onFocus={e => preview(e.currentTarget, mark)}
          onPointerEnter={e => preview(e.currentTarget, mark)} onClick={() => locate(mark)} />
      )}
      <div aria-hidden="true" style={{ height: (count - end) * rowHeight }} />
    </div>
    {selected && <div className="outline-flyout" style={{ top }}><div className="outline-card">
      <button type="button" ref={previewButton} className="outline-preview" onClick={() => locate(selected)}><strong>{selected.title}</strong>
        {selected.excerpt && <span>{selected.excerpt}</span>}</button>
      <button type="button" className="outline-bookmark" aria-label={marked ? '取消收藏' : '收藏此轮'} aria-pressed={marked} onClick={() => toggle(selected)}><Bookmark size={14} /></button>
      {error && <small role="alert">{error}</small>}</div></div>}
  </nav>
}
