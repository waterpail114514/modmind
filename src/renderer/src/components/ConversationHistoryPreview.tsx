import { useEffect, useId, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { reportClientFailure } from '../lib/clientFailure'
import { readConversationHistory, readWorkbenchHistoryWindow } from '../conversationHistory'
import { replayInspirationEventsAsync } from '../inspirationOutput'
import { normalizeStoredInspirationMessages } from '../inspirationStorage'
import { parseStoredWorkbenchTimeline, replayWorkbenchEventsAsync } from '../workbenchTimeline'
import { WORKBENCH_LEGACY_SCOPE } from '../workbenchConversations'
import AgentMessage from './AgentMessage'
import { ReplyMarkdown } from './ReplyImages'

export type HistoryPreviewTarget = { id: string; title: string }
type HistoryPreviewMessage = { id: string; role: 'user' | 'assistant'; content: string; time?: string }

export default function ConversationHistoryPreview({ projectPath, surface, target, onClose }: {
  projectPath: string
  surface: 'workspace' | 'inspiration'
  target: HistoryPreviewTarget
  onClose: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [messages, setMessages] = useState<HistoryPreviewMessage[]>([])
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [next, setNext] = useState<{ before: number; generation: number; token: string }>()
  const [cursor, setCursor] = useState<typeof next>()
  const [limit, setLimit] = useState(60)
  const { id, title } = target
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])
  useEffect(() => {
    let cancelled = false
    setBusy(true); setError('')
    const api = window.modmind.conversations
    const load = async (): Promise<HistoryPreviewMessage[]> => {
      if (surface === 'inspiration') {
        const document = await readConversationHistory(api, projectPath, id, () => cancelled)
        if (!document || document.surface !== surface) throw new Error('找不到这段历史')
        const stored = normalizeStoredInspirationMessages(document.view.messages ?? [])
        const items = await replayInspirationEventsAsync(stored, document.events, () => cancelled)
        return items.filter(item => !item.kind && item.phase !== 'commentary' && item.content.trim())
          .map((item, index) => ({ id: `${item.id ?? 'message'}:${index}`, role: item.role, content: item.content, time: item.time }))
      }
      const paged = await readWorkbenchHistoryWindow(api, projectPath, id, { ...cursor, limit: 60 }, () => cancelled, parseStoredWorkbenchTimeline, value => value, value => value)
      let timeline = paged?.timeline
      if (paged && !cancelled) {
        const { page } = paged
        setNext(page.nextBefore === null ? undefined : { before: page.nextBefore, generation: page.document.generation, token: page.token })
      } else if (cursor) {
        throw new Error('对话历史已更新，请重新读取')
      } else {
        const document = await readConversationHistory(api, projectPath, id, () => cancelled)
        if (document?.surface === surface) {
          timeline = await replayWorkbenchEventsAsync(parseStoredWorkbenchTimeline(document.view.timeline), document.events, value => value, value => value, () => cancelled)
        } else {
          let stored = await window.modmind.project.readWorkbenchData(`.modmind/workbench-timeline-${id}.json`, projectPath)
          if (stored.status === 'missing' && id === WORKBENCH_LEGACY_SCOPE) stored = await window.modmind.project.readWorkbenchData('.modmind/workbench-timeline.json', projectPath)
          if (stored.status === 'unavailable') throw new Error(stored.message ?? '历史读取失败')
          timeline = stored.content ? parseStoredWorkbenchTimeline(JSON.parse(stored.content)) : []
        }
      }
      return (timeline ?? []).flatMap(item => (item.kind === 'user' || item.kind === 'answer' || item.kind === 'response') && item.content.trim()
        ? [{ id: item.id, role: item.kind === 'user' ? 'user' as const : 'assistant' as const, content: item.content, time: item.time }]
        : [])
    }
    void load().then(items => {
      if (!cancelled) setMessages(current => cursor ? [...new Map([...items, ...current].map(item => [item.id, item])).values()] : items)
    }).catch(cause => { if (!cancelled) setError(reportClientFailure(cause)) })
      .finally(() => { if (!cancelled) setBusy(false) })
    return () => { cancelled = true }
  }, [projectPath, surface, id, retry, cursor])
  return <dialog className="dialog conversation-history-preview" ref={dialog} aria-labelledby={titleId} onCancel={event => { event.preventDefault(); onClose() }}>
    <div className="dialog-header"><h2 id={titleId}>{title}</h2><button type="button" className="icon-button" title="关闭历史预览" aria-label="关闭历史预览" autoFocus onClick={onClose}><X size={18} /></button></div>
    <div className="conversation-history-preview-body">
      {busy ? <p role="status">正在读取对话…</p> : error ? <p role="alert">{error}{' '}<button type="button" className="secondary-button compact" onClick={() => { setCursor(undefined); setRetry(value => value + 1) }}>重试</button></p> : null}
      {!busy && !error && (next || messages.length > limit) ? <button type="button" className="secondary-button compact" onClick={() => { if (next) setCursor(next); setLimit(value => value + 60) }}>查看更早消息</button> : null}
      {!busy && !error && !messages.length && !next ? <p>这段对话还没有消息</p> : null}
      {messages.slice(-limit).map(item => <AgentMessage key={item.id} role={item.role} content={item.content} time={item.time}>{item.role === 'assistant' ? <ReplyMarkdown content={item.content} className="agent-markdown" /> : null}</AgentMessage>)}
    </div>
  </dialog>
}
