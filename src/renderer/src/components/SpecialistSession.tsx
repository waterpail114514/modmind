import { useEffect, useMemo, useState } from 'react'
import { ArrowLeft, CircleAlert, Info, LoaderCircle } from 'lucide-react'
import type { SpecialistSessionEvent, SpecialistSessionHeader } from '../../../shared/specialistSession'
import { specialistGapNoticePrefix } from '../../../shared/specialistSession'
import { replaySpecialistEvents, type WorkbenchTimelineItem } from '../workbenchTimeline'
import AgentActivityList from './AgentActivityList'
import AgentMessage from './AgentMessage'
import AgentReasoning from './AgentReasoning'
import { ConversationPageTitle, ConversationRailToggle, type ConversationRailControl } from './ConversationPageHeader'
import MoreActions from './MoreActions'
import { ReplyMarkdown } from './ReplyImages'
import WorkbenchConversation from './WorkbenchConversation'
import './specialist-session.css'

type Row = WorkbenchTimelineItem | { id: string; kind: 'tool-group'; items: WorkbenchTimelineItem[] }

const SKILL_LABELS: Record<string, string> = {
  diagnosis: '专项调查', 'modmind-blockbench-modeling': '建模制作', 'modmind-image-assets': '图像素材', 'minecraft-sound-authoring': '音效制作'
}
const PHASE_LABELS: Record<SpecialistSessionHeader['phase'], string> = {
  queued: '排队中', running: '进行中', ready: '待交付', draft: '待验收', completed: '已完成', failed: '未完成', interrupted: '已中断'
}

/** Same grouping rule as the main transcript: steps fold, reasoning stays its own row. */
function groupTimeline(items: WorkbenchTimelineItem[]): Row[] {
  const rows: Row[] = []
  const isStep = (item: WorkbenchTimelineItem): boolean => item.kind === 'tool' || item.kind === 'start' || item.kind === 'retry'
    || item.kind === 'error' && item.terminal !== true || item.kind === 'warning' && item.terminal !== true && !item.notice?.key.startsWith(specialistGapNoticePrefix)
  for (const item of items) {
    if (item.kind === 'thinking' && item.status !== 'running') {
      const previous = rows.at(-1)
      if (previous?.kind === 'tool-group') previous.items.push({ ...item, kind: 'tool' })
      else rows.push({ id: `tool-group-${item.id}`, kind: 'tool-group', items: [{ ...item, kind: 'tool' }] })
      continue
    }
    if (!isStep(item)) { rows.push(item); continue }
    const previous = rows.at(-1)
    if (previous?.kind === 'tool-group') previous.items.push(item)
    else rows.push({ id: `tool-group-${item.id}`, kind: 'tool-group', items: [item] })
  }
  return rows
}

function TimelineRow({ item, onOpenFile }: { item: WorkbenchTimelineItem; onOpenFile?: (path: string) => void }): React.JSX.Element | null {
  if (item.kind === 'user') return <AgentMessage role="user" content={item.content} time={item.time} />
  if (item.kind === 'reasoning') return <AgentReasoning reasoning={item.reasoning} running={item.status === 'running'} timing={item.timing} expandWhileRunning />
  if (item.kind === 'thinking') return <AgentActivityList items={[item]} onOpenFile={onOpenFile} />
  if (item.kind === 'diff') return <AgentActivityList onOpenFile={onOpenFile} items={(item.diff ?? []).map(file => ({
    ...item, id: `${item.id}:${file.path}`, kind: 'tool' as const,
    activity: { kind: 'file' as const, title: '编辑文件', status: 'completed' as const, startedAt: item.time,
      files: [{ path: file.path, operation: 'edit' as const, added: file.added, removed: file.removed }],
      output: [...file.additions.map(line => '+ ' + line), ...file.removals.map(line => '- ' + line)].join('\n') }
  }))} />
  if (item.kind === 'answer' || item.kind === 'response') return item.content
    ? <AgentMessage role="assistant" time={item.time}><ReplyMarkdown content={item.content} className="agent-markdown" /></AgentMessage>
    : null
  if (item.kind === 'error' || item.kind === 'warning') return <div className={`agent-notice ${item.kind}`}>
    <CircleAlert size={14} /><div><span>{item.content.split('\n')[0]}</span></div>
  </div>
  return item.content ? <div className="agent-event-muted"><span>{item.content}</span></div> : null
}

/**
 * One specialist's own trajectory. It replaces the workbench above the coordinator
 * breadcrumb and reuses the same transcript, so its rules match exactly.
 */
export default function SpecialistSession({ projectPath, taskId, title, parentTitle = '主代理对话', conversationRail, onBack, onOpenFile }: {
  projectPath: string
  taskId: string
  title?: string
  parentTitle?: string
  conversationRail?: ConversationRailControl
  onBack: () => void
  onOpenFile?: (path: string) => void
}): React.JSX.Element {
  const [header, setHeader] = useState<SpecialistSessionHeader>()
  const [events, setEvents] = useState<SpecialistSessionEvent[]>([])
  const [finished, setFinished] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let cancelled = false
    let timer: number | undefined
    setHeader(undefined); setEvents([]); setFinished(false); setTruncated(false); setLoading(true); setError('')
    const poll = async (offset: number): Promise<void> => {
      const page = await window.modmind.conversations.specialistSession?.(projectPath, taskId, offset, 400)
      if (!page) throw new Error('找不到这位专员的工作记录')
      if (cancelled) return
      setHeader(page.header)
      setTruncated(page.truncated)
      // Paging returns only new events; the reducer must see each one once.
      setEvents(current => page.events.length ? [...current, ...page.events] : current)
      setLoading(false)
      if (page.nextOffset < page.total) { await poll(page.nextOffset); return }
      // Only the receipt finishing ends polling. A torn tail is a read that raced an
      // append, so it is retried instead of freezing the live view.
      if (page.finished) { setFinished(true); return }
      timer = window.setTimeout(() => { void poll(page.nextOffset).catch(fail) }, 1_500)
    }
    const fail = (cause: unknown): void => {
      if (cancelled) return
      setError(cause instanceof Error ? cause.message : String(cause))
      setLoading(false)
    }
    void poll(0).catch(fail)
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer) }
  }, [projectPath, taskId, retry])
  const timeline = useMemo(() => replaySpecialistEvents(events, taskId, !finished), [events, taskId, finished])
  const rows = useMemo(() => groupTimeline(timeline), [timeline])
  const heading = title || header?.request || '专员工作记录'
  const status = header ? PHASE_LABELS[header.phase] : loading ? '读取中' : ''
  const fallback = finished && !rows.length ? header?.summary || header?.error : ''
  return <section className="specialist-session" aria-label="专员工作记录">
    <header className="conversation-page-header">
      <nav className="specialist-session-crumb" aria-label="专员工作记录导航">
        <button type="button" className="specialist-crumb-parent" onClick={onBack} aria-label={parentTitle} aria-description="返回主代理对话">
          <ArrowLeft size={15} />
          <ConversationPageTitle as="span" title={parentTitle} />
        </button>
        <span className="specialist-crumb-separator" aria-hidden="true">/</span>
        <div className="specialist-crumb-current"><ConversationPageTitle title={heading} /></div>
      </nav>
      <div className="agent-workbench-actions">
        <small className="specialist-session-phase">{[header ? SKILL_LABELS[header.skill] ?? header.skill : '', status].filter(Boolean).join(' · ')}</small>
        {header ? <MoreActions label="专员详情" icon={<Info size={15} />}>
          <dl className="specialist-session-details">
            <dt>模型</dt><dd>{header.model}</dd>
            {header.peer ? <><dt>独立核查</dt><dd>{header.peer}</dd></> : null}
            {header.inputs.length ? <><dt>参考输入</dt><dd>{header.inputs.join('\n')}</dd></> : null}
            {header.outputs.length ? <><dt>交付文件</dt><dd>{header.outputs.join('\n')}</dd></> : null}
          </dl>
        </MoreActions> : null}
        {conversationRail ? <ConversationRailToggle {...conversationRail} /> : null}
      </div>
    </header>
    {error ? <div className="specialist-session-status" role="alert"><CircleAlert size={15} /><span>{error}</span><button type="button" className="secondary-button compact" onClick={() => setRetry(value => value + 1)}>重试</button></div>
      : loading ? <div className="specialist-session-status" role="status"><LoaderCircle className="spin" size={15} /><span>正在读取这位专员的工作记录…</span></div>
      : rows.length ? <WorkbenchConversation projectPath={projectPath} rows={rows} isUserRow={row => row.kind === 'user'} renderRow={row => row.kind === 'tool-group'
        ? <AgentActivityList projectPath={projectPath} items={row.items} onOpenFile={onOpenFile} />
        : <TimelineRow item={row} onOpenFile={onOpenFile} />} />
      : fallback ? <div className="specialist-session-body"><ReplyMarkdown content={fallback} className="agent-markdown" /></div>
      : <div className="specialist-session-status" role="status"><span>{finished ? '这次派工没有留下过程记录。' : '专员还未开始工作…'}</span></div>}
    {!finished && !error && !loading ? <div className="specialist-session-live" role="status"><LoaderCircle className="spin" size={12} /><span>专员仍在工作，记录会持续更新</span></div> : null}
    {truncated ? <div className="specialist-session-live" role="status"><span>部分过程记录缺失，当前仅显示已保存且可读取的内容。</span></div> : null}
  </section>
}
