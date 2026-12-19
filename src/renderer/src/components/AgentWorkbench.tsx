import { isPreparationStep } from '../preparationSteps'
import { droppedTerminalNoticeIds, noticeHasDetails, noticeHeadline, noticeReportBody } from '../workbenchNotices'
import { useWorkbenchFollowups, type FollowupDispatch } from './WorkbenchFollowups'
import AgentMessage from './AgentMessage'
import HistorySkeleton from './HistorySkeleton'
import AgentActivityList from './AgentActivityList'
import AgentReasoning from './AgentReasoning'
import AttachmentImages from './AttachmentImages'
import ContextUsage from './ContextUsage'
import type { AiModelInfo } from '../../../shared/types'
import WorkbenchApprovalDialog from './WorkbenchApprovalDialog'
import WorkbenchQuestions from './WorkbenchQuestions'
import { useAiAttachments } from '../useAiAttachments'
import MoreActions from './MoreActions'
import { ConversationPageTitle, ConversationRailToggle, type ConversationRailControl } from './ConversationPageHeader'
import TurnCompletionCard, { isTurnCompletion } from './TurnCompletionCard'
import { AiNoticeDetails } from './AiNoticeDetails'
import WorkbenchFeatureControls from './WorkbenchFeatureControls'
import ProjectKnowledgeButton from './ProjectKnowledgeButton'
import UserSkillsDialog from './UserSkillsDialog'
import StagedPlanPanel from './StagedPlanPanel'
import type { WorkbenchFeatures } from '../../../shared/workbenchFeatures'
/**
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 *
 * Adapted from AionUi's ChatLayout, MessageList, MessageThinking,
 * ConversationPlanBar and SendBox. ModMind-specific project actions and event
 * adapters remain local.
 */
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ReplyMarkdown } from './ReplyImages'
import { useWorkbenchPopover } from '../useWorkbenchPopover'
import BuildArtifactResult, { ReplyBuildArtifact } from './BuildArtifactResult'
import { buildArtifactMatchesDelivery, withBuildArtifactRows } from '../buildArtifactRows'
import { ModMindStarInvite } from './ModMindStar'
import type { BuildArtifactLink } from '../../../shared/creationFeedback'
import { describeWorkRow } from '../chatPresentation'
import WorkbenchConversation from './WorkbenchConversation'
import ConversationPickerList from './ConversationPickerList'
import ChatWelcome from './ChatWelcome'
import type { WorkbenchModelChoices } from './workbenchModelChoices'
import QuotaPreferenceControls from './QuotaPreferenceControls'
import DiscussionChoiceCards from './DiscussionChoiceCards'
import { splitDiscussionChoices, type DiscussionChoice } from '../../../shared/discussionChoices'
import '../discussion-choices.css'
import { recoveryBelongsToConversation } from '../../../shared/aiSession'
import {
  Archive,
  ArrowUp,
  Brain,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  Download,
  Gamepad2,
  History,
  ListTodo,
  LoaderCircle,
  Pin,
  PinOff,
  Pencil,
  Play,
  Plus,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react'
import type {
  AgentSettings,
  AiAttachment,
  AiNotice,
  CodingBackend,
  AiPlan,
  AiRecoveryInfo,
  AiTokenUsage,
  BeginnerAiPreferences,
  BeginnerReasoningLevel,
  BeginnerTaskState,
  DeviceConnectionState,
  PipelineEvent,
  ProjectInfo
} from '../../../shared/types'
import AiAttachmentPicker from './AiAttachmentPicker'
import { useConfirmDialog } from './InteractionDialogs'
import { latestWorkbenchUsage, type WorkbenchTimelineItem } from '../workbenchTimeline'
import { formatConversationTime, type WorkbenchConversation as WorkbenchConversationInfo } from '../workbenchConversations'
import { RunElapsed } from './ActivityElapsed'

export type AgentWorkbenchTimelineItem = WorkbenchTimelineItem

type TodoItem = { id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }
type TimelineRow = (AgentWorkbenchTimelineItem & { separateAnswer?: boolean }) | { id: string; kind: 'tool-group'; items: AgentWorkbenchTimelineItem[]; preparation?: boolean }

export type AgentWorkbenchProps = {
  onFollowup?: FollowupDispatch
  queueGeneration?: number
  managedModel?: WorkbenchModelChoices
  independent?: boolean
  emptyState?: React.ReactNode
  onOpenChangedFile?: (path: string) => void
  onOpenSpecialist?: (taskId: string, request: string) => void
  smartWorkflow?: boolean
  onSmartWorkflowChange?: (enabled: boolean) => void
  approvalControl?: React.ReactNode
  onOpenProjectKnowledge?: () => void
  composerActions?: React.ReactNode
  conversationRail?: ConversationRailControl
  project: ProjectInfo
  modpack: boolean
  prompt: string
  setPrompt: (value: string) => void
  attachments: AiAttachment[]
  setAttachments: (attachments: AiAttachment[]) => void
  planning: boolean
  taskState: BeginnerTaskState
  aiPlan: (AiPlan & { intent?: 'engineering' | 'informational' }) | null
  aiTodo: TodoItem[]
  aiTimeline: AgentWorkbenchTimelineItem[]
  starDelivery?: PipelineEvent
  onOfferDeliveryStar?: (delivery: PipelineEvent) => boolean
  processingSessionId?: string
  aiOutputStatus: 'idle' | 'running' | 'success' | 'error'
  aiRecovery: AiRecoveryInfo | null
  conversations: WorkbenchConversationInfo[]
  activeConversationId: string
  onSelectConversation: (conversationId: string) => void
  onPreviewConversation?: (conversation: { id: string; title: string }) => void
  onNewConversation: () => void
  onDeleteConversation: (conversationId: string) => void
  onRenameConversation: (conversationId: string) => void
  onTogglePinConversation: (conversationId: string) => void
  persistenceState?: 'loading' | 'ready' | 'saving' | 'saved' | 'degraded' | 'error'
  persistenceMessage?: string
  historyState?: 'loading' | 'ready' | 'error'
  historyPage?: import('./WorkbenchConversation').ConversationScrollHistory
  historyMessage?: string
  onRetryHistory?: () => void
  backend: AgentSettings['codingBackend']
  runningBackend?: CodingBackend
  onStart: () => void
  workbenchFeatures: WorkbenchFeatures
  onWorkbenchFeaturesChange: (features: WorkbenchFeatures) => void
  onDiscussionChoice?: (choice: DiscussionChoice) => void
  onCancel: () => void
  onResume: () => void
  onRename: () => void
  onSnapshot: () => void
  onExport: () => void
  onExportServerPack: () => void
  onExportLogs: () => void
  onOpenItems?: (id: string) => void
  onTest: () => void
  onAttachmentError: (error: unknown) => void
  canExportArtifact: boolean
  projectWriting?: boolean
  building: boolean
  deviceState?: DeviceConnectionState
  onOpenAccount?: () => void
  beginnerAiPreferences?: BeginnerAiPreferences
  beginnerAvailableModels?: AiModelInfo[]
  beginnerModelProviders?: import('./ModelCatalogRows').CatalogProvider[]
  scanningBeginnerModels?: boolean
  catalogLoading?: boolean
  beginnerModelScanMessage?: string
  savingAiPreferences?: boolean
  preparing?: boolean
  contextModel?: string
  onScanBeginnerModels?: () => void
  codexProfileId?: string
  onModelChange?: (model: string, selection?: import('../../../shared/quotaModels').QuotaModelSelection & import('../../../shared/aiSelection').ComposerModelRoute) => void
  modelSwitching?: boolean
  modelSwitchMessage?: string
  onCancelModelWaiting?: () => void
  onReasoningLevelChange?: (level: BeginnerReasoningLevel) => void
  onResetAiSelection?: () => void
  placeholder: string
  humanizeActivity: (value: string) => string
  onEditTimelineItem?: (id: string, content: string) => void
  onDeleteTimelineItem?: (id: string) => void
  onRewindTimelineTo?: (id: string) => void
}

export const MarkdownMessage = memo(function MarkdownMessage({ content }: { content: string }): React.JSX.Element {
  return <ReplyMarkdown content={content} className="agent-markdown" />
})

function formatTime(value: string): string {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(date) : ''
}

function groupTimeline(items: AgentWorkbenchTimelineItem[]): TimelineRow[] {
  const rows: TimelineRow[] = []
  let specialistGroup: Extract<TimelineRow, { kind: 'tool-group' }> | undefined
  let specialistTurn: string | undefined
  let preparationGroup: Extract<TimelineRow, { kind: 'tool-group' }> | undefined
  let preparationTurn: string | undefined
  const visibleThinking = new Set<string>()
  const droppedNotices = droppedTerminalNoticeIds(items)
  const isStepItem = (item: AgentWorkbenchTimelineItem): boolean => item.kind === 'tool'
    || item.kind === 'start'
    || item.kind === 'retry'
    || (item.kind === 'error' && item.terminal !== true)
    || (item.kind === 'warning' && item.terminal !== true)
  for (const item of items) {
    if (droppedNotices.has(item.id)) continue
    if (item.activity?.tool === 'workbench_workflow' && !item.notice && item.activity.status !== 'failed' && item.kind === 'tool') continue
    if (item.kind === 'user' || isTurnCompletion(item)) {
      specialistGroup = undefined
      preparationGroup = undefined
      preparationTurn = undefined
    }
    if (item.kind === 'tool' || item.kind === 'thinking' || item.kind === 'start') {
      const title = item.content.split('\n', 1)[0]
      if (item.kind === 'tool' && !item.activity && title === 'Codex 本轮结束') continue
      if (isPreparationStep(item)) {
        const turn = item.timing?.runId ?? item.turnId ?? item.runId
        if (!preparationGroup || preparationGroup !== rows.at(-1) || (turn && preparationTurn && preparationTurn !== turn)) {
          preparationGroup = { id: 'preparation-' + item.id, kind: 'tool-group', items: [], preparation: true }
          rows.push(preparationGroup)
        }
        preparationTurn = turn ?? preparationTurn
        preparationGroup.items.push(item)
        continue
      }
    }
    if (item.activity?.tool === 'workbench_specialist') {
      const turn = item.timing?.runId ?? item.turnId ?? item.runId
      if (!specialistGroup || specialistGroup !== rows.at(-1) || specialistTurn !== turn) {
        specialistGroup = { id: 'specialists-' + item.id, kind: 'tool-group', items: [] }
        rows.push(specialistGroup)
        specialistTurn = turn
      }
      specialistGroup.items.push(item)
      continue
    }
    if (item.kind === 'answer') {
      const previous = rows.at(-1)
      rows.push(previous && previous.kind !== 'user' && previous.kind !== 'answer'
        ? { ...item, separateAnswer: true } : item)
      continue
    }
    if (isTurnCompletion(item)) {
      rows.push(item)
      continue
    }
    if (item.kind === 'thinking' && item.status !== 'running') {
      if (!visibleThinking.has(item.id)) {
        const previous = rows.at(-1)
        if (previous?.kind === 'tool-group' && previous !== specialistGroup && !previous.preparation && previous.items[0].timing?.runId === item.timing?.runId) previous.items.push({ ...item, kind: 'tool' })
        else rows.push({ id: `tool-group-${item.id}`, kind: 'tool-group', items: [{ ...item, kind: 'tool' }] })
        visibleThinking.add(item.id)
      }
      continue
    }
    if (!isStepItem(item)) {
      rows.push(item)
      continue
    }
    const previous = rows.at(-1)
    if (previous?.kind === 'tool-group' && previous !== specialistGroup && !previous.preparation && previous.items[0].timing?.runId === item.timing?.runId) previous.items.push(item)
    else rows.push({ id: `tool-group-${item.id}`, kind: 'tool-group', items: [item] })
  }
  return rows
}

function ThinkingItem({ item, content }: { item: AgentWorkbenchTimelineItem; content: string }): React.JSX.Element {
  return <AgentActivityList items={[{ ...item, content }]} />
}

/** Parses the report only once the reader asks for it; collapsed rows stay cheap. */
function FailureDetails({ content, notice }: { content: string; notice?: AiNotice }): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const body = useMemo(() => noticeReportBody(content), [content])
  return <details className="ai-notice-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>查看详细信息</summary>
    {open ? <div className="ai-notice-details-body">{notice ? <p>{notice.detail}</p> : null}{body ? <MarkdownMessage content={body} /> : null}</div> : null}
  </details>
}

export function ReasoningItem({ item }: { item: AgentWorkbenchTimelineItem }): React.JSX.Element {
  return <AgentReasoning reasoning={item.reasoning} running={item.status === 'running'} timing={item.timing} expandWhileRunning />
}

function TimelineItem({ item, humanizeActivity, onEdit, onDelete, onRewind, onOpenFile, projectPath }: { projectPath: string; item: AgentWorkbenchTimelineItem & { separateAnswer?: boolean }; humanizeActivity: (value: string) => string; onEdit?: (id: string, content: string) => void; onDelete?: (id: string) => void; onRewind?: (id: string) => void; onOpenFile?: (path: string) => void }): React.JSX.Element | null {
  const content = useMemo(() => humanizeActivity(item.kind === 'answer' || item.kind === 'response' ? splitDiscussionChoices(item.content).content : item.content), [item.kind, item.content, humanizeActivity])
  if (item.kind === 'user') return <AgentMessage role="user" content={content} time={item.time} replay={item.replay} projectPath={projectPath} onEdit={onEdit ? () => onEdit(item.id, item.content) : undefined} onDelete={onDelete ? () => onDelete(item.id) : undefined} onRewind={onRewind ? () => onRewind(item.id) : undefined} />
  if (item.kind === 'thinking') return <ThinkingItem item={item} content={content} />
  if (item.kind === 'reasoning') return <ReasoningItem item={item} />
  if (item.kind === 'start' || item.kind === 'retry' || item.kind === 'history') return <div className="agent-event-muted"><Clock3 size={13} /><span>{content}</span></div>
  if (item.kind === 'diff') return <AgentActivityList onOpenFile={onOpenFile} items={(item.diff ?? []).map(file => ({ ...item, id: item.id + ':' + file.path, kind: 'tool', activity: { kind: 'file', title: '编辑文件', status: 'completed', startedAt: item.time, files: [{ path: file.path, operation: 'edit', added: file.added, removed: file.removed }], output: [...file.additions.map(line => '+ ' + line), ...file.removals.map(line => '- ' + line)].join('\n') } }))} />
  if (item.kind === 'answer' || item.kind === 'response') return content ? <AgentMessage role="assistant" time={item.time} separateAnswer={item.kind === 'answer' && item.separateAnswer} onDelete={item.kind === 'answer' && onDelete ? () => onDelete(item.id) : undefined} onRewind={item.kind === 'answer' && onRewind ? () => onRewind(item.id) : undefined}><ReplyBuildArtifact.Provider value={item.replyArtifact}><MarkdownMessage content={content} /></ReplyBuildArtifact.Provider></AgentMessage> : null
  if (item.kind === 'error' || item.kind === 'warning') {
    if (item.terminal !== true) return <div className="agent-event-muted"><CircleAlert size={13} /><span>{content}</span></div>
    // A failure report can carry an entire internal investigation. Only its headline
    // belongs in the transcript; the stored text stays behind one disclosure.
    const detailed = noticeHasDetails(content)
    return <div className={`agent-notice ${item.kind}`}><CircleAlert size={14} /><div>
      <span>{noticeHeadline(content)}</span>
      {detailed ? <FailureDetails content={content} notice={item.notice} /> : <AiNoticeDetails notice={item.notice} />}
    </div></div>
  }
  return content ? <div className="agent-event-muted"><span>{content}</span></div> : null
}

function PlanBar({ todo }: { todo: TodoItem[] }): React.JSX.Element | null {
  const [expanded, setExpanded] = useState(true)
  if (!todo.length) return null
  const completed = todo.filter((item) => item.status === 'completed').length
  return <section className="agent-plan-bar">
    <button type="button" className="agent-plan-heading" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>{expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}<span className="agent-plan-badge">计划</span><small>{completed} / {todo.length}</small></button>
    {expanded ? <div className="agent-plan-items">{todo.map((item) => <div key={item.id} className={`agent-plan-item ${item.status}`}><span>{item.status === 'completed' ? <Check size={12} /> : item.status === 'in_progress' ? <LoaderCircle className="spin" size={12} /> : null}</span><strong>{item.title}</strong></div>)}</div> : null}
  </section>
}

function ProcessingBar({ label, sessionId }: { label: string; sessionId?: string }): React.JSX.Element {
  return <div className="agent-processing-bar"><LoaderCircle className="spin" size={14} /><span>{label}</span><small><RunElapsed sessionId={sessionId} /></small></div>
}


function HistoryLoadingState({ historyState, historyMessage, onRetryHistory, onNewConversation }: Pick<AgentWorkbenchProps, 'historyState' | 'historyMessage' | 'onRetryHistory' | 'onNewConversation'>): React.JSX.Element {
  if (historyState === 'loading') return <section className="agent-history-state loading">
    <span className="visually-hidden" role="status">正在打开聊天记录</span>
    <HistorySkeleton />
  </section>
  return <section className="agent-history-state error">
    <div className="agent-history-status" role="alert">
      <span className="agent-history-status-icon" aria-hidden="true"><CircleAlert size={18} /></span>
      <div className="agent-history-status-copy"><strong>聊天记录暂时无法打开</strong><span>{historyMessage || '请重新加载，原有记录会保留。'}</span></div>
      <div className="agent-history-status-actions">
        {onRetryHistory && <button type="button" className="agent-text-button" onClick={onRetryHistory}>重新加载</button>}
        <button type="button" className="agent-text-button" onClick={onNewConversation}>新建对话</button>
      </div>
    </div>
  </section>
}

export default function AgentWorkbench(props: AgentWorkbenchProps): React.JSX.Element {
  const workbenchRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const { project, modpack, planning, taskState, aiTimeline, aiTodo, aiPlan } = props
  const historyReady = !props.historyState || props.historyState === 'ready'
  const composerLocked = planning || Boolean(props.preparing)
  const queueEnabled = Boolean(props.onFollowup && props.activeConversationId && props.queueGeneration !== undefined)
  const inputLocked = composerLocked && !(planning && queueEnabled)
  const followups = useWorkbenchFollowups(project.path, props.activeConversationId, props.queueGeneration, queueEnabled, props.onAttachmentError)
  const attachmentInput = useAiAttachments({ attachments: props.attachments, onChange: props.setAttachments, projectPath: project.path, conversationId: props.activeConversationId, disabled: inputLocked, onError: props.onAttachmentError })
  const hasFollowup = Boolean(props.prompt.trim() || props.attachments.length)
  const enqueueBusy = useRef(false)
  const composerValue = useRef(props)
  composerValue.current = props
  const enqueueScope = useRef(props.activeConversationId)
  enqueueScope.current = props.activeConversationId
  const enqueue = async (steer = false) => {
    if (!queueEnabled || !hasFollowup || attachmentInput.isBusy() || enqueueBusy.current) return
    enqueueBusy.current = true
    try {
      if (steer) {
        const turn = [...aiTimeline].reverse().find(item => item.kind === 'user' && item.turnId)?.turnId
        if (!turn) throw new Error('当前轮次暂未就绪，补充内容已保留')
        const result = await window.modmind.ai.steer(project.path, props.activeConversationId!, props.queueGeneration!, { expectedTurnId: turn, text: props.prompt.trim(), attachments: props.attachments })
        if (result.historyWarning) props.onAttachmentError?.(result.historyWarning)
      } else await followups.enqueue(props.prompt.trim(), props.attachments)
      if (enqueueScope.current === props.activeConversationId) { if (composerValue.current.prompt === props.prompt) props.setPrompt(''); props.setAttachments(composerValue.current.attachments.filter(file => !props.attachments.some(sent => sent.id === file.id))) }
    } catch (error) { props.onAttachmentError?.(String(error)) } finally { enqueueBusy.current = false }
  }
  const recovery = recoveryBelongsToConversation(props.aiRecovery, props.activeConversationId) ? props.aiRecovery : null
  // An interrupted task keeps its checkpoint until it is resumed or replaced by
  // a new turn. Instead of a separate banner, the resume action lives in the
  // composer: it takes the primary slot while there is nothing to send, and
  // stays beside the send action once a new message is being drafted.
  const recoveryReady = Boolean(recovery) && historyReady && !composerLocked
  const resumeInComposer = recoveryReady && !props.prompt.trim() && !props.attachments.length
  const effectiveBackend: AgentSettings['codingBackend'] = props.runningBackend ?? props.backend
  // Legacy simplified-mode threads keep the reduced toolbar they were created with.
  const activeConversation = props.conversations.find(item => item.id === props.activeConversationId)
  const conversationTitle = activeConversation?.title ?? '选择对话'
  const legacyBeginnerConversation = activeConversation?.agentMode === 'beginner'
  const [skillsOpen, setSkillsOpen] = useState(false)
  const [stagedPlansOpen, setStagedPlansOpen] = useState(false)
  const [conversationPickerOpen, setConversationPickerOpen] = useState(false)
  useWorkbenchPopover(workbenchRef, conversationPickerOpen, setConversationPickerOpen, '.agent-conversation-menu', '.agent-conversation-picker > button')
  useLayoutEffect(() => {
    const textarea = composerRef.current
    if (!textarea) return
    const resize = (): void => {
      textarea.style.height = 'auto'
      textarea.style.height = `${textarea.scrollHeight}px`
    }
    resize()
    let width = textarea.clientWidth
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth === width) return
      width = textarea.clientWidth
      resize()
    })
    observer.observe(textarea)
    return () => observer.disconnect()
  }, [props.prompt])
  useEffect(() => {
    setConversationPickerOpen(false)
  }, [props.activeConversationId, planning])
  const { confirm: confirmConversationDelete, dialog: conversationDeleteDialog } = useConfirmDialog()
  const requestConversationDelete = (conversation: WorkbenchConversationInfo): void => {
    if (conversationPickerOpen) setConversationPickerOpen(false)
    void confirmConversationDelete({
      title: `删除对话「${conversation.title}」？`,
      message: '该对话的时间线和运行记录会一并删除，无法恢复',
      confirmLabel: '删除对话',
      tone: 'danger'
    }).then((confirmed) => {
      if (confirmed) props.onDeleteConversation(conversation.id)
    })
  }
  // Keep the complete persisted projection. Disclosure groups are presentation
  // only and must never remove historical items from the model.
  const displayedTimeline = useMemo(() => aiTimeline, [aiTimeline])
  const [artifactIndex, setArtifactIndex] = useState<{ project: string; conversation?: string; links: BuildArtifactLink[] }>()
  const artifactRevision = useRef(0)
  const projectPath = project?.path
  const artifactConversation = props.activeConversationId
  useEffect(() => {
    if (!projectPath || !historyReady || !window.modmind.project.buildArtifacts) return
    let active = true
    let checking = false
    let hasArtifacts = false
    const refresh = async () => {
      if (checking || document.hidden) return
      checking = true
      const revision = artifactRevision.current
      try {
        const links = await window.modmind.project.buildArtifacts(projectPath)
        if (!active || revision !== artifactRevision.current) return
        hasArtifacts = links.length > 0
        setArtifactIndex(prior => prior?.project === projectPath && prior.conversation === artifactConversation
          && prior.links.length === links.length && links.every((link, i) => link.id === prior.links[i].id && link.sha256 === prior.links[i].sha256 && link.path === prior.links[i].path)
          ? prior : { project: projectPath, conversation: artifactConversation, links })
      } catch {
        if (active) setArtifactIndex(undefined)
      } finally {
        checking = false
      }
    }
    void refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    const timer = window.setInterval(() => { if (hasArtifacts) void refresh() }, 5000)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [projectPath, historyReady, planning, artifactConversation, props.building, props.aiOutputStatus, props.starDelivery])
  const removeArtifact = (id: string) => {
    artifactRevision.current += 1
    setArtifactIndex(prior => prior?.project === projectPath && prior.conversation === artifactConversation
      ? { ...prior, links: prior.links.filter(link => link.id !== id) } : prior)
  }
  const timelineRows = useMemo(() => groupTimeline(withBuildArtifactRows(displayedTimeline,
    artifactIndex && artifactIndex.project === projectPath && artifactIndex.conversation === artifactConversation ? artifactIndex.links : [])), [displayedTimeline, artifactIndex, projectPath, artifactConversation])
  const [starArtifactId, setStarArtifactId] = useState<string>()
  const { starDelivery, onOfferDeliveryStar } = props
  const browsingHistory = Boolean(props.historyPage?.browsing)
  useLayoutEffect(() => { setStarArtifactId(undefined) }, [projectPath, props.activeConversationId])
  useEffect(() => {
    if (!starDelivery || !onOfferDeliveryStar || !historyReady || browsingHistory || planning) return
    let latestUserIndex = displayedTimeline.length - 1
    while (latestUserIndex >= 0 && displayedTimeline[latestUserIndex].kind !== 'user') latestUserIndex -= 1
    const latestTurnId = displayedTimeline[latestUserIndex]?.turnId
    if (latestTurnId && latestTurnId !== starDelivery.turnId) return
    const row = timelineRows.find(row => row.kind !== 'tool-group' && row.buildArtifact && buildArtifactMatchesDelivery(row.buildArtifact, starDelivery))
    if (row && onOfferDeliveryStar(starDelivery)) setStarArtifactId(row.id)
  }, [starDelivery, onOfferDeliveryStar, historyReady, browsingHistory, planning, displayedTimeline, timelineRows])
  const renderBuildArtifact = (artifact: BuildArtifactLink, rowId: string): React.JSX.Element => <>
    <BuildArtifactResult artifact={artifact} projectPath={project.path} onUnavailable={removeArtifact} />
    {starArtifactId === rowId && !browsingHistory ? <div className="workbench-star-invite">
      <ModMindStarInvite onDismiss={() => setStarArtifactId(undefined)} />
    </div> : null}
  </>
  const latestReply = useMemo(() => {
    for (let index = displayedTimeline.length - 1; index >= 0; index -= 1) {
      const item = displayedTimeline[index]
      if (item.kind === 'answer' || item.kind === 'user') return item
    }
    return undefined
  }, [displayedTimeline])
  const choiceAnswer = latestReply?.kind === 'answer' ? latestReply : undefined
  const choiceDisabled = !historyReady || planning || props.aiOutputStatus !== 'success' || Boolean(props.savingAiPreferences) || Boolean(props.prompt.trim()) || props.attachments.length > 0
  const hasLiveThinking = useMemo(() => displayedTimeline.some((item) => (item.kind === 'thinking' || item.kind === 'reasoning') && item.status === 'running'), [displayedTimeline])
  const exportUnavailableReason = props.building ? '构建完成后可导出' : modpack && props.projectWriting ? '项目修改完成后可导出' : !props.canExportArtifact ? '尚无可导出的成品' : undefined
  const canExport = !exportUnavailableReason
  const exportLabel = props.projectWriting && !modpack ? '导出上次构建' : '导出成品'
  const contextModel = props.beginnerAiPreferences?.model ?? props.contextModel
  const latestUsage = useMemo(() => latestWorkbenchUsage(aiTimeline, { model: contextModel, backend: effectiveBackend }), [aiTimeline, contextModel, effectiveBackend])
  return <div ref={workbenchRef} className="agent-workbench">
    <header className="agent-workbench-header conversation-page-header">
      {props.conversationRail ? <ConversationPageTitle title={conversationTitle} /> : <>
        <h1 className="visually-hidden">工作台</h1>
        <div className="agent-conversation-picker">
          <button type="button" className="agent-conversation-title" aria-label="切换对话" aria-expanded={conversationPickerOpen} title={conversationTitle} disabled={props.preparing} onClick={() => setConversationPickerOpen((value) => !value)}>{conversationTitle}</button>
          {conversationPickerOpen ? <div className="agent-picker-menu agent-conversation-menu">
            <ConversationPickerList conversations={props.conversations} activeId={props.activeConversationId} renderRow={(conversation) => {
              return <div key={conversation.id} className={`agent-conversation-item ${conversation.id === props.activeConversationId ? 'active' : ''}`}>
                <button type="button" className="agent-conversation-select" aria-current={conversation.id === props.activeConversationId ? 'true' : undefined} title={conversation.title} onClick={() => { props.onSelectConversation(conversation.id); setConversationPickerOpen(false) }}><span>{conversation.pinned ? <Pin size={11} /> : null}{conversation.title}</span>{conversation.agentMode === 'beginner' ? <em title="旧版小白模式对话">旧版对话</em> : null}</button>
                <div className="agent-conversation-trailing"><small className="agent-conversation-time">{formatConversationTime(conversation.updatedAt)}</small>{!composerLocked && <div className="agent-conversation-actions">
                  <button type="button" className="agent-conversation-action" title="重命名对话" aria-label={`重命名对话 ${conversation.title}`} onClick={() => { setConversationPickerOpen(false); props.onRenameConversation(conversation.id) }}><Pencil size={13} /></button>
                  <button type="button" className="agent-conversation-action" title={conversation.pinned ? '取消置顶' : '置顶'} aria-label={conversation.pinned ? `取消置顶 ${conversation.title}` : `置顶对话 ${conversation.title}`} onClick={() => props.onTogglePinConversation(conversation.id)}>{conversation.pinned ? <PinOff size={13} /> : <Pin size={13} />}</button>
                  {props.conversations.length > 1 ? <button type="button" className="agent-conversation-delete" title="删除对话" aria-label={`删除对话 ${conversation.title}`} onClick={() => requestConversationDelete(conversation)}><Trash2 size={13} /></button> : null}
                </div>}</div>
              </div>
            }} />
            <button type="button" className="agent-conversation-new" disabled={props.preparing} onClick={() => { props.onNewConversation(); setConversationPickerOpen(false) }}><Plus size={13} /><span>新建对话</span></button>
          </div> : null}
        </div>
      </>}
      <div className="agent-workbench-actions">

        {props.persistenceState === 'saving' || props.persistenceState === 'error' ? <span className={`agent-persistence-status ${props.persistenceState ?? 'ready'}`} title={props.persistenceMessage}>{props.persistenceState === 'saving' ? <LoaderCircle className="spin" size={12} /> : props.persistenceState === 'error' ? <CircleAlert size={12} /> : <Check size={12} />}<span>{props.persistenceMessage ?? '已保存'}</span></span> : null}
        {!props.independent && <>
          <MoreActions label="工作台更多操作">
            <button type="button" onClick={props.onSnapshot}><History size={15} />保存版本</button>
            <button type="button" onClick={() => setSkillsOpen(true)}><BookOpen size={15} />Skills</button>
            <button type="button" onClick={() => setStagedPlansOpen(true)}><ListTodo size={15} />待办工程</button>
            {modpack ? <button type="button" disabled={props.projectWriting || props.building} onClick={props.onExportServerPack}><Archive size={15} />导出服务端包</button> : null}
            <button type="button" onClick={props.onRename}><Pencil size={14} />重命名项目</button>
          </MoreActions>
          <span className="agent-header-export" title={exportUnavailableReason ?? exportLabel}>
            <button type="button" className="agent-icon-button" aria-label={exportLabel} aria-description={exportUnavailableReason} disabled={!canExport} onClick={props.onExport}>
              <Download size={15} />
            </button>
          </span>
        </>}
        {props.conversationRail ? <ConversationRailToggle {...props.conversationRail} /> : null}
      </div>
    </header>

    {historyReady && (timelineRows.length > 0 || Boolean(props.historyPage?.outline?.length)) ? <WorkbenchConversation describe={describeWorkRow} conversationId={props.activeConversationId} onOpenFile={props.onOpenChangedFile} history={props.historyPage} projectPath={project.path} key={`${project.path}:${props.activeConversationId}`} rows={timelineRows} isUserRow={row => row.kind === 'user'} renderRow={(row) => row.kind !== 'tool-group' && row.buildArtifact ? renderBuildArtifact(row.buildArtifact, row.id) : row.kind !== 'tool-group' && row.buildPending ? <div className="build-pending" role="status"><Clock3 size={14} />{row.content}</div> : row.kind !== 'tool-group' && isTurnCompletion(row) ? <TurnCompletionCard item={row} onOpenFile={props.onOpenChangedFile} /> : row.kind === 'tool-group' ? <AgentActivityList projectPath={project.path} items={row.items} preparation={row.preparation} humanizeActivity={props.humanizeActivity} onOpenFile={props.onOpenChangedFile} onOpenSpecialist={props.onOpenSpecialist} /> : <><TimelineItem projectPath={project.path} onOpenFile={props.onOpenChangedFile} item={row} humanizeActivity={props.humanizeActivity} onEdit={!composerLocked && historyReady ? props.onEditTimelineItem : undefined} onDelete={!composerLocked && historyReady ? props.onDeleteTimelineItem : undefined} onRewind={!composerLocked && historyReady ? props.onRewindTimelineTo : undefined} />{row.id === choiceAnswer?.id && props.onDiscussionChoice ? <DiscussionChoiceCards choices={splitDiscussionChoices(row.content).choices} disabled={choiceDisabled} onSelect={props.onDiscussionChoice} /> : null}</>} footer={taskState === 'success' && aiPlan && aiPlan.intent !== 'informational' ? <div className="agent-conversation-row"><div className="agent-result-actions">{aiPlan.itemEditorIds?.length && props.onOpenItems ? <button type="button" className="agent-secondary-button" onClick={() => props.onOpenItems?.(aiPlan.itemEditorIds![aiPlan.itemEditorIds!.length - 1])}>在物品与装备中打开</button> : null}<button type="button" className="agent-secondary-button" onClick={props.onTest}><Gamepad2 size={14} />{project.kind === 'server-plugin' ? '进入测试' : '进入游戏测试'}</button>{props.canExportArtifact ? <button type="button" className="agent-secondary-button" onClick={props.onExport}><Download size={14} />导出</button> : null}</div></div> : null} /> : !historyReady ? <HistoryLoadingState key={`${project.path}:${props.activeConversationId}`} historyState={props.historyState} historyMessage={props.historyMessage} onRetryHistory={props.onRetryHistory} onNewConversation={props.onNewConversation} /> : props.emptyState ?? <ChatWelcome key={`${project.path}:${props.activeConversationId}`} mode="workbench" project={project} disabled={composerLocked} onSelect={(prompt) => { props.setPrompt(prompt); composerRef.current?.focus() }} />}

    <div className="agent-composer-stack">
      {queueEnabled && followups.entries.length > 0 && <div className="workflow-queue" aria-live="polite">
        {followups.entries.map((turn, index) => <div key={turn.id}><span title={turn.detail ?? turn.text}>{turn.status === 'sending' ? '已提交，等待结果' : turn.status === 'paused' ? '已暂停' : '待发送'} · {[turn.text, ...(turn.attachments ?? []).map(file => file.name)].filter(Boolean).join(' · ')}</span>{!composerLocked && !index && <button type="button" onClick={followups.retry}>发送</button>}<button type="button" onClick={() => followups.remove(turn.id)}>移除</button></div>)}
      </div>}
      <WorkbenchApprovalDialog projectPath={project.path} conversationId={props.activeConversationId} />
      <WorkbenchQuestions key={`${project.path}:${props.activeConversationId}`} projectPath={project.path} conversationId={props.activeConversationId} onDraft={text => props.setPrompt([props.prompt, text].filter(Boolean).join('\n\n'))} />
      <footer className={`agent-composer ai-attachment-dropzone${attachmentInput.dragging ? ' is-dragging' : ''}`} {...(props.independent ? {} : attachmentInput.handlers)}>
        {planning && !hasLiveThinking ? <ProcessingBar label="正在处理" sessionId={props.processingSessionId} /> : null}
        {planning ? <PlanBar todo={aiTodo} /> : null}
        {attachmentInput.dragging ? <div className="ai-attachment-drop-hint" role="status">松开即可添加文件、图片或文件夹</div> : null}
        {!props.independent && <AttachmentImages attachments={props.attachments} projectPath={project.path} onRemove={id => props.setAttachments(props.attachments.filter(item => item.id !== id))} disabled={inputLocked} />}
        <textarea ref={composerRef} aria-label="发送给 AI 的消息" value={props.prompt} onChange={(event) => props.setPrompt(event.target.value)} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && (!historyReady || attachmentInput.isBusy())) { event.preventDefault(); return }; if (event.key === 'Enter' && event.shiftKey) return; if (props.savingAiPreferences && event.key === 'Enter' && !event.ctrlKey && !event.metaKey) { event.preventDefault(); return } if (event.ctrlKey || event.metaKey) { if (event.key === 'Enter' && !planning) { event.preventDefault(); const textarea = event.currentTarget; const start = textarea.selectionStart; const end = textarea.selectionEnd; props.setPrompt(`${props.prompt.slice(0, start)}\n${props.prompt.slice(end)}`); window.requestAnimationFrame(() => textarea.setSelectionRange(start + 1, start + 1)) } return } if (event.key === 'Enter' && planning && queueEnabled) { event.preventDefault(); void enqueue(true); return } if (event.key === 'Enter' && !planning && (props.prompt.trim() || props.attachments.length)) { event.preventDefault(); props.onStart() } }} placeholder={planning && queueEnabled ? '补充当前任务，或加入队列' : props.placeholder} disabled={inputLocked} rows={2} />
        <div className="agent-composer-toolbar"><div className="agent-composer-tools">{!props.independent && !legacyBeginnerConversation ? <WorkbenchFeatureControls smartWorkflow={props.smartWorkflow} onSmartWorkflowChange={props.onSmartWorkflowChange} value={props.workbenchFeatures} disabled={planning} onChange={props.onWorkbenchFeaturesChange} /> : null}{!props.independent ? <>{props.onOpenProjectKnowledge ? <ProjectKnowledgeButton onOpen={props.onOpenProjectKnowledge} disabled={attachmentInput.busy} /> : null}{props.approvalControl}{props.composerActions}<AiAttachmentPicker attachments={props.attachments} onChange={props.setAttachments} disabled={inputLocked} controller={attachmentInput} /></> : null}</div><div className="agent-composer-actions">{props.beginnerAiPreferences ? <QuotaPreferenceControls codexProfileId={props.codexProfileId} managedModel={props.managedModel && { ...props.managedModel, disabled: planning || props.managedModel.disabled }} managedCodex preferences={props.beginnerAiPreferences} models={props.beginnerAvailableModels ?? []} connectedProviders={props.beginnerModelProviders} scanning={props.scanningBeginnerModels} catalogLoading={props.catalogLoading} disabled={Boolean(props.savingAiPreferences)} switching={props.modelSwitching} message={props.modelSwitchMessage} onCancelWaiting={props.onCancelModelWaiting} onRefresh={props.onScanBeginnerModels} onModelChange={props.onModelChange} onReasoningLevelChange={props.onReasoningLevelChange} onReset={props.onResetAiSelection} /> : null}{planning && queueEnabled && hasFollowup && <button type="button" className="agent-mode-pill" onClick={() => void enqueue()}>加入队列</button>}{planning && queueEnabled && hasFollowup && <button type="button" className="agent-mode-pill" onClick={() => void enqueue(true)}>发送补充</button>}{!planning && recoveryReady && !resumeInComposer ? <button type="button" className="agent-send-button resume compact" title="继续未完成的任务" aria-label="继续未完成的任务" onClick={props.onResume}><Play size={13} fill="currentColor" strokeWidth={0} /></button> : null}<ContextUsage usage={latestUsage} projectPath={project.path} conversationId={props.activeConversationId} busy={planning}>{planning ? <button type="button" className="agent-send-button stop" title="停止任务" aria-label="停止任务" onClick={props.onCancel}><Square size={14} fill="currentColor" /></button> : resumeInComposer ? <button type="button" className="agent-send-button resume" title="继续未完成的任务" aria-label="继续未完成的任务" onClick={props.onResume}><Play size={16} fill="currentColor" strokeWidth={0} /></button> : <button type="button" className="agent-send-button" title="发送" aria-label="发送" disabled={!historyReady || attachmentInput.busy || Boolean(props.savingAiPreferences) || (!props.prompt.trim() && !props.attachments.length)} onClick={() => { if (historyReady && !attachmentInput.isBusy()) props.onStart() }}><ArrowUp size={17} strokeWidth={2.7} /></button>}</ContextUsage></div></div>
      </footer>
      {props.aiOutputStatus === 'error' && !planning ? <div className="agent-error-footer"><CircleAlert size={14} /><span>任务没有完成，详细信息已保留</span><button type="button" className="agent-text-button" onClick={props.onExportLogs}>{props.independent ? '查看开发日志' : '导出诊断'}</button></div> : null}
    </div>

    {conversationDeleteDialog}
    {skillsOpen ? <UserSkillsDialog onClose={() => setSkillsOpen(false)} /> : null}
    {stagedPlansOpen ? <StagedPlanPanel projectPath={project.path} onClose={() => setStagedPlansOpen(false)} /> : null}
  </div>
}
