import { useModelPolicy } from './useModelPolicy'
import { ComposerTextarea } from './components/ComposerTextarea'
import { Maximize, Minimize } from 'lucide-react'
import ComposerApproval from './components/ComposerApproval'
import AttachmentImages from './components/AttachmentImages'
import { RunElapsed } from './components/ActivityElapsed'
import { describeIdeaRow, describeWorkRow, presentChat, type TurnMark } from './chatPresentation'
import type { AdoptionProgress } from '../../shared/types'
import type { AiSurface, ConversationSummary } from '../../shared/types'
import { ConversationRail, isPinnableRailTool } from './components/ConversationRail'
import ConversationHistoryPreview, { type HistoryPreviewTarget } from './components/ConversationHistoryPreview'
import DeviceLinkPanel from './components/DeviceLinkPanel'
import { AccountAvatar } from './components/AccountAvatar'
import { useAccountProfile } from './useAccountProfile'
import type { AccountProfile } from '../../shared/accountProfile'
import PhoneTransferNotice from './components/PhoneTransferNotice'
import { recordUiContentDiagnostic, recordUiDiagnostic } from './lib/diagnosticUi'
import { imageWorkflowDiagnosticState } from '../../../feature-plugins/image-studio/src/renderer/src/lib/imageWorkflowStorage'
import DiagnosticOptions from './components/DiagnosticOptions'
import type { DiagnosticExportOptions } from '../../shared/diagnostics'
import { isInspirationAnswerSlot, reduceInspirationText } from './inspirationText'
import AgentMessage from './components/AgentMessage'
import AgentActivityList from './components/AgentActivityList'
import { inspirationActivityRows, upsertInspirationActivity, settleInspirationActivities } from './inspirationActivity'
import AgentReasoning from './components/AgentReasoning'
import WorkbenchQuestions from './components/WorkbenchQuestions'
import ContextUsage from './components/ContextUsage'
import { latestContextUsage, mergeContextUsage } from '../../shared/contextUsage'
import { normalizeAgentApprovalMode } from '../../shared/agentApproval'
import { CODEX_THREAD_BUSY_MESSAGE } from '../../shared/aiNotice'
import { agentSettingsPatch, mergeAgentSettingsPatch, type AgentSettingsPatch } from '../../shared/agentSettingsPatch'
import { sameApiBaseUrl } from '../../shared/apiConnection'
import { ACCOUNT_BALANCE_REFRESH_MS, accountQuotaBalance, formatQuotaCredits, groupQuotaCredits } from '../../shared/quotaCredits'
import InspirationEvidenceDialog from './components/InspirationEvidenceDialog'
import './components/inspiration-research.css'
import InspirationFeatureControls from './components/InspirationFeatureControls'
import InspirationWorkflowReply from './components/InspirationWorkflowReply'
import MokoInspirationIntro, { MokoInspirationMessage } from './components/MokoInspirationIntro'
import { isMokoFirstExchange } from '../../shared/mokoInspiration'
import { isInspirationProtocol } from '../../shared/inspirationWorkflow'
import ProjectKnowledgeButton from './components/ProjectKnowledgeButton'
import ProjectKnowledgePage, { type KnowledgeProvider } from './components/ProjectKnowledgePage'
import { readInspirationFeatures } from '../../shared/inspirationFeatures'
import { useAiAttachments } from './useAiAttachments'
import { readWorkbenchFeatureSelection } from '../../shared/workbenchFeatures'
import { reportClientFailure } from './lib/clientFailure'
import { setAppLoading, useAppLoading, waitForAppLoadingCover } from './useAppLoading'
import { ProjectFileTreeState } from './projectFileTreeState'
import { BudgetedCache, RebuildableStateCache } from './lib/budgetedCache'
import { cloneDiagnosticDom } from './lib/diagnosticDom'
import { readConversationHistory, readWorkbenchHistoryWindow } from './conversationHistory'
import { joinHistorySegments, type HistorySegment } from './historyWindow'
import { trimInspirationHistories } from './inspirationHistoryCache'
import { editorLanguage } from './lib/editorLanguage'
import { SecretInput } from './components/SecretInput'
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import type { ReactNode, SetStateAction } from 'react'
import { memo } from 'react'
import ConversationTimeline from './components/WorkbenchConversation'
import PagedSteps from './components/PagedSteps'
import ChatWelcome from './components/ChatWelcome'
import InspirationConversationPicker from './components/InspirationConversationPicker'
import { ConversationPageTitle, ConversationRailToggle, type ConversationRailControl } from './components/ConversationPageHeader'
import { onboardingGoals, onboardingTaskFor, resumeOnboarding, useOnboardingSession, type OnboardingModelChoice } from './onboarding'
import { discussionPrompt, engineeringHandoffPrompt, isWorkbenchDiscussion, workbenchFlowOptions } from '../../shared/workbenchFlow'
import { draftTargetFromMessage, missingDraftDetails } from '../../shared/draftProject'
import { splitDiscussionChoices } from '../../shared/discussionChoices'
const SettingsSections = lazy(() => import('./components/SettingsSections'))
import { buildNavigationDefinitions } from './navigationDefinitions'
const AppMaintenanceSettings = lazy(() => import('./components/AppMaintenanceSettings'))
import ContributionSettings from './components/ContributionSettings'
import AppChangelogDialog from './components/AppChangelogDialog'
import AppChangelogTour from './components/AppChangelogTour'
import { buildChangelogTourSteps, changelogTourTrack, isMajorRelease20, supportsChangelogTour, type ChangelogTourStep } from './changelogTour'
import Release20Showcase from './components/Release20Showcase'
import { APP_CHANGELOG, type AppChangelogSnapshot, type AppChangelogTarget } from '../../shared/appChangelog'
import { appChangelogSettingsTargets } from './settingsDefinitions'
import AboutAuthors from './components/AboutAuthors'
import { ModMindStarInvite, ModMindStarLink, useProjectStarInvite } from './components/ModMindStar'
import { CollaborationInvitation } from './components/CollaborationInvitation'
import { claimProjectStarInvite, recordProjectUse } from './projectStarInvite'
import ModelContextSetting from './components/ModelContextSetting'
import ReasoningControl from './components/ReasoningControl'
import ReasoningEffortSettings from './components/ReasoningEffortSettings'
import QuotaModelPicker from './components/QuotaModelPicker'
import { DEFAULT_REASONING_EFFORT, DEFAULT_CODEX_REASONING_EFFORTS, selectedReasoningEfforts } from '../../shared/modelReasoning'
import { visibleWorkbenchTiers, type WorkbenchTier } from '../../shared/smartWorkflow'
import type { WorkbenchModelChoices } from './components/workbenchModelChoices'
import ComposerAiControl from './components/ComposerAiControl'
import { deviceModelCatalogKey } from '../../shared/deviceModelCatalog'
import { loadQuotaModelCatalog } from './loadQuotaModelCatalog'
import { modelCatalogCurrent, modelCatalogFailure, type CatalogProvider } from './components/ModelCatalogRows'
import { useLiveAiSelection } from './useLiveAiSelection'
import { useConversationFeatures } from './useConversationFeatures'
import { applyConversationEffort, useSurfaceAiSelection, resetSurfaceAiSelections } from './useSurfaceAiSelection'
import type { QuotaModelCatalog, QuotaModelSelection, QuotaModelSwitchResult } from '../../shared/quotaModels'
import { ComposerConnections, composerConnections } from './useComposerConnections'
import { LOCAL_CODEX_ACCOUNT, codexProfileReasoningOptions, defaultAiSelection, type ComposerModelRoute, type SurfaceAiSelection } from '../../shared/aiSelection'
import MoreActions from './components/MoreActions'
import { normalizeAppearance } from '../../shared/appTheme'
const AppearanceSettings = lazy(() => import('./components/AppearanceSettings'))
import ProjectStorageSettings from './components/ProjectStorageSettings'
import { applyAppearance } from './theme'
import { verifySettingsSave } from './settingsSaveResult'
import { recoveryBelongsToConversation } from '../../shared/aiSession'
import {
  Archive,
  ArrowUp,
  Binary,
  Bot,
  Box,
  Check,
  ChevronDown,
  Puzzle,
  ChevronRight,
  CircleAlert,
  CircleHelp,
  Clock3,
  CloudDownload,
  CloudUpload,
  Code2,
  Copy,
  Download,
  ExternalLink,
  File,
  FileCode2,
  FilePlus2,
  Folder,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Hammer,
  History,
  Info,
  LoaderCircle,
  LayoutGrid,
  RefreshCw,
  GitCompareArrows,
  ListChecks,
  Minus,
  MoreHorizontal,
  PanelLeft,
  PackageOpen,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  RotateCcw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Square,
  Sparkles,
  TerminalSquare,
  Trash2,
  Undo2,
  UserRound,
  WandSparkles,
  X,
  Zap,
  Plug,
  CheckCircle2,
  XCircle
} from 'lucide-react'
import type {
  ModMindApi,
  AiPlan,
  AiAttachment,
  AiOutputEvent,
  AppDialogRequest,
  CodingBackend,
  AiModelInfo,
  AiRecoveryInfo,
  AgentSettings,
  AppUpdateState,
  ExternalAgentStatus,
  LocalCodexScan,
  ExternalAgentConfiguration,
  ExternalAgentKind,
  ExistingProjectAdoptInput,
  ExistingProjectAnalysis,
  ExistingProjectInspectionProgress,
  FileNode,
  DetectedJavaHome,
  JavaPreferences,
  InspirationChatMessage,
  LoaderKind,
  LoaderVersionOption,
  PipelineEvent,
  PreflightResult,
  ProjectInfo,
  RecentProjectEntry,
  ProjectLocationCheck,
  ProjectKind,
  ProjectMigrationPreview,
  UiMode,
  BeginnerTaskState,
  BeginnerAiPreferences,
  BeginnerReasoningLevel,
  ReasoningEffort,
  DeviceConnectionState,
  McpBridgeState,
  DiagnosticPageSnapshot,
  SidebarViewId,
  CodexProfileSummary,
  CodexConnectionTestResult
} from '../../shared/types'
import type { GiteeBuildResult, GiteeBuildSettings, GiteeBuildValidation } from '../../shared/production'
import { AI_CONTINUATION_PROMPT, aiPromptFingerprint, isRepeatedAiPrompt } from '../../shared/aiPrompt'
import { CODEX_USAGE_LIMIT_MESSAGE, describeAiFailureForUser } from '../../shared/aiFailure'
import { noticeHeadline } from './workbenchNotices'
import { AiNoticeDetails } from './components/AiNoticeDetails'
import { appendMinecraftRuntimeEvent, type MinecraftRuntimeEvent } from '../../shared/minecraft'
import { isJavaLoader, isServerPluginPlatform, platformLabel } from '../../shared/projectPlatform'
import { resolveStudio, studioRecords, studioFormValues, studioAdoptionFormValues, studioFormInput, projectStudioRequirement } from '../../shared/studios'
import CreateProjectDialog, { StudioFields } from './components/StudioProjectForm'
import { FeaturePluginInstallGate } from './components/FeaturePluginInstallDialog'
import AiAttachmentPicker, { formatAiAttachmentContext } from './components/AiAttachmentPicker'
import { useConfirmDialog, usePromptDialog } from './components/InteractionDialogs'
import AppDialog from './components/AppDialog'
import { ProjectListRow } from './components/ProjectListRow'
import { CloseWindowDialog } from './components/CloseWindowDialog'
import BuildDeliverySettings from './components/BuildDeliverySettings'
import { RELEASE_SETTINGS_CHANGED } from './components/releaseSettings'
import GlobalDownloadIndicator from './components/GlobalDownloadIndicator'
import { useFeaturePlugins, refreshFeaturePlugins, FeaturePluginRoutes, FeaturePluginBackgrounds, FeatureComposerActions, FeatureFilePreview, FeatureSettingsSection, featurePages, featureSettings } from './featurePlugins'
import { featureDefinitionApplies, featurePageApplies } from '../../shared/featureApplicability'
import type { FeaturePageContext, FeatureProjectMenuAction } from './featurePluginTypes'
import type { FeatureRecentProjectStatuses } from '../../shared/featurePlugins'
import FeaturesPage from './components/FeaturesPage'
import type { QueuedTurn } from './components/WorkbenchFollowups'
import AgentWorkbench from './components/AgentWorkbench'
import HistorySkeleton from './components/HistorySkeleton'
import SpecialistSession from './components/SpecialistSession'
const loadDeveloperWorkbench = () => import('./components/developer/DeveloperWorkbench')
const DeveloperWorkbench = lazy(loadDeveloperWorkbench)
import { PluginPanelHost } from './components/PluginPanelHost'
import { PluginOverlayLayer } from './components/PluginOverlayLayer'
import type { PluginSnapshot } from '../../shared/plugins'
import { appendUserTurn, appendWorkbenchFailure, parseStoredWorkbenchTimeline, normalizeWorkbenchTimeline, reduceWorkbenchOutput, reduceWorkbenchProgress, replayLiveWorkbenchEvents, replayWorkbenchEventsAsync, settleWorkbenchActivity, workbenchDeleteTimelineItem, workbenchDialogueToText, workbenchFinalDialogue, workbenchRewindTimelineTo, type WorkbenchTimelineItem } from './workbenchTimeline'
import {
  createWorkbenchConversation,
  isLegacyWorkbenchConversation,
  migrateLegacyConversation,
  normalizeWorkbenchConversations,
  mergeWorkbenchConversationIndexes,
  removeWorkbenchConversation,
  sortWorkbenchConversations,
  touchWorkbenchConversation,
  titleFromUserText,
  WORKBENCH_LEGACY_SCOPE,
  workbenchPromptHistoryStorageKey,
  workbenchSessionScope,
  type WorkbenchConversation
} from './workbenchConversations'
import { inspirationConversationTitle, normalizeStoredInspirationMessages, persistInspirationHistory, sortInspirationConversations, type InspirationConversation } from './inspirationStorage'
import { isAiOperationalStatusText } from '../../shared/aiOutput'
import { applyInspirationArtifact, buildInspirationRows, upsertInspirationReasoning, settleInspirationReasoning, deleteInspirationTimelineItem, finalInspirationReply, inspirationConversationHandoff, inspirationNativeProposalContext, inspirationStepStatus, upsertInspirationNotice, upsertInspirationProgress, replayInspirationEvents, replayInspirationEventsAsync, rewindInspirationTimelineTo, settleInspirationCancellation, settleInspirationFailure, settleInspirationReply, shouldResumeInspirationSession } from './inspirationOutput'
import type { ConversationEventRecord } from '../../shared/types'
import { settleInspirationProgress } from './inspirationProgress'
import appLogo from './assets/logo-wordmark.svg'
import appLogoDark from './assets/logo-wordmark-dark.svg'

const MonacoCodeEditor = lazy(() => import('./components/MonacoCodeEditor'))
const OnboardingGuide = lazy(() => import('./components/OnboardingGuide'))
const AccountPage = lazy(() => import('./components/AccountPage'))
const ProjectBackupPanel = lazy(() => import('./components/CloudPages').then(module => ({ default: module.ProjectBackupPanel })))

type ViewId = SidebarViewId
type KnowledgeOrigin = 'workspace' | 'inspiration'
type KnowledgeRoute = { projectPath: string; origin: KnowledgeOrigin; collection?: { content: string } }

function KeepAliveRoute({ active, children }: { active: boolean; children: ReactNode }): React.JSX.Element | null {
  const [activated, setActivated] = useState(active)

  useEffect(() => {
    if (active) setActivated(true)
  }, [active])

  if (!active && !activated) return null
  return <div className="keep-alive-route" hidden={!active}>{children}</div>
}

function detachedWindowView(): ViewId | null {
  const params = new URLSearchParams(window.location.search)
  if (params.get('detached') !== '1') return null
  const view = params.get('view')
  return view && /^[a-z0-9-]+$/.test(view) ? view as ViewId : null
}

function normalizeProjectPath(value: string): string {
  const normalized = value.trim().replaceAll('\\', '/').replace(/\/+$/, '')
  return window.modmind.app.getPlatformInfo().os === 'windows' ? normalized.toLowerCase() : normalized
}

function projectChatSurfaceKey(projectPath: string): string {
  return 'modmind-last-chat-surface:' + normalizeProjectPath(projectPath)
}

function readProjectChatSurface(projectPath: string): AiSurface {
  try { return localStorage.getItem(projectChatSurfaceKey(projectPath)) === 'inspiration' ? 'inspiration' : 'workspace' }
  catch { return 'workspace' }
}

const initialDetachedView = detachedWindowView()
const isDetachedWindow = initialDetachedView !== null

type AiTimelineItem = WorkbenchTimelineItem

type WorkbenchUiState = {
  prompt: string
  attachments: AiAttachment[]
  plan: AiPlan | null
  todo: Array<{ id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }>
  planning: boolean
  taskState: BeginnerTaskState
  outputStatus: 'idle' | 'running' | 'success' | 'error'
  recovery: AiRecoveryInfo | null
}

type WorkbenchUiAction = { key: keyof WorkbenchUiState; value: unknown }

const initialWorkbenchUiState: WorkbenchUiState = {
  prompt: '',
  attachments: [],
  plan: null,
  todo: [],
  planning: false,
  taskState: 'idle',
  outputStatus: 'idle',
  recovery: null
}

function workbenchUiReducer(state: WorkbenchUiState, action: WorkbenchUiAction): WorkbenchUiState {
  const current: unknown = state[action.key]
  const value = typeof action.value === 'function'
    ? (action.value as (current: unknown) => unknown)(current)
    : action.value
  return { ...state, [action.key]: value }
}

type ProjectWorkbenchState = {
  prompt: string
  attachments: AiAttachment[]
  events: PipelineEvent[]
  aiPlan: AiPlan | null
  aiTodo: Array<{ id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }>
  planning: boolean
  runningBackend?: CodingBackend
  workspaceSession: string
  conversations: WorkbenchConversation[]
  activeConversationId: string
  aiOutputStatus: 'idle' | 'running' | 'success' | 'error'
  aiRecovery: AiRecoveryInfo | null
  beginnerTaskState: BeginnerTaskState
  files: FileNode[]
  selectedFile: string
  editorContent: string
  editorDirty: boolean
  buildResult: PreflightResult | null
  buildError: string
  building: boolean
  exportArtifactAvailable: boolean
  minecraftEvents: MinecraftRuntimeEvent[]
}

type WorkbenchPersistenceState = 'loading' | 'ready' | 'saving' | 'saved' | 'degraded' | 'error'

function emptyProjectWorkbenchState(): ProjectWorkbenchState {
  return {
    prompt: '', attachments: [], events: [], aiPlan: null, aiTodo: [], planning: false,
    workspaceSession: '', conversations: [], activeConversationId: '', aiOutputStatus: 'idle', runningBackend: undefined,
    aiRecovery: null, beginnerTaskState: 'idle', files: [], selectedFile: '', editorContent: '', editorDirty: false,
    buildResult: null, buildError: '', building: false, exportArtifactAvailable: false, minecraftEvents: []
  }
}

function workbenchCacheBytes(state: ProjectWorkbenchState): number {
  let bytes = (state.prompt.length + state.editorContent.length + state.buildError.length) * 2 + 4096
  for (const item of state.events) bytes += (item.title.length + item.detail.length) * 2 + 256
  for (const item of state.conversations) bytes += item.title.length * 2 + 256
  return bytes + state.files.length * 512 + state.attachments.length * 2048
}

function preserveWorkbenchDraft(state: ProjectWorkbenchState): ProjectWorkbenchState | undefined {
  if (!state.prompt && !state.attachments.length && !state.editorDirty && !state.planning && !state.building) return undefined
  // Journals, file trees and backup lists are rebuildable; pending user work is not.
  return { ...emptyProjectWorkbenchState(), prompt: state.prompt, attachments: state.attachments,
    editorContent: state.editorDirty ? state.editorContent : '', editorDirty: state.editorDirty, selectedFile: state.selectedFile,
    planning: state.planning, building: state.building,
    runningBackend: state.runningBackend, workspaceSession: state.workspaceSession,
    activeConversationId: state.activeConversationId, aiPlan: state.aiPlan, aiTodo: state.aiTodo,
    aiOutputStatus: state.aiOutputStatus, aiRecovery: state.aiRecovery, beginnerTaskState: state.beginnerTaskState }
}

export { parseStoredWorkbenchTimeline } from './workbenchTimeline'

const MAX_AUTO_REPAIR_ROUNDS = 3

const initialSettings: AgentSettings = {
  codingBackend: 'quota',
  allowBuildScriptChanges: true,
  preferLocalGradle: false,
  gradleExecutable: '',
  gradleDownloadSource: 'auto',
  networkProxyUrl: '',
  javaPreferences: { game: '', build: '', tools: '' },
  darkMode: false,
  closeBehavior: 'ask',
  notificationsEnabled: true
}

type JavaProbeDisplayState = { status: 'idle' | 'checking' | 'valid' | 'invalid'; major: number }

function JavaHomePreferenceRow({ label, value, homes, scanning, onChange }: {
  label: string
  value: string
  homes: DetectedJavaHome[]
  scanning: boolean
  onChange: (value: string) => void
}) {
  const [probe, setProbe] = useState<JavaProbeDisplayState>({ status: 'idle', major: 0 })

  useEffect(() => {
    const home = value.trim()
    if (!home) {
      setProbe({ status: 'idle', major: 0 })
      return
    }
    setProbe({ status: 'checking', major: 0 })
    let cancelled = false
    const timer = setTimeout(() => {
      window.modmind.settings.probeJavaHome(home)
        .then((result) => { if (!cancelled) setProbe({ status: result.valid ? 'valid' : 'invalid', major: result.major }) })
        .catch(() => { if (!cancelled) setProbe({ status: 'invalid', major: 0 }) })
    }, 400)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [value])

  const normalizedValue = value.trim()
  const knownHomes = homes
  const customNotListed = Boolean(normalizedValue) && !homes.some((home) => home.home === normalizedValue)
  const statusText = probe.status === 'idle'
    ? `当前使用：${normalizedValue ? '此路径' : 'ModMind 自动配置（托管运行时）'}`
    : probe.status === 'checking'
      ? '正在检测该 Java 是否可用…'
      : probe.status === 'valid'
        ? `可用：检测到 Java ${probe.major}`
        : '无法运行该 Java 或版本不合规；运行时会自动回退到托管运行时'

  return (
    <div className="settings-java-row">
      <div className="appearance-row"><div><strong>{label}</strong></div><span className={`status-dot ${probe.status === 'invalid' ? 'warning' : 'success'}`} /></div>
      <label className="field-label">自动检测
        <select
          value={normalizedValue}
          onChange={(event) => onChange(event.target.value)}
          disabled={scanning}
        >
          <option value="">自动（推荐）</option>
          {knownHomes.map((home) => <option key={home.home} value={home.home}>Java {home.major} · {home.home}</option>)}
          {customNotListed ? <option value={normalizedValue}>{`自定义路径 · ${normalizedValue}`}</option> : null}
        </select>
      </label>
      <label className="field-label">Java 目录（留空则自动配置）
        <input value={value} onChange={(event) => onChange(event.target.value)} placeholder="例如 C:\Program Files\Eclipse Adoptium\jdk-21" />
      </label>
      <div className="settings-actions">
        <span><Info size={14} />{statusText}</span>
        <button className="secondary-button compact" type="button" onClick={() => void window.modmind.settings.pickJavaHome().then((picked) => { if (picked) onChange(picked) })}>
          浏览…
        </button>
      </div>
    </div>
  )
}

function formatTime(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
}

const formatBalanceCents = formatQuotaCredits

const EXTERNAL_AGENT_OPTIONS: Array<{kind: ExternalAgentKind; label: string; detail: string; managedService: boolean}> = [
  {kind: 'codex', label: 'Codex', detail: '使用 ModMind 托管的稳定版 Codex；需要时可在此配置中转服务', managedService: true},
]

function externalAgentLabel(kind: ExternalAgentKind): string {
  return EXTERNAL_AGENT_OPTIONS.find((agent) => agent.kind === kind)?.label ?? kind
}

function externalAgentIcon(kind: ExternalAgentKind, size = 13): React.JSX.Element {
  if (kind === 'codex') return <Code2 size={size} />
  return <Zap size={size} />
}

type ProductionSettingsPanelProps = {
  hideModel?: boolean
  sourceActive: boolean
  aiSettings: BeginnerAiPreferences
  deviceState: DeviceConnectionState
  availableModels: AiModelInfo[]
  scanningModels: boolean
  savingAiPreferences: boolean
  modelScanMessage: string
  onScanModels: () => void
  onModelChange: (model: string) => void
  onReasoningLevelChange: (reasoningLevel: BeginnerReasoningLevel) => void
  onFastModeChange: (fastMode: boolean) => void
}

function ProductionSettingsPanel({
  hideModel = false,
  sourceActive,
  aiSettings,
  deviceState,
  availableModels,
  scanningModels,
  savingAiPreferences,
  modelScanMessage,
  onScanModels,
  onModelChange,
  onReasoningLevelChange,
  onFastModeChange
}: ProductionSettingsPanelProps): React.JSX.Element {
  const modelSelectRef = useRef<HTMLSelectElement>(null)
  const fastUnavailable = (aiSettings.billing ?? deviceState.billing) === 'free' || (aiSettings.account ?? deviceState.account) === 'ls'
  const modelOptions = availableModels.some((model) => model.id === aiSettings.model)
    ? availableModels
    : [{ id: aiSettings.model }, ...availableModels]

  return <div className="production-settings-panel">
    <section className="beginner-ai-preferences">
      {!hideModel && <label className="beginner-model-control"><span onClick={(event) => {
        event.preventDefault()
        const select = modelSelectRef.current
        if (!select || select.disabled) return
        try { select.showPicker() } catch { select.focus() }
      }}>模型</span><div><select ref={modelSelectRef} value={sourceActive ? aiSettings.model : ''} disabled={savingAiPreferences} onChange={(event) => onModelChange(event.target.value)}>{!sourceActive && <option value="" disabled>选择要使用的模型</option>}{modelOptions.map((model) => <option key={model.id} value={model.id}>{model.id}</option>)}</select><button className="icon-button" type="button" title="刷新模型列表" disabled={scanningModels || savingAiPreferences || deviceState.status !== 'connected'} onClick={onScanModels}>{scanningModels ? <LoaderCircle className="spin" size={14} /> : <RotateCcw size={14} />}</button></div><small>{modelScanMessage}</small></label>}
      <div className="beginner-reasoning-control"><span>思考强度</span><ReasoningControl value={aiSettings.reasoningLevel} capabilities={modelCatalogCurrent(availableModels, aiSettings.model, aiSettings.account, aiSettings.group)?.reasoning} allowedEfforts={selectedReasoningEfforts(aiSettings.model, aiSettings.reasoningEffortOptions)} disabled={savingAiPreferences} onChange={onReasoningLevelChange} /></div>
      <div className="beginner-fast-control"><span>Fast 模式</span><label className="switch-control"><input aria-label="Fast 模式" type="checkbox" checked={fastUnavailable ? false : aiSettings.fastMode} disabled={savingAiPreferences || fastUnavailable} onChange={(event) => onFastModeChange(event.target.checked)} /><span aria-hidden="true" /></label><InfoTooltip><span>{(aiSettings.account ?? deviceState.account) === 'ls' ? 'LS 暂不支持 Fast 模式，原设置保留' : (aiSettings.billing ?? deviceState.billing) === 'free' ? '免费套餐不使用 Fast 模式，付费设置保留' : '同步 ModMind 账号的 Fast 服务设置'}</span></InfoTooltip></div>
    </section>
  </div>
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(
    new Date(value)
  )
}

function formatStorageBytes(value: number): string {
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(1)} GB`
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MB`
  return `${Math.ceil(value / 1024)} KB`
}

function errorMessage(error: unknown): string {
  return (reportClientFailure(error))
    .replace(/blocked\s+by\s+policy/gi, '服务限制')
    .replace(/content\s+policy/gi, '服务限制')
    .replace(/policy\s+violation/gi, '服务限制')
    .replace(/safety\s+policy/gi, '服务限制')
}

function aiFailureMessage(error: unknown): string {
  reportClientFailure(error)
  return describeAiFailureForUser(rawErrorMessage(error))
}

function rawErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isEditablePath(relativePath: string): boolean {
  const name = relativePath.split('/').at(-1)?.toLowerCase() ?? ''
  if (['gradlew', 'license', 'copying'].includes(name)) return true
  return /\.(?:java|kt|kts|gradle|groovy|json5?|mcmeta|md|txt|toml|html?|xml|ya?ml|js|jsx|mjs|ts|tsx|py|lang|mcfunction|css|scss|properties|ini|cfg|conf|snbt|zs|bat|cmd|sh|gitignore)$/i.test(name)
}

function shouldOfferAiRecovery(error: unknown): boolean {
  const message = rawErrorMessage(error)
  if (/(?:^|\D)(?:401|402|403|404|429|500|502|503|504)(?:\D|$)|API Key|timed out|timeout|stream disconnected|connection (?:reset|closed|refused)|ECONNRESET|ETIMEDOUT|ENOTFOUND|线路繁忙|连接中断|响应超时|会话.{0,20}拒绝|凭证已失效|额度不足|模型接口或所选模型不存在/i.test(message)) return true
  return /recovery snapshot was preserved|safety stop|interrupted|Review Agent rejected completion|Mandatory workflow incomplete|连续 .*没有任何操作|切换线路后重试|中断|安全停止|恢复快照/i.test(message)
}

function isWorkflowAuditRejection(error: unknown): boolean {
  return /Review Agent rejected completion|Mandatory workflow incomplete|ModMind 完成检查未通过|审计|工作流未完成/i.test(rawErrorMessage(error))
}

function FileTree({
  nodes,
  selectedPath,
  onSelect,
  depth = 0,
  projectPath,
  treeState,
  relative = '',
  revision = 0
}: {
  nodes: FileNode[]
  selectedPath: string
  onSelect: (node: FileNode) => void
  depth?: number
  projectPath?: string
  treeState: ProjectFileTreeState
  relative?: string
  revision?: number
}): React.JSX.Element {
  const [, redraw] = useReducer((value: number) => value + 1, 0)
  const rootRef = useRef<HTMLDivElement>(null)
  const [children, setChildren] = useState<FileNode[]>(() => treeState.cached(relative, revision) ?? [])
  useLayoutEffect(() => {
    if (!depth && rootRef.current) rootRef.current.scrollTop = treeState.scrollTop
  }, [depth, treeState])
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    if (!projectPath) return
    let active = true
    setError('')
    void treeState.load(relative, revision, () => window.modmind.project.listChildren(projectPath, relative)).then(next => {
      if (active) setChildren(next)
    }).catch(reason => { if (active) setError(errorMessage(reason)) })
    return () => { active = false }
  }, [projectPath, relative, revision, retry, treeState])

  const toggle = (node: FileNode): void => {
    if (node.type === 'file') return onSelect(node)
    if (treeState.expanded.has(node.path)) treeState.expanded.delete(node.path)
    else treeState.expanded.add(node.path)
    redraw()
  }

  return (
    <div className="file-tree" ref={rootRef} onScroll={depth ? undefined : event => { treeState.scrollTop = event.currentTarget.scrollTop }}>
      {error && <div role="alert">{error} <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试</button></div>}
      {(projectPath ? children : nodes).map((node) => {
        const isOpen = treeState.expanded.has(node.path)
        return (
          <div key={node.path}>
            <button
              type="button"
              className={`tree-row ${selectedPath === node.path ? 'selected' : ''}`}
              style={{ paddingLeft: 10 + depth * 16 }}
              onClick={() => toggle(node)}
            >
              {node.type === 'directory' ? (
                <>
                  {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                  {isOpen ? <FolderOpen size={15} /> : <Folder size={15} />}
                </>
              ) : (
                <>
                  <span className="tree-spacer" />
                  {node.name.endsWith('.java') ? <FileCode2 size={15} /> : <File size={15} />}
                </>
              )}
              <span>{node.name}</span>
            </button>
            {node.type === 'directory' && isOpen && (projectPath || node.children) ? (
              <FileTree treeState={treeState} nodes={node.children ?? []} selectedPath={selectedPath} onSelect={onSelect} depth={depth + 1} projectPath={projectPath} relative={node.path} revision={revision} />
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

function EmptyState({ onCreate, onOpen }: { onCreate: () => void; onOpen: () => void }): React.JSX.Element {
  return (
    <main className="empty-state">
      <div className="empty-icon"><Box size={30} /></div>
      <h1>开始一个新项目</h1>

      <div className="empty-actions">
        <button className="primary-button" onClick={onCreate}><Plus size={16} />新建项目</button>
        <button className="secondary-button" onClick={onOpen}><FolderOpen size={16} />打开项目</button>
      </div>
      <div className="empty-details">
        <span><ShieldCheck size={15} />项目文件操作限制在所选目录内</span>
        <span><Archive size={15} />支持本地版本快照</span>
      </div>
    </main>
  )
}

function ProjectLauncher({
  projects,
  activeProject,
  editorDirty,
  importFeedback,
  onCreate,
  onOpen,
  onAdopt,
  onManageStudios,
  onDeveloper,
  featureActions,
  featureContext,
  featureAccountKey,
  uiMode,
  onFeatureAction,
  onSelect,
  onUnlink,
  onDelete,
  onRename,
  onRefresh
}: {
  projects: ProjectInfo[]
  activeProject: ProjectInfo | null
  editorDirty: boolean
  importFeedback: { message: string; error?: boolean } | null
  onCreate: () => void
  onOpen: () => Promise<void>
  onAdopt: () => void
  onManageStudios: () => void
  onDeveloper: () => void
  featureActions: ReactNode
  featureContext: Omit<FeaturePageContext, 'visible'>
  featureAccountKey: string
  uiMode: UiMode
  onFeatureAction: (project: ProjectInfo, action: FeatureProjectMenuAction) => Promise<void>
  onSelect: (project: ProjectInfo) => Promise<void>
  onUnlink: (project: Pick<ProjectInfo, 'path' | 'name'>) => Promise<void>
  onDelete: (project: ProjectInfo) => Promise<void>
  onRename: (project: ProjectInfo) => void
  onRefresh: () => Promise<void>
}): React.JSX.Element {
  const [libraryTab, setLibraryTab] = useState<string>('recent')
  const [cloudVisited, setCloudVisited] = useState(false)
  const [cloudRefresh, setCloudRefresh] = useState(0)
  const [uploadingPath, setUploadingPath] = useState('')
  const [projectQuery, setProjectQuery] = useState('')
  const [library, setLibrary] = useState<RecentProjectEntry[] | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error?: boolean } | null>(null)
  const [busy, setBusy] = useState('')
  const [locationCheck, setLocationCheck] = useState<(ProjectLocationCheck & { name: string }) | null>(null)
  const features = useFeaturePlugins()
  const [counts, setCounts] = useState<{ account: string; sizes: Record<string, number> }>({ account: '', sizes: {} })
  const reportCount = useCallback((id: string, count: number) => setCounts(previous => {
    const sizes = previous.account === featureAccountKey ? previous.sizes : {}
    return sizes[id] === count ? previous : { account: featureAccountKey, sizes: { ...sizes, [id]: count } }
  }), [featureAccountKey])
  const libraries = Object.entries(features.modules).flatMap(([id, mod]) => mod.launcherLibrary ? [{ id, ...mod.launcherLibrary }] : [])
  const visibleLibraries = libraries.filter(library => counts.account === featureAccountKey && counts.sizes[library.id] > 0)
  const tabs = ['recent', 'cloud', ...visibleLibraries.map(lib => lib.id)]
  useEffect(() => {
    if (!tabs.includes(libraryTab)) setLibraryTab('recent')
  }, [libraryTab, tabs.join('|')])
  const [featureStatuses, setFeatureStatuses] = useState<{ accountKey: string; values: FeatureRecentProjectStatuses }>()
  const statusPlugins = useMemo(() => features.catalog.filter(entry => entry.available && entry.manifest?.recentProjectStatus), [features.catalog])
  useEffect(() => {
    if (!statusPlugins.length) return
    let active = true, generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const refresh = (): void => {
      const request = ++generation
      void window.modmind.featurePlugins.recentProjectStatuses().then(values => {
        if (active && request === generation) setFeatureStatuses({ accountKey: featureAccountKey, values })
      }).catch(() => {
        if (active && request === generation) setFeatureStatuses(undefined)
      })
    }
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 150)
    }
    const stops = statusPlugins.flatMap(entry => {
      const event = entry.manifest?.recentProjectStatus?.changeEvent
      return event ? [window.modmind.featurePlugins.onEvent(entry.id, event, schedule)] : []
    })
    refresh()
    window.addEventListener('focus', schedule)
    return () => { active = false; clearTimeout(timer); window.removeEventListener('focus', schedule); stops.forEach(stop => stop()) }
  }, [statusPlugins, projects, featureAccountKey])
  const statuses = featureStatuses?.accountKey === featureAccountKey ? featureStatuses.values : undefined
  const records = studioRecords(features.catalog)
  const entries = library ?? projects.filter(project => !project.draft).map(project => ({ path: project.path, name: project.name, pinned: false, project }))
  const filteredProjects = entries.filter(({ name, path, project }) => `${name} ${path} ${project ? platformLabel(project.loader) : ''} ${project?.minecraftVersion ?? ''}`.toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()))

  useEffect(() => {
    let current = true
    const refresh = (): void => {
      void window.modmind.project.listLibrary().then(next => { if (current) setLibrary(next) }).catch(error => {
        if (current) setFeedback({ message: errorMessage(error), error: true })
      })
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => { current = false; window.removeEventListener('focus', refresh) }
  }, [projects])

  const actions = window.modmind.project
  const run = async (label: string, operation: () => Promise<string | void>): Promise<void> => {
    if (busy) return
    setBusy(label)
    setFeedback(null)
    try {
      const result = await operation()
      if (result) setFeedback({ message: result })
    } catch (error) {
      setFeedback({ message: errorMessage(error), error: true })
    } finally {
      setBusy('')
    }
  }
  const changeLocation = (entry: RecentProjectEntry, operation: 'relink' | 'relocateTo' | 'duplicate' | 'exportBackup', label: string): void => {
    void run(label, async () => {
      if (editorDirty && activeProject && normalizeProjectPath(activeProject.path) === normalizeProjectPath(entry.path)) throw new Error('请先保存当前项目的修改')
      const result = await actions[operation](entry.path)
      if (!result) return
      if (typeof result === 'string') return `备份已保存到 ${result}`
      await onRefresh()
      return `${label}完成：${result.path}`
    })
  }
  const openEntry = (entry: RecentProjectEntry): void => {
    if (!entry.project) changeLocation(entry, 'relink', '重新定位')
    else void run('打开项目', () => onSelect(entry.project!))
  }
  const renderProjectMenu = (entry: RecentProjectEntry) => {
    const selected = entry.project
    return <>
      {selected ? <>
        <button type="button" role="menuitem" disabled={!features.ready || !projectStudioRequirement(records, selected).available} onClick={() => openEntry(entry)}><FolderOpen size={14} />打开项目</button>
        {!selected.draft ? <button type="button" role="menuitem" disabled={Boolean(uploadingPath)} onClick={() => void run('上传到云端', async () => {
          if (editorDirty && activeProject && normalizeProjectPath(activeProject.path) === normalizeProjectPath(entry.path)) throw new Error('请先保存当前项目的修改')
          setUploadingPath(entry.path)
          try {
            const result = await window.modmind.remote.cloud.uploadProject(entry.path)
            setCloudRefresh(value => value + 1)
            return result.state === 'current' ? '云端已是最新版本' : '已上传到云端项目'
          } finally { setUploadingPath('') }
        })}><CloudUpload size={14} />上传到云端</button> : null}
        <button type="button" role="menuitem" onClick={() => void run('查找目录', () => actions.reveal(undefined, entry.path))}><Folder size={14} />在文件管理器中显示</button>
        <button type="button" role="menuitem" onClick={() => void run('打开编辑器', () => actions.openIde(entry.path))}><Code2 size={14} />用 VS Code 打开</button>
      </> : <button type="button" role="menuitem" onClick={() => changeLocation(entry, 'relink', '重新定位')}><Search size={14} />重新定位项目…</button>}
      <button type="button" role="menuitem" onClick={() => void run('复制路径', async () => { await navigator.clipboard.writeText(entry.path); return '已复制项目路径' })}><Copy size={14} />{selected ? '复制项目路径' : '复制旧路径'}</button>
      {selected ? <>
        <div className="project-menu-separator" role="separator" />
        <button type="button" role="menuitem" onClick={() => void run('更新置顶', async () => { await actions.pinRecent(entry.path, !entry.pinned); await onRefresh() })}>{entry.pinned ? <PinOff size={14} /> : <Pin size={14} />}{entry.pinned ? '取消置顶' : '置顶项目'}</button>
        <button type="button" role="menuitem" onClick={() => onRename(selected)}><Pencil size={14} />重命名项目…</button>
        <button type="button" role="menuitem" onClick={() => changeLocation(entry, 'duplicate', '复制项目')}><FolderPlus size={14} />复制为新项目…</button>
        <div className="project-menu-separator" role="separator" />
        <button type="button" role="menuitem" onClick={() => changeLocation(entry, 'relink', '重新定位')}><Search size={14} />重新定位项目…</button>
        <button type="button" role="menuitem" onClick={() => changeLocation(entry, 'relocateTo', '迁移项目')}><ExternalLink size={14} />迁移项目到…</button>
        <button type="button" role="menuitem" onClick={() => void run('检查项目', async () => { setLocationCheck({ name: entry.name, ...await actions.checkLocation(entry.path) }) })}><ListChecks size={14} />检查项目…</button>
        <div className="project-menu-separator" role="separator" />
        <button type="button" role="menuitem" onClick={() => changeLocation(entry, 'exportBackup', '导出备份')}><Archive size={14} />导出项目备份…</button>
      </> : null}
      <div className="project-menu-separator" role="separator" />
      {selected ? Object.entries(features.modules).flatMap(([id, module]) => {
        if (!featurePageApplies(module, selected, uiMode)) return []
        try {
          return (module.recentProjectActions?.(selected, statuses?.[id]?.[entry.path]?.data) ?? []).map(action =>
            <button key={id + ':' + action.id} type="button" role="menuitem" onClick={() => void run(action.label, () => onFeatureAction(selected, action))}>
              {action.icon ? <action.icon size={14} /> : null}{action.label}
            </button>)
        } catch { return [] }
      }) : null}
      <button type="button" role="menuitem" onClick={() => void run('解除关联', () => onUnlink(entry))}><X size={14} />解除关联（保留文件）</button>
      {selected ? <button className="project-menu-delete" type="button" role="menuitem" onClick={() => void run('删除项目', () => onDelete(selected))}><Trash2 size={14} />删除本地项目…</button> : null}
    </>
  }
  const status = busy ? { message: `${busy}…` } : feedback ?? importFeedback
  const selectLibraryTab = (tab: typeof libraryTab): void => {
    setLibraryTab(tab)
    if (tab === 'cloud') setCloudVisited(true)
  }

  return (
    <main className="project-launcher">
      <div className="project-launcher-header">
        <h1>项目</h1>
        <button className="text-button" type="button" onClick={onDeveloper}><Code2 size={16} />ModMind开发者工作台</button>
      </div>
      <div className="project-launcher-list">
        <button className="project-launcher-action" type="button" onClick={onCreate}>
          <span className="project-launcher-icon new"><Plus size={20} /></span>
          <span><strong>新建项目</strong></span>
          <ChevronRight size={17} />
        </button>
        <button className="project-launcher-action" type="button" aria-disabled={Boolean(busy)} onClick={() => void run('打开项目', onOpen)}>
          <span className="project-launcher-icon open"><FolderOpen size={19} /></span>
          <span><strong>打开 ModMind 项目</strong><small>选择已有项目文件夹，在原位置继续工作</small></span>
          <ChevronRight size={17} />
        </button>
        <button className="project-launcher-action" type="button" onClick={() => { setFeedback(null); onAdopt() }}>
          <span className="project-launcher-icon adopt"><PackageOpen size={19} /></span>
          <span><strong>导入项目或恢复备份</strong><small>外部工程、ZIP、MRPack 或本地备份</small></span>
          <ChevronRight size={17} />
        </button>
        {featureActions}
      </div>
        <section className="recent-projects">
          <div className="recent-projects-toolbar">
            <div className="project-library-tabs" role="tablist" aria-label="项目列表" onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
              event.preventDefault()
              const step = event.key === 'ArrowLeft' ? -1 : 1
              const tab = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs[tabs.length - 1] : tabs[(tabs.indexOf(libraryTab) + tabs.length + step) % tabs.length]
              selectLibraryTab(tab)
              event.currentTarget.querySelector<HTMLButtonElement>(`#project-library-${tab}-tab`)?.focus()
            }}>
              <button id="project-library-recent-tab" type="button" role="tab" aria-selected={libraryTab === 'recent'} aria-controls="project-library-recent" tabIndex={libraryTab === 'recent' ? 0 : -1} onClick={() => selectLibraryTab('recent')}>
                最近项目 <span aria-hidden="true">{entries.length}</span>
              </button>
              <button id="project-library-cloud-tab" type="button" role="tab" aria-selected={libraryTab === 'cloud'} aria-controls="project-library-cloud" tabIndex={libraryTab === 'cloud' ? 0 : -1} onClick={() => selectLibraryTab('cloud')}>云端项目</button>
              {visibleLibraries.map(lib => <button key={lib.id} id={`project-library-${lib.id}-tab`} type="button" role="tab" aria-selected={libraryTab === lib.id} aria-controls={`project-library-${lib.id}`} tabIndex={libraryTab === lib.id ? 0 : -1} onClick={() => selectLibraryTab(lib.id)}>{lib.label} <span aria-hidden="true">{counts.sizes[lib.id]}</span></button>)}
            </div>
            {libraryTab === 'recent' && entries.length > 0 ? <label className="project-search"><Search size={15} aria-hidden="true" /><input aria-label="搜索最近项目" placeholder="搜索名称、路径或版本" value={projectQuery} onChange={event => setProjectQuery(event.target.value)} />{projectQuery ? <button type="button" aria-label="清除项目搜索" onClick={() => setProjectQuery('')}><X size={13} /></button> : null}</label> : null}
          </div>
          <div id="project-library-recent" role="tabpanel" aria-labelledby="project-library-recent-tab" tabIndex={0} hidden={libraryTab !== 'recent'}>
          <div className="recent-project-list">
            {libraryTab === 'recent' && filteredProjects.map((recent) => {
              const required = recent.project ? projectStudioRequirement(records, recent.project) : null
              const studioMissing = Boolean(required && features.ready && !required.available)
              return <ProjectListRow name={recent.name} key={recent.path} className={studioMissing ? 'studio-missing' : ''} disabled={Boolean(busy)} renderMenu={() => renderProjectMenu(recent)}>
                <button className="recent-project-main" type="button" disabled={Boolean(busy || (recent.project && (!features.ready || studioMissing)))} title={studioMissing ? `需要下载${required?.name}` : undefined} onClick={() => openEntry(recent)}>
                  <span className="project-launcher-icon project"><Box size={18} /></span>
                  <span><strong>{recent.pinned ? <Pin size={12} aria-label="已置顶" /> : null}{recent.name}
                    {uploadingPath === recent.path ? <span className="recent-project-feature-status" role="status">正在上传…</span> : null}
                    {statusPlugins.flatMap(plugin => {
                      const status = statuses?.[plugin.id]?.[recent.path]
                      return status?.label ? [<span key={plugin.id} className="recent-project-feature-status" data-attention={status.attention || undefined}>{status.label}</span>] : []
                    })}</strong><small title={recent.path}>{recent.path}</small>{studioMissing ? <small className="studio-required-name">需要下载{required?.name}</small> : null}</span>
                  <span className={`recent-project-meta${recent.project ? '' : ' project-path-unavailable'}`}>{recent.project ? `${platformLabel(recent.project.loader)} · ${recent.project.minecraftVersion}` : '路径不可用'}</span>
                </button>
                {studioMissing ? <button className="recent-project-remove" type="button" title={`下载或启用${required?.name}`} aria-label={`下载或启用${required?.name}`} onClick={onManageStudios}><Download size={15} /></button> : null}
              </ProjectListRow>
            })}
            {!filteredProjects.length ? <div className="recent-project-empty"><FolderOpen size={24} strokeWidth={1.4} aria-hidden="true" /><strong>{entries.length ? '没有找到匹配的项目' : '你的项目会出现在这里'}</strong><p>{entries.length ? '试试其他名称、路径或目标版本。' : '新建一个项目，或打开已有作品，继续你的创作。'}</p></div> : null}
          </div>
          </div>
          <div id="project-library-cloud" className="project-library-cloud" role="tabpanel" aria-labelledby="project-library-cloud-tab" tabIndex={0} hidden={libraryTab !== 'cloud'}>
            {cloudVisited ? <Suspense fallback={<p role="status">正在读取云端项目…</p>}>
              <ProjectBackupPanel onOpen={onSelect} active={libraryTab === 'cloud'} refreshToken={cloudRefresh} />
            </Suspense> : null}
          </div>
          {libraries.map(({ id, component: Library }) => <div key={featureAccountKey + id} role="tabpanel" id={`project-library-${id}`} aria-labelledby={`project-library-${id}-tab`} hidden={libraryTab !== id}>
            <Library {...featureContext} visible={libraryTab === id} reportCount={reportCount} />
          </div>)}
          <div className="project-launcher-status" role={status?.error ? 'alert' : 'status'} title={status?.message}>{status?.message}</div>
        </section>
      {locationCheck ? <div className="modal-backdrop" role="presentation" onMouseDown={() => setLocationCheck(null)}><div className="dialog interaction-dialog project-check-dialog" role="dialog" aria-modal="true" aria-label="项目检查结果" onMouseDown={event => event.stopPropagation()} onKeyDown={event => { if (event.key === 'Escape') setLocationCheck(null) }}>
        <div className="dialog-header"><div><h2>{locationCheck.success ? '项目检查通过' : '项目有待处理的问题'}</h2><p>{locationCheck.name} · 本地文件与配置检查</p></div></div>
        {locationCheck.issues.length ? <ul>{locationCheck.issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul> : null}
        <div className="dialog-footer"><button autoFocus className="primary-button" type="button" onClick={() => setLocationCheck(null)}>完成</button></div>
      </div></div> : null}
    </main>
  )
}

function RenameProjectDialog({ project, onClose, onRenamed }: { project: ProjectInfo; onClose: () => void; onRenamed: (project: ProjectInfo) => void }): React.JSX.Element {
  const [name, setName] = useState(project.name)
  const [namespace, setNamespace] = useState(project.namespace)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const rename = async (): Promise<void> => {
    setBusy(true)
    setError('')
    try {
      const renamed = await window.modmind.project.rename({ name, namespace, projectPath: project.path })
      onRenamed(renamed)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    }
  }

  return <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
    <div className="dialog rename-project-dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
      <div className="dialog-header"><div><h2>重命名项目</h2><p>{project.path}</p></div><button className="icon-button" type="button" title="关闭" disabled={busy} onClick={onClose}><X size={17} /></button></div>
      <label className="field-label">项目名称<input autoFocus value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="field-label">命名空间<input value={namespace} onChange={(event) => setNamespace(event.target.value)} /><small>小写字母、数字、下划线</small></label>
      {error ? <div className="inline-error"><CircleAlert size={15} />{error}</div> : null}
      <div className="dialog-footer"><button className="secondary-button" type="button" disabled={busy} onClick={onClose}>取消</button><button className="primary-button" type="button" disabled={busy || !name.trim() || !namespace.trim()} onClick={() => void rename()}>{busy ? <LoaderCircle className="spin" size={16} /> : <Pencil size={16} />}保存重命名</button></div>
    </div>
  </div>
}

function AdoptProjectDialog({
  analysis,
  onClose,
  onAdopted
}: {
  analysis: ExistingProjectAnalysis
  onClose: () => void
  onAdopted: (project: ProjectInfo) => void
}): React.JSX.Element {
  const [form, setForm] = useState({ sourcePath: analysis.sourcePath, ...analysis.inferred })
  const request = useRef<string>()
  const [progress, setProgress] = useState<AdoptionProgress>()
  const [cancelling, setCancelling] = useState(false)
  useEffect(() => {
    if (analysis.copyPreview) return window.modmind.project.onAdoptionProgress(event => {
      if (request.current === event.id) setProgress(event)
    })
  }, [analysis])
  const cancelCopy = async () => {
    if (!request.current) return
    setCancelling(true)
    try { await window.modmind.project.cancelAdoption(request.current) }
    catch (reason) { setError(errorMessage(reason)); setCancelling(false) }
  }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const features = useFeaturePlugins()
  const selected = resolveStudio(studioRecords(features.catalog), form)
  const adoptionDefinition = selected ? { ...selected.definition, creation: selected.definition.creation ? { ...selected.definition.creation, fields: selected.definition.creation.fields.map(field => analysis.minecraftVersions && field.bind === 'minecraftVersion' ? { ...field, type: 'input' as const, source: undefined, options: undefined } : field) } : undefined } : undefined
  const [values, setValues] = useState(() => selected ? studioAdoptionFormValues(selected.definition, analysis) : {})
  const initializedStudio = useRef(selected?.definition.id)
  useEffect(() => {
    if (selected && initializedStudio.current !== selected.definition.id) {
      initializedStudio.current = selected.definition.id
      setValues(studioAdoptionFormValues(selected.definition, analysis))
    }
  }, [selected, analysis])
  const adoptionInput = selected?.definition.creation ? { ...form, ...studioFormInput(selected.definition, values) } : form
  const ready = Boolean(selected?.available && analysis.studio?.available !== false && !analysis.modpack?.blockedReason)
  const kindLabel = analysis.kind === 'complete'
    ? '完整工程'
    : analysis.kind === 'partial'
      ? '残缺源码'
      : analysis.kind === 'modpack'
        ? '整合包实例'
        : 'API 文档'

  const adopt = async (): Promise<void> => {
    if (request.current) return
    if (!adoptionInput.loader) { setError('请先确认目标加载器'); return }
    setBusy(true)
    setError('')
    try {
      const adoptionId = analysis.copyPreview ? crypto.randomUUID() : undefined
      request.current = adoptionId
      setCancelling(false)
      setProgress(adoptionId ? { id: adoptionId, phase: 'checking' } : undefined)
      const project = await window.modmind.project.adoptExisting({ ...adoptionInput, loader: adoptionInput.loader, adoptionId })
      if (project) onAdopted(project)
      else setBusy(false)
    } catch (reason) {
      setError(errorMessage(reason))
      setBusy(false)
    } finally { request.current = undefined; setProgress(undefined) }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={busy ? undefined : onClose}>
      <div className="dialog adopt-dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-header">
          <div><h2>导入外部项目</h2><p>{analysis.sourcePath}</p></div>
          <button className="icon-button" title="关闭" disabled={busy} onClick={onClose}><X size={17} /></button>
        </div>
        <div className="adopt-dialog-content">
        <div className="adopt-detection">
          <span className={`adopt-kind ${analysis.kind}`}>{kindLabel}</span>
          <div><strong>{analysis.fileCount} 个文件</strong><small>{analysis.sourceFileCount} 个源码文件 · {analysis.documentCount} 个文档</small></div>
        </div>
        {analysis.modpack?.loaderVersion && analysis.inferred.loader ? <div className="adapter-note"><PackageOpen size={16} /><p><strong>已识别 Loader 版本</strong><span>{platformLabel(analysis.inferred.loader)} {analysis.modpack.loaderVersion}</span></p></div> : null}
        <div className="adopt-reasons">{analysis.reasons.map((reason) => <p key={reason}>{reason}</p>)}</div>
        <div className="adopt-fields">
          {adoptionDefinition?.creation ? <StudioFields definition={adoptionDefinition} values={values} onChange={setValues} disabled={busy || !ready} lockedBindings={analysis.kind === 'complete' && analysis.inferred.loader ? ['loader'] : []} versionCandidates={analysis.minecraftVersions} preserveEmptyLoader /> : <label className="field-label">项目名称<input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>}
          <label className="field-label">命名空间<input value={form.namespace} onChange={(event) => setForm({ ...form, namespace: event.target.value })} /></label>
        </div>
        {!ready ? <div className="inline-error" role="status">{analysis.modpack?.blockedReason ?? `需要下载或启用${analysis.studio?.name ?? selected?.definition.name ?? '对应工作台'}`}</div> : null}
        {analysis.detectedFiles.length ? <div className="adopt-files"><span>检测到的关键文件</span><code>{analysis.detectedFiles.slice(0, 8).join('\n')}</code></div> : null}
        {error ? <div className="inline-error"><CircleAlert size={15} />{error}</div> : null}
        </div>
        <div className="dialog-footer">
          {busy && progress && <span role="status">{progress.phase === 'copying' ? '正在复制 ' + progress.files + '/' + progress.totalFiles : progress.phase === 'finishing' ? '正在完成导入' : '正在检查项目'}</span>}
          <button className="secondary-button" disabled={busy && (!request.current || cancelling || progress?.phase === 'finishing')} onClick={busy ? () => void cancelCopy() : onClose}>{cancelling && busy ? '正在取消…' : '取消'}</button>
          <button className="primary-button" disabled={busy || !ready || !adoptionInput.loader || !adoptionInput.name?.trim() || !form.namespace.trim() || analysis.minecraftVersions !== undefined && !adoptionInput.minecraftVersion?.trim()} onClick={() => void adopt()}>
            {busy ? <LoaderCircle className="spin" size={16} /> : <PackageOpen size={16} />}{analysis.kind === 'complete' ? '导入此项目' : analysis.kind === 'modpack' ? '导入此整合包' : '创建项目并导入'}
          </button>
        </div>
      </div>
    </div>
  )
}


function ExistingImportPicker({ onClose, onSelect }: { onClose: () => void; onSelect: (sourceType: 'folder' | 'zip' | 'backup') => void }): React.JSX.Element {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <div className="dialog import-picker-dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <div className="dialog-header">
          <div><h2>导入项目或恢复备份</h2></div>
          <button className="icon-button" title="关闭" onClick={onClose}><X size={17} /></button>
        </div>
        <div className="import-picker-options">
          <button className="project-launcher-action" type="button" onClick={() => onSelect('folder')}>
            <span className="project-launcher-icon open"><FolderOpen size={19} /></span>
            <span><strong>项目文件夹</strong></span>
            <ChevronRight size={17} />
          </button>
          <button className="project-launcher-action archive-picker-action" type="button" onClick={() => onSelect('zip')}>
            <span className="project-launcher-icon adopt"><PackageOpen size={19} /></span>
            <span><strong>压缩包</strong><small>ZIP、MRPack</small></span>
            <ChevronRight size={17} />
          </button>
          <button className="project-launcher-action" type="button" onClick={() => onSelect('backup')}>
            <span className="project-launcher-icon adopt"><Archive size={19} /></span>
            <span><strong>恢复 ModMind 项目备份</strong></span>
            <ChevronRight size={17} />
          </button>
        </div>
      </div>
    </div>
  )
}

function ProjectInspectionDialog({ kind, progress, error, onClose, onRetry }: {
  kind: 'project' | 'mod'
  progress?: ExistingProjectInspectionProgress | null
  error?: string
  onClose?: () => void
  onRetry?: () => void
}): React.JSX.Element {
  const title = kind === 'mod' ? '接管模组或插件' : '导入外部项目'
  const phase = progress?.phase === 'extracting' ? '正在解压项目' : '正在识别项目'
  const detail = progress?.sourceName ?? (kind === 'mod' ? '正在读取 JAR 描述文件、识别模组或插件平台' : '正在读取项目')
  const percent = progress?.phase === 'extracting' ? progress.percent : undefined
  return (
    <div className="modal-backdrop" role="presentation">
      <div className="dialog adopt-dialog inspection-dialog" role="dialog" aria-modal="true" aria-busy={!error}>
        <div className="dialog-header">
          <div><h2>{title}</h2></div>
        </div>
        <div className={`inspection-status${error ? ' failed' : ''}`} role={error ? 'alert' : 'status'}>
          {error ? <CircleAlert size={22} /> : <LoaderCircle className="spin" size={22} />}
          <div><strong>{error ? '识别失败' : kind === 'mod' ? '正在识别 JAR' : phase}</strong><span>{error || detail}</span></div>
        </div>
        {kind === 'project' && !error ? <div className="inspection-progress">
          {percent !== undefined ? <div className="inspection-progress-heading"><span>解压进度</span><strong>{percent}%</strong></div> : null}
          <div className={`inspection-progress-track${percent === undefined ? ' indeterminate' : ''}`} role="progressbar" aria-label={phase} aria-valuemin={percent === undefined ? undefined : 0} aria-valuemax={percent === undefined ? undefined : 100} aria-valuenow={percent}>
            <span style={percent === undefined ? undefined : { width: `${percent}%` }} />
          </div>
        </div> : null}
        {error ? <div className="dialog-footer"><button className="secondary-button" onClick={onClose}>关闭</button><button className="primary-button" onClick={onRetry}><RotateCcw size={16} />重新选择</button></div> : null}
      </div>
    </div>
  )
}

/** 回退/编辑重发时只保留「用户提问 + AI 最终回答」，清掉工具步骤、进行中/中断残留等半处理中间态。 */
function isFinalInspirationMessage(message: InspirationChatMessage): boolean {
  if (message.onboarding) return true
  return message.role === 'user' || (message.role === 'assistant' && !message.kind && message.phase !== 'commentary' && message.isFinal !== false && message.status === 'completed')
}

function dedupeInspirationMessages(messages: InspirationChatMessage[]): InspirationChatMessage[] {
  const artifactOnly = new Map(messages.filter(message => message.id && message.inspirationArtifact && !message.content.trim()).map(message => [message.id, message]))
  const combined = new Set<string | undefined>()
  for (const message of messages) {
    const artifact = artifactOnly.get(message.id)
    if (artifact && message.turnId === artifact.turnId && message.isFinal && message.content.trim()) combined.add(message.id)
  }
  return messages.reduce<InspirationChatMessage[]>((result, stored) => {
    const artifact = combined.has(stored.id) ? artifactOnly.get(stored.id) : undefined
    if (artifact === stored) return result
    const message = artifact && stored.isFinal ? { ...artifact, ...stored,
      inspirationArtifact: stored.inspirationArtifact ?? artifact.inspirationArtifact,
      promptEdit: stored.promptEdit ?? artifact.promptEdit } : stored
    if (message.inspirationArtifact) {
      result.push(message)
      return result
    }
    if (message.onboarding || message.phase === 'commentary' || message.itemId || message.streamId || message.role !== 'assistant' || message.kind) {
      result.push(message)
      return result
    }
    if (!message.content.trim()) return result
    let targetIndex = -1
    for (let index = result.length - 1; index >= 0; index -= 1) {
      const candidate = result[index]
      if (candidate.role === 'user') break
      if (candidate.role === 'assistant' && !candidate.kind) {
        targetIndex = index
        break
      }
    }
    if (targetIndex < 0) {
      result.push(message)
      return result
    }
    const existing = result[targetIndex]
    if (!existing.content.includes(message.content) && !message.content.includes(existing.content)) {
      result.push(message)
      return result
    }
    result[targetIndex] = {
      ...existing,
      ...message,
      content: message.content.length >= existing.content.length ? message.content : existing.content,
      status: message.status === 'error' || message.status === 'cancelled' ? message.status : message.isFinal ? message.status : existing.status,
      isFinal: message.isFinal ?? existing.isFinal
    }
    return result
  }, [])
}

function ensureConversationProjection(...args: Parameters<ModMindApi['conversations']['create']>): ReturnType<ModMindApi['conversations']['create']> {
  const api = window.modmind.conversations
  return (api.ensureProjection ?? api.create)(...args)
}

function saveConversationProjection(...args: Parameters<ModMindApi['conversations']['saveView']>): ReturnType<ModMindApi['conversations']['saveView']> {
  const api = window.modmind.conversations
  return (api.saveProjection ?? api.saveView)(...args)
}

const EMPTY_INSPIRATION_MODELS: AiModelInfo[] = []

export function InspirationWorkspace({ project, visible, deviceState, codingBackend, aiDefaults, externalAgents, activeProfileId, codexProfiles, defaultModels = EMPTY_INSPIRATION_MODELS, defaultProviders, catalogLoading, managedModel, sidebarRequest, sidebarChange, conversationRail, onSelected, onBusyChange, onConnectionRequired, onSendToCoding, onOpenProjectKnowledge, composerActions, mokoIntro }: {
  project: ProjectInfo
  visible: boolean
  deviceState: DeviceConnectionState
  codingBackend: AgentSettings['codingBackend']
  aiDefaults?: BeginnerAiPreferences
  activeProfileId?: string
  codexProfiles?: AgentSettings['codexProfiles']
  externalAgents?: AgentSettings['externalAgents']
  defaultModels?: AiModelInfo[]
  catalogLoading?: boolean
  defaultProviders?: CatalogProvider[]
  managedModel?: Omit<WorkbenchModelChoices, 'onTierChange'>
  onSelected?: (selection: {path:string; id:string}) => void
  sidebarRequest?: { project: string; id?: string }
  sidebarChange?: import('../../shared/types').ConversationSummary
  conversationRail?: ConversationRailControl
  onBusyChange: (busy: boolean) => void
  onConnectionRequired: () => void
  onSendToCoding: (prompt: string) => Promise<void>
  onOpenProjectKnowledge: (content?: string) => void
  composerActions?: ReactNode
  mokoIntro?: {
    conversationId: string
    active: boolean
    goalName?: string
    taskName?: string
    starters?: readonly string[]
    aiReady: boolean
    handoffTipPending?: boolean
    onDismissHandoffTip: () => void
    onOpenAccount: () => void
    onOpenCustomApi: () => void
    onPrepared: () => void
    onComplete: () => void
  }
}): React.JSX.Element {
  const { confirm: confirmMessageAction, dialog: messageActionDialog } = useConfirmDialog()
  const { prompt: promptConversationName, dialog: conversationNameDialog } = usePromptDialog()
  const [conversations, setConversations] = useState<InspirationConversation[]>([])
  const [historyPreview, setHistoryPreview] = useState<HistoryPreviewTarget>()
  const [activeConversationId, setActiveConversationId] = useState('')
  const activeInspirationConversationIdRef = useRef(activeConversationId)
  activeInspirationConversationIdRef.current = activeConversationId
  const historyMutations = useRef(new Set<string>())
  const [, refreshPending] = useState(0)
  const historyBusy = historyMutations.current.has(activeConversationId)
  const setHistoryBusy = (busy: boolean, id = activeConversationId): void => {
    if (busy) historyMutations.current.add(id)
    else historyMutations.current.delete(id)
    refreshPending(value => value + 1)
  }
  const [mokoInputConversation, setMokoInputConversation] = useState('')
  const [hydrated, setHydrated] = useState(false)
  const [historyLoadError, setHistoryLoadError] = useState('')
  const [historyLoadRetry, setHistoryLoadRetry] = useState(0)
  const durableMessagesRef = useRef(new WeakSet<InspirationChatMessage[]>())
  const savingMessagesRef = useRef(new WeakSet<InspirationChatMessage[]>())
  const loadedInspirationIndexRef = useRef('')
  const [draft, setDraft] = useState('')
  const [promptDrafts, setPromptDrafts] = useState(() => new Map<string, Map<string, string>>())
  const [attachments, setAttachments] = useState<AiAttachment[]>([])
  const localRuns = useRef(new Map<string, { sessionId: string; stopping: boolean; answered: boolean }>())
  const [, updateRuns] = useState(0)
  const steeringInspiration = useRef(false)
  const currentRun = localRuns.current.get(activeConversationId)
  const busy = Boolean(currentRun)
  const composerDrafts = useRef(new Map<string, { text: string; attachments: AiAttachment[] }>())
  function switchComposer(id: string): void {
    if (draft || attachments.length) composerDrafts.current.set(activeConversationId, { text: draft, attachments })
    else composerDrafts.current.delete(activeConversationId)
    setDraft(composerDrafts.current.get(id)?.text ?? '')
    setAttachments(composerDrafts.current.get(id)?.attachments ?? [])
  }
  const inspirationCacheScopeRef = useRef({ visible, busy, activeConversationId })
  inspirationCacheScopeRef.current = { visible, busy, activeConversationId }
  const [aiOverride, setAiOverride, effort, chooseEffort, hasPinnedAiSelection] = useSurfaceAiSelection('inspiration', project.path, activeConversationId)
  const managedTier = hasPinnedAiSelection ? aiOverride?.managedTier : managedModel?.tier
  const managedTierRef = useRef(managedTier)
  managedTierRef.current = managedTier
  const defaultBackend = managedTier ? 'quota' : codingBackend
  const activeAiOverride = hasPinnedAiSelection || (!managedTier && aiOverride?.backend === defaultBackend) ? aiOverride : undefined
  const managedInspirationModel = managedModel && { ...managedModel, tier: managedTier, onTierChange: async (tier: WorkbenchTier) => {
    modelSwitches.current.delete(activeConversationId)
    setAiOverride({ backend: 'quota', managedTier: tier, model: tier, reasoningLevel: DEFAULT_REASONING_EFFORT })
    managedTierRef.current = tier
    setAiScanMessage('')
    return true
  } }
  const baseSelection = activeAiOverride ?? defaultAiSelection(defaultBackend, aiDefaults ?? { model: '', reasoningLevel: DEFAULT_REASONING_EFFORT, fastMode: false }, externalAgents)
  const effortOptions = baseSelection.backend === 'quota' ? aiDefaults?.reasoningEffortOptions
    : codexProfileReasoningOptions(baseSelection.codexProfileId, activeProfileId, externalAgents, codexProfiles)
  const aiSelection = applyConversationEffort(baseSelection.backend === 'codex' && !baseSelection.codexProfileId && activeProfileId ? { ...baseSelection, codexProfileId: activeProfileId } : baseSelection, effort, effortOptions)
  const aiAllowedEfforts = selectedReasoningEfforts(aiSelection.model, effortOptions)
  const [independentModels, setIndependentModels] = useState<{ backend: string; models: AiModelInfo[]; providers?: CatalogProvider[] }>({ backend: '', models: [] })
  const aiModels = independentModels.backend === 'quota' ? independentModels.models : defaultModels
  const aiProviders = independentModels.backend === 'quota' ? independentModels.providers : defaultProviders
  const [aiScanMessage, setAiScanMessage] = useState('')
  useEffect(() => setAiScanMessage(''), [activeConversationId])
  useLiveAiSelection(aiSelection, project.path, 'inspiration', activeConversationId, setAiScanMessage, !managedTier)
  useEffect(() => {
    const reset = (): void => setAiScanMessage('')
    window.addEventListener('modmind-ai-defaults-applied', reset)
    return () => window.removeEventListener('modmind-ai-defaults-applied', reset)
  }, [])
  const [aiModelScanning, setAiModelScanning] = useState(false)
  const inspirationDiscoveryRef = useRef(false)
  const [pendingCatalogReads, setPendingCatalogReads] = useState(0)
  const modelSwitches = useRef(new Map<string, { ready: Promise<typeof aiSelection | undefined>; waiting?: symbol }>())
  const aiModelSwitching = modelSwitches.current.has(activeConversationId)
  const selectInspirationModel = async (model: string, option?: QuotaModelSelection & ComposerModelRoute): Promise<boolean> => {
    if (historyBusy) return false
    if (option?.codexProfileId) {
      modelSwitches.current.delete(activeConversationId)
      managedTierRef.current = undefined
      setAiOverride({ backend: 'codex', codexProfileId: option.codexProfileId, model, reasoningLevel: DEFAULT_REASONING_EFFORT })
      setAiScanMessage('')
      return true
    }
    const id = activeConversationId
    const previous = modelSwitches.current.get(id)
    const change = { ready: Promise.resolve<typeof aiSelection | undefined>(undefined) }
    modelSwitches.current.set(id, change)
    refreshPending(value => value + 1)
    change.ready = Promise.resolve(previous?.ready).then(async () => {
      if (modelSwitches.current.get(id) !== change) return
      try {
        const select = () => window.modmind.device.selectModel(model, { ...option, scope: 'inspiration' }, { projectPath: project.path, conversationId: id })
        let result = await select()
        if (result.status !== 'ok' && /另一个界面正在切换模型|正在切换模型/.test(result.message)) {
          await new Promise(resolve => setTimeout(resolve, 1200))
          result = await select()
        }
        if (result.status !== 'ok') throw new Error(result.message)
        if (modelSwitches.current.get(id) !== change) return
        setIndependentModels({ backend: 'quota', models: result.catalog.models, providers: result.catalog.providers })
        const next = { backend: 'quota' as const, ...(result.selection ?? { model, reasoningLevel: DEFAULT_REASONING_EFFORT, account: option?.account, billing: option?.billing, group: option?.group }) }
        managedTierRef.current = undefined
        setAiOverride(next)
        if (activeInspirationConversationIdRef.current === id) setAiScanMessage('')
        return next
      } catch (error) {
        if (activeInspirationConversationIdRef.current === id) setAiScanMessage(modelCatalogFailure(aiFailureMessage(error)))
      }
    }).finally(() => {
      if (modelSwitches.current.get(id) === change) modelSwitches.current.delete(id)
      refreshPending(value => value + 1)
    })
    return Boolean(await change.ready)
  }
  const scanInspirationAi = async (refresh = false): Promise<void> => {
    if (!window.modmind.inspiration?.listModels || inspirationDiscoveryRef.current) return
    if (refresh) { inspirationDiscoveryRef.current = true; setAiModelScanning(true); setAiScanMessage('正在读取模型列表…') }
    const backend = 'quota'
    if (deviceState.status !== 'connected') { inspirationDiscoveryRef.current = false; setAiModelScanning(false); setAiScanMessage(''); return }
    setPendingCatalogReads(count => count + 1)
    try {
      const catalog = backend === 'quota' && deviceState.provider !== 'custom' ? await loadQuotaModelCatalog(saved => {
        setIndependentModels({ backend, models: saved.models, providers: saved.providers })
      }, refresh) : undefined
      const models = catalog?.models ?? await window.modmind.inspiration.listModels(backend)
      setIndependentModels({ backend, models, providers: catalog?.providers }); setAiScanMessage('')
    }
    catch (error) { setAiScanMessage(aiFailureMessage(error)) }
    finally {
      setPendingCatalogReads(count => count - 1)
      if (refresh) { inspirationDiscoveryRef.current = false; setAiModelScanning(false) }
    }
  }
  useEffect(() => { if (visible) void scanInspirationAi() }, [visible, deviceState.status, defaultModels, defaultProviders])
  const attachmentInput = useAiAttachments({ attachments, onChange: setAttachments, projectPath: project.path, conversationId: activeConversationId, disabled: historyBusy || !visible || !hydrated })
  const [persistenceWarning, setPersistenceWarning] = useState('')
  const [attachmentReplayWarning, setAttachmentReplayWarning] = useState('')
  const sendTokenRef = useRef(0)

  const initialInspirationSavesRef = useRef(new Map<string, Promise<void>>())
  const inspirationAttachmentRestoreTokenRef = useRef(0)
  const sessionResetConversationIdsRef = useRef(new Set<string>())
  const conversationGenerationRef = useRef(new Map<string, number>())
  const remoteInspirationSequenceRef = useRef<{ conversationId: string; generation: number; sequence: number } | null>(null)


  const storageKey = `modmind-inspiration:${project.path}`
  const [features, changeFeatures] = useConversationFeatures('modmind-inspiration-features:' + project.path, project.path, activeConversationId, readInspirationFeatures)
  const [evidenceHref, setEvidenceHref] = useState('')
  useEffect(() => setEvidenceHref(''), [project.path, activeConversationId])

  const activeInspirationConversation = conversations.find((conversation) => conversation.id === activeConversationId)
  const messages = activeInspirationConversation?.messages ?? []
  const inspirationUsage = useMemo(() => latestContextUsage(messages, aiSelection), [messages, aiSelection.model, aiSelection.backend])
  const inspirationRows = useMemo(() => buildInspirationRows(messages), [messages])
  const visibleInspirationRows = inspirationRows
  const latestInspirationMessageIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'user' || !messages[i].kind && messages[i].isFinal === true) return i
    }
    return -1
  }, [messages])

  const updateConversationMessages = (conversationId: string, updater: (messages: InspirationChatMessage[]) => InspirationChatMessage[]): void => {
    if (!conversationId) return
    setConversations((current) => sortInspirationConversations(current.map((conversation) => {
      if (conversation.id !== conversationId) return conversation
      const messages = updater(conversation.messages)
      return messages === conversation.messages ? conversation : { ...conversation, messages, title: conversation.titleSource ? conversation.title : inspirationConversationTitle(conversation.title, messages), updatedAt: new Date().toISOString() }
    })))
  }

  const changePromptDraft = (id: string, text: string | undefined): void => {
    setPromptDrafts(current => {
      const drafts = new Map(current.get(activeConversationId))
      if (text === undefined) drafts.delete(id)
      else drafts.set(id, text)
      const next = new Map(current)
      if (drafts.size) next.set(activeConversationId, drafts)
      else next.delete(activeConversationId)
      return next
    })
  }

  const clearPromptDrafts = (conversationId: string, retainedIds: string[] = []): void => {
    setPromptDrafts(current => {
      const previous = current.get(conversationId)
      if (!previous) return current
      const retained = new Set(retainedIds)
      const drafts = new Map([...previous].filter(([id]) => retained.has(id)))
      const next = new Map(current)
      if (drafts.size) next.set(conversationId, drafts)
      else next.delete(conversationId)
      return next
    })
  }

  const [pendingEditTarget, setPendingEditTarget] = useState<{ conversationId: string; messageIndex: number } | null>(null)
  const editInspirationMessage = async (messageIndex: number, content: string): Promise<void> => {
    if (historyMutations.current.has(activeConversationId)) return
    const conversationId = activeConversationId
    const restoreToken = ++inspirationAttachmentRestoreTokenRef.current
    const replay = messages[messageIndex]?.replay
    setDraft(replay?.prompt ?? content)
    setAttachments([])
    setAttachmentReplayWarning('')
    setPendingEditTarget({ conversationId, messageIndex })
    const replayAttachments = replay?.attachments ?? []
    if (!replayAttachments.length) return
    try {
      const restored = await window.modmind.ai.validateAttachments(replayAttachments, project.path)
      if (activeInspirationConversationIdRef.current !== conversationId || inspirationAttachmentRestoreTokenRef.current !== restoreToken) return
      setAttachments(restored)
      if (restored.length !== replayAttachments.length) {
        setAttachmentReplayWarning(`原消息的 ${replayAttachments.length - restored.length} 个附件已不存在；发送时会使用其余附件和已保存的文字上下文`)
      }
    } catch (error) {
      if (activeInspirationConversationIdRef.current !== conversationId || inspirationAttachmentRestoreTokenRef.current !== restoreToken) return
      setAttachmentReplayWarning(`附件恢复失败：${errorMessage(error)}；仍可按已保存的文字上下文发送`)
    }
  }
  const mutateInspirationHistory = async (action: () => Promise<void>, id = activeConversationId): Promise<void> => {
    if (localRuns.current.has(id) || !hydrated || historyMutations.current.has(id)) return
    setHistoryBusy(true, id)
    try { await action() }
    catch (error) { setPersistenceWarning(`未能完成删除，请重试：${errorMessage(error)}`) }
    finally { setHistoryBusy(false, id) }
  }

  const replaceInspirationMessages = async (nextMessages: InspirationChatMessage[]): Promise<void> => {
    const generation = conversationGenerationRef.current.get(activeConversationId)
    if (generation === undefined) throw new Error('对话尚未保存，请重新载入后重试')
    const document = await window.modmind.conversations.replaceView(project.path, activeConversationId, generation, { messages: nextMessages })
    clearPromptDrafts(activeConversationId, buildInspirationRows(nextMessages).map(row => row.id))
    conversationGenerationRef.current.set(document.id, document.generation)
    sessionResetConversationIdsRef.current.add(document.id)
    setConversations(current => current.map(entry => entry.id === document.id
      ? { ...entry, updatedAt: document.updatedAt, messages: document.view.messages ?? [] } : entry))
    if (activeInspirationConversationIdRef.current !== document.id) return
    inspirationAttachmentRestoreTokenRef.current += 1
    setPendingEditTarget(null)
    setDraft('')
    setAttachments([])
    setAttachmentReplayWarning('')
  }

  const deleteInspirationMessage = (messageIndex: number): Promise<void> => mutateInspirationHistory(async () => {
    if (!await confirmMessageAction({
      title: '删除这轮对话？',
      message: '相关的提问、分析步骤和回答会一起删除，此操作无法撤销。',
      confirmLabel: '删除对话',
      cancelLabel: '保留对话',
      tone: 'danger',
      actionIcon: 'delete'
    })) return
    await replaceInspirationMessages(deleteInspirationTimelineItem(messages, messageIndex))
  })
  const rewindInspirationTo = (messageIndex: number): Promise<void> => mutateInspirationHistory(async () => {
    const selected = messages[messageIndex]
    if (!selected || !await confirmMessageAction({
      title: '截断后续对话？',
      message: selected.role === 'user' ? '这条提问及其后的内容会被移除。' : '这条回答会保留，其后的内容会被移除。',
      confirmLabel: '截断对话',
      cancelLabel: '保留全部',
      tone: 'danger',
      actionIcon: 'restore'
    })) return
    await replaceInspirationMessages(rewindInspirationTimelineTo(messages, messageIndex))
  })

  const deletingInspirationIds = useRef(new Set<string>())
  const latestInspirationList = useRef(conversations)
  latestInspirationList.current = conversations
  const deleteInspirationConversation = (conversationId: string): Promise<void> => mutateInspirationHistory(async () => {
    const selected = conversations.find(entry => entry.id === conversationId)
    if (!selected || !await confirmMessageAction({
      title: '删除历史对话？', message: `“${selected.title}”中的全部提问、分析步骤和回答会被删除，此操作无法撤销。`,
      confirmLabel: '删除对话', cancelLabel: '保留对话', tone: 'danger', actionIcon: 'delete'
    })) return
    deletingInspirationIds.current.add(conversationId)
    try {
      const remaining = latestInspirationList.current.filter(entry => !deletingInspirationIds.current.has(entry.id))
      let blankId: string | undefined
      if (!remaining.length) {
        // Keep an authoritative empty conversation before deleting the last one,
        // so a crash cannot re-import stale browser history on the next launch.
        const blank = await ensureConversationProjection(project.path, { surface: 'inspiration', title: '新想法 1', view: { messages: [] } })
        blankId = blank.id
        conversationGenerationRef.current.set(blank.id, blank.generation)
        remaining.push({ id: blank.id, title: blank.title, updatedAt: blank.updatedAt, messages: [] })
      }
      try { await window.modmind.conversations.delete(project.path, conversationId) }
      catch (error) {
        if (blankId) {
          await window.modmind.conversations.delete(project.path, blankId).catch(() => undefined)
          conversationGenerationRef.current.delete(blankId)
        }
        throw error
      }
      conversationGenerationRef.current.delete(conversationId)
      clearPromptDrafts(conversationId)
      sessionResetConversationIdsRef.current.delete(conversationId)
      const blank = remaining.find(entry => entry.id === blankId)
      setConversations(current => [...current.filter(entry => entry.id !== conversationId && entry.id !== blankId), ...(blank ? [blank] : [])])
      if (activeInspirationConversationIdRef.current === conversationId) {
        const activeId = remaining[0].id
        setActiveConversationId(activeId)
        inspirationAttachmentRestoreTokenRef.current += 1
        activeInspirationConversationIdRef.current = activeId
        setPendingEditTarget(null)
        setDraft('')
        setAttachments([])
        setAttachmentReplayWarning('')
      }
    } finally { deletingInspirationIds.current.delete(conversationId) }
  }, conversationId)

  const renameInspirationConversation = async (conversationId: string): Promise<void> => {
    const selected = conversations.find(entry => entry.id === conversationId)
    if (!selected) return
    const title = await promptConversationName({ title: '重命名对话', inputLabel: '对话名称', value: selected.title, confirmLabel: '保存名称' })
    if (title === null) return
    try {
      const document = await ensureConversationProjection(project.path, { id: conversationId, surface: 'inspiration', title: selected.title, titleSource: selected.titleSource, view: { messages: selected.messages } })
      conversationGenerationRef.current.set(conversationId, document.generation)
      const renamed = await window.modmind.conversations.rename(project.path, conversationId, title)
      setConversations(current => current.map(entry => entry.id === conversationId ? { ...entry, title: renamed.title, titleSource: 'manual' } : entry))
    } catch (error) { setPersistenceWarning(`重命名失败：${errorMessage(error)}`) }
  }

  const toggleInspirationPin = async (conversationId: string): Promise<void> => {
    const selected = conversations.find(entry => entry.id === conversationId)
    if (!selected) return
    try {
      await ensureConversationProjection(project.path, { id: conversationId, surface: 'inspiration', title: selected.title, titleSource: selected.titleSource, view: { messages: selected.messages } })
      const updated = await window.modmind.conversations.pin(project.path, conversationId, !selected.pinned)
      setConversations(current => sortInspirationConversations(current.map(entry => entry.id === conversationId ? { ...entry, pinned: updated.pinned } : entry)))
    } catch (error) { setPersistenceWarning(`置顶状态保存失败：${errorMessage(error)}`) }
  }

  const receiveRemoteInspirationRecord = (record: ConversationEventRecord): void => {
    const generation = conversationGenerationRef.current.get(record.conversationId)
    if (generation !== undefined && record.generation !== generation) return
    if (record.conversationId === activeInspirationConversationIdRef.current) {
      const previous = remoteInspirationSequenceRef.current
      remoteInspirationSequenceRef.current = { conversationId: record.conversationId, generation: record.generation,
        sequence: previous?.conversationId === record.conversationId && previous.generation === record.generation
          ? Math.max(previous.sequence, record.sequence) : record.sequence }
    }
    setConversations(current => {
      const existing = current.find(entry => entry.id === record.conversationId)
      if (!existing) {
        if (record.kind !== 'user') return current
        const messages = replayInspirationEvents([], [record])
        return sortInspirationConversations([...current, { id: record.conversationId,
          title: inspirationConversationTitle('', messages), updatedAt: record.time, messages: [], messagesLoaded: false }])
      }
      if (existing.messagesLoaded === false) return current
      const messages = replayInspirationEvents(existing.messages, [record])
      return sortInspirationConversations(current.map(entry => entry === existing ? { ...entry, messages,
        title: entry.titleSource ? entry.title : inspirationConversationTitle(entry.title, messages), updatedAt: record.time } : entry))
    })
  }

  useEffect(() => window.modmind.conversations.onRemoteUser?.(({ projectPath, surface, record }) => {
    if (surface !== 'inspiration' || normalizeProjectPath(projectPath) !== normalizeProjectPath(project.path)) return
    receiveRemoteInspirationRecord(record)
  }), [project.path])

  useEffect(() => window.modmind.conversations.onTitleUpdated?.(({ projectPath, conversationId, surface, title, titleSource }) => {
    if (surface === 'workspace' || normalizeProjectPath(projectPath) !== normalizeProjectPath(project.path)) return
    setConversations(current => current.map(entry => entry.id === conversationId && entry.titleSource !== 'manual'
      ? { ...entry, title, titleSource } : entry))
  }), [project.path])

  useEffect(() => {
    return window.modmind.ai.onProgress((event) => {
      if (event.projectPath && normalizeProjectPath(event.projectPath) !== normalizeProjectPath(project.path)) return
      if (event.sessionId?.startsWith('inspiration-link-')) {
        if (event.conversationId && event.turnId && event.generation !== undefined && event.sequence !== undefined && event.eventId) {
          receiveRemoteInspirationRecord({ conversationId: event.conversationId, turnId: event.turnId, generation: event.generation,
            sequence: event.sequence, eventId: event.eventId, kind: 'progress', time: event.time, payload: event })
        }
        return
      }
      const owner = event.conversationId
      const run = owner && localRuns.current.get(owner)
      if (!owner || !run || run.stopping || run.sessionId !== event.sessionId) return
      const expectedGeneration = conversationGenerationRef.current.get(owner)
      if (event.generation !== undefined && expectedGeneration !== undefined && event.generation !== expectedGeneration) return
      updateConversationMessages(owner, current => upsertInspirationProgress(current, event))
    })
  }, [project.path])

  useEffect(() => {
    return window.modmind.ai.onOutput((event) => {
      if (event.projectPath && normalizeProjectPath(event.projectPath) !== normalizeProjectPath(project.path)) return
      if (event.sessionId?.startsWith('inspiration-link-')) {
        if (event.conversationId && event.turnId && event.generation !== undefined && event.sequence !== undefined && event.eventId) {
          receiveRemoteInspirationRecord({ conversationId: event.conversationId, turnId: event.turnId, generation: event.generation,
            sequence: event.sequence, eventId: event.eventId, kind: 'output', time: event.time, payload: event })
        }
        return
      }
      const conversationId = event.conversationId
      const run = conversationId && localRuns.current.get(conversationId)
      if (!conversationId || !run || run.stopping || run.sessionId !== event.sessionId || (event.kind !== 'delta' && event.kind !== 'usage' && event.kind !== 'reasoning' && !event.inspirationArtifact && !event.content.trim())) return
      const expectedGeneration = conversationGenerationRef.current.get(conversationId)
      if (event.generation !== undefined && expectedGeneration !== undefined && event.generation !== expectedGeneration) return
      const sessionId = event.sessionId
      if (event.kind !== 'usage' && event.kind !== 'reasoning') updateConversationMessages(conversationId, current => settleInspirationProgress(current, sessionId))
      if (event.usage) updateConversationMessages(conversationId, current => {
        const reverseIndex = [...current].reverse().findIndex(message => message.sessionId === sessionId && isInspirationAnswerSlot(message))
        const index = reverseIndex < 0 ? -1 : current.length - 1 - reverseIndex
        return current.map((message, i) => i === index ? { ...message, usage: mergeContextUsage(latestContextUsage(current), event.usage) } : message)
      })
      if (event.kind === 'reasoning') {
        updateConversationMessages(conversationId, current => upsertInspirationReasoning(current, event))
        return
      }
      if (event.inspirationArtifact) {
        updateConversationMessages(conversationId, current => applyInspirationArtifact(current, event))
        return
      }
      if (event.activity) { updateConversationMessages(conversationId, current => upsertInspirationActivity(current, event)); return }
      if (event.kind === 'answer' || event.terminal) updateConversationMessages(conversationId, current => settleInspirationActivities(current, sessionId))
      if (event.kind === 'usage') return
      if (event.notice && event.terminal !== true && (event.kind === 'warning' || event.kind === 'retry')) {
        updateConversationMessages(conversationId, current => upsertInspirationNotice(current, event))
        return
      }
      if (event.terminal === true && (event.kind === 'warning' || event.kind === 'error')) {
        updateConversationMessages(conversationId, current => settleInspirationFailure(current, sessionId, event.content).map(message =>
          message.sessionId === sessionId && message.isFinal && message.content === event.content
            ? { ...message, notice: event.notice, status: event.kind === 'error' ? 'error' : ['context-stall', 'quota-charge-anomaly'].includes(event.notice?.key ?? '') ? 'warning' : 'cancelled' }
            : message))
        return
      }
      const step = (content: string, status: 'completed' | 'warning' | 'error' = 'completed'): InspirationChatMessage => ({
        role: 'assistant', kind: 'tool', id: event.eventId ?? `inspiration-step-${Date.now()}-${crypto.randomUUID()}`,
        turnId: event.turnId, sequence: event.sequence, content, timing: event.timing, time: event.time, status, isFinal: false, sessionId
      })
      const appendUniqueStep = (items: InspirationChatMessage[], item: InspirationChatMessage): InspirationChatMessage[] => {
        const previous = items.at(-1)
        return previous?.kind === 'tool' && previous.content.trim() === item.content.trim() ? items : [...items, item]
      }
      const appendLifecycleStep = (content: string, status: 'completed' | 'warning' | 'error' = 'completed'): void => {
        updateConversationMessages(conversationId, (current) => {
          const reverseIndex = [...current].reverse().findIndex(message => isInspirationAnswerSlot(message) && message.status === 'streaming' && message.sessionId === sessionId)
          if (reverseIndex < 0) return appendUniqueStep(current, step(content, status))
          const target = current.length - 1 - reverseIndex
          const streaming = current[target]
          let before = current.slice(0, target)
          if (streaming.content.trim() && !isInspirationProtocol(streaming.content)) before = [...before, { ...streaming, id: `${streaming.id}:progress:${event.eventId ?? event.sequence ?? current.length}`, phase: 'commentary', status: 'completed', isFinal: false, inspirationArtifact: undefined, promptEdit: undefined }]
          before = appendUniqueStep(before, step(content, status))
          return [...before, { ...streaming, content: '' }, ...current.slice(target + 1)]
        })
      }
      if (event.kind === 'delta' || event.kind === 'response' || event.kind === 'answer') {
        if (event.kind === 'answer' && !event.content.trim()) {
          updateConversationMessages(conversationId, current => settleInspirationFailure(current, sessionId, '本轮未返回完整回答，请重试'))
          return
        }
        if (event.kind === 'answer') run.answered = true
        updateConversationMessages(conversationId, current => reduceInspirationText(event.kind === 'answer' ? settleInspirationReasoning(current, sessionId) : current, event))
        return
      }
      if (event.kind === 'retry' || event.kind === 'tool' || event.kind === 'warning' || event.kind === 'error' || event.kind === 'start') {
        appendLifecycleStep(event.content, inspirationStepStatus(event))
      }
    })
  }, [project.path])

  useEffect(() => {
    const indexKey = `${storageKey}\n${historyLoadRetry}\n${mokoIntro?.conversationId ?? ''}`
    if (!visible || loadedInspirationIndexRef.current === indexKey) return
    setPendingEditTarget(null)
    sessionResetConversationIdsRef.current.clear()
    conversationGenerationRef.current.clear()
    setHydrated(false)
    setHistoryLoadError('')
    setConversations([])
    setActiveConversationId('')
    let cancelled = false
    const load = async (): Promise<void> => {
      try {
        const all = await window.modmind.conversations.list(project.path, 'inspiration', true)
        const summaries = all.filter(row => !row.archived && !row.archiving)
        if (cancelled) return
        if (mokoIntro?.active && !summaries.some(summary => summary.id === mokoIntro.conversationId)) throw new Error('教程对话暂未找到，请重新读取。')
        if (summaries.length) {
          // The picker needs only metadata. Read and replay the selected history
          // separately instead of transferring every conversation over IPC.
          setConversations(summaries.map(summary => ({ id: summary.id, title: summary.title, updatedAt: summary.updatedAt, pinned: summary.pinned, titleSource: summary.titleSource, messages: [], messagesLoaded: false })))
          setActiveConversationId(summaries.find(summary => summary.id === (mokoIntro?.conversationId ?? (sidebarRequest?.project === project.path ? sidebarRequest.id : undefined)))?.id ?? summaries[0].id)
          loadedInspirationIndexRef.current = indexKey
          return
        }
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as { activeId?: string; conversations?: InspirationConversation[] } | null
        const valid = !all.length && Array.isArray(saved?.conversations) ? saved.conversations
          .filter((entry) => entry && typeof entry.id === 'string' && Array.isArray(entry.messages))
          .map((entry) => ({ ...entry, title: inspirationConversationTitle(entry.title, entry.messages), messages: dedupeInspirationMessages(normalizeStoredInspirationMessages(entry.messages)) })) : []
        const fallback: InspirationConversation = { id: `idea-${Date.now()}`, title: '新想法 1', updatedAt: new Date().toISOString(), messages: [] }
        const list = valid.length ? valid : [fallback]
        for (const entry of list) {
          if (cancelled) return
          const document = await ensureConversationProjection(project.path, { id: entry.id, surface: 'inspiration', title: entry.title, titleSource: entry.titleSource, view: { messages: entry.messages } })
          if (cancelled) return
          conversationGenerationRef.current.set(entry.id, document.generation)
          durableMessagesRef.current.add(entry.messages)
        }
        const active = list.find((entry) => entry.id === saved?.activeId) ?? list[0]
        if (!cancelled) { loadedInspirationIndexRef.current = indexKey; setConversations(list); setActiveConversationId(active.id); setHydrated(true) }
      } catch (error) {
        if (!cancelled) setHistoryLoadError(`对话列表读取失败：${errorMessage(error)}`)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [storageKey, historyLoadRetry, visible, mokoIntro?.conversationId])

  useEffect(() => {
    if (!visible || !activeConversationId || activeInspirationConversation?.messagesLoaded !== false) return
    let cancelled = false
    setHydrated(false)
    setHistoryLoadError('')
    void readConversationHistory(window.modmind.conversations, project.path, activeConversationId, () => cancelled).then(async document => {
      if (cancelled) return
      if (!document) throw new Error('历史对话不存在')
      const view = dedupeInspirationMessages(normalizeStoredInspirationMessages(document.view.messages ?? []))
      let messages = await replayInspirationEventsAsync(view, document.events, () => cancelled)
      let after = document.lastSequence
      // Only retain a sequence watermark while loading; read any arriving tail
      // from the journal instead of buffering an unbounded stream in memory.
      while (!cancelled) {
        const remote = remoteInspirationSequenceRef.current
        if (remote?.conversationId !== document.id || remote.generation !== document.generation || remote.sequence <= after) break
        const page = await window.modmind.conversations.eventsSince(project.path, document.id, document.generation, after, 5000)
        if (cancelled) return
        if (page.generation !== document.generation || !page.events.length
          || page.events.some(event => event.conversationId !== document.id || event.generation !== document.generation || event.sequence <= after)) {
          throw new Error('对话历史已更新，请重新读取')
        }
        messages = await replayInspirationEventsAsync(messages, page.events, () => cancelled)
        after = page.events.at(-1)!.sequence
      }
      if (cancelled) return
      durableMessagesRef.current.add(messages)
      conversationGenerationRef.current.set(document.id, document.generation)
      if (document.generation > 0 && !Object.keys(document.native).length) sessionResetConversationIdsRef.current.add(document.id)
      setConversations(current => current.map(entry => entry.id === document.id ? {
        ...entry, title: document.titleSource ? document.title : inspirationConversationTitle(document.title, messages), pinned: document.pinned, titleSource: document.titleSource, updatedAt: document.updatedAt, messages, messagesLoaded: true
      } : entry))
      setHydrated(true)
    }).catch(error => {
      if (!cancelled) setHistoryLoadError(`对话读取失败：${errorMessage(error)}`)
    })
    return () => { cancelled = true }
  }, [activeConversationId, activeInspirationConversation?.messagesLoaded, project.path, historyLoadRetry, visible])

  useEffect(() => {
    const protectedIds = new Set<string>()
    if (visible) protectedIds.add(activeConversationId)
    for (const owner of localRuns.current.keys()) protectedIds.add(owner)
    setConversations(current => trimInspirationHistories(current, protectedIds, durableMessagesRef.current, visible ? 16 * 1024 * 1024 : 0, visible ? 3 : 0))
  }, [conversations, activeConversationId, busy, visible])

  // A fast switch must not cancel the only save of a completed inactive reply.
  // Eviction still waits for confirmation from the durable store.
  useEffect(() => {
    for (const entry of conversations) {
      if (entry.messagesLoaded === false || visible && entry.id === activeConversationId || localRuns.current.has(entry.id)) continue
      const generation = conversationGenerationRef.current.get(entry.id)
      if (generation === undefined || durableMessagesRef.current.has(entry.messages) || savingMessagesRef.current.has(entry.messages)) continue
      savingMessagesRef.current.add(entry.messages)
      void Promise.resolve(initialInspirationSavesRef.current.get(entry.id)).then(() =>
        saveConversationProjection(project.path, entry.id, generation, { messages: entry.messages }, entry.title)).then(() => {
        durableMessagesRef.current.add(entry.messages)
        const scope = inspirationCacheScopeRef.current
        const protectedIds = new Set(scope.visible ? [scope.activeConversationId] : [])
        for (const owner of localRuns.current.keys()) protectedIds.add(owner)
        setConversations(current => trimInspirationHistories(current, protectedIds, durableMessagesRef.current, scope.visible ? 16 * 1024 * 1024 : 0, scope.visible ? 3 : 0))
      }).catch(error => setPersistenceWarning(`对话暂未保存，已保留在内存中：${errorMessage(error)}`))
        .finally(() => savingMessagesRef.current.delete(entry.messages))
    }
  }, [conversations, activeConversationId, busy, visible, project.path])

  useEffect(() => {
    if (!hydrated || !activeConversationId) return
    const timer = window.setTimeout(() => {
      const result = persistInspirationHistory(window.localStorage, storageKey, { activeId: activeConversationId, conversations })
      setPersistenceWarning(result.status === 'unavailable' ? '灵感历史暂时无法保存；当前对话仍可继续使用' : '')
    }, 500)
    return () => window.clearTimeout(timer)
  }, [conversations, activeConversationId, hydrated, storageKey])

  useEffect(() => {
    if (!hydrated || !activeConversationId || busy) return
    const generation = conversationGenerationRef.current.get(activeConversationId)
    if (generation === undefined) return
    const timer = window.setTimeout(() => {
      const current = conversations.find((entry) => entry.id === activeConversationId)
      if (!current || current.messagesLoaded === false || conversationGenerationRef.current.get(activeConversationId) !== generation) return
      if (durableMessagesRef.current.has(current.messages) || savingMessagesRef.current.has(current.messages)) return
      savingMessagesRef.current.add(current.messages)
      void Promise.resolve(initialInspirationSavesRef.current.get(activeConversationId)).then(() =>
        saveConversationProjection(project.path, activeConversationId, generation, { messages: current.messages }, current.title)).then(() => {
        durableMessagesRef.current.add(current.messages)
        const scope = inspirationCacheScopeRef.current
        const protectedIds = new Set(scope.visible ? [scope.activeConversationId] : [])
        for (const owner of localRuns.current.keys()) protectedIds.add(owner)
        setConversations(entries => trimInspirationHistories(entries, protectedIds, durableMessagesRef.current, scope.visible ? 16 * 1024 * 1024 : 0, scope.visible ? 3 : 0))
      }).catch(() => undefined).finally(() => savingMessagesRef.current.delete(current.messages))
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [conversations, activeConversationId, hydrated, project.path, busy, visible])

  const send = async (value = draft): Promise<void> => {
    if (mokoIntro?.active && mokoInputConversation !== activeConversationId) return
    if (currentRun) {
      const generation = conversationGenerationRef.current.get(activeConversationId)
      if (generation === undefined || steeringInspiration.current || currentRun.stopping || historyBusy || attachmentInput.isBusy() || !(value.trim() || attachments.length)) return
      steeringInspiration.current = true
      try {
        const { historyWarning } = await window.modmind.ai.steer(project.path, activeConversationId, generation, {
          expectedTurnId: 'turn-' + currentRun.sessionId, text: value.trim(), attachments
        })
        if (historyWarning) setPersistenceWarning(historyWarning)
        if (activeInspirationConversationIdRef.current === activeConversationId) {
          setDraft(current => current === value ? '' : current)
          setAttachments(current => current.filter(file => !attachments.some(sent => sent.id === file.id)))
        }
      } catch (error) { setPersistenceWarning(errorMessage(error)) }
      finally { steeringInspiration.current = false }
      return
    }
    const inSource = () => activeInspirationConversationIdRef.current === activeConversationId
    let requestAiSelection = aiSelection
    const switching = modelSwitches.current.get(activeConversationId)
    if (switching) {
      if (switching.waiting) return
      const token = Symbol()
      switching.waiting = token
      setAiScanMessage('等待模型就绪…')
      const ready = await switching.ready
      if (!ready || switching.waiting !== token) return
      requestAiSelection = ready
      if (inSource()) setAiScanMessage('')
    }
    const requestedContent = value.trim()
    if ((!requestedContent && !attachments.length) || localRuns.current.has(activeConversationId) || !hydrated || activeInspirationConversation?.messagesLoaded === false || historyMutations.current.has(activeConversationId) || attachmentInput.isBusy()) return
    // The first explicit send ends the spotlight, including recoverable login errors.
    if (mokoIntro?.active) mokoIntro.onComplete()
    const content = requestedContent || '请分析我上传的附件'
    if (inSource()) setAttachmentReplayWarning('')
    const attachmentContext = formatAiAttachmentContext(features.logAnalysis ? attachments : attachments.map(attachment => ({ ...attachment, diagnosticSummary: undefined })))
    const useManagedModel = Boolean(managedTierRef.current)
    const selectedBackend = useManagedModel ? 'quota' : requestAiSelection.backend
    const usesQuota = selectedBackend === 'quota'
    if (usesQuota && deviceState.status !== 'connected') {
      onConnectionRequired()
      return
    }
    let preparedPaidRoute: import('../../shared/aiSelection').PaidTaskRoute | undefined
    if (usesQuota && !useManagedModel && deviceState.provider !== 'custom') {
      setHistoryBusy(true)
      try {
        preparedPaidRoute = await window.modmind.device.prepareModelForSend(requestAiSelection)
        if (inSource()) setAiScanMessage('')
      } catch (error) {
        if (activeInspirationConversationIdRef.current === activeConversationId) setAiScanMessage(modelCatalogFailure(error))
        return
      } finally { setHistoryBusy(false) }
    }
    if (inSource()) inspirationAttachmentRestoreTokenRef.current += 1
    let conversationId = activeConversationId
    const editIndex = pendingEditTarget?.conversationId === conversationId
      && pendingEditTarget.messageIndex >= 0
      && pendingEditTarget.messageIndex < messages.length
      ? pendingEditTarget.messageIndex
      : null
    const resetSession = sessionResetConversationIdsRef.current.has(conversationId)
    const needsReset = editIndex !== null || resetSession
    const baseMessages = needsReset
      ? (editIndex !== null ? messages.slice(0, editIndex) : messages).filter(isFinalInspirationMessage)
      : messages
    const previousModel = [...messages].reverse().find(message => message.role === 'assistant' && message.usage?.model)?.usage?.model
    const resumeSession = !needsReset && (!previousModel || previousModel === aiSelection.model) && shouldResumeInspirationSession(messages)
    const fallbackHandoff = inspirationConversationHandoff(baseMessages)
    const nativeProposal = inspirationNativeProposalContext(baseMessages)
    const handoff = resumeSession ? nativeProposal : fallbackHandoff
    let inspirationPrompt = `Answer the user's latest inspiration question in Simplified Chinese. Default to a direct, concrete answer. Only inspect project files when the answer genuinely depends on current implementation details. Do not modify project source files. If the optional Image Studio capability is enabled, host-managed concept image generation is permitted.\n\n${handoff ? `RECENT CONVERSATION CONTEXT\n${handoff}\n\n` : ''}LATEST QUESTION\n${content}${attachmentContext}`
    const fallbackInspirationPrompt = `Use this visible conversation history when continuing without native history without repeating completed work. Answer in Simplified Chinese. Do not modify project source files; host-managed concept image generation is permitted only when the optional Image Studio capability is enabled.\n\n${fallbackHandoff ? `VISIBLE CONVERSATION HISTORY\n${fallbackHandoff}\n\n` : ''}LATEST QUESTION\n${content}${attachmentContext}`
    const attachmentKeys = attachments.map((attachment) => `${attachment.path}:${attachment.size}`)
    const dedupeKey = aiPromptFingerprint(content, attachmentKeys)
    if (editIndex !== null) {
      const selected = messages[editIndex]
      setHistoryBusy(true)
      try {
        const fork = await window.modmind.conversations.fork(project.path, { sourceConversationId: conversationId, ...(selected?.turnId ? { beforeTurnId: selected.turnId } : { throughSequence: Math.max(0, editIndex - 1) }), view: { messages: baseMessages }, backend: selectedBackend === 'quota' ? 'codex' : selectedBackend })
        conversationId = fork.id
        setConversations((current) => [...current, { id: fork.id, title: fork.title, updatedAt: fork.updatedAt, messages: baseMessages }])
        if (inSource()) setActiveConversationId(fork.id)
        if (fork.parent?.nativeMode === 'native') inspirationPrompt = `Answer the user's latest inspiration question in Simplified Chinese. Do not modify files.\n\n${nativeProposal ? nativeProposal + '\n\n' : ''}LATEST QUESTION\n${content}${attachmentContext}`
      } catch (error) {
        setPersistenceWarning(`无法安全创建编辑分支，消息未发送：${errorMessage(error)}`)
        return
      } finally {
        setHistoryBusy(false)
      }
    }
    if (inSource()) setPendingEditTarget(null)
    sessionResetConversationIdsRef.current.delete(conversationId)
    const sendToken = ++sendTokenRef.current
    const sessionId = `inspiration-${conversationId}-${Date.now()}-${sendToken}-${crypto.randomUUID()}`
    const run = { sessionId, stopping: false, answered: false }
    localRuns.current.set(conversationId, run)
    const stillRunning = (): boolean => localRuns.current.get(conversationId) === run && !run.stopping
    const pendingMessages: InspirationChatMessage[] = [
      ...baseMessages,
      {
        role: 'user', inspirationFeatures: { ...features }, id: `turn-${sessionId}:user`, turnId: `turn-${sessionId}`,
        content: `${content}${attachments.length ? `\n\n已附 ${attachments.length} 个文件` : ''}`,
        status: 'completed', dedupeKey,
        replay: { prompt: content, ...(attachments.length ? { attachments: attachments.map((attachment) => ({ ...attachment })) } : {}) }
      },
      { role: 'assistant', inspirationFeatures: { ...features }, id: `turn-${sessionId}:assistant`, turnId: `turn-${sessionId}`, content: '', status: 'streaming', isFinal: false, sessionId }
    ]
    updateConversationMessages(conversationId, () => pendingMessages)
    if (inSource()) {
      setDraft('')
      setAttachments([])
    } else {
      const saved = composerDrafts.current.get(activeConversationId)
      if (saved?.text === draft && saved.attachments === attachments) composerDrafts.current.delete(activeConversationId)
    }
    updateRuns(value => value + 1)
    onBusyChange(true)
    try {
      let conversationGeneration: number | undefined
      const saving = Promise.resolve(initialInspirationSavesRef.current.get(conversationId)).then(async () => {
        if (!stillRunning()) return
        const summary = conversations.find(entry => entry.id === conversationId)
        const conversationTitle = summary?.titleSource ? summary.title : inspirationConversationTitle(summary?.title, pendingMessages)
        const conversationDocument = await ensureConversationProjection(project.path, { id: conversationId, surface: 'inspiration', title: conversationTitle, titleSource: summary?.titleSource, view: { messages: pendingMessages } })
        conversationGeneration = conversationDocument.generation
        conversationGenerationRef.current.set(conversationId, conversationGeneration)
        await saveConversationProjection(project.path, conversationId, conversationGeneration, { messages: pendingMessages }, conversationTitle)
      }).catch(error => {
        if (stillRunning()) setPersistenceWarning(`统一对话存储暂不可用，将保留本地兼容历史：${errorMessage(error)}`)
      })
      initialInspirationSavesRef.current.set(conversationId, saving)
      await saving
      if (initialInspirationSavesRef.current.get(conversationId) === saving) initialInspirationSavesRef.current.delete(conversationId)
      // A stop can finish before the initial history write returns.
      if (!stillRunning()) return
      const result = await window.modmind.ai.createCode(
        inspirationPrompt,
        sessionId,
        selectedBackend,
        usesQuota ? 'beginner-unlimited' : 'standard',
        { managedTier: requestAiSelection.managedTier, surface: 'inspiration', requestId: sessionId, displayPrompt: content, preparedPaidRoute, ...(isMokoFirstExchange(baseMessages, content) ? { onboarding: 'moko-inspiration' as const, ...(mokoIntro?.goalName || mokoIntro?.taskName ? { onboardingContext: { goalName: mokoIntro.goalName, taskName: mokoIntro.taskName } } : {}) } : {}), modelSelection: useManagedModel ? undefined : requestAiSelection, inspirationFeatures: features, sessionScope: `inspiration/${conversationId}${conversationGeneration ? `/generation-${conversationGeneration}` : ''}`, resumeSession, inspirationQuestion: content, projectPath: project.path, fallbackPrompt: fallbackInspirationPrompt, conversationId, ...(conversationGeneration !== undefined ? { generation: conversationGeneration } : {}), turnId: `turn-${sessionId}` }
      )
      if (!stillRunning()) return
      const reply = finalInspirationReply(result)
      if (reply && !run.answered) {
        run.answered = true
        updateConversationMessages(conversationId, (current) => settleInspirationReply(current, sessionId, reply, ''))
      } else if (!reply && !run.answered && !result.inspirationArtifact?.finalized) {
        updateConversationMessages(conversationId, (current) => settleInspirationReply(current, sessionId, '', '上游模型完成了请求，但没有返回可显示的回答。灵感台没有把状态信息当作答案，请重试。'))
      }
      // The IPC result can arrive before the journal publishes its final artifact event.
      if (result.inspirationArtifact) updateConversationMessages(conversationId, current => applyInspirationArtifact(current, {
        kind: 'tool', content: '', time: new Date().toISOString(), turnId: `turn-${sessionId}`, sessionId,
        generation: conversationGeneration, inspirationArtifact: result.inspirationArtifact
      }))
    } catch (error) {
      if (!stillRunning()) return
      const failure = aiFailureMessage(error)
      updateConversationMessages(conversationId, (current) => settleInspirationFailure(current, sessionId, failure))
    } finally {
      if (run.stopping) updateConversationMessages(conversationId, current => settleInspirationCancellation(current, sessionId))
      finishInspirationSend(conversationId, sessionId)
    }
  }

  const finishInspirationSend = (id: string, sessionId: string): void => {
    if (localRuns.current.get(id)?.sessionId !== sessionId) return
    localRuns.current.delete(id)
    updateRuns(value => value + 1)
    onBusyChange(localRuns.current.size > 0)
  }

  const cancelInspiration = (): void => {
    const conversationId = activeConversationId
    const run = localRuns.current.get(conversationId)
    if (!run || run.stopping) return
    const sessionId = run.sessionId
    run.stopping = true
    updateConversationMessages(conversationId, (current) => current.map((message) => !message.kind && message.status === 'streaming' && message.sessionId === sessionId
      ? { ...message, content: message.content || '正在停止任务…' }
      : message))
    void window.modmind.ai.cancelCode(sessionId, project.path, conversationId)
      .then((result) => {
        if (result.status === 'timed_out') {
          updateConversationMessages(conversationId, (current) => current.map((message) => !message.kind && message.status === 'streaming' && message.sessionId === sessionId
            ? { ...message, content: message.content || 'Agent 进程尚未完全退出，可再次停止' }
            : message))
          return
        }
        updateConversationMessages(conversationId, (current) => settleInspirationCancellation(current, sessionId))
        finishInspirationSend(conversationId, sessionId)
      })
      .catch((error) => {
        updateConversationMessages(conversationId, (current) => current.map((message) => !message.kind && message.status === 'streaming' && message.sessionId === sessionId
          ? { ...message, content: `停止失败：${errorMessage(error)}` }
          : message))
      })
      .finally(() => { run.stopping = false })
  }

  const startNewConversation = (): void => {
    const conversation: InspirationConversation = { id: `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`, title: `新想法 ${conversations.length + 1}`, updatedAt: new Date().toISOString(), messages: [] }
    void ensureConversationProjection(project.path, { id: conversation.id, title: conversation.title, surface: 'inspiration', view: { messages: [] } }).catch(error => setPersistenceWarning(errorMessage(error)))
    setConversations((current) => [conversation, ...current])
    activeInspirationConversationIdRef.current = conversation.id
    setActiveConversationId(conversation.id)
    setHydrated(true)
    setHistoryLoadError('')
    setPendingEditTarget(null)
    switchComposer(conversation.id)
  }

  const selectConversation = (conversation: InspirationConversation): void => {
    activeInspirationConversationIdRef.current = conversation.id
    setActiveConversationId(conversation.id)
    setHydrated(conversation.messagesLoaded !== false)
    setHistoryLoadError('')
    setPendingEditTarget(null)
    switchComposer(conversation.id)
  }

  useEffect(() => {
    if (visible && activeConversationId) onSelected?.({path:project.path, id:activeConversationId})
  }, [visible,activeConversationId,project.path,onSelected])
  const handledSidebarRequest = useRef<typeof sidebarRequest>(undefined)
  useEffect(() => {
    if (!visible || !hydrated || !sidebarRequest || sidebarRequest.project !== project.path || handledSidebarRequest.current === sidebarRequest) return
    const target = conversations.find(row => row.id === sidebarRequest.id)
    if (sidebarRequest.id && !target) return
    handledSidebarRequest.current = sidebarRequest
    if (target) selectConversation(target)
    else startNewConversation()
  }, [visible, hydrated, sidebarRequest, conversations])
  useEffect(() => {
    if (sidebarChange?.surface !== 'inspiration') return
    const target = sidebarChange
    if (target.archived && activeConversationId === target.id) {
      const next = conversations.find(row => row.id !== target.id)
      if (next) selectConversation(next)
      else startNewConversation()
    }
    setConversations(current => target.archived ? current.filter(row => row.id !== target.id) :
      current.some(row => row.id === target.id) ? current.map(row => row.id === target.id ? { ...row, title: target.title, pinned: target.pinned, titleSource: target.titleSource } : row) :
      [...current, { id: target.id, updatedAt: target.updatedAt, title: target.title, pinned: target.pinned, messages: [], messagesLoaded: false }])
  }, [sidebarChange])

  const readingHistory = !hydrated && !historyLoadError
  return <>
    <div className="inspiration-page inspiration-minimal" hidden={!visible}>
      <header className="conversation-page-header">
        <ConversationPageTitle title={activeInspirationConversation?.title || '灵感台'} />
        <div className="agent-workbench-actions">
          {!conversationRail ? <InspirationConversationPicker conversations={conversations} activeId={activeConversationId} disabled={!conversations.length} readOnly={false} visible={visible} onSelect={(id) => { const conversation = conversations.find(item => item.id === id); if (!conversation) return; selectConversation(conversation) }} onNew={startNewConversation} onDelete={id => void deleteInspirationConversation(id)} onRename={id => void renameInspirationConversation(id)} onTogglePin={id => void toggleInspirationPin(id)} /> : null}
          <button type="button" className="agent-icon-button" disabled={!hydrated} title="新建灵感对话" aria-label="新建灵感对话" onClick={startNewConversation}><Plus size={15} /></button>
          {conversationRail ? <ConversationRailToggle {...conversationRail} /> : null}
        </div>
      </header>
      <div className="inspiration-layout">
        <section className="inspiration-chat">
          {historyLoadError ? <div className="inspiration-history-status" role="alert">{historyLoadError}<button type="button" onClick={() => setHistoryLoadRetry(value => value + 1)}>重新加载</button></div> : null}
          {readingHistory && <span className="visually-hidden" role="status">正在读取对话</span>}
          {visibleInspirationRows.length ? <ConversationTimeline describe={describeIdeaRow} conversationId={activeConversationId} key={`${project.path}:${activeConversationId}`} surface="inspiration" projectPath={project.path} rows={visibleInspirationRows} isUserRow={row => row.kind === 'message' && row.message.role === 'user'} footer={busy ? <div className="inspiration-thinking-status" role="status"><span>灵感台处理中</span><RunElapsed sessionId={currentRun?.sessionId} /></div> : null} renderRow={(row) => {
              if (row.kind === 'tool-group') return <AgentActivityList items={inspirationActivityRows(row.items)} key={row.id} />
              if (row.kind === 'reasoning') return <AgentReasoning reasoning={row.message.reasoning} running={busy && row.message.sessionId === currentRun?.sessionId && row.message.status === 'streaming'} timing={row.message.timing} expandWhileRunning />
              const { message, retryPrompt } = row
              if (message.projectMoveNotice) return <div key={row.id} className="agent-event-muted">{message.content}</div>
              if (message.onboarding) return <MokoInspirationMessage key={row.id} message={message} active={mokoIntro?.active && row.index === messages.length - 1} />
              return <AgentMessage key={row.id} role={message.role} content={message.content} time={message.time}
                onEdit={!busy && message.role === 'user' ? () => void editInspirationMessage(row.index, message.content) : undefined}
                onDelete={!busy ? () => void deleteInspirationMessage(row.index) : undefined}
                onRewind={!busy ? () => void rewindInspirationTo(row.index) : undefined}>
                <InspirationWorkflowReply
                  message={message} features={features} projectPath={project.path} conversationId={activeConversationId}
                  generation={conversationGenerationRef.current.get(activeConversationId) ?? 0}
                  latest={row.index === latestInspirationMessageIndex} busy={busy}
                  getAttachmentPaths={row.getAttachmentPaths}
                  onSend={send} onHandoff={onSendToCoding} onSource={setEvidenceHref}
                  onCollect={onOpenProjectKnowledge}
                  showHandoffTip={Boolean(mokoIntro?.handoffTipPending)}
                  onDismissHandoffTip={mokoIntro?.onDismissHandoffTip}
                  promptDraft={promptDrafts.get(activeConversationId)?.get(row.id)}
                  onPromptDraftChange={text => changePromptDraft(row.id, text)}
                  onEdit={promptEdit => updateConversationMessages(activeConversationId, current => current.map((m, i) => i === row.index ? { ...m, promptEdit } : m))}
                /><AiNoticeDetails notice={message.notice} />
                {message.isFinal && retryPrompt && !busy ? <button className="message-action" type="button" onClick={() => void send(retryPrompt)}><RotateCcw size={13} />重试</button> : null}
              </AgentMessage>
            }} /> : hydrated ? <ChatWelcome key={`${project.path}:${activeConversationId}`} mode="inspiration" project={project} disabled={busy} onSelect={(prompt) => { setDraft(prompt); document.querySelector<HTMLTextAreaElement>('.inspiration-page:not([hidden]) textarea')?.focus() }} /> : <div className="agent-history-state loading">{readingHistory && <HistorySkeleton />}</div>}
          <div className="inspiration-compose-area">
          <div className="inspiration-research-shortcuts" aria-label="分析快捷入口">
            {([{ id: 'jarAnalysis', label: '分析 JAR', prompt: '请分析附件中的模组或插件，先检查元数据，再按需反编译相关实现。' },
              { id: 'logAnalysis', label: '诊断日志', prompt: '请分析日志中的关键错误，引用原始行号，区分已确认原因、可能原因和排查步骤。' },
              { id: 'deepAnalysis', label: '理解项目', prompt: '请深入分析当前项目的结构与主要功能，引用相关文件和代码位置。' },
              { id: 'design', label: '设计玩法', prompt: '请帮我设计一个玩法，整理机制、资源需求、联机行为、开发步骤和验收条件。我的想法是：' }] as const).map(item =>
              <button key={item.id} type="button" disabled={busy || historyBusy} onClick={() => { changeFeatures({ ...features, [item.id]: true }); setDraft(item.prompt); document.querySelector<HTMLTextAreaElement>('.inspiration-page:not([hidden]) textarea')?.focus() }}>{item.label}</button>)}
          </div>
          {features.autoQuestions ? <WorkbenchQuestions key={`${project.path}:${activeConversationId}:questions`} projectPath={project.path} conversationId={activeConversationId} surface="inspiration" onDraft={text => setDraft(current => [current, text].filter(Boolean).join('\n\n'))} /> : null}
          <div className={`inspiration-composer ai-attachment-dropzone${attachmentInput.dragging ? ' is-dragging' : ''}`} {...attachmentInput.handlers}>
            {attachmentInput.dragging ? <div className="ai-attachment-drop-hint" role="status">松开即可添加文件、图片或文件夹</div> : null}
            <AttachmentImages attachments={attachments} projectPath={project.path} disabled={historyBusy || !hydrated} onRemove={id => setAttachments(files => files.filter(f => f.id !== id))} />
            <ComposerTextarea value={draft} disabled={historyBusy || !hydrated} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === 'Enter' && !(event.shiftKey || event.ctrlKey || event.metaKey)) { event.preventDefault(); void send() } }} aria-label="灵感提问" placeholder="一个念头、一个问题，都可以从这里开始…" />
             <div className="inspiration-composer-actions"><InspirationFeatureControls value={features} disabled={busy || historyBusy || !hydrated || !visible} onChange={changeFeatures} /><ProjectKnowledgeButton onOpen={() => onOpenProjectKnowledge()} disabled={attachmentInput.busy} />{composerActions}<AiAttachmentPicker attachments={attachments} onChange={setAttachments} disabled={historyBusy || !hydrated} controller={attachmentInput} /><div className="inspiration-ai-actions"><ComposerAiControl routeChoiceScope="inspiration" codexProfileId={aiSelection.backend === 'codex' ? aiSelection.codexProfileId ?? activeProfileId : undefined} managedModel={managedInspirationModel} model={aiSelection.model} account={aiSelection.account} group={aiSelection.group} effort={aiSelection.reasoningLevel} models={aiModels} connectedProviders={aiProviders} scanning={aiModelScanning} catalogLoading={catalogLoading || pendingCatalogReads > 0} allowedEfforts={aiAllowedEfforts} switching={aiModelSwitching} message={aiScanMessage} onCancelWaiting={() => { const pending = modelSwitches.current.get(activeConversationId); if (pending) delete pending.waiting; setAiScanMessage('') }} disabled={historyBusy} onReset={() => { setAiOverride(undefined) }} onModelChange={(model, option) => selectInspirationModel(model, option)} onEffortChange={reasoningLevel => chooseEffort(aiSelection, reasoningLevel)} onRefresh={() => void scanInspirationAi(true)} />{busy && (draft.trim() || attachments.length > 0) && <button className="agent-mode-pill" onClick={() => void send()}>发送补充</button>}<ContextUsage usage={inspirationUsage} projectPath={project.path} conversationId={activeConversationId} busy={busy}>
              <button
                type="button"
                className={`agent-send-button${busy ? ' stop' : ''}`}
                title={busy ? '停止任务' : '发送'}
                aria-label={busy ? '停止任务' : '发送'}
                disabled={!busy && (historyBusy || !hydrated || attachmentInput.busy || (!draft.trim() && !attachments.length))}
                onClick={() => { if (busy) cancelInspiration(); else void send() }}
              >
                {busy ? <Square size={14} fill="currentColor" /> : <ArrowUp size={17} strokeWidth={2.7} />}
              </button></ContextUsage>
            </div></div>
          </div>
          </div>
          {attachmentReplayWarning || persistenceWarning ? <div className="inspiration-persistence-warning" role="status"><CircleAlert size={14} />{attachmentReplayWarning || persistenceWarning}</div> : null}
        </section>
      </div>
    </div>
    {visible && mokoIntro?.active ? <MokoInspirationIntro ready={hydrated && activeConversationId === mokoIntro.conversationId} error={historyLoadError} model={aiSelection.model} context={{ goalName: mokoIntro.goalName, taskName: mokoIntro.taskName, aiReady: mokoIntro.aiReady }} starters={mokoIntro.starters} messages={messages} onMessages={updater => updateConversationMessages(mokoIntro.conversationId, updater)} onPrepared={mokoIntro.onPrepared} onInputReady={() => setMokoInputConversation(mokoIntro.conversationId)} onFillStarter={text => setDraft(text)} onOpenAccount={mokoIntro.onOpenAccount} onOpenCustomApi={mokoIntro.onOpenCustomApi} onComplete={mokoIntro.onComplete} onRetry={() => setHistoryLoadRetry(value => value + 1)} /> : null}
    {visible && historyPreview ? <ConversationHistoryPreview key={`${project.path}:${historyPreview.id}`} projectPath={project.path} surface="inspiration" target={historyPreview} onClose={() => setHistoryPreview(undefined)} /> : null}
    {messageActionDialog}
    {conversationNameDialog}
    {evidenceHref ? <InspirationEvidenceDialog key={evidenceHref} projectPath={project.path} href={evidenceHref} onClose={() => setEvidenceHref('')} /> : null}
  </>
}


function InfoTooltip({ children, className = '' }: { children: React.ReactNode; className?: string }): React.JSX.Element {
  return <span className={`info-tooltip ${className}`} tabIndex={0} aria-label="信息"><Info size={13} aria-hidden="true" /><span className="info-tooltip-content" role="tooltip">{children}</span></span>
}

export default function App(): React.JSX.Element {
  const [treeRevision, setTreeRevision] = useState(0)
  const { confirm: requestConfirm, dialog: confirmDialog } = useConfirmDialog()
  const { prompt: requestPrompt, dialog: promptDialog } = usePromptDialog()
  const [appDialogRequest, setAppDialogRequest] = useState<AppDialogRequest | null>(null)
  useEffect(() => {
    const unsubscribe = window.modmind.app.onDialogRequest((request) => {
      setAppDialogRequest((current) => {
        if (current) void window.modmind.app.resolveDialog(current.id, false).catch(() => undefined)
        return request
      })
    })
    return unsubscribe
  }, [])
  const resolveAppDialog = useCallback((confirmed: boolean): void => {
    const request = appDialogRequest
    if (!request) return
    setAppDialogRequest(null)
    void window.modmind.app.resolveDialog(request.id, confirmed).catch(() => undefined)
  }, [appDialogRequest])
  const [settingsInitialSection, setSettingsInitialSection] = useState('')
  const [settingsInitialTarget, setSettingsInitialTarget] = useState('')
  const [settingsNavigationKey, setSettingsNavigationKey] = useState(0)
  const onboarding = useOnboardingSession()
  const [view, setView] = useState<ViewId>(initialDetachedView ?? 'workspace')
  const [openMyExtensions, setOpenMyExtensions] = useState(false)
  const [featureNoticeRequest, setFeatureNoticeRequest] = useState(0)
  useLayoutEffect(() => {
    if (view === 'plugins') {
      setOpenMyExtensions(true)
      setView('features')
    } else if (view !== 'features') setOpenMyExtensions(false)
  }, [view])
  const [knowledgeRoute, setKnowledgeRoute] = useState<KnowledgeRoute | null>(null)
  /** A specialist opens above the workbench; leaving it returns to the same conversation. */
  const [specialistRoute, setSpecialistRoute] = useState<{ projectPath: string; taskId: string; title: string } | null>(null)
  const [featureRouteData, setFeatureRouteData] = useState<Record<string, unknown>>({})
  // 用户插件系统：注册表快照（零插件时为空，侧边栏不加任何分组）
  const [pluginSnapshot, setPluginSnapshot] = useState<PluginSnapshot>({ plugins: [] })
  useEffect(() => {
    let disposed = false
    void window.modmind.plugins.list().then((snapshot) => {
      if (!disposed) setPluginSnapshot(snapshot)
    }).catch(() => undefined)
    const unsubscribe = window.modmind.plugins.onChanged((snapshot) => setPluginSnapshot(snapshot))
    return () => {
      disposed = true
      unsubscribe()
    }
  }, [])
  // A single product surface: the former simplified mode is gone. The value stays
  // because the feature-plugin host still receives it as a stable field.
  const uiMode: UiMode = 'advanced'
  const [project, setProjectState] = useState<ProjectInfo | null>(null)
  const fileTreeState = useMemo(() => new ProjectFileTreeState(), [project?.path])
  const starProjectPath = project && !project.draft ? project.path : undefined
  const [starExportMessage, setStarExportMessage] = useState('')
  const [workbenchStarDelivery, setWorkbenchStarDelivery] = useState<PipelineEvent>()
  const consideredWorkbenchStarDelivery = useRef<string>()
  const offerWorkbenchStar = useCallback((delivery: PipelineEvent): boolean => {
    const deliveryId = delivery.eventId ?? delivery.id
    if (consideredWorkbenchStarDelivery.current === deliveryId) return false
    consideredWorkbenchStarDelivery.current = deliveryId
    return claimProjectStarInvite()
  }, [])
  useEffect(() => {
    if (!starProjectPath || isDetachedWindow) return
    const record = (): void => {
      if (document.visibilityState === 'visible') recordProjectUse()
    }
    record()
    window.addEventListener('focus', record)
    document.addEventListener('visibilitychange', record)
    return () => {
      window.removeEventListener('focus', record)
      document.removeEventListener('visibilitychange', record)
    }
  }, [starProjectPath])
  const [bootstrapping, setBootstrapping] = useState(true)
  const bootstrappingRef = useRef(bootstrapping)
  bootstrappingRef.current = bootstrapping
  const [openingProject, setOpeningProject] = useState(false)
  const openingLocalProject = useRef(false)
  const [projectTransitionPending, setProjectTransitionPending] = useState(false)
  const [onboardingTransitionPending, setOnboardingTransitionPending] = useState(false)
  const projectTransitionRef = useRef(0)
  const setProject = (next: ProjectInfo | null, options?: { cover?: boolean }): void => {
    const transition = ++projectTransitionRef.current
    // The tutorial already covers the workspace and owns its creation feedback.
    if (options?.cover === false) {
      setProjectState(next)
      setProjectTransitionPending(false)
      return
    }
    if (next && !projectPathRef.current && !bootstrappingRef.current) {
      setProjectState(next)
      setProjectTransitionPending(false)
      return
    }
    if (!next || normalizeProjectPath(next.path) === normalizeProjectPath(projectPathRef.current)) {
      setProjectState(next)
      setProjectTransitionPending(false)
      return
    }
    setProjectTransitionPending(true)
    void waitForAppLoadingCover().then(() => {
      if (transition !== projectTransitionRef.current) return
      setProjectState(next)
      setProjectTransitionPending(false)
    })
  }
  const openProjectTest = (): void => {
    if (!project) return
    const targetProject = project
    if (project.kind !== 'server-plugin' && !isJavaLoader(project.loader)) { setView('build'); setNotice('此平台请先构建并导出，再使用对应的官方游戏工具测试'); return }
    if (!featurePlugins.catalog.some(feature => feature.id === 'testing' && feature.available)) {
      setView('features'); setNotice('请先下载“游戏与服务端测试”功能'); return
    }
    const target = targetProject.kind === 'server-plugin' ? 'modpack-server' : 'minecraft'
    setFeatureRouteData(current => ({ ...current, [target]: { projectPath: targetProject.path } }))
    setView(target)
    setNotice('')
  }
  const [developerOpen, setDeveloperOpen] = useState(false)
  const leaveDeveloperWorkbench = useRef<((afterLeave: () => void) => void) | null>(null)
  const [developerTransitionPending, setDeveloperTransitionPending] = useState(false)
  const openDeveloperWorkbench = async (): Promise<void> => {
    setDeveloperTransitionPending(true)
    try {
      await waitForAppLoadingCover()
      await loadDeveloperWorkbench()
      setDeveloperOpen(true)
    } catch (error) {
      setDeveloperTransitionPending(false)
      setNotice(`开发者工作台加载失败：${errorMessage(error)}`)
    }
  }
  const closeDeveloperWorkbench = async (): Promise<void> => {
    setDeveloperTransitionPending(true)
    await waitForAppLoadingCover()
    setDeveloperOpen(false)
    setDeveloperTransitionPending(false)
  }
  const [recentProjects, setRecentProjects] = useState<ProjectInfo[]>([])
  const [railPins, setRailPins] = useState<string[]>(() => {
    try { const stored = JSON.parse(localStorage.getItem('modmind-rail-pins:v1') ?? 'null'); if (Array.isArray(stored)) return stored.filter((id): id is string => typeof id === 'string' && isPinnableRailTool(id)) } catch { /* Use the initial code shortcut. */ }
    return ['code', 'item-editor', 'modpack-mod-list', 'minecraft']
  })
  const saveRailPins = (change: (ids: string[]) => string[]): void => {
    setRailPins(previous => {
      const next = change(previous).filter(isPinnableRailTool)
      try { localStorage.setItem('modmind-rail-pins:v1', JSON.stringify(next)) } catch { /* Keep this window's preference. */ }
      return next
    })
  }
  const toggleRailPin = (id: string): void => {
    if (!isPinnableRailTool(id)) return
    saveRailPins(ids => ids.includes(id) ? ids.filter(x => x !== id) : [...ids,id])
  }
  const reorderRailPins = (source: string, target: string, after: boolean): void => saveRailPins(ids => {
    if (source === target || !ids.includes(source) || !ids.includes(target)) return ids
    const next = ids.filter(id => id !== source)
    next.splice(next.indexOf(target) + Number(after), 0, source)
    return next
  })
  const [featureActions, setFeatureActions] = useState<{ id: ViewId; label: string; x: number; y: number }>()
  const [railPanel, setRailPanel] = useState<'chats' | null>('chats')
  const [expandedChatProjects, setExpandedChatProjects] = useState<Set<string> | null>(null)
  const [lastSidebarSurface, setLastSidebarSurface] = useState<AiSurface>('workspace')
  const [inspirationSelection, setInspirationSelection] = useState<{path:string; id:string}>()
  const navigationIntent = useRef(0)
  const latestThreadIntent = useRef(0)
  const projectNavigation = useRef<Promise<unknown>>(Promise.resolve())
  const openingFromSidebar = useRef('')
  const wantedThread = useRef<{project:string; id:string; discussion?:boolean}>()
  const activeMainProject = useRef('')
  const [sidebarRequest, setSidebarRequest] = useState<{ project: string; id?: string }>()
  const [sidebarChange, setSidebarChange] = useState<{ project: string; row: import('../../shared/types').ConversationSummary }>()
  const [projectLauncherOpen, setProjectLauncherOpen] = useState(() => !isDetachedWindow)
  const preparingConversations = useRef(new Set<string>())
  const [, refreshPreparing] = useState(0)
  const [existingAnalysis, setExistingAnalysis] = useState<ExistingProjectAnalysis | null>(null)
  const [existingImportPicker, setExistingImportPicker] = useState(false)
  const [projectBackupRestore, setProjectBackupRestore] = useState<{ message: string; error?: boolean } | null>(null)
  const [restoringProjectBackup, setRestoringProjectBackup] = useState(false)
  const [existingInspecting, setExistingInspecting] = useState(false)
  const [existingInspectionProgress, setExistingInspectionProgress] = useState<ExistingProjectInspectionProgress | null>(null)
  const [existingInspectionError, setExistingInspectionError] = useState('')
  const [existingInspectionSource, setExistingInspectionSource] = useState<'folder' | 'zip'>('folder')
  const [showCreate, setShowCreate] = useState(false)
  const [renamingProject, setRenamingProject] = useState<ProjectInfo | null>(null)
  const [files, setFiles] = useState<FileNode[]>([])
  const [selectedFile, setSelectedFile] = useState('')
  const [editorContent, setEditorContent] = useState('')
  const [editorDirty, setEditorDirty] = useState(false)
  const [editorError, setEditorError] = useState('')
  const editorRequestRef = useRef(0)
  const editorSaveQueueRef = useRef<Promise<void>>(Promise.resolve())
  const [navigationNotice,setNavigationNotice] = useState<{path:string;view:string;label:string}>()
  const editorSnapshotRef = useRef({ projectPath: '', path: '', content: '', dirty: false })
  editorSnapshotRef.current = { projectPath: project?.path ?? '', path: selectedFile, content: editorContent, dirty: editorDirty }
  useEffect(() => { editorRequestRef.current += 1; setEditorError('') }, [project?.path])
  const [workbenchUi, dispatchWorkbenchUi] = useReducer(workbenchUiReducer, initialWorkbenchUiState)
  const {
    prompt,
    attachments: aiAttachments,
    plan: aiPlan,
    todo: aiTodo,
    planning,
    taskState: beginnerTaskState,
    outputStatus: aiOutputStatus,
    recovery: aiRecovery
  } = workbenchUi
  const setWorkbenchValue = <Key extends keyof WorkbenchUiState>(key: Key, value: SetStateAction<WorkbenchUiState[Key]>): void => {
    dispatchWorkbenchUi({ key, value })
  }
  const setPrompt = (value: SetStateAction<string>): void => setWorkbenchValue('prompt', value)
  const setAiAttachments = (value: SetStateAction<AiAttachment[]>): void => setWorkbenchValue('attachments', value)
  const setAiPlan = (value: SetStateAction<AiPlan | null>): void => setWorkbenchValue('plan', value)
  const setAiTodo = (value: SetStateAction<WorkbenchUiState['todo']>): void => setWorkbenchValue('todo', value)
  const setPlanning = (value: SetStateAction<boolean>): void => {
    setWorkbenchValue('planning', value)
  }
  const setBeginnerTaskState = (value: SetStateAction<BeginnerTaskState>): void => setWorkbenchValue('taskState', value)
  const setAiOutputStatus = (value: SetStateAction<WorkbenchUiState['outputStatus']>): void => setWorkbenchValue('outputStatus', value)
  const setAiRecovery = (value: SetStateAction<AiRecoveryInfo | null>): void => setWorkbenchValue('recovery', value)
  const [pendingWorkbenchEdit, setPendingWorkbenchEdit] = useState<{ conversationId: string; itemId: string; item?: AiTimelineItem } | null>(null)
  const sessionResetConversationIdsRef = useRef(new Set<string>())
  const workbenchAttachmentRestoreTokenRef = useRef(0)
  const handleEditTimelineItem = async (id: string, content: string): Promise<void> => {
    const conversationId = activeWorkbenchConversationIdRef.current
    const projectPath = project?.path
    const restoreToken = ++workbenchAttachmentRestoreTokenRef.current
    const selected = workbenchHistoryBrowse?.timeline.find(item => item.id === id) ?? aiTimelineRef.current.find((item) => item.id === id)
    if (!conversationId || !projectPath || !await requestConfirm({
      title: '编辑并重新发送这条消息？',
      message: '只会重置对话上下文，不会撤销 Agent 已经写入项目的文件。需要恢复代码时，请使用“版本记录”中的快照。',
      confirmLabel: '继续编辑',
      cancelLabel: '取消',
      actionIcon: 'continue'
    })) return
    const replay = selected?.replay
    setPrompt(replay?.prompt ?? content)
    setAiAttachments([])
    setPendingWorkbenchEdit({ conversationId, itemId: id, item: selected })
    const replayAttachments = replay?.attachments ?? []
    if (!replayAttachments.length) {
      setNotice('已回填到输入框；发送后将从这条消息重建对话上下文，项目文件保持当前状态')
      return
    }
    try {
      const restored = await window.modmind.ai.validateAttachments(replayAttachments, projectPath)
      if (activeWorkbenchConversationIdRef.current !== conversationId || workbenchAttachmentRestoreTokenRef.current !== restoreToken) return
      setAiAttachments(restored)
      const missing = replayAttachments.length - restored.length
      setNotice(missing
        ? `已恢复 ${restored.length} 个附件；${missing} 个附件已不存在，将使用已保存的文字上下文回退`
        : `已恢复 ${restored.length} 个附件；发送后将从这条消息重建对话上下文，项目文件保持当前状态`)
    } catch (error) {
      if (activeWorkbenchConversationIdRef.current !== conversationId || workbenchAttachmentRestoreTokenRef.current !== restoreToken) return
      setNotice(`附件恢复失败：${errorMessage(error)}；仍可使用已保存的文字上下文发送`)
    }
  }
  const handleDeleteTimelineItem = async (id: string): Promise<void> => {
    const conversationId = activeWorkbenchConversationIdRef.current
    const projectPath = projectPathRef.current
    const selected = workbenchHistoryBrowse?.timeline.find(item => item.id === id) ?? aiTimelineRef.current.find((item) => item.id === id)
    const generation = conversationGenerationRef.current.get(panelsKey(projectPath, conversationId))
    if (!conversationId || !projectPath || !selected) return
    if (generation === undefined) {
      setNotice('对话尚未加载完成，请稍后重试删除')
      return
    }
    if (!await requestConfirm({
      title: '删除这轮工作台对话？',
      message: '对话记录会被删除，但 Agent 已经修改的项目文件不会撤销。',
      detail: '需要恢复代码时，请使用“版本记录”中的快照。',
      confirmLabel: '删除对话',
      cancelLabel: '保留对话',
      tone: 'danger',
      actionIcon: 'delete'
    })) return
    if (activeWorkbenchConversationIdRef.current !== conversationId || projectPathRef.current !== projectPath) return
    try {
      if (workbenchHistoryPageRef.current && window.modmind.conversations.deleteHistoryItem) {
        await persistPagedWorkbenchWindow(projectPath, conversationId, aiTimelineRef.current)
        const updated = await window.modmind.conversations.deleteHistoryItem(projectPath, conversationId, generation, id)
        if (activeWorkbenchConversationIdRef.current !== conversationId || projectPathRef.current !== projectPath) return
        conversationGenerationRef.current.set(panelsKey(projectPath, conversationId), updated.generation)
        sessionResetConversationIdsRef.current.add(conversationId)
        setWorkbenchHistoryRetry(value => value + 1); setPendingWorkbenchEdit(null)
        setNotice('这轮对话已删除；项目文件保持当前状态')
        return
      }
      const timeline = workbenchDeleteTimelineItem(aiTimelineRef.current, id)
      const updated = await window.modmind.conversations.replaceView(projectPath, conversationId, generation, { timeline })
      if (activeWorkbenchConversationIdRef.current !== conversationId || projectPathRef.current !== projectPath) return
      conversationGenerationRef.current.set(panelsKey(projectPath, conversationId), updated.generation)
      sessionResetConversationIdsRef.current.add(conversationId)
      setAiTimeline(timeline)
      setNotice('这轮对话已删除；项目文件保持当前状态')
    } catch (error) {
      setNotice(`删除失败，对话记录未改变：${errorMessage(error)}`)
    }
    setPendingWorkbenchEdit(null)
  }
  const handleRewindTimelineTo = async (id: string): Promise<void> => {
    const projectPath = projectPathRef.current
    const conversationId = activeWorkbenchConversationIdRef.current
    const selected = workbenchHistoryBrowse?.timeline.find(item => item.id === id) ?? aiTimelineRef.current.find((item) => item.id === id)
    if (!conversationId || !selected || !await requestConfirm({
      title: '截断后续工作台对话？',
      message: `${selected.kind === 'user' ? '这条提问及其后的对话会被移除' : '这条回答会保留，其后的对话会被移除'}，项目文件不会回滚。`,
      detail: '需要恢复代码时，请使用“版本记录”中的快照。',
      confirmLabel: '截断对话',
      cancelLabel: '保留全部',
      tone: 'danger',
      actionIcon: 'restore'
    })) return
    if (projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== conversationId) return
    try {
      const paged = Boolean(workbenchHistoryPageRef.current)
      if (paged) await persistPagedWorkbenchWindow(projectPath, conversationId, aiTimelineRef.current)
      if (projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== conversationId) return
      const view = workbenchRewindTimelineTo(aiTimelineRef.current, id)
      const fork = await window.modmind.conversations.fork(projectPath, { sourceConversationId: conversationId, ...(paged ? { historyItemId: id } : {}), ...(selected.turnId ? selected.kind === 'user' ? { beforeTurnId: selected.turnId } : { throughTurnId: selected.turnId } : { throughSequence: aiTimelineRef.current.findIndex((item) => item.id === id) }), view: { timeline: view }, backend: workbenchSelectionRef.current.backend })
      if (projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== conversationId) return
      setWorkbenchConversations((current) => [...current, { id: fork.id, title: fork.title, createdAt: fork.createdAt, updatedAt: fork.updatedAt, sessionScope: workbenchSessionScope(fork.id) }])
      activateWorkbenchConversation(fork.id)
      if (fork.parent?.nativeMode !== 'native') sessionResetConversationIdsRef.current.add(fork.id)
      setNotice('已从此处创建新的对话分支；原对话仍保留')
    } catch (error) {
      if (projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== conversationId) return
      if (workbenchHistoryPageRef.current) { setNotice(`分支保存失败，原对话已保留：${errorMessage(error)}`); return }
      setAiTimeline((current) => workbenchRewindTimelineTo(current, id))
      sessionResetConversationIdsRef.current.add(conversationId)
      setNotice(`分支保存失败，已暂时截断当前视图：${errorMessage(error)}`)
    }
    setPendingWorkbenchEdit(null)
  }
  const [events, setEventState] = useState<PipelineEvent[]>([])
  const setEvents = useCallback((next: SetStateAction<PipelineEvent[]>): void => {
    setEventState(current => (typeof next === 'function' ? next(current) : next).slice(0, 500))
  }, [])
  const [buildResult, setBuildResult] = useState<PreflightResult | null>(null)
  const [buildError, setBuildError] = useState('')
  const [minecraftEvents, setMinecraftEvents] = useState<MinecraftRuntimeEvent[]>([])
  const [building, setBuilding] = useState(false)
  const [creatingSnapshot, setCreatingSnapshot] = useState(false)
  const [settings, setSettings] = useState<AgentSettings>(initialSettings)
  const [changelogSettingsReady, setChangelogSettingsReady] = useState(false)
  useLayoutEffect(() => { applyAppearance(normalizeAppearance(settings)) }, [settings.darkMode, settings.themePreset, settings.fontScale, settings.customThemeColors, settings.background])
  useEffect(() => window.modmind.settings.onAppearanceChanged(appearance => {
    if (settingsSavePendingRef.current > 0) return
    setSettings(previous => ({ ...previous, ...appearance }))
    applyAppearance(appearance)
  }), [])
  const [networkProxyDraft, setNetworkProxyDraft] = useState(initialSettings.networkProxyUrl)
  const [networkProxySaving, setNetworkProxySaving] = useState(false)
  const [networkProxyFeedback, setNetworkProxyFeedback] = useState('')
  const networkProxyDirtyRef = useRef(false)
  const [settingsFeedback, setSettingsFeedback] = useState('')
  const settingsRef = useRef<AgentSettings>(initialSettings)
  settingsRef.current = settings
  const settingsConfirmedRef = useRef<AgentSettings>(initialSettings)
  const settingsPendingPatchesRef = useRef(new Map<number, AgentSettingsPatch>())
  const settingsMutationRef = useRef(0)
  const settingsSaveTailRef = useRef(Promise.resolve())
  const settingsSavePendingRef = useRef(0)
  useEffect(() => {
    if (!networkProxyDirtyRef.current) setNetworkProxyDraft(settings.networkProxyUrl ?? '')
  }, [settings.networkProxyUrl])
  const [runningBackend, setRunningBackend] = useState<CodingBackend | undefined>(undefined)
  const cancellations = useRef(new Map<string, Promise<void>>())
  const [detectedJavaHomes, setDetectedJavaHomes] = useState<DetectedJavaHome[]>([])
  const [javaScanState, setJavaScanState] = useState<'idle' | 'scanning' | 'done' | 'failed'>('idle')
  const javaScanRequestedRef = useRef(false)
  const featurePlugins = useFeaturePlugins()
  const knowledgeProviders = useMemo<KnowledgeProvider[]>(() => featurePlugins.catalog.flatMap(entry =>
    entry.available && entry.manifest?.projectKnowledge && featureDefinitionApplies(entry.manifest, project) && project && !project.draft
      ? [{ ...entry.manifest.projectKnowledge, id: entry.id, version: featurePlugins.records.find(record => record.id === entry.id)?.contentHash ?? entry.version }]
      : []), [featurePlugins.catalog, featurePlugins.records, project])
  const installedPages = useMemo(() => featurePages(featurePlugins.modules), [featurePlugins.modules])
  const installedSettings = useMemo(() => featureSettings(featurePlugins.modules).filter(section => featurePageApplies(section, project, uiMode)), [featurePlugins.modules, project, uiMode])
  useEffect(() => {
    const coreViews = new Set(['workspace', 'inspiration', 'project-knowledge', 'build', 'code', 'settings', 'plugins', 'features', 'account'])
    if (!featurePlugins.ready || coreViews.has(view) || view.startsWith('plugin:')) return
    if (!installedPages.some(page => page.id === view && (!page.supports || page.supports(project, uiMode)))) {
      setView('features')
      setNotice('当前功能插件未安装、未启用或不支持此项目')
    }
  }, [featurePlugins.ready, installedPages, view, project, uiMode])
  const [detachedAlwaysOnTop, setDetachedAlwaysOnTop] = useState(false)
  const [titlebarMenuOpen, setTitlebarMenuOpen] = useState(false)
  const [fullScreen, setFullScreen] = useState(false)
  useEffect(() => {
    if (isDetachedWindow || !window.modmind.app.onFullScreenChanged) return
    let current = true
    const unsubscribe = window.modmind.app.onFullScreenChanged(value => {
      current = false
      setFullScreen(value)
      setTitlebarMenuOpen(false)
    })
    void window.modmind.app.getFullScreen().then(value => { if (current) setFullScreen(value) }).catch(() => {})
    return () => { current = false; unsubscribe() }
  }, [])
  const titlebarMenuRef = useRef<HTMLDivElement | null>(null)
  const mainContentRef = useRef<HTMLElement | null>(null)
  const viewScrollPositionsRef = useRef<Record<string, number>>({})
  const pageSnapshotsRef = useRef<Map<string, DiagnosticPageSnapshot>>(new Map())
  const [giteeSettings, setGiteeSettings] = useState<GiteeBuildSettings>({ repositoryUrl: '', branch: 'main', token: '' })
  const [giteeValidation, setGiteeValidation] = useState<GiteeBuildValidation | null>(null)
  const [giteeBuildResult, setGiteeBuildResult] = useState<GiteeBuildResult | null>(null)
  const [giteeBuildBusy, setGiteeBuildBusy] = useState<'save' | 'validate' | 'build' | ''>('')
  const [notice, setNoticeState] = useState('')
  // Professional mode keeps failures in the agent/diagnostics channel instead of
  // global toasts. Preserved exactly as before; the simplified mode that used to
  // surface them is gone, so this is now the only behaviour.
  const setNotice = (message: string): void => {
    if (/(failure|failed|error|unable|cannot|forbidden|timeout|insufficient|失败|错误|无法|不能|不足|异常|拒绝|超时|未通过|未完成)/i.test(message)) {
      setNoticeState('')
      return
    }
    setNoticeState(message)
  }
  const setErrorNotice = (_message: string): void => {}

  const capturePageSnapshot = (): DiagnosticPageSnapshot | null => {
    if (typeof document === 'undefined' || !document.documentElement) return null
    const root = cloneDiagnosticDom(document.documentElement)
    const originalControls = Array.from(document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select')).filter(control => !control.closest('.keep-alive-route[hidden]'))
    const clonedControls = Array.from(root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input, textarea, select'))
    originalControls.forEach((original, index) => {
      const clone = clonedControls[index]
      if (!clone) return
      if (original instanceof HTMLInputElement && (original.type === 'password' || original.hasAttribute('data-secret'))) {
        clone.value = ''
        clone.removeAttribute('value')
        clone.setAttribute('data-modmind-redacted', 'true')
      } else if (original instanceof HTMLInputElement) {
        clone.setAttribute('value', original.value)
        if (original.checked) clone.setAttribute('checked', 'checked')
        else clone.removeAttribute('checked')
      } else if (original instanceof HTMLTextAreaElement) {
        clone.textContent = original.value
      } else if (original instanceof HTMLSelectElement) {
        const clonedSelect = clone as HTMLSelectElement
        Array.from(clonedSelect.options).forEach((option, optionIndex) => {
          if (original.options[optionIndex]?.selected) option.setAttribute('selected', 'selected')
          else option.removeAttribute('selected')
        })
      }
    })
    root.querySelectorAll('.keep-alive-route[hidden]').forEach((route) => route.remove())
    const snapshot: DiagnosticPageSnapshot = {
      view,
      title: document.title,
      url: window.location.href,
      capturedAt: new Date().toISOString(),
      html: `<!doctype html>\n${root.outerHTML}`,
      state: { projectPath: project?.path, selectedFile, editorDirty, editorChars: editorContent.length, uiMode,
        workbench: { conversationId: activeWorkbenchConversationId, generation: conversationGenerationRef.current.get(workbenchTimelineKey), timelineEntries: aiTimeline.length, planning, backend: runningBackend },
        viewport: { width: window.innerWidth, height: window.innerHeight, devicePixelRatio: window.devicePixelRatio },
        appearance: { darkMode: settings.darkMode, themePreset: settings.themePreset },
        media: Array.from(document.querySelectorAll<HTMLMediaElement>('audio,video')).slice(0, 20).map(element => ({ currentTime: element.currentTime, duration: Number.isFinite(element.duration) ? element.duration : null, paused: element.paused, readyState: element.readyState, error: element.error?.code })) }
    }
    // Retain only writes that have not reached disk. Successful snapshots remain
    // available to diagnostics without keeping every visited page's HTML in RAM.
    const snapshotKey = `${project?.path ?? ''}\n${view}`
    pageSnapshotsRef.current.set(snapshotKey, snapshot)
    void window.modmind.diagnostics.savePageSnapshot(snapshot).then(() => {
      if (pageSnapshotsRef.current.get(snapshotKey) === snapshot) pageSnapshotsRef.current.delete(snapshotKey)
    }).catch(error => window.modmind.diagnostics.reportError({ name: 'DiagnosticPageSaveError', message: String(error) }, 'save-page-snapshot'))
    return snapshot
  }

  useEffect(() => {
    const timer = window.setTimeout(() => capturePageSnapshot(), 250)
    return () => window.clearTimeout(timer)
  }, [view, project?.path, uiMode])

  useEffect(() => {
    window.modmind.diagnostics.reportEvent?.({ operation: 'workspace-context', data: { view, projectPath: project?.path, selectedFile, editorDirty, uiMode } })
  }, [view, project?.path, selectedFile, editorDirty, uiMode])

  useEffect(() => {
    const timer = window.setTimeout(() => recordUiContentDiagnostic('editor-state', { projectPath: project?.path, relativePath: selectedFile, dirty: editorDirty, revision: editorRequestRef.current, draftStorage: 'current-process memory until saved' }, editorContent), 500)
    return () => window.clearTimeout(timer)
  }, [project?.path, selectedFile, editorDirty, editorContent])

  useEffect(() => {
    if (!isDetachedWindow) return
    void window.modmind.app.getDetachedWindowState()
      .then((state) => {
        if (state) setDetachedAlwaysOnTop(state.alwaysOnTop)
      })
      .catch(() => undefined)
  }, [])

  useLayoutEffect(() => {
    const element = mainContentRef.current?.querySelector<HTMLElement>('.settings-scroll-area') ?? mainContentRef.current
    if (!element) return
    const key = `${project?.path ?? 'launcher'}:${view}`
    element.scrollTop = viewScrollPositionsRef.current[key] ?? 0
    const rememberScroll = (): void => {
      viewScrollPositionsRef.current[key] = element.scrollTop
    }
    element.addEventListener('scroll', rememberScroll, { passive: true })
    return () => element.removeEventListener('scroll', rememberScroll)
  }, [project?.path, projectLauncherOpen, view])

  const navigateToView = (nextView: ViewId): void => {
    if (document.body.hasAttribute('data-moko-intro-locked')) return
    const element = mainContentRef.current?.querySelector<HTMLElement>('.settings-scroll-area') ?? mainContentRef.current
    if (element) {
      const key = `${project?.path ?? 'launcher'}:${view}`
      viewScrollPositionsRef.current[key] = element.scrollTop
    }
    setView(nextView)
  }

  const openProjectKnowledge = (origin: KnowledgeOrigin, content?: string): void => {
    if (!project || document.body.hasAttribute('data-moko-intro-locked')) return
    setKnowledgeRoute(current => ({
      projectPath: project.path,
      origin,
      collection: content === undefined ? current?.projectPath === project.path ? current.collection : undefined : { content }
    }))
    navigateToView('project-knowledge')
  }

  useEffect(() => {
    if (!knowledgeRoute || knowledgeRoute.projectPath === project?.path) return
    setKnowledgeRoute(null)
    if (view === 'project-knowledge') setView('workspace')
  }, [project?.path, knowledgeRoute, view])

  // A specialist belongs to one project, conversation and view; leaving any of them closes it.
  useEffect(() => {
    if (!specialistRoute) return
    if (specialistRoute.projectPath !== project?.path || view !== 'workspace') setSpecialistRoute(null)
  }, [project?.path, view, specialistRoute])

  useEffect(() => {
    if (!specialistRoute) return
    const onKeyDown = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !event.defaultPrevented) setSpecialistRoute(null) }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [specialistRoute])

  const aiRunTokensRef = useRef<Map<string, number>>(new Map())
  const nextAiRunToken = (projectPath: string, owner = activeWorkbenchConversationId): number => {
    const key = JSON.stringify([normalizeProjectPath(projectPath), owner])
    const token = (aiRunTokensRef.current.get(key) ?? 0) + 1
    aiRunTokensRef.current.set(key, token)
    return token
  }
  const isCurrentAiRunToken = (projectPath: string, token: number, owner = activeWorkbenchConversationId): boolean => aiRunTokensRef.current.get(JSON.stringify([normalizeProjectPath(projectPath), owner])) === token
    && activeWorkbenchConversationIdRef.current === owner && isForegroundProject(projectPath)
  const selectedRunIdentity = useRef<{ conversationId: string; sessionId?: string; runId: string } | undefined>(undefined)
  const workspaceSessionRef = useRef('')
  const [workbenchConversations, setWorkbenchConversations] = useState<WorkbenchConversation[]>([])
  const [activeWorkbenchConversationId, setActiveWorkbenchConversationState] = useState('')
  const [workbenchHistoryPreview, setWorkbenchHistoryPreview] = useState<(HistoryPreviewTarget & { projectPath: string; surface?: 'workspace' | 'inspiration' })>()
  const activeWorkbenchConversationIdRef = useRef('')
  const setActiveWorkbenchConversationId = (id: string): void => {
    activeWorkbenchConversationIdRef.current = id
    setActiveWorkbenchConversationState(id)
  }
  const panelsKey = (path: string, id: string): string => JSON.stringify([normalizeProjectPath(path), id])
  const emptyTimeline = useRef<AiTimelineItem[]>([]).current
  const [workbenchTimeline, setWorkbenchTimeline] = useState({ key: '', items: emptyTimeline })
  const workbenchTimelineKey = panelsKey(project?.path ?? '', activeWorkbenchConversationId)
  const aiTimeline = workbenchTimeline.key === workbenchTimelineKey ? workbenchTimeline.items : emptyTimeline
  const setAiTimeline = (value: SetStateAction<AiTimelineItem[]>): void => {
    const key = panelsKey(projectPathRef.current, activeWorkbenchConversationIdRef.current)
    setWorkbenchTimeline(current => {
      const items = typeof value === 'function' ? value(current.key === key ? current.items : emptyTimeline) : value
      return current.key === key && items === current.items ? current : { key, items }
    })
  }
  const preparationKey = JSON.stringify([project?.path, activeWorkbenchConversationId])
  const draftPreparing = preparingConversations.current.has(preparationKey)
  const [workbenchFeatures, changeWorkbenchFeatures] = useConversationFeatures('modmind.workbenchFeatures', project?.path, activeWorkbenchConversationId, readWorkbenchFeatureSelection)
  // Events that arrive while the conversation index is still loading belong to
  // the running task but cannot be placed yet. Dropping them made a live task
  // look frozen (no rows at all) until a reload re-read them from the journal.
  const pendingWorkbenchEventsRef = useRef<Array<
    { kind: 'progress'; event: PipelineEvent } | { kind: 'output'; event: AiOutputEvent }
  >>([])
  const droppedWorkbenchEventStatsRef = useRef<Map<string, number>>(new Map())
  const flushPendingWorkbenchEventsRef = useRef<() => void>(() => {})
  const workbenchConversationsLoadedRef = useRef(false)
  const workbenchIndexProjectRef = useRef('')
  const aiTimelineRef = useRef<AiTimelineItem[]>([])
  aiTimelineRef.current = aiTimeline
  const persistedWorkbenchIndexRef = useRef(new BudgetedCache<string, string>(8 * 1024 * 1024, 16, value => value.length * 2))
  const requestedWorkbenchIndexRef = useRef<Map<string, string>>(new Map())
  const persistedWorkbenchTimelineRef = useRef(new BudgetedCache<string, string>(16 * 1024 * 1024, 8, value => value.length * 2))
  const requestedWorkbenchTimelineRef = useRef<Map<string, string>>(new Map())
  const workbenchPersistenceGenerationRef = useRef(0)
  const projectPathRef = useRef('')
  projectPathRef.current = project?.path ?? ''
  useEffect(() => {
    let disposed = false
    const projectPath = project?.path
    if (!projectPath) {
      workspaceSessionRef.current = ''
      setPlanning(false)
      setAiRecovery(null)
      return () => { disposed = true }
    }
    workspaceSessionRef.current = ''
    if (!activeWorkbenchConversationId) return
    let request = 0
    const ownerKey = JSON.stringify([normalizeProjectPath(projectPath), activeWorkbenchConversationId])
    const refresh = (): void => {
      const sequence = ++request
      const token = aiRunTokensRef.current.get(ownerKey)
      void Promise.all([
        window.modmind.ai.getProjectTaskState(projectPath, activeWorkbenchConversationId),
        window.modmind.ai.getRecovery(projectPath, activeWorkbenchConversationId)
      ]).then(([state, recovery]) => {
        if (disposed || sequence !== request || token !== aiRunTokensRef.current.get(ownerKey) || projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== activeWorkbenchConversationId) return
        const active = state.runs?.find(run => run.conversationId === activeWorkbenchConversationId && run.surface === 'workspace')
        selectedRunIdentity.current = active && { conversationId: activeWorkbenchConversationId, runId: active.runId, sessionId: active.sessionId }
        workspaceSessionRef.current = state.codingSessionId ?? recovery.sessionId ?? ''
        if (!state.startedAt && state.externalTodo?.length) setAiTodo(current => current.length ? current : state.externalTodo!)
        setRunningBackend(state.backend ?? recovery.backend)
        setPlanning(Boolean(state.startedAt))
        setAiOutputStatus(state.startedAt ? 'running' : 'idle')
        setAiRecovery(recovery.pending ? recovery : null)
      }).catch(() => undefined)
    }
    const remove = window.modmind.ai.onTaskStateChanged?.((changed, _revision, owner) => {
      if ((!owner || owner === activeWorkbenchConversationId) && normalizeProjectPath(changed) === normalizeProjectPath(projectPath)) refresh()
    })
    refresh()
    return () => { disposed = true; remove?.() }
  }, [project?.path, activeWorkbenchConversationId])
  const workspacePromptHistoryRef = useRef<Map<string, string[]>>(new Map())
  const cancelAi = (): void => {
    const cancelKey = JSON.stringify([projectPathRef.current, activeWorkbenchConversationId])
    if (!activeWorkbenchConversationId || cancellations.current.has(cancelKey)) return
    const taskProjectPath = projectPathRef.current
    if (!taskProjectPath) return
    // Pausing keeps the project checkpoint and Codex session for a later
    // natural-language "继续" or explicit recovery.
    const stopToken = nextAiRunToken(taskProjectPath)
    setAiRecovery(null)
    const isCurrentStop = (): boolean => normalizeProjectPath(projectPathRef.current) === normalizeProjectPath(taskProjectPath)
      && isCurrentAiRunToken(taskProjectPath, stopToken)
    const finishStopping = (): void => {
      setPlanning(false)
      setRunningBackend(undefined)
      setBeginnerTaskState('idle')
      setAiOutputStatus('idle')
      setAiTimeline((current) => settleWorkbenchActivity(current))
      setNotice('任务已停止')
      void window.modmind.ai.getRecovery(taskProjectPath, activeWorkbenchConversationId).then(recovery => {
        if (recovery.lifecycle === 'paused' && recovery.pending && isCurrentStop()) setAiRecovery(recovery)
      }).catch(() => undefined)
    }
    setNotice('正在停止任务…')
    const cancellation = (async (): Promise<void> => {
      try {
        const result = await window.modmind.ai.cancelCode(workspaceSessionRef.current || undefined, taskProjectPath, activeWorkbenchConversationId, selectedRunIdentity.current?.conversationId === activeWorkbenchConversationId && selectedRunIdentity.current.sessionId === workspaceSessionRef.current ? selectedRunIdentity.current.runId : undefined)
        if (!isCurrentStop()) return
        if (result.status === 'timed_out') {
          setNoticeState('停止超时，仍在尝试关闭任务')
          const deadline = Date.now() + 20_000
          while (isCurrentStop() && Date.now() < deadline) {
            await new Promise(resolve => window.setTimeout(resolve, 500))
            if (!isCurrentStop()) return
            const state = await window.modmind.ai.getProjectTaskState(taskProjectPath, activeWorkbenchConversationId).catch(() => null)
            if (!isCurrentStop()) return
            if (state && !state.startedAt) {
              finishStopping()
              return
            }
          }
          if (isCurrentStop()) setNoticeState('还没停下来，可以再点一次停止；需要排查时在 设置 → 诊断日志 里导出')
          return
        }
        finishStopping()
      } catch (error) {
        const taskState = await window.modmind.ai.getProjectTaskState(taskProjectPath, activeWorkbenchConversationId).catch(() => null)
        if (!isCurrentStop()) return
        if (taskState && !taskState.startedAt) finishStopping()
        else setNoticeState(`停止失败：${errorMessage(error)}`)
      } finally {
        cancellations.current.delete(cancelKey)
      }
    })()
    cancellations.current.set(cancelKey, cancellation)
    void cancellation
  }
  type ConversationPanels = Pick<ProjectWorkbenchState, 'events' | 'aiPlan' | 'aiTodo' | 'beginnerTaskState'>
  const conversationPanels = useRef(new BudgetedCache<string, ConversationPanels>(16 * 1024 * 1024, 64,
    state => JSON.stringify(state).length * 2))
  const readPanels = (path: string, id: string): ConversationPanels => conversationPanels.current.get(panelsKey(path, id))
    ?? { events: [], aiPlan: null, aiTodo: [], beginnerTaskState: 'idle' }
  const conversationDrafts = useRef(new Map<string, { text: string; files: AiAttachment[] }>())
  const activateWorkbenchConversation = (conversationId: string): void => {
    workbenchHistoryCancelRef.current()
    conversationPanels.current.set(panelsKey(projectPathRef.current, activeWorkbenchConversationId), { events, aiPlan, aiTodo, beginnerTaskState })
    const panels = readPanels(projectPathRef.current, conversationId)
    setEvents(panels.events)
    setBeginnerTaskState(panels.beginnerTaskState)
    const from = JSON.stringify([projectPathRef.current, activeWorkbenchConversationId])
    if (prompt || aiAttachments.length) conversationDrafts.current.set(from, { text: prompt, files: aiAttachments })
    else conversationDrafts.current.delete(from)
    const draft = conversationDrafts.current.get(JSON.stringify([projectPathRef.current, conversationId]))
    setPrompt(draft?.text ?? '')
    setAiAttachments(draft?.files ?? [])
    setWorkbenchHistoryState('loading')
    setPendingWorkbenchEdit(null)
    setActiveWorkbenchConversationId(conversationId)
    try { localStorage.setItem('modmind-selected-chat:' + projectPathRef.current, conversationId) } catch { /* Current selection remains usable. */ }
    // Clearing the loaded key makes the timeline effect reload from the new
    // conversation's own file; the plan/todo panel resets with it.
    setAiHistoryLoadedKey('')
    setAiTimeline([])
    setAiPlan(panels.aiPlan)
    setAiTodo(panels.aiTodo)
    workspaceSessionRef.current = ''
    selectedRunIdentity.current = undefined
    setPlanning(false)
    setAiRecovery(null)
    setAiOutputStatus('idle')
  }
  const selectWorkbenchConversation = (conversationId: string): void => {
    if (conversationId === activeWorkbenchConversationId) return
    if (!workbenchConversations.some((item) => item.id === conversationId)) return
    setSpecialistRoute(null)
    activateWorkbenchConversation(conversationId)
  }
  const startWorkbenchConversation = async (purpose?: 'discussion'): Promise<void> => {
    if (!workbenchConversationsLoadedRef.current) { setNotice('请先重试读取对话列表，再新建对话'); return }
    const created = createWorkbenchConversation(workbenchConversations, new Date())
    if (purpose) created.conversation.purpose = purpose
    const projectPath = projectPathRef.current
    if (!projectPath) return
    try {
      await requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(projectPath, created.conversations), '新对话索引')
      await ensureConversationProjection(projectPath, { id: created.conversation.id, title: created.conversation.title, titleSource: created.conversation.titleSource, surface: 'workspace', view: { timeline: [] } })
      if (projectPathRef.current !== projectPath || workbenchIndexProjectRef.current !== projectPath) return
      setWorkbenchConversations(current => [...current, created.conversation])
      // The new id is not present in this render's conversation array yet, so it
      // must bypass selectWorkbenchConversation's stale-array membership guard.
      activateWorkbenchConversation(created.conversation.id)
    } catch (error) {
      setNotice(`新建对话失败，未安全保存：${errorMessage(error)}`)
    }
  }
  const deleteWorkbenchConversation = async (conversationId: string): Promise<void> => {
    if (preparingConversations.current.has(JSON.stringify([project?.path, conversationId]))) return
    const target = workbenchConversations.find((item) => item.id === conversationId)
    if (!target) return
    const remaining = removeWorkbenchConversation(workbenchConversations, conversationId)
    if (!remaining.length) return
    const projectPath = projectPathRef.current
    if (!projectPath) return
    try {
      await requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(projectPath, remaining), '删除后的对话索引')
    } catch (error) {
      setNotice(`删除对话已取消：无法安全保存索引（${errorMessage(error)}）`)
      return
    }
    if (projectPathRef.current === projectPath) setWorkbenchConversations(current => removeWorkbenchConversation(current, conversationId))
    sessionResetConversationIdsRef.current.delete(conversationId)
    if (pendingWorkbenchEdit?.conversationId === conversationId) setPendingWorkbenchEdit(null)
    if (projectPathRef.current === projectPath && conversationId === activeWorkbenchConversationIdRef.current) activateWorkbenchConversation(remaining[0].id)
    if (projectPath) {
      await window.modmind.conversations.delete(projectPath, conversationId).catch((error) => setNotice(`原生会话清理未完全成功：${errorMessage(error)}`))
      void window.modmind.project.deleteWorkbenchData(`.modmind/workbench-timeline-${conversationId}.json`, projectPath).catch(() => undefined)
      if (isLegacyWorkbenchConversation(target)) {
        // The original conversation keeps the pre-beta 'workspace' scope: its
        // timeline and session pointer still live in the legacy single files.
        void window.modmind.project.deleteWorkbenchData('.modmind/workbench-timeline.json', projectPath).catch(() => undefined)
        void window.modmind.project.deleteWorkbenchData('.modmind/external-agents/session-codex.json', projectPath).catch(() => undefined)
        try {
          for (const backend of ['quota', 'codex']) localStorage.removeItem(`${projectPath}:${backend}`)
        } catch { /* storage is optional */ }
      } else {
        void window.modmind.project.deleteWorkbenchData(`.modmind/external-agents/sessions/workspace/${conversationId}`, projectPath).catch(() => undefined)
      }
      try { localStorage.removeItem(`${projectPath}:${settings.codingBackend}:${conversationId}`) } catch { /* storage is optional */ }
    }
  }
  const renameWorkbenchConversation = async (conversationId: string): Promise<void> => {
    const selected = workbenchConversations.find(entry => entry.id === conversationId)
    const projectPath = projectPathRef.current
    if (!selected || !projectPath) return
    const title = await requestPrompt({ title: '重命名对话', inputLabel: '对话名称', value: selected.title, confirmLabel: '保存名称' })
    if (title === null) return
    try {
      await ensureConversationProjection(projectPath, { id: conversationId, surface: 'workspace', title: selected.title, titleSource: selected.titleSource })
      const renamed = await window.modmind.conversations.rename(projectPath, conversationId, title)
      const next = workbenchConversations.map(entry => entry.id === conversationId ? { ...entry, title: renamed.title, titleSource: 'manual' as const } : entry)
      await requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(projectPath, next), '重命名后的对话索引')
      setWorkbenchConversations(next)
    } catch (error) { setNotice(`重命名对话失败：${errorMessage(error)}`) }
  }
  const toggleWorkbenchPin = async (conversationId: string): Promise<void> => {
    const selected = workbenchConversations.find(entry => entry.id === conversationId)
    const projectPath = projectPathRef.current
    if (!selected || !projectPath) return
    try {
      await ensureConversationProjection(projectPath, { id: conversationId, surface: 'workspace', title: selected.title, titleSource: selected.titleSource })
      const updated = await window.modmind.conversations.pin(projectPath, conversationId, !selected.pinned)
      const next = sortWorkbenchConversations(workbenchConversations.map(entry => entry.id === conversationId ? { ...entry, pinned: updated.pinned } : entry))
      await requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(projectPath, next), '置顶后的对话索引')
      setWorkbenchConversations(next)
    } catch (error) { setNotice(`置顶状态保存失败：${errorMessage(error)}`) }
  }
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || !planning || document.querySelector('[role="dialog"]')) return
      event.preventDefault()
      cancelAi()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [planning])

  useEffect(() => {
    if (!planning) setAiTimeline((current) => settleWorkbenchActivity(current))
  }, [planning])
  const [deviceState, setDeviceState] = useState<DeviceConnectionState>({ status: 'disconnected', configured: false })
  const [mcpBridgeState, setMcpBridgeState] = useState<McpBridgeState>({ enabled: false, running: false, projectPath: null, projectName: null, mcpConfigPath: null, startedAt: null })
  const [mcpBridgeBusy, setMcpBridgeBusy] = useState(false)
  const [deviceBusy, setDeviceBusy] = useState(false)
  const accountProfile = useAccountProfile(deviceState, view === 'account')
  const quota = accountQuotaBalance(deviceState)
  const balanceText = quota.credits === null ? '—' : `◈ ${groupQuotaCredits(quota.credits)}`
  function openAccountPage(): void {
    if (document.body.hasAttribute('data-moko-intro-locked')) return
    setTitlebarMenuOpen(false)
    const open = () => {
      ++navigationIntent.current
      setProjectLauncherOpen(false)
      navigateToView('account')
    }
    if (developerOpen) leaveDeveloperWorkbench.current?.(open)
    else open()
  }
  const activeModelPolicy = useModelPolicy()
  const [beginnerAiPreferences, setBeginnerAiPreferences] = useState<BeginnerAiPreferences>({ model: activeModelPolicy.defaultModel, reasoningLevel: DEFAULT_REASONING_EFFORT, fastMode: false })
  const [workbenchAiSelectionOverride, setWorkbenchAiOverride, effort, chooseEffort, hasPinnedWorkbenchSelection] = useSurfaceAiSelection('workspace', project?.path, activeWorkbenchConversationId)
  const workbenchAiOverride = hasPinnedWorkbenchSelection || !settings.workbenchManagedExplicit ? workbenchAiSelectionOverride : undefined
  const workbenchOverrideRef = useRef(workbenchAiOverride)
  workbenchOverrideRef.current = workbenchAiOverride
  const workbenchDefaultBackend = hasPinnedWorkbenchSelection && workbenchAiOverride ? workbenchAiOverride.backend : settings.codingBackend
  const workbenchBaseSelection = workbenchAiOverride?.backend === workbenchDefaultBackend ? workbenchAiOverride : defaultAiSelection(workbenchDefaultBackend, beginnerAiPreferences, settings.externalAgents)
  const workbenchEffortOptions = workbenchBaseSelection.backend === 'quota' ? beginnerAiPreferences.reasoningEffortOptions
    : codexProfileReasoningOptions(workbenchBaseSelection.codexProfileId, settings.activeCodexProfileId, settings.externalAgents, settings.codexProfiles)
  const workbenchAiSelection = applyConversationEffort(workbenchBaseSelection.backend === 'codex' && !workbenchBaseSelection.codexProfileId && settings.activeCodexProfileId ? { ...workbenchBaseSelection, codexProfileId: settings.activeCodexProfileId } : workbenchBaseSelection, effort, workbenchEffortOptions)
  const workbenchSelectionRef = useMemo(() => ({ current: workbenchAiSelection }), [preparationKey])
  workbenchSelectionRef.current = workbenchAiSelection
  const pendingModelSwitches = useRef(new Map<string, { ready: Promise<boolean>; cancelled: boolean }>())
  const modelSwitchQueues = useRef(new Map<string, Promise<QuotaModelSwitchResult | null>>())
  const workbenchModelSwitching = pendingModelSwitches.current.has(preparationKey)
  const [workbenchModelSwitchMessage, setWorkbenchModelSwitchMessage] = useState('')
  useEffect(() => setWorkbenchModelSwitchMessage(''), [preparationKey])
  const canManageWorkbenchModel = deviceState.provider !== 'custom' && (settings.workbenchManagedExplicit || (workbenchAiSelection.billing ?? deviceState.billing) !== 'free')
  const managesWorkbenchModel = canManageWorkbenchModel && settings.workbenchModelMode !== 'manual'
  useLiveAiSelection(workbenchAiSelection, project?.path, 'workspace', activeWorkbenchConversationId, setWorkbenchModelSwitchMessage, !workbenchAiSelection.managedTier && !(workbenchDefaultBackend === 'quota' && managesWorkbenchModel && !workbenchAiOverride))
  const workbenchAiPreferences = { ...beginnerAiPreferences, model: workbenchAiSelection.model, account: workbenchAiSelection.account, group: workbenchAiSelection.group, billing: workbenchAiSelection.billing, reasoningLevel: workbenchAiSelection.reasoningLevel,
    reasoningEffortOptions: workbenchEffortOptions }
  const connectionCatalog = useMemo(() => composerConnections(settings.codexProfiles, settings.externalAgents?.codex?.connectionRevision), [settings.codexProfiles, settings.externalAgents?.codex?.connectionRevision])
  const [beginnerAvailableModels, setBeginnerAvailableModels] = useState<AiModelInfo[]>([])
  const [beginnerModelProviders, setBeginnerModelProviders] = useState<CatalogProvider[]>()
  const [tierCatalog, setTierCatalog] = useState<Pick<QuotaModelCatalog, 'models' | 'providers' | 'routes'>>()
  const beginnerManagedTiers = useMemo(() => visibleWorkbenchTiers(tierCatalog), [tierCatalog, activeModelPolicy])
  const applyBeginnerCatalog = useCallback((catalog: Pick<QuotaModelCatalog, 'models' | 'providers' | 'routes'>): void => {
    setBeginnerAvailableModels(catalog.models)
    setBeginnerModelProviders(catalog.providers)
    setTierCatalog(catalog)
  }, [])
  const [initialCatalogLoading, setInitialCatalogLoading] = useState(true)
  const [scanningBeginnerModels, setScanningBeginnerModels] = useState(false)
  const [beginnerModelScanMessage, setBeginnerModelScanMessage] = useState('连接账号后查看可用模型')
  const [savingAiPreferences, setSavingAiPreferences] = useState(false)
  const [exportArtifactAvailable, setExportArtifactAvailable] = useState(false)
  const [diagnosticExporting, setDiagnosticExporting] = useState(false)
  const [diagnosticOptions, setDiagnosticOptions] = useState<DiagnosticExportOptions>({})
  const [changelog, setChangelog] = useState<AppChangelogSnapshot | null>(null)
  const [changelogTarget, setChangelogTarget] = useState<AppChangelogTarget | null>(null)
  const [changelogTour, setChangelogTour] = useState<ChangelogTourStep[] | null>(null)
  const [release20CurtainReady, setRelease20CurtainReady] = useState(false)
  const release20SplashTakeover = Boolean(changelog && isMajorRelease20(changelog.currentVersion, changelog.previousVersion) && !changelogTarget && release20CurtainReady)
  // The cover protects startup and project transitions, yielding immediately when the 2.0 opening curtain takes over.
  useAppLoading(!appDialogRequest && !release20SplashTakeover && (bootstrapping || projectTransitionPending || developerTransitionPending || onboardingTransitionPending))
  useEffect(() => {
    if (!changelog || !isMajorRelease20(changelog.currentVersion, changelog.previousVersion) || changelogTarget) {
      setRelease20CurtainReady(false)
    }
  }, [changelog, changelogTarget])
  useEffect(() => {
    if (changelogTarget && view !== 'settings' && view !== 'account') { setChangelogTarget(null); setChangelog(null) }
  }, [view, changelogTarget])
  const [startupChangelogChecked, setStartupChangelogChecked] = useState(false)
  const startupChangelogRef = useRef<AppChangelogSnapshot | null | undefined>(undefined)
  useEffect(() => {
    if (isDetachedWindow) return
    let live = true
    void window.modmind.app.getChangelog().then(snapshot => {
      if (!live) return
      startupChangelogRef.current = snapshot
      // On 2.0.0 (or 2.0.x upgraded from 1.x/preview) automatic upgrade launch, mount Release20Showcase immediately so its opening animation replaces the white HTML loading splash.
      if (snapshot.automatic && isMajorRelease20(snapshot.currentVersion, snapshot.previousVersion)) {
        setChangelog(snapshot)
        setStartupChangelogChecked(true)
      }
    }).catch(() => {
      if (live) {
        startupChangelogRef.current = null
        setStartupChangelogChecked(true)
      }
    })
    return () => { live = false }
  }, [isDetachedWindow])
  useEffect(() => {
    if (isDetachedWindow || bootstrapping || startupChangelogChecked) return
    let live = true
    let observer: MutationObserver | undefined
    const applySnapshot = (snapshot: AppChangelogSnapshot | null): void => {
      if (!live) return
      if (!snapshot) { setStartupChangelogChecked(true); return }
      const reveal = (): void => {
        if (document.body.hasAttribute('data-loading-covered')) return
        observer?.disconnect()
        if (snapshot.automatic) setChangelog(snapshot)
        setStartupChangelogChecked(true)
      }
      observer = new MutationObserver(reveal)
      observer.observe(document.body, { attributes: true, attributeFilter: ['data-loading-covered'] })
      reveal()
    }
    if (startupChangelogRef.current !== undefined) {
      applySnapshot(startupChangelogRef.current)
    } else {
      void window.modmind.app.getChangelog().then(applySnapshot).catch(() => { if (live) setStartupChangelogChecked(true) })
    }
    return () => { live = false; observer?.disconnect() }
  }, [isDetachedWindow, bootstrapping, startupChangelogChecked])
  const [appUpdateState, setAppUpdateState] = useState<AppUpdateState>({ phase: 'idle', currentVersion: '' })
  const [updateDialog, setUpdateDialog] = useState<'available' | 'downloaded' | null>(null)
  const [updateActionBusy, setUpdateActionBusy] = useState(false)
  const updateAvailable = !appUpdateState.installAfterDownload && (appUpdateState.phase === 'available'
    || (appUpdateState.phase === 'error' && appUpdateState.operation !== 'reinstall' && !!appUpdateState.latestVersion))
  const updateReady = appUpdateState.phase === 'downloaded' && !appUpdateState.installAfterDownload
  const updateInfo = updateAvailable && updateDialog === 'available' ? appUpdateState : null
  const updateDownloadedOpen = updateReady && updateDialog === 'downloaded'
  const railUpdate = updateReady || updateAvailable ? {
    label: updateReady ? `ModMind ${appUpdateState.latestVersion} 已下载，查看安装选项` : `发现 ModMind ${appUpdateState.latestVersion}，查看更新`,
    onClick: () => setUpdateDialog(updateReady ? 'downloaded' : 'available')
  } : undefined
  useEffect(() => {
    if (isDetachedWindow) return
    let live = true
    let received = false
    const apply = (state: AppUpdateState): void => {
      setAppUpdateState(state)
      if (state.phase === 'downloaded' && !state.installAfterDownload) setUpdateDialog('downloaded')
      else if (state.phase !== 'available') setUpdateDialog(null)
    }
    const unsubscribe = window.modmind.app.onUpdateState(state => {
      received = true
      apply(state)
      if (state.phase === 'error' && state.message) setNotice((state.operation === 'reinstall' ? '重装失败：' : '应用更新失败：') + state.message)
    })
    void window.modmind.app.getUpdateState().then(async state => {
      if (!live || received) return
      apply(state)
      if (state.phase === 'downloading' || state.phase === 'downloaded' || state.phase === 'installing' || state.phase === 'checking') return
      const result = await window.modmind.app.checkForUpdates()
      if (live && result?.updateAvailable) setUpdateDialog('available')
    }).catch(() => undefined)
    return () => { live = false; unsubscribe() }
  }, [isDetachedWindow])
  const [externalAgents, setExternalAgents] = useState<ExternalAgentStatus[]>([])
  const [externalAgentsReady, setExternalAgentsReady] = useState(false)
  useEffect(() => {
    if (view !== 'settings' || externalAgentsReady) return
    let current = true
    void window.modmind.externalAgents.detect().then(list => { if (current) setExternalAgents(list) }).catch(() => undefined).finally(() => { if (current) setExternalAgentsReady(true) })
    return () => { current = false }
  }, [view, externalAgentsReady])
  const [localCodexScan, setLocalCodexScan] = useState<LocalCodexScan | null>(null)
  const [localCodexScanning, setLocalCodexScanning] = useState(false)
  const [localCodexScanError, setLocalCodexScanError] = useState('')
  const localCodexScanInFlight = useRef<Promise<LocalCodexScan | null> | null>(null)
  const localCodexScanGeneration = useRef(0)
  const [aiSettingsTab, setAiSettingsTab] = useState<CodingBackend | null>(null)
  const visibleAiSettingsTab = aiSettingsTab ?? settings.codingBackend

  const [installingAgents, setInstallingAgents] = useState<Partial<Record<ExternalAgentKind, boolean>>>({})
  const [configuringAgents, setConfiguringAgents] = useState<Partial<Record<ExternalAgentKind, boolean>>>({})
  const [agentDraft, setAgentDraft] = useState<ExternalAgentConfiguration>({})
  const localCodexHasStoredKey = Boolean(
    sameApiBaseUrl(agentDraft.baseUrl, settings.externalAgents?.codex?.baseUrl) && settings.externalAgents?.codex?.hasStoredKey
    || sameApiBaseUrl(agentDraft.baseUrl, localCodexScan?.baseUrl) && localCodexScan?.hasApiKey
  )
  const [agentDraftName, setAgentDraftName] = useState('')
  const [draftIsNew, setDraftIsNew] = useState(false)
  const [pendingNewProfileId, setPendingNewProfileId] = useState<string | null>(null)
  const connectionTestGeneration = useRef(0)
  const [testingConnection, setTestingConnection] = useState(false)
  const [connectionTest, setConnectionTest] = useState<CodexConnectionTestResult | null>(null)
  const [connectionTestError, setConnectionTestError] = useState('')
  const invalidateConnectionTest = (): void => { connectionTestGeneration.current += 1; setTestingConnection(false); setConnectionTest(null); setConnectionTestError('') }
  const initializedCodexProfileNameRef = useRef(false)
  useEffect(() => {
    if (initializedCodexProfileNameRef.current) return
    const active = settings.codexProfiles?.find((p) => p.id === settings.activeCodexProfileId)
    if (active) {
      setAgentDraftName(active.name)
      initializedCodexProfileNameRef.current = true
    }
  }, [settings.codexProfiles, settings.activeCodexProfileId])
  const [aiHistoryLoadedKey, setAiHistoryLoadedKey] = useState('')
  const [workbenchPersistenceState, setWorkbenchPersistenceState] = useState<WorkbenchPersistenceState>('loading')
  const [workbenchPersistenceMessage, setWorkbenchPersistenceMessage] = useState('正在读取对话')
  const [workbenchHistoryState, setWorkbenchHistoryState] = useState<'loading' | 'ready' | 'error'>('loading')
  const persistedProjectionTimelinesRef = useRef(new WeakSet<AiTimelineItem[]>())
  const workbenchHistoryPageRef = useRef<import('../../shared/types').ConversationHistoryPage | null>(null)
  const [workbenchHistoryBrowse, setWorkbenchHistoryBrowse] = useState<(HistorySegment<AiTimelineItem> & { segments: HistorySegment<AiTimelineItem>[] }) | null>(null)
  const [workbenchHistoryPaging, setWorkbenchHistoryPaging] = useState(false)
  const [workbenchHistoryPageError, setWorkbenchHistoryPageError] = useState('')
  const [workbenchHistorySaveError, setWorkbenchHistorySaveError] = useState('')
  const workbenchHistoryPagingRef = useRef(false)
  type HistoryDirection = 'older' | 'newer' | Pick<TurnMark, 'id' | 'offset'>
  const workbenchHistoryDirectionRef = useRef<HistoryDirection>('older')
  const browsingHistory = workbenchHistoryBrowse !== null
  const liveOutlineTurns = useMemo(() => browsingHistory ? presentChat(aiTimeline, describeWorkRow).turns : undefined, [aiTimeline, browsingHistory])
  const workbenchHistoryPageRequestRef = useRef(0)
  const workbenchHistoryWrites = useRef(new Map<string, Promise<unknown>>())
  const persistPagedWorkbenchWindow = (projectPath: string, id: string, timeline: AiTimelineItem[], requestedPage = workbenchHistoryPageRef.current): Promise<import('../../shared/types').ConversationHistoryPage | null> => {
    const key = panelsKey(projectPath, id)
    const saving = (workbenchHistoryWrites.current.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const live = workbenchHistoryPageRef.current
      const page = projectPathRef.current === projectPath && live?.document.id === id ? live : requestedPage
      if (!page || page.document.id !== id || !window.modmind.conversations.saveHistoryWindow) throw new Error('对话位置已变化，未覆盖旧历史')
      if (persistedProjectionTimelinesRef.current.has(timeline) && page.document.checkpointSequence >= page.document.lastSequence) return page
      const result = await window.modmind.conversations.saveHistoryWindow(projectPath, id, page.document.generation, page.token, page.start, timeline)
      if (!result) throw new Error('对话保存后无法回读')
      // Saving replaces only the editable tail. Older question positions stay valid.
      const updated = { ...result, turnOutline: page.turnOutline }
      if (projectPathRef.current === projectPath && activeWorkbenchConversationIdRef.current === id && workbenchHistoryPageRef.current === page) workbenchHistoryPageRef.current = updated
      // A degraded commit advances the token too; keep it retryable without claiming a dual save.
      if (updated.writeResult?.durability === 'degraded') throw new Error(updated.writeResult.warning ?? '冗余备份尚未全部完成')
      persistedProjectionTimelinesRef.current.add(timeline)
      return updated
    })
    workbenchHistoryWrites.current.set(key, saving)
    return saving.finally(() => { if (workbenchHistoryWrites.current.get(key) === saving) workbenchHistoryWrites.current.delete(key) })
  }
  const saveCurrentWorkbenchHistory = async (projectPath: string, id: string, timeline: AiTimelineItem[]): Promise<void> => {
    const isCurrent = (): boolean => projectPathRef.current === projectPath && activeWorkbenchConversationIdRef.current === id
    if (!isCurrent()) return
    try {
      await persistPagedWorkbenchWindow(projectPath, id, timeline)
      if (isCurrent()) setWorkbenchHistorySaveError('')
    } catch (error) {
      if (isCurrent()) setWorkbenchHistorySaveError(`历史暂未保存：${errorMessage(error)}`)
    }
  }
  const [workbenchHistoryRetry, setWorkbenchHistoryRetry] = useState(0)
  const [workbenchIndexRetry, setWorkbenchIndexRetry] = useState(0)
  const workbenchHistoryCancelRef = useRef<() => void>(() => {})
  const conversationGenerationRef = useRef(new Map<string, number>())
  const aiOutputHistoryPath = project && activeWorkbenchConversationId ? `.modmind/workbench-timeline-${activeWorkbenchConversationId}.json` : ''
  // One conversation has one timeline across all execution backends.
  const aiOutputHistoryKey = project && workbenchIndexProjectRef.current === project.path && activeWorkbenchConversationId
    ? `${project.path}:${activeWorkbenchConversationId}` : ''
  const workbenchConversationsFile = '.modmind/workbench-conversations.json'
  const legacyWorkbenchTimelineFile = '.modmind/workbench-timeline.json'
  const applyWorkbenchWriteResult = (result: Awaited<ReturnType<typeof window.modmind.project.writeWorkbenchData>>, generation: number): void => {
    if (generation !== workbenchPersistenceGenerationRef.current) return
    if (result.durability === 'redundant') {
      setWorkbenchPersistenceState('saved')
      setWorkbenchPersistenceMessage('已双重保存')
      return
    }
    setWorkbenchPersistenceState('degraded')
    setWorkbenchPersistenceMessage(result.warning ?? '对话已保存，但冗余备份未全部完成')
  }
  const persistWorkbenchIndexNow = async (projectPath: string, conversations: WorkbenchConversation[]): Promise<Awaited<ReturnType<typeof window.modmind.project.writeWorkbenchData>>> => {
    const content = JSON.stringify(conversations)
    const key = `${projectPath}\n${workbenchConversationsFile}`
    requestedWorkbenchIndexRef.current.set(key, content)
    const generation = ++workbenchPersistenceGenerationRef.current
    setWorkbenchPersistenceState('saving')
    setWorkbenchPersistenceMessage('正在保存对话索引')
    try {
      const result = await window.modmind.project.writeWorkbenchData(workbenchConversationsFile, content, projectPath)
      if (requestedWorkbenchIndexRef.current.get(key) === content) {
        persistedWorkbenchIndexRef.current.set(key, content)
        requestedWorkbenchIndexRef.current.delete(key)
      }
      applyWorkbenchWriteResult(result, generation)
      return result
    } catch (error) {
      if (requestedWorkbenchIndexRef.current.get(key) === content) requestedWorkbenchIndexRef.current.delete(key)
      if (generation === workbenchPersistenceGenerationRef.current) {
        setWorkbenchPersistenceState('error')
        setWorkbenchPersistenceMessage(`对话索引保存失败：${errorMessage(error)}`)
      }
      throw error
    }
  }
  const persistWorkbenchTimelineNow = async (
    projectPath: string,
    historyPath: string,
    historyKey: string,
    timeline: AiTimelineItem[],
    content = JSON.stringify(timeline)
  ): Promise<Awaited<ReturnType<typeof window.modmind.project.writeWorkbenchData>>> => {
    const key = `${projectPath}\n${historyKey}`
    requestedWorkbenchTimelineRef.current.set(key, content)
    const generation = ++workbenchPersistenceGenerationRef.current
    setWorkbenchPersistenceState('saving')
    setWorkbenchPersistenceMessage('正在保存对话')
    try {
      const result = await window.modmind.project.writeWorkbenchData(historyPath, content, projectPath)
      if (requestedWorkbenchTimelineRef.current.get(key) === content) {
        persistedWorkbenchTimelineRef.current.set(key, content)
        requestedWorkbenchTimelineRef.current.delete(key)
      }
      applyWorkbenchWriteResult(result, generation)
      return result
    } catch (error) {
      if (requestedWorkbenchTimelineRef.current.get(key) === content) requestedWorkbenchTimelineRef.current.delete(key)
      if (generation === workbenchPersistenceGenerationRef.current) {
        setWorkbenchPersistenceState('error')
        setWorkbenchPersistenceMessage(`对话保存失败：${errorMessage(error)}`)
      }
      throw error
    }
  }
  const requireRedundantWorkbenchWrite = async (
    operation: () => Promise<Awaited<ReturnType<typeof window.modmind.project.writeWorkbenchData>>>,
    label: string
  ): Promise<void> => {
    let lastWarning = ''
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const result = await operation()
      if (result.durability === 'redundant') return
      lastWarning = result.warning ?? '冗余副本未完成'
      await new Promise((resolve) => window.setTimeout(resolve, 150 * (attempt + 1)))
    }
    throw new Error(`${label}未完成双重落盘：${lastWarning}`)
  }
  // Load the conversation index when a project opens. Legacy projects with a
  // single anonymous workspace thread become one conversation that keeps the
  // legacy 'workspace' scope so its CLI session pointer still resumes.
  //
  // Legacy history is loaded through the selected conversation's history path.
  useEffect(() => {
    workbenchConversationsLoadedRef.current = false
    workbenchIndexProjectRef.current = ''
    workbenchHistoryCancelRef.current()
    setWorkbenchHistoryState('loading')
    setAiHistoryLoadedKey('')
    setPendingWorkbenchEdit(null)
    sessionResetConversationIdsRef.current.clear()
    setWorkbenchConversations([])
    setActiveWorkbenchConversationId('')
    setAiTimeline([])
    setWorkbenchPersistenceState('loading')
    setWorkbenchPersistenceMessage('正在读取对话索引')
    if (!project?.path) return
    let cancelled = false
    const projectPath = project.path
    const readOptionalLocalStorage = (key: string): string => {
      try { return localStorage.getItem(key) ?? '' } catch { return '' }
    }
    const readLegacyTimeline = async (): Promise<{ history: AiTimelineItem[]; durable: boolean }> => {
      const stored = await window.modmind.project.readWorkbenchData(legacyWorkbenchTimelineFile, projectPath)
      if (stored.status === 'unavailable') throw new Error(stored.message ?? '旧版对话无法安全读取')
      const fallback = stored.status === 'missing' ? readOptionalLocalStorage(`${projectPath}:${settings.codingBackend}`) : ''
      const raw = stored.status === 'ok' ? stored.content ?? '' : fallback
      if (!raw) return { history: [], durable: stored.status === 'ok' }
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) throw new Error('旧版对话数据格式无效')
      return { history: parseStoredWorkbenchTimeline(parsed), durable: stored.status === 'ok' }
    }
    const loadIndex = async (): Promise<void> => {
      try {
        const stored = await window.modmind.project.readWorkbenchData(workbenchConversationsFile, projectPath)
        if (stored.status === 'unavailable') throw new Error(stored.message ?? '对话索引无法安全读取')
        const fallback = stored.status === 'missing' ? readOptionalLocalStorage(`modmind-workbench-conversations:${projectPath}`) : ''
        const raw = stored.status === 'ok' ? stored.content ?? '' : fallback
        let conversations: WorkbenchConversation[] = []
        if (raw) {
          const parsed = JSON.parse(raw) as unknown
          if (!Array.isArray(parsed)) throw new Error('对话索引格式无效')
          conversations = normalizeWorkbenchConversations(parsed)
          if (parsed.length > 0 && conversations.length === 0) throw new Error('对话索引中没有可安全恢复的条目')
        }
        const durable = await window.modmind.conversations.list(projectPath, 'workspace', true)
        if (cancelled) return
        const archived = new Set(durable.filter(row => row.archived || row.archiving).map(row => row.id))
        conversations = mergeWorkbenchConversationIndexes(conversations, durable).filter(row => !archived.has(row.id))
        const indexPersistenceKey = `${projectPath}\n${workbenchConversationsFile}`
        if (stored.status === 'ok') persistedWorkbenchIndexRef.current.set(indexPersistenceKey, JSON.stringify(conversations))
        else persistedWorkbenchIndexRef.current.delete(indexPersistenceKey)
        if (!conversations.length && durable.length) conversations = createWorkbenchConversation([], new Date()).conversations
        if (!conversations.length) {
          const legacy = await readLegacyTimeline()
          if (cancelled) return
          conversations = [migrateLegacyConversation(legacy.history.length)]
        }
        // A running task owns its conversation. Picking the newest conversation
        // instead left live events addressed to another id, so a task that was
        // clearly working looked frozen until the user clicked the right one.
        if (cancelled) return
        const wanted = wantedThread.current?.project === projectPath ? wantedThread.current : undefined
        if (wanted?.discussion) conversations = conversations.map(row => row.id === wanted.id ? {...row, purpose:'discussion' as const} : row)
        const storedId = wanted?.id ?? readOptionalLocalStorage('modmind-selected-chat:' + projectPath)
        const activeId = storedId && conversations.some(conversation => conversation.id === storedId)
          ? storedId
          : conversations[0]?.id ?? ''
        if (cancelled || projectPathRef.current !== projectPath) return
        setWorkbenchConversations(conversations)
        workbenchIndexProjectRef.current = projectPath
        setActiveWorkbenchConversationId(activeId)
        if (wanted) wantedThread.current = undefined
        const draft = conversationDrafts.current.get(JSON.stringify([projectPath, activeId]))
        setPrompt(draft?.text ?? '')
        setAiAttachments(draft?.files ?? [])
        const panels = readPanels(projectPath, activeId)
        setEvents(panels.events)
        setAiPlan(panels.aiPlan)
        setAiTodo(panels.aiTodo)
        setBeginnerTaskState(panels.beginnerTaskState)
        workbenchConversationsLoadedRef.current = true
        setWorkbenchPersistenceState('ready')
        setWorkbenchPersistenceMessage(stored.recovered ? stored.warning ?? '对话已恢复' : '对话索引已加载')
      } catch (error) {
        if (cancelled) return
        workbenchConversationsLoadedRef.current = false
        setWorkbenchHistoryState('error')
        setWorkbenchPersistenceState('error')
        setWorkbenchPersistenceMessage(`对话索引加载失败：${errorMessage(error)}`)
      }
    }
    void loadIndex()
    return () => { cancelled = true }
  }, [project?.path, workbenchIndexRetry])
  // The index load settles the active conversation; replay anything that arrived
  // while it was still unknown so a live task keeps its visible progress.
  useEffect(() => {
    if (!activeWorkbenchConversationId) return
    flushPendingWorkbenchEventsRef.current()
  }, [activeWorkbenchConversationId, workbenchIndexRetry])
  useEffect(() => {
    if (!project?.path || !workbenchConversationsLoadedRef.current) return
    const content = JSON.stringify(workbenchConversations)
    const key = `${project.path}\n${workbenchConversationsFile}`
    if (persistedWorkbenchIndexRef.current.get(key) === content || requestedWorkbenchIndexRef.current.get(key) === content) return
    void persistWorkbenchIndexNow(project.path, workbenchConversations).catch(() => undefined)
  }, [workbenchConversations, project?.path])
  useEffect(() => {
    if (!titlebarMenuOpen) return
    const closeOnOutsidePointer = (event: PointerEvent): void => {
      const target = event.target
      if (target instanceof Node && !titlebarMenuRef.current?.contains(target)) setTitlebarMenuOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePointer)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointer)
  }, [titlebarMenuOpen])

  const humanizeActivity = (value: string): string => {
    const humanized = value
    .replaceAll('Agent analyzing the project', 'AI 正在分析项目')
    .replaceAll('Reading files and planning tool calls', '读取文件并规划下一步操作')
    .replaceAll('Agent task started; inspecting the project', 'AI 已开始检查项目')
    .replaceAll('Agent applied changes', 'AI 已应用代码修改')
    .replaceAll('Agent running Gradle', 'AI 正在运行 Gradle 构建')
    .replaceAll('Gradle build succeeded', 'Gradle 构建成功')
    .replaceAll('Gradle build failed', 'Gradle 构建失败')
    .replaceAll('The build result will be returned to this session', '构建结果会返回到当前任务')
    .replaceAll('The error was returned to the Agent for repair', '错误已返回 AI，等待修复')
    .replaceAll('Agent task completed', 'AI 任务已完成')
    .replaceAll('Passed build after', '构建验证通过，已完成')
    .replaceAll('tool steps', '个操作')
    .replaceAll('Agent step', 'AI 操作')
    return humanized
  }

  const humanizeOutput = (value: string): string => {
    const humanized = value
      .replaceAll('Invalid Agent response; requesting one valid action:', '上游没有按 Agent 协议返回可执行操作，正在重试：')
      .replaceAll('The model failed the Agent protocol 3 times:', '上游连续 3 次没有按 Agent 协议返回可执行操作：')
      .replaceAll('The AI model did not respond within 10 minutes.', '上游模型在等待 10 分钟后没有返回任何内容，请稍后重试或切换线路')
      .replaceAll('Unable to connect to the AI service:', '无法连接 AI 服务：')
    return /(?:上游模型|模型服务|Codex|AI 服务).*(?:失败|拒绝|不可用|超时|中断|参数|额度|凭证|没有返回|429|4\d\d|5\d\d)/i.test(humanized)
      ? describeAiFailureForUser(humanized)
      : humanized
  }
  const projectWorkbenchCacheRef = useRef(new RebuildableStateCache<string, ProjectWorkbenchState>(32 * 1024 * 1024, 4, workbenchCacheBytes, preserveWorkbenchDraft))
  const activeWorkbenchProjectRef = useRef('')
  const currentWorkbenchStateRef = useRef<ProjectWorkbenchState | null>(null)
  currentWorkbenchStateRef.current = {
    prompt,
    attachments: aiAttachments,
    events,
    aiPlan,
    aiTodo,
    planning,
    runningBackend,
    workspaceSession: workspaceSessionRef.current,
    conversations: workbenchConversations,
    activeConversationId: activeWorkbenchConversationId,
    aiOutputStatus,
    aiRecovery,
    beginnerTaskState,
    files,
    selectedFile,
    editorContent,
    editorDirty,
    buildResult,
    buildError,
    building,
    exportArtifactAvailable,
    minecraftEvents
  }
  useEffect(() => {
    const nextProjectPath = project?.path ?? ''
    const previousProjectPath = activeWorkbenchProjectRef.current
    if (previousProjectPath && previousProjectPath !== nextProjectPath && currentWorkbenchStateRef.current) {
      const previous = currentWorkbenchStateRef.current
      if (previous.activeConversationId) {
        const { events, aiPlan, aiTodo, beginnerTaskState } = previous
        conversationPanels.current.set(panelsKey(previousProjectPath, previous.activeConversationId), { events, aiPlan, aiTodo, beginnerTaskState })
        const key = JSON.stringify([previousProjectPath, previous.activeConversationId])
        if (previous.prompt || previous.attachments.length) conversationDrafts.current.set(key, {text: previous.prompt, files: previous.attachments})
        else conversationDrafts.current.delete(key)
      }
      projectWorkbenchCacheRef.current.set(normalizeProjectPath(previousProjectPath), previous)
    }
    const cached = nextProjectPath ? projectWorkbenchCacheRef.current.get(normalizeProjectPath(nextProjectPath)) : undefined
    const restored = cached ? { ...cached, ...readPanels(nextProjectPath, cached.activeConversationId) } : emptyProjectWorkbenchState()
    setPrompt(restored.prompt)
    setAiAttachments(restored.attachments)
    setEvents(restored.events)
    setAiPlan(restored.aiPlan)
    setAiTodo(restored.aiTodo)
    setPlanning(restored.planning)
    setRunningBackend(restored.runningBackend)
    workspaceSessionRef.current = restored.workspaceSession
    setAiOutputStatus(restored.aiOutputStatus)
    setAiRecovery(restored.aiRecovery)
    setBeginnerTaskState(restored.beginnerTaskState)
    setFiles(restored.files)
    setSelectedFile(restored.selectedFile)
    setEditorContent(restored.editorContent)
    setEditorDirty(restored.editorDirty)
    setBuildResult(restored.buildResult)
    setBuildError(restored.buildError)
    setBuilding(restored.building)
    setExportArtifactAvailable(restored.exportArtifactAvailable)
    setMinecraftEvents(restored.minecraftEvents)
    activeWorkbenchProjectRef.current = nextProjectPath
  }, [project?.path])
  useEffect(() => () => {
    const active = activeWorkbenchProjectRef.current
    if (active && currentWorkbenchStateRef.current) projectWorkbenchCacheRef.current.set(normalizeProjectPath(active), currentWorkbenchStateRef.current)
  }, [])
  const isForegroundProject = (projectPath: string): boolean => normalizeProjectPath(projectPathRef.current) === normalizeProjectPath(projectPath)
  const handleContextPause = async (error: unknown, projectPath: string, conversationId?: string): Promise<boolean> => {
    const message = rawErrorMessage(error)
    if (!/连续整理上下文|检测到异常扣费|任务已暂停：|你在其他设备上进行了线路切换，本次任务已终止/.test(message) && !message.includes(CODEX_THREAD_BUSY_MESSAGE) && !message.includes(CODEX_USAGE_LIMIT_MESSAGE)) return false
    const recovery = await window.modmind.ai.getRecovery(projectPath, conversationId).catch(() => null)
    if (conversationId && isForegroundProject(projectPath) && activeWorkbenchConversationIdRef.current !== conversationId) return true
    if (isForegroundProject(projectPath)) {
      setBeginnerTaskState('idle')
      setAiOutputStatus('idle')
      if (recovery?.pending) setAiRecovery(recovery)
    } else {
      const key = normalizeProjectPath(projectPath)
      const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
      projectWorkbenchCacheRef.current.set(key, { ...current, planning: false, aiOutputStatus: 'idle', beginnerTaskState: 'idle', ...(recovery?.pending ? { aiRecovery: recovery } : {}) })
    }
    return true
  }
  const storeProjectPlan = (projectPath: string, plan: AiPlan & { todo?: ProjectWorkbenchState['aiTodo'] }): void => {
    const todo = plan.todo ?? plan.tasks.map((task, index) => ({ id: `T${index + 1}`, title: task, status: 'completed' as const }))
    if (isForegroundProject(projectPath)) {
      setAiPlan(plan)
      setAiTodo(todo)
      setPlanning(false)
      setAiOutputStatus('success')
      setBeginnerTaskState('success')
      return
    }
    const current = projectWorkbenchCacheRef.current.get(normalizeProjectPath(projectPath)) ?? emptyProjectWorkbenchState()
    projectWorkbenchCacheRef.current.set(normalizeProjectPath(projectPath), {
      ...current,
      aiPlan: plan,
      aiTodo: todo,
      prompt: '',
      attachments: [],
      planning: false,
      aiOutputStatus: 'success',
      beginnerTaskState: 'success'
    })
  }

  const storeProjectFailure = (projectPath: string, detail: string, sessionId: string): void => {
    const event: PipelineEvent = { id: `failure-${sessionId}`, stage: 'error', title: '任务未完成', detail, status: 'error', time: new Date().toISOString(), projectPath }
    if (isForegroundProject(projectPath)) {
      setAiTimeline(current => appendWorkbenchFailure(current, detail, sessionId, event.time))
      setEvents(current => [event, ...current])
      setBeginnerTaskState('error')
      setAiOutputStatus('error')
      setPlanning(false)
      // The transcript keeps the full report; the toast only needs the headline.
      setNotice(noticeHeadline(detail))
    } else {
      const key = normalizeProjectPath(projectPath)
      const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
      projectWorkbenchCacheRef.current.set(key, { ...current, events: [event, ...current.events].slice(0, 500), beginnerTaskState: 'error', aiOutputStatus: 'error', planning: false })
    }
  }

  const refreshFilesFor = async (projectPath: string): Promise<void> => {
    if (normalizeProjectPath(projectPathRef.current) === normalizeProjectPath(projectPath)) setTreeRevision(value => value + 1)
  }

  const refreshFiles = async (): Promise<void> => {
    if (project) await refreshFilesFor(project.path)
  }

  const refreshExportArtifactFor = async (projectPath: string): Promise<void> => {
    const available = await window.modmind.project.hasExportArtifact(projectPath).catch(() => false)
    if (isForegroundProject(projectPath)) setExportArtifactAvailable(available)
    else {
      const key = normalizeProjectPath(projectPath)
      const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
      projectWorkbenchCacheRef.current.set(key, {...current, exportArtifactAvailable: available})
    }
  }

  const refreshExportArtifact = async (): Promise<void> => {
    if (project) await refreshExportArtifactFor(project.path)
  }

  useEffect(() => {
    if (!project) {
      setExportArtifactAvailable(false)
      return
    }
    void refreshExportArtifactFor(project.path)
  }, [project?.path])

  const refreshRecentProjects = async (): Promise<void> => {
    setRecentProjects(await window.modmind.project.listRecent())
  }

  const pageWorkbenchHistory = async (direction: HistoryDirection | 'latest'): Promise<void> => {
    if (direction === 'latest') {
      ++workbenchHistoryPageRequestRef.current
      workbenchHistoryPagingRef.current = false; setWorkbenchHistoryPaging(false)
      setWorkbenchHistoryBrowse(null); setWorkbenchHistoryPageError('')
      return
    }
    if (workbenchHistoryPagingRef.current && typeof direction === 'string') return
    const projectPath = project?.path, id = activeWorkbenchConversationId
    if (!projectPath || !id) return
    const ticket = ++workbenchHistoryPageRequestRef.current
    const cancelled = (): boolean => ticket !== workbenchHistoryPageRequestRef.current || projectPathRef.current !== projectPath || activeWorkbenchConversationIdRef.current !== id
    workbenchHistoryPagingRef.current = true; workbenchHistoryDirectionRef.current = direction
    setWorkbenchHistoryPaging(true); setWorkbenchHistoryPageError('')
    try {
      await workbenchHistoryWrites.current.get(panelsKey(projectPath, id))?.catch(() => undefined)
      if (cancelled()) return
      const latest = workbenchHistoryPageRef.current, current = workbenchHistoryBrowse?.page ?? latest
      if (!latest || !current) return
      if (typeof direction === 'object' && aiTimelineRef.current.some(item => item.kind === 'user' && item.id === direction.id)) {
        setWorkbenchHistoryBrowse(null)
        return
      }
      if (direction === 'older' && current.start <= 0 || direction === 'newer' && current.end >= latest.end) return
      if (typeof direction === 'object' && direction.offset === undefined) throw new Error('这轮提问已变更')
      const input = typeof direction === 'object' ? { after: direction.offset } : direction === 'older' ? { before: current.start } : { after: current.end }
      const result = await readWorkbenchHistoryWindow(window.modmind.conversations, projectPath, id, { ...input, token: latest.token, generation: latest.document.generation }, cancelled, parseStoredWorkbenchTimeline, humanizeActivity, humanizeOutput)
      if (!result || cancelled()) return
      if (typeof direction === 'object') {
        if (!result.timeline.some(item => item.id === direction.id && item.kind === 'user')) throw new Error('这轮提问已变更')
        setWorkbenchHistoryBrowse({ ...result, segments: [result] })
        return
      }
      const segments = workbenchHistoryBrowse?.segments ?? [{ page: latest, timeline: aiTimelineRef.current }]
      setWorkbenchHistoryBrowse(joinHistorySegments(segments, result, direction))
    } catch (error) { if (!cancelled()) setWorkbenchHistoryPageError(`历史读取失败：${errorMessage(error)}`) }
    finally { if (ticket === workbenchHistoryPageRequestRef.current) { workbenchHistoryPagingRef.current = false; setWorkbenchHistoryPaging(false) } }
  }

  useEffect(() => {
    if (!aiOutputHistoryKey) {
      setAiHistoryLoadedKey('')
      setWorkbenchPersistenceState('loading')
      setWorkbenchPersistenceMessage('正在等待对话索引')
      return
    }
    let cancelled = false
    const historyProjectPath = project?.path ?? ''
    const historyConversationId = activeWorkbenchConversationId
    const historyScope = panelsKey(historyProjectPath, historyConversationId)
    const isCancelled = (): boolean => cancelled || projectPathRef.current !== historyProjectPath
      || workbenchIndexProjectRef.current !== historyProjectPath || activeWorkbenchConversationIdRef.current !== historyConversationId
    ++workbenchHistoryPageRequestRef.current
    workbenchHistoryPageRef.current = null; workbenchHistoryPagingRef.current = false
    setWorkbenchHistoryBrowse(null); setWorkbenchHistoryPaging(false); setWorkbenchHistoryPageError(''); setWorkbenchHistorySaveError('')
    setAiHistoryLoadedKey('')
    setWorkbenchHistoryState('loading')
    setWorkbenchPersistenceState('loading')
    setWorkbenchPersistenceMessage('正在校验对话历史')
    const cancelHistory = (): void => { cancelled = true }
    workbenchHistoryCancelRef.current = cancelHistory
    const restoreTimeline = (history: AiTimelineItem[], lastSequence: number, checkpointed: boolean): void => {
      if (checkpointed) persistedProjectionTimelinesRef.current.add(history)
      setAiTimeline(current => {
        const live = current.filter(item => item.sequence !== undefined && item.sequence > lastSequence)
        if (!live.length) return history
        const byId = new Map(history.map(item => [item.id, item]))
        for (const item of live) byId.set(item.id, item)
        return [...byId.values()]
      })
    }
    const loadHistory = async (): Promise<void> => {
      try {
        const result = await readWorkbenchHistoryWindow(window.modmind.conversations, historyProjectPath, historyConversationId, { includeTurnOutline: true }, isCancelled, parseStoredWorkbenchTimeline, humanizeActivity, humanizeOutput)
        if (isCancelled()) return
        if (result) {
          const { page, timeline } = result
          conversationGenerationRef.current.set(historyScope, page.document.generation)
          workbenchHistoryPageRef.current = page
          restoreTimeline(timeline, page.document.lastSequence, page.document.checkpointSequence >= page.document.lastSequence)
          setAiHistoryLoadedKey(aiOutputHistoryKey); setWorkbenchHistoryState('ready'); setWorkbenchPersistenceState('ready'); setWorkbenchPersistenceMessage('对话历史已载入')
          return
        }
        const unified = await readConversationHistory(window.modmind.conversations, historyProjectPath, historyConversationId, isCancelled)
        if (unified) {
          if (isCancelled()) return
          conversationGenerationRef.current.set(historyScope, unified.generation)
          const history = await replayWorkbenchEventsAsync(parseStoredWorkbenchTimeline(unified.view.timeline), unified.events, humanizeActivity, humanizeOutput, isCancelled)
          if (isCancelled()) return
          restoreTimeline(history, unified.lastSequence, unified.checkpointSequence >= unified.lastSequence)
          setAiHistoryLoadedKey(aiOutputHistoryKey)
          setWorkbenchHistoryState('ready')
          setWorkbenchPersistenceState('ready')
          setWorkbenchPersistenceMessage('统一对话历史已校验')
          return
        }
        let stored = await window.modmind.project.readWorkbenchData(aiOutputHistoryPath, historyProjectPath)
        if (stored.status === 'unavailable') throw new Error(stored.message ?? '对话历史无法通过完整性校验')
        let migratedFromLegacy = false
        if (stored.status === 'missing' && activeWorkbenchConversationId === WORKBENCH_LEGACY_SCOPE) {
          const legacy = await window.modmind.project.readWorkbenchData(legacyWorkbenchTimelineFile, historyProjectPath)
          if (legacy.status === 'unavailable') throw new Error(legacy.message ?? '旧版对话历史无法通过完整性校验')
          if (legacy.status === 'ok') {
            stored = legacy
            migratedFromLegacy = true
          }
        }
        const legacyBackendKey = project?.path ? `${project.path}:${settings.codingBackend}:${activeWorkbenchConversationId}` : ''
        let localFallback = ''
        if (stored.status === 'missing') {
          try { localFallback = localStorage.getItem(aiOutputHistoryKey) || (legacyBackendKey ? localStorage.getItem(legacyBackendKey) : '') || '' } catch { /* migration source is optional */ }
        }
        const raw = stored.status === 'ok' ? stored.content ?? '' : localFallback
        let history: AiTimelineItem[] = []
        if (raw) {
          const parsed = JSON.parse(raw) as unknown
          if (!Array.isArray(parsed)) throw new Error('对话历史格式无效')
          history = parseStoredWorkbenchTimeline(parsed)
        }
        if (isCancelled()) return
        const summary = workbenchConversations.find(entry => entry.id === historyConversationId)
        const migrated = await ensureConversationProjection(historyProjectPath, { id: historyConversationId, surface: 'workspace',
          agentMode: summary?.agentMode, title: summary?.title, titleSource: summary?.titleSource, view: { timeline: history } })
        if (isCancelled()) return
        conversationGenerationRef.current.set(historyScope, migrated.generation)
        const persistenceKey = `${historyProjectPath}\n${aiOutputHistoryKey}`
        const needsMigration = migratedFromLegacy || Boolean(localFallback)
        if (stored.status === 'ok' && !needsMigration) persistedWorkbenchTimelineRef.current.set(persistenceKey, JSON.stringify(history))
        else if (stored.status === 'missing' && !needsMigration) persistedWorkbenchTimelineRef.current.set(persistenceKey, '[]')
        else persistedWorkbenchTimelineRef.current.delete(persistenceKey)
        requestedWorkbenchTimelineRef.current.delete(persistenceKey)
        restoreTimeline(history, migrated.lastSequence, true)
        setAiHistoryLoadedKey(aiOutputHistoryKey)
        setWorkbenchHistoryState('ready')
        setWorkbenchPersistenceState('ready')
        setWorkbenchPersistenceMessage(stored.recovered ? stored.warning ?? '对话已从备份恢复' : needsMigration ? '正在迁移旧版对话' : '对话历史已校验')
      } catch (error) {
        if (isCancelled()) return
        setAiHistoryLoadedKey('')
        setWorkbenchHistoryState('error')
        setWorkbenchPersistenceState('error')
        setWorkbenchPersistenceMessage(`对话历史加载失败：${errorMessage(error)}；已阻止覆盖`)
      }
    }
    void loadHistory()
    return () => { cancelled = true; if (workbenchHistoryCancelRef.current === cancelHistory) workbenchHistoryCancelRef.current = () => {} }
  }, [aiOutputHistoryKey, activeWorkbenchConversationId, workbenchHistoryRetry])

  useEffect(() => {
    if (!project || !aiOutputHistoryKey || aiHistoryLoadedKey !== aiOutputHistoryKey) return
    if (conversationGenerationRef.current.has(workbenchTimelineKey) || planning) return
    const timer = window.setTimeout(() => {
      if (projectPathRef.current !== project.path || activeWorkbenchConversationIdRef.current !== activeWorkbenchConversationId) return
      // Serialize only the settled snapshot, never the entire history per token.
      const content = JSON.stringify(aiTimeline)
      const persistenceKey = `${project.path}\n${aiOutputHistoryKey}`
      if (persistedWorkbenchTimelineRef.current.get(persistenceKey) === content || requestedWorkbenchTimelineRef.current.get(persistenceKey) === content) return
      void persistWorkbenchTimelineNow(project.path, aiOutputHistoryPath, aiOutputHistoryKey, aiTimeline, content).then(async () => {
        if (activeWorkbenchConversationId === WORKBENCH_LEGACY_SCOPE) {
          await window.modmind.project.deleteWorkbenchData(legacyWorkbenchTimelineFile, project.path).catch(() => undefined)
        }
        try {
          localStorage.removeItem(aiOutputHistoryKey)
          localStorage.removeItem(`${project.path}:${settings.codingBackend}:${activeWorkbenchConversationId}`)
          localStorage.removeItem(`${project.path}:${settings.codingBackend}`)
        } catch { /* legacy browser storage is no longer authoritative */ }
      }).catch(() => undefined)
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [aiTimeline, aiHistoryLoadedKey, aiOutputHistoryKey, planning])

  useEffect(() => {
    if (!project?.path || !activeWorkbenchConversationId || aiHistoryLoadedKey !== aiOutputHistoryKey || workbenchHistoryState !== 'ready') return
    if (planning || persistedProjectionTimelinesRef.current.has(aiTimeline)) return
    const generation = conversationGenerationRef.current.get(workbenchTimelineKey)
    if (generation === undefined) return
    const timer = window.setTimeout(() => {
      if (projectPathRef.current !== project.path || activeWorkbenchConversationIdRef.current !== activeWorkbenchConversationId) return
      const page = workbenchHistoryPageRef.current
      if (page?.document.id === activeWorkbenchConversationId && window.modmind.conversations.saveHistoryWindow) {
        void saveCurrentWorkbenchHistory(project.path, activeWorkbenchConversationId, aiTimeline)
      } else {
        const save = window.modmind.conversations.saveProjection ?? window.modmind.conversations.saveView
        void save(project.path, activeWorkbenchConversationId, generation, { timeline: aiTimeline }).then(() => persistedProjectionTimelinesRef.current.add(aiTimeline)).catch(() => undefined)
      }
    }, 1000)
    return () => window.clearTimeout(timer)
  }, [aiTimeline, activeWorkbenchConversationId, aiHistoryLoadedKey, project?.path, aiOutputHistoryKey, workbenchHistoryState, planning])

  useEffect(() => {
    if (!project?.path || settings.codingBackend === 'quota') return
    const activeAgent = settings.codingBackend
    void window.modmind.externalAgents.history(activeAgent).then(() => undefined).catch(() => undefined)
  }, [settings.codingBackend, project?.path])
  useEffect(() => {
    let deviceStateGeneration = 0
    let loadedCatalogKey: string | undefined
    let loadedOwner: string | undefined
    const applyDeviceState = (state: DeviceConnectionState): void => {
      if (state.status === 'connected' || state.status === 'disconnected') {
        const owner = state.status === 'connected' ? `${state.siteUrl ?? ''}:${state.username ?? ''}` : ''
        try { if ((localStorage.getItem('modmind-ai-owner') ?? '') !== owner) { resetSurfaceAiSelections(true); localStorage.setItem('modmind-ai-owner', owner) } } catch { /* Backend still validates the active account. */ }
      }
      setDeviceState(state)

      if (state.status !== 'connected') {
        setInitialCatalogLoading(false)
        if (state.status === 'disconnected') {
          loadedCatalogKey = undefined; loadedOwner = undefined; deviceStateGeneration++
          setBeginnerAvailableModels([])
          setBeginnerModelProviders([])
          setTierCatalog(undefined)
        }
        return
      }
      const ownerKey = JSON.stringify([state.siteUrl, state.username, state.provider, state.providerId])
      if (loadedOwner !== undefined && loadedOwner !== ownerKey) { setBeginnerAvailableModels([]); setBeginnerModelProviders([]); setTierCatalog(undefined) }
      loadedOwner = ownerKey
      const catalogKey = deviceModelCatalogKey(state)
      if (loadedCatalogKey === catalogKey) return
      loadedCatalogKey = catalogKey
      const generation = ++deviceStateGeneration
      setInitialCatalogLoading(true)
      const applyCatalog = (catalog: QuotaModelCatalog): void => {
        if (generation !== deviceStateGeneration) return
        applyBeginnerCatalog(catalog)
      }
      void Promise.all([
        window.modmind.device.getAiPreferences(),
        state.provider === 'custom' ? window.modmind.device.listModels() : loadQuotaModelCatalog(applyCatalog)
      ]).then(([preferences, catalog]) => {
        if (generation !== deviceStateGeneration) return
        const models = Array.isArray(catalog) ? catalog : catalog.models
        setBeginnerAiPreferences(preferences)
        if (Array.isArray(catalog)) setBeginnerAvailableModels(catalog)
        else applyBeginnerCatalog(catalog)
        setBeginnerModelScanMessage(models.length ? `已读取 ${new Set(models.map(model => model.id)).size} 个模型` : state.provider === 'custom' ? '使用同步的模型' : '账号服务没有返回可用模型')
      }).catch(() => undefined).finally(() => { if (generation === deviceStateGeneration) setInitialCatalogLoading(false) })
    }
    void Promise.all([window.modmind.project.current(), window.modmind.project.listRecent().catch(() => [] as ProjectInfo[])]).then(([current, recent]) => {
      setProject(current)
      if (current && !isDetachedWindow) setView(readProjectChatSurface(current.path))
      setRecentProjects(recent)
      setProjectLauncherOpen(isDetachedWindow ? false : !current)
      if (current) void window.modmind.project.hasExportArtifact(current.path).then(setExportArtifactAvailable).catch(() => setExportArtifactAvailable(false))
    }).catch(error => setNotice(`项目加载失败：${errorMessage(error)}`)).finally(() => setBootstrapping(false))
    void window.modmind.settings.getAgent().then((value) => {
      settingsConfirmedRef.current = value
      const visible = [...settingsPendingPatchesRef.current.values()].reduce(mergeAgentSettingsPatch, value)
      settingsRef.current = visible
      setSettings(visible)
      setChangelogSettingsReady(true)
    }).catch(error => console.warn('设置读取失败', error))
    void window.modmind.device.getState().then(applyDeviceState).catch(() => { if (!deviceStateGeneration) setInitialCatalogLoading(false) })
    void window.modmind.mcpBridge.getState().then(setMcpBridgeState).catch(() => undefined)
    void window.modmind.device.getAiPreferences().then(setBeginnerAiPreferences).catch(() => undefined)
    void window.modmind.production.remoteBuild.getGiteeSettings().then(setGiteeSettings).catch(() => undefined)

    const removeOpenSettingsListener = window.modmind.app.onOpenSettings(() => {
      if (document.body.hasAttribute('data-moko-intro-locked')) return
      setProjectLauncherOpen(false)
      setView('settings')
    })
    const removeOpenViewListener = window.modmind.app.onOpenView((nextView) => {
      if (document.body.hasAttribute('data-moko-intro-locked')) return
      setProjectLauncherOpen(false)
      setView(nextView)
    })
    const removeProjectChangedListener = window.modmind.project.onChanged((nextProject) => {
      activeMainProject.current = nextProject?.path ?? ''
      // These requests commit the project together with their selected view on completion.
      if (nextProject && (openingLocalProject.current || (openingFromSidebar.current && normalizeProjectPath(nextProject.path) === normalizeProjectPath(openingFromSidebar.current)))) return
      const sameWorkspace = !!nextProject && normalizeProjectPath(nextProject.path) === normalizeProjectPath(projectPathRef.current)
      setProject(nextProject)
      // A team sync can update the open project's metadata while the user is browsing Home.
      if (!sameWorkspace) setProjectLauncherOpen(!nextProject)
      if (nextProject) {
        setExistingAnalysis(null)
        setExistingImportPicker(false)
      }
      void window.modmind.project.listRecent().then(setRecentProjects).catch(() => undefined)
    })
    const removeBuildListener = window.modmind.build.onProgress((event) => {
      const safeEvent = { ...event, id: `build-${event.id}` }
      if (event.projectPath && normalizeProjectPath(event.projectPath) !== normalizeProjectPath(projectPathRef.current)) {
        const key = normalizeProjectPath(event.projectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, events: [safeEvent, ...current.events].slice(0, 500)})
        return
      }
      setEvents((current) => [safeEvent, ...current])
    })
    const removeDeviceListener = window.modmind.device.onState(applyDeviceState)
    const removeAiPreferencesListener = window.modmind.device.onAiPreferences(preferences => { setBeginnerAiPreferences(preferences); setWorkbenchModelSwitchMessage(''); resetSurfaceAiSelections() })
    const removeMcpBridgeListener = window.modmind.mcpBridge.onState(setMcpBridgeState)
    const removeBeginnerCodexListener = window.modmind.beginnerCodex.onProgress((progress) => {
      // Preparation progress has no runId. During a handoff, only quota setup
      // can belong to the selected target; all other setup events are stale.
      if (progress.conversationId && progress.conversationId !== activeWorkbenchConversationIdRef.current) return
      const safeProgress = progress
      const progressEvent: PipelineEvent = {
        id: `codex-prepare-${Date.now()}`,
        stage: safeProgress.stage === 'error' ? 'error' : 'planning',
        title: safeProgress.title,
        detail: safeProgress.detail,
        status: safeProgress.status,
        time: new Date().toISOString(),
        ...(safeProgress.projectPath ? {projectPath: safeProgress.projectPath} : {})
      }
      if (safeProgress.projectPath && normalizeProjectPath(safeProgress.projectPath) !== normalizeProjectPath(projectPathRef.current)) {
        const key = normalizeProjectPath(safeProgress.projectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, events: [progressEvent, ...current.events].slice(0, 500)})
        return
      }
      setEvents((current) => [progressEvent, ...current])
    })
    const backgroundProjectPath = (eventProjectPath?: string): string | undefined => {
      if (!eventProjectPath) return undefined
      const normalized = normalizeProjectPath(eventProjectPath)
      return normalizeProjectPath(projectPathRef.current) === normalized ? undefined : normalized
    }
    // A conversation id is only meaningful after the index finishes loading.
    // Keep the event instead of discarding it, then replay it once the id is known.
    const deferWhileConversationUnknown = (
      entry: { kind: 'progress'; event: PipelineEvent } | { kind: 'output'; event: AiOutputEvent }
    ): boolean => {
      if (activeWorkbenchConversationIdRef.current && workbenchIndexProjectRef.current === projectPathRef.current) return false
      if (!projectPathRef.current) return false
      pendingWorkbenchEventsRef.current.push(entry)
      if (pendingWorkbenchEventsRef.current.length > 4_000) pendingWorkbenchEventsRef.current.shift()
      return true
    }
    // A silent drop is invisible to diagnostics and left users staring at a task
    // that was clearly still working. Count and report them instead.
    const reportDroppedEvent = (reason: 'other-conversation' | 'stale-generation' | 'other-backend'): void => {
      const stats = droppedWorkbenchEventStatsRef.current
      const next = (stats.get(reason) ?? 0) + 1
      stats.set(reason, next)
      if (next !== 1 && next % 50 !== 0) return
      window.modmind.diagnostics.reportEvent({
        operation: 'workbench-event-dropped',
        data: { reason, count: next, activeConversationId: activeWorkbenchConversationIdRef.current || null }
      })
    }
    const backgroundConversation = (projectPath?: string, conversationId?: string): boolean => Boolean(projectPath && conversationId
      && (normalizeProjectPath(projectPath) !== normalizeProjectPath(projectPathRef.current) || conversationId !== activeWorkbenchConversationIdRef.current))
    const rememberProgress = (event: PipelineEvent): void => {
      const { projectPath, conversationId } = event
      if (!projectPath || !conversationId) return
      const panels = readPanels(projectPath, conversationId)
      conversationPanels.current.set(panelsKey(projectPath, conversationId), {
        ...panels, events: [event, ...panels.events].slice(0, 500), aiTodo: event.todo ?? panels.aiTodo,
        beginnerTaskState: event.terminal && event.status === 'error' ? 'error' : event.stage === 'complete' ? 'success' : panels.beginnerTaskState
      })
    }
    const canApplyWorkbenchEvent = (event: PipelineEvent | AiOutputEvent): boolean => {
      if (!event.projectPath || backgroundProjectPath(event.projectPath) || workbenchIndexProjectRef.current !== projectPathRef.current) return false
      if (event.conversationId) {
        if (event.conversationId === activeWorkbenchConversationIdRef.current) return true
        reportDroppedEvent('other-conversation')
        return false
      }
      return Boolean(event.sessionId && event.sessionId === workspaceSessionRef.current)
    }
    const applyProgressEvent = (event: PipelineEvent): boolean => {
      if (event.sessionId?.startsWith('inspiration-')) return true
      if (deferWhileConversationUnknown({ kind: 'progress', event })) return true
      if (!canApplyWorkbenchEvent(event)) return true
      const expectedGeneration = conversationGenerationRef.current.get(panelsKey(projectPathRef.current, activeWorkbenchConversationIdRef.current))
      if (event.generation !== undefined && expectedGeneration !== undefined && event.generation !== expectedGeneration) { reportDroppedEvent('stale-generation'); return true }
      if (event.backend) setRunningBackend(event.backend)
      if (event.stage === 'complete' && event.status === 'success' && event.conversationId && event.turnId) {
        setWorkbenchStarDelivery(event)
      }
      setEvents((current) => [event, ...current])
      setAiTimeline((current) => reduceWorkbenchProgress(current, event, humanizeActivity))
      if (event.todo) {
        setAiTodo((current) => {
          if (!current.length || current.length !== event.todo!.length) return event.todo!
          const rank = { pending: 0, in_progress: 1, completed: 2 } as const
          const previous = new Map(current.map((item) => [item.id, item]))
          return event.todo!.map((item) => {
            const prior = previous.get(item.id)
            if (!prior || rank[item.status] >= rank[prior.status]) return item
            return prior
          })
        })
      }
      return true
    }
    const removeAiListener = window.modmind.ai.onProgress((event) => {
      const backgroundKey = backgroundProjectPath(event.projectPath)
      if (event.sessionId?.startsWith('inspiration-')) return
      if (backgroundConversation(event.projectPath, event.conversationId)) rememberProgress(event)
      if (!backgroundKey && event.changedFiles?.some(file => /^(?:src\/main\/java\/|src\/main\/resources\/assets\/)/.test(file))) window.dispatchEvent(new Event('modmind-item-sources-changed'))
      if (!backgroundKey && (!activeWorkbenchConversationIdRef.current || !backgroundConversation(event.projectPath, event.conversationId))) applyProgressEvent(event)
    })
    const removeRemoteUserListener = window.modmind.conversations.onRemoteUser?.(({ projectPath, surface, record }) => {
      if (surface === 'inspiration') return
      if (backgroundProjectPath(projectPath) || workbenchIndexProjectRef.current !== projectPathRef.current) return
      if (record.conversationId !== activeWorkbenchConversationIdRef.current) return
      const generation = conversationGenerationRef.current.get(panelsKey(projectPath, record.conversationId))
      if (generation !== undefined && record.generation !== generation) return
      setAiTimeline(current => replayLiveWorkbenchEvents(current, [record]))
    })
    const removeTitleUpdatedListener = window.modmind.conversations.onTitleUpdated?.(({ projectPath, conversationId, surface, title, titleSource }) => {
      if (surface === 'inspiration') return
      const apply = (entries: WorkbenchConversation[]): WorkbenchConversation[] => entries.map(entry => entry.id === conversationId && entry.titleSource !== 'manual'
        ? { ...entry, title, titleSource } : entry)
      if (!backgroundProjectPath(projectPath)) setWorkbenchConversations(apply)
      const cached = projectWorkbenchCacheRef.current.get(normalizeProjectPath(projectPath))
      if (cached) projectWorkbenchCacheRef.current.set(normalizeProjectPath(projectPath), { ...cached, conversations: apply(cached.conversations) })
    })
    const applyOutputEvent = (event: AiOutputEvent): void => {
      if (deferWhileConversationUnknown({ kind: 'output', event })) return
      if (!canApplyWorkbenchEvent(event)) return
      const expectedGeneration = conversationGenerationRef.current.get(panelsKey(projectPathRef.current, activeWorkbenchConversationIdRef.current))
      if (event.generation !== undefined && expectedGeneration !== undefined && event.generation !== expectedGeneration) { reportDroppedEvent('stale-generation'); return }
      if (event.backend) setRunningBackend(event.backend)
      setAiTimeline((current) => {
        return reduceWorkbenchOutput(current, event, humanizeOutput)
      })
      if (event.kind === 'reasoning') return
      if (event.kind === 'error' && event.terminal === true) setAiOutputStatus('error')
      else if (event.kind === 'warning' && event.terminal === true) setAiOutputStatus('idle')
      else if (event.kind === 'answer') setAiOutputStatus('success')
      else setAiOutputStatus('running')
    }
    const removeAiOutputListener = window.modmind.ai.onOutput((event) => {
      const backgroundKey = backgroundProjectPath(event.projectPath)
      if (event.sessionId?.startsWith('inspiration-')) return
      if (!backgroundKey && (!activeWorkbenchConversationIdRef.current || !backgroundConversation(event.projectPath, event.conversationId))) applyOutputEvent(event)
    })
    // Replay what arrived during index loading once the id is known. The events
    // are already durable in the journal; this only closes the visible gap.
    flushPendingWorkbenchEventsRef.current = () => {
      const pending = pendingWorkbenchEventsRef.current
      if (!pending.length || !activeWorkbenchConversationIdRef.current) return
      pendingWorkbenchEventsRef.current = []
      for (const entry of pending) {
        if (entry.kind === 'progress') applyProgressEvent(entry.event)
        else applyOutputEvent(entry.event)
      }
      const flushed = pending.length
      if (flushed) window.modmind.diagnostics.reportEvent({ operation: 'workbench-events-replayed', data: { count: flushed } })
    }
    const removeMinecraftListener = window.modmind.minecraft.onEvent((event) => {
      if (event.projectPath && normalizeProjectPath(event.projectPath) !== normalizeProjectPath(projectPathRef.current)) {
        const key = normalizeProjectPath(event.projectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, minecraftEvents: appendMinecraftRuntimeEvent(current.minecraftEvents, event, 500)})
        return
      }
      setMinecraftEvents((current) => appendMinecraftRuntimeEvent(current, event, 500))
    })
    return () => {
      removeBuildListener()
      removeOpenSettingsListener()
      removeOpenViewListener()
      removeProjectChangedListener()
      removeDeviceListener()
      removeAiPreferencesListener()
      removeMcpBridgeListener()
      removeBeginnerCodexListener()
      removeAiListener()
      removeAiOutputListener()
      removeRemoteUserListener?.()
      removeTitleUpdatedListener?.()
      removeMinecraftListener()
    }
  }, [])

  const downloadAppUpdate = (): void => {
    setUpdateDialog(null)
    setUpdateActionBusy(true)
    void window.modmind.app.downloadUpdate()
      .catch((error) => setNotice(`更新下载失败：${errorMessage(error)}`))
      .finally(() => setUpdateActionBusy(false))
  }

  const installAppUpdate = (): void => {
    setUpdateActionBusy(true)
    void window.modmind.app.installUpdate().then((started) => {
      if (!started) throw new Error('已下载的安装包不可用，请重新下载')
    }).catch((error) => {
      setUpdateActionBusy(false)
      setNotice(`无法启动安装程序：${errorMessage(error)}`)
    })
  }

  useEffect(() => {
    if (isDetachedWindow || deviceState.status !== 'connected') return
    let active = true
    // The main process broadcasts fresh balances to every window.
    const poll = async (): Promise<void> => {
      await window.modmind.device.refreshUsage(deviceState.provider === 'custom' ? { balanceOnly: true } : undefined).catch(() => undefined)
      if (active) timer = window.setTimeout(poll, ACCOUNT_BALANCE_REFRESH_MS)
    }
    let timer = window.setTimeout(poll, deviceState.provider === 'custom' ? 0 : ACCOUNT_BALANCE_REFRESH_MS)
    return () => { active = false; window.clearTimeout(timer) }
  }, [deviceState.status, deviceState.provider, deviceState.username])

  useEffect(() => {
    if (!project) return
    let cancelled = false
    void refreshFilesFor(project.path).catch(error => {
      if (!cancelled) setNotice(`文件列表加载失败：${errorMessage(error)}`)
    })
    if ((!isJavaLoader(project.loader) && !isServerPluginPlatform(project.loader) && ['minecraft', 'mappings', 'production', 'relationships', 'sounds'].includes(view))
      || (project.kind === 'modpack' && ['build', 'mappings', 'sounds'].includes(view))
      || (project.kind === 'server-plugin' && view === 'sounds')) setView('workspace')
    return () => { cancelled = true }
  }, [project])

  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(''), 2600)
    return () => window.clearTimeout(timer)
  }, [notice])

  const openLocalProject = async (open: () => Promise<ProjectInfo | null>, surface: AiSurface, recentPath?: string): Promise<boolean> => {
    if (openingLocalProject.current) return false
    openingLocalProject.current = true
    const ticket = ++navigationIntent.current
    setOpeningProject(true)
    const operation = projectNavigation.current.then(async () => {
      if (ticket !== navigationIntent.current) return false
      const activePath = activeMainProject.current || projectPathRef.current
      if (!recentPath || normalizeProjectPath(recentPath) !== normalizeProjectPath(activePath)) {
        const opened = await open()
        if (!opened) return false
        activeMainProject.current = opened.path
        setProject(opened, { cover: false })
        setExistingAnalysis(null)
        setExistingImportPicker(false)
        void refreshRecentProjects()
      }
      if (ticket !== navigationIntent.current) return false
      setView(surface)
      setProjectLauncherOpen(false)
      return true
    })
    projectNavigation.current = operation.catch(() => undefined)
    try {
      return await operation
    } finally {
      openingLocalProject.current = false
      setOpeningProject(false)
    }
  }

  function selectedWorkbenchTier(selection: SurfaceAiSelection) {
    if (selection.managedTier) return selection.managedTier
    const current = settingsRef.current
    if (selection.backend === 'quota' && !workbenchOverrideRef.current && deviceState.provider !== 'custom' &&
      (current.workbenchManagedExplicit || (selection.billing ?? deviceState.billing) !== 'free') && current.workbenchModelMode !== 'manual') return current.workbenchTier ?? 'balanced'
  }

  const resumeInterruptedAi = async (automatic = false): Promise<void> => {
    const taskProjectPath = project?.path
    if (!taskProjectPath || !aiRecovery?.snapshot || !recoveryBelongsToConversation(aiRecovery, activeWorkbenchConversationId)
      || cancellations.current.has(JSON.stringify([taskProjectPath, activeWorkbenchConversationId]))) return
    const switching = !automatic && pendingModelSwitches.current.get(preparationKey)
    if (switching) {
      setWorkbenchModelSwitchMessage('等待模型就绪…')
      if (!await switching.ready || switching.cancelled || !isForegroundProject(taskProjectPath) || activeWorkbenchConversationIdRef.current !== activeWorkbenchConversationId) return
      setWorkbenchModelSwitchMessage('')
    }
    const selection = workbenchSelectionRef.current
    const managedTier = automatic ? undefined : selectedWorkbenchTier(selection)
    const requestedSelection = automatic ? undefined : managedTier ? { ...selection, managedTier } : selection.model.trim() ? selection : undefined
    const request = { requestId: `resume-${crypto.randomUUID()}`, snapshotId: aiRecovery.snapshot.id, contextRevision: aiRecovery.contextRevision ?? 0, automatic }
    workspaceSessionRef.current = request.requestId
    selectedRunIdentity.current = undefined
    const runToken = nextAiRunToken(taskProjectPath)
    // Hide the resume action immediately so it does not linger while the resume
    // runs. A failed resume re-reads the checkpoint in the catch branch below
    // and offers the resume action again.
    if (isForegroundProject(taskProjectPath)) {
      setAiRecovery(null)
      setNotice('正在恢复 AI 任务；会继续读取项目并重新验证构建')
      void pageWorkbenchHistory('latest')
    }
    setPlanning(true)
    setRunningBackend(requestedSelection?.backend ?? aiRecovery.backend)
    setAiOutputStatus('running')
    setAiTimeline((current) => reduceWorkbenchProgress(current, { id: `recovery-${Date.now()}`, runId: `recovery-${taskProjectPath}`, stage: 'planning', title: '正在继续任务', detail: '从保存的检查点恢复并重新验证', status: 'running', time: new Date().toISOString() }, humanizeActivity))
    try {
      const result = await window.modmind.ai.resumeRecovery(taskProjectPath, activeWorkbenchConversationId, workbenchFeatures, requestedSelection, request)
      if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
      storeProjectPlan(taskProjectPath, result)
      await refreshFilesFor(taskProjectPath)
      if (isCurrentAiRunToken(taskProjectPath, runToken)) {
        setAiRecovery(null)
        setNotice('AI 已从中断点继续，并完成构建与独立验收')
      }
    } catch (error) {
      if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
      if (await handleContextPause(error, taskProjectPath, activeWorkbenchConversationId)) return
      if (!isForegroundProject(taskProjectPath)) {
        const key = normalizeProjectPath(taskProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, planning: false, aiOutputStatus: 'error'})
      } else if (isWorkflowAuditRejection(error)) {
        setAiOutputStatus('idle')
        setNotice('还差最后一步验证。点输入框里的「继续」，AI 会把这项做完。')
      } else {
        setAiOutputStatus('idle')
      }
      if (shouldOfferAiRecovery(error)) {
        const recovery = await window.modmind.ai.getRecovery(taskProjectPath, activeWorkbenchConversationId).catch(() => ({ pending: false, snapshot: null, sessionId: undefined }))
        if (recovery.pending && isCurrentAiRunToken(taskProjectPath, runToken)) setAiRecovery(recovery)
      }
    } finally {
      if (isCurrentAiRunToken(taskProjectPath, runToken) && isForegroundProject(taskProjectPath)) {
        setPlanning(false)
      }
    }
  }

  const automaticRecoveryKeyRef = useRef('')
  useEffect(() => {
    const retry = aiRecovery?.retry
    if (!project?.path || planning || !aiRecovery || !recoveryBelongsToConversation(aiRecovery, activeWorkbenchConversationId) || !retry) return
    if (aiRecovery.lifecycle !== 'waiting_retry' && aiRecovery.lifecycle !== 'repairing') return
    const ownerKey = JSON.stringify([normalizeProjectPath(project.path), activeWorkbenchConversationId])
    const scheduledToken = aiRunTokensRef.current.get(ownerKey)
    const key = JSON.stringify([ownerKey, aiRecovery.snapshot?.id, aiRecovery.contextRevision ?? 0, retry.attempt, retry.nextAttemptAt])
    if (automaticRecoveryKeyRef.current === key) return
    const scheduledAt = retry.nextAttemptAt ? Date.parse(retry.nextAttemptAt) : Date.now()
    const delayMs = Number.isFinite(scheduledAt) ? Math.max(0, scheduledAt - Date.now()) : 0
    const timer = window.setTimeout(() => {
      if (aiRunTokensRef.current.get(ownerKey) !== scheduledToken || activeWorkbenchConversationIdRef.current !== activeWorkbenchConversationId || !isForegroundProject(project.path)) return
      automaticRecoveryKeyRef.current = key
      void resumeInterruptedAi(true)
    }, Math.min(delayMs, 2_147_000_000))
    return () => window.clearTimeout(timer)
  }, [aiRecovery?.conversationId, activeWorkbenchConversationId, aiRecovery?.snapshot?.id, aiRecovery?.contextRevision, aiRecovery?.lifecycle, aiRecovery?.pending, aiRecovery?.retry, planning, project?.path])

  const inspectExistingProject = async (sourceType: 'folder' | 'zip'): Promise<void> => {
    setExistingInspectionSource(sourceType)
    setExistingInspectionProgress(null)
    setExistingInspectionError('')
    setExistingInspecting(true)
    const stopProgress = window.modmind.project.onInspectionProgress(setExistingInspectionProgress)
    let failed = false
    try {
      const inspection = await window.modmind.project.inspectExisting(sourceType)
      if (!inspection) return
      if ('existingProject' in inspection) {
        if (inspection.archive) {
          failed = true
          setExistingInspectionError('压缩包内已包含 ModMind 项目。请先解压，再点「打开 ModMind 项目」选择项目文件夹。')
          return
        }
        const selected = inspection.existingProject
        await openLocalProject(() => window.modmind.project.openRecent(selected.path), 'workspace', selected.path)
      } else {
        setExistingAnalysis(inspection)
      }
    } catch (error) {
      failed = true
      setExistingInspectionError(errorMessage(error))
    } finally {
      stopProgress()
      if (!failed) setExistingInspecting(false)
    }
  }

  const openRecentProject = async (recent: ProjectInfo): Promise<boolean> => {
    const surface = readProjectChatSurface(recent.path)
    try {
      return await openLocalProject(() => window.modmind.project.openRecent(recent.path), surface, recent.path)
    } catch (error) {
      void refreshRecentProjects()
      throw error
    }
  }

  const openSidebarThread = (owner: ProjectInfo, surface: AiSurface, row?: ConversationSummary, create = false, discussion = false): Promise<void> => {
    const ticket = ++navigationIntent.current
    latestThreadIntent.current = ticket
    const operation = projectNavigation.current.then(async () => {
      if (ticket !== navigationIntent.current) return
      let opened = owner
      if (normalizeProjectPath(activeMainProject.current || projectPathRef.current) !== normalizeProjectPath(owner.path)) {
        openingFromSidebar.current = owner.path
        try {
          opened = await window.modmind.project.openRecent(owner.path)
          activeMainProject.current = opened.path
        } finally { openingFromSidebar.current = '' }
      }
      // An IPC project switch can finish after a click on Home, a tool, or another chat.
      // Keep the foreground project in sync unless a newer chat is about to open its own.
      const superseded = () => {
        if (ticket === navigationIntent.current) return false
        if (latestThreadIntent.current === ticket && normalizeProjectPath(projectPathRef.current) !== normalizeProjectPath(opened.path)) {
          setProject(opened, { cover: false })
        }
        return true
      }
      if (superseded()) return
      const same = normalizeProjectPath(projectPathRef.current) === normalizeProjectPath(opened.path)
      let target = row
      if (create) {
        if (same && surface === 'workspace' && workbenchConversationsLoadedRef.current) {
          await startWorkbenchConversation(discussion ? 'discussion' : undefined)
        } else {
          target = await window.modmind.conversations.create(opened.path, {
            id: (surface === 'workspace' ? 'ws-' : 'idea-') + crypto.randomUUID(), surface,
            title: surface === 'workspace' ? '新的工作对话' : '新的灵感对话'
          })
        }
      }
      if (superseded()) return
      if (target && surface === 'workspace') {
        try { localStorage.setItem('modmind-selected-chat:' + opened.path, target.id) } catch { /* The active request also carries the selection. */ }
        if (same && workbenchConversationsLoadedRef.current) {
          setWorkbenchConversations(current => mergeWorkbenchConversationIndexes(current,[target!]))
          if (activeWorkbenchConversationIdRef.current !== target.id) activateWorkbenchConversation(target.id)
        } else wantedThread.current = {project: opened.path, id: target.id, discussion}
      }
      if (target && surface === 'inspiration') {
        setSidebarChange({project: opened.path,row: target})
        setSidebarRequest({project: opened.path,id:target.id})
      }
      if (!same) setProject(opened,{cover:false})
      setLastSidebarSurface(surface)
      setProjectLauncherOpen(false)
      setSpecialistRoute(null)
      setRailPanel('chats')
      navigateToView(surface)
    })
    projectNavigation.current = operation.catch(() => undefined)
    return operation
  }

  const clearDeletedProjectHistory = (projectPath: string): void => {
    try {
      const exact = new Set([
        `modmind-inspiration:${projectPath}`,
        `modmind-inspiration-features:${projectPath}`,
        `modmind-workbench-conversations:${projectPath}`,
        `modmind-workspace-prompts:${projectPath}`
      ])
      for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index)
        if (key && (exact.has(key) || key.startsWith(`${projectPath}:`) || key.startsWith(`modmind-workspace-prompts:${projectPath}:`))) localStorage.removeItem(key)
      }
    } catch { /* Browser compatibility history is optional. */ }
  }

  const restoreProjectBackup = async (): Promise<void> => {
    if (restoringProjectBackup) return
    setRestoringProjectBackup(true)
    setProjectBackupRestore({ message: '正在恢复项目备份…' })
    try {
      const restored = await window.modmind.project.restoreBackup()
      if (restored) await refreshRecentProjects()
      setProjectBackupRestore(restored ? { message: `项目已恢复到 ${restored.path}` } : null)
    } catch (error) {
      setProjectBackupRestore({ message: errorMessage(error), error: true })
    } finally {
      setRestoringProjectBackup(false)
    }
  }

  const unlinkRecentProject = async (recent: Pick<ProjectInfo, 'path' | 'name'>): Promise<void> => {
    setRecentProjects(await window.modmind.project.removeRecent(recent.path))
    setNotice(`已解除与项目“${recent.name}”的关联，本地文件已保留`)
  }

  const deleteRecentProject = async (recent: ProjectInfo): Promise<void> => {
    if (!await requestConfirm({ title: `删除项目“${recent.name}”？`, message: '这会将项目目录及其中的源代码、构建产物和快照移入系统回收站', confirmLabel: '删除项目', tone: 'danger' })) return
    try {
      const remaining = await window.modmind.project.deleteProject(recent.path)
      clearDeletedProjectHistory(recent.path)
      setRecentProjects(remaining)
      if (project && project.path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() === recent.path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()) {
        setProject(null)
        setProjectLauncherOpen(true)
        setView('workspace')
        setFiles([])
        setSelectedFile('')
        setEditorContent('')
        setEditorDirty(false)
        setAiPlan(null)
        setAiTodo([])
        setAiTimeline([])
        setAiOutputStatus('idle')
        setBuildResult(null)
        setBuildError('')
      }
      setNotice(`项目“${recent.name}”已删除`)
    } catch (error) {
      if (((error as { code?: string })?.code === 'TRASH_UNAVAILABLE' || errorMessage(error).includes('回收站')) && await requestConfirm({ title: `回收站不可用，永久删除项目“${recent.name}”？`, message: '系统回收站不可用。再次确认后将永久删除项目目录，且无法恢复。', confirmLabel: '永久删除项目', tone: 'danger' })) {
        try {
          const remaining = await window.modmind.project.deleteProjectPermanent(recent.path)
          clearDeletedProjectHistory(recent.path)
          setRecentProjects(remaining)
          if (project && project.path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() === recent.path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()) setProject(null)
          setNotice(`项目“${recent.name}”已永久删除`)
        } catch (permanentError) { throw permanentError }
        return
      }
      throw error
    }
  }

  const projectRenamed = (renamed: ProjectInfo): void => {
    const isActive = project?.path === renamed.path
    if (isActive) {
      setProject(renamed)
      setSelectedFile('')
      setEditorContent('')
      setEditorDirty(false)
      setTreeRevision(value => value + 1)
    }
    setRenamingProject(null)
    void refreshRecentProjects()
    setNotice(`已重命名为 ${renamed.name}（${renamed.namespace}）`)
  }

  const writeEditorSnapshot = (file: string, content: string, projectPath: string): Promise<void> => {
    const pending = editorSaveQueueRef.current.catch(() => undefined).then(() => window.modmind.project.writeFile(file, content, projectPath))
    editorSaveQueueRef.current = pending
    return pending
  }

  const selectFile = async (node: FileNode): Promise<void> => {
    const editorProjectPath = project?.path
    if (node.type !== 'file' || !editorProjectPath) return
    if (node.path === selectedFile && editorDirty) return
    const request = ++editorRequestRef.current
    recordUiDiagnostic('editor-select', { projectPath: editorProjectPath, relativePath: node.path, requestId: String(request), previousPath: selectedFile, previousDirty: editorDirty })
    const snapshot = editorSnapshotRef.current
    const stillCurrent = (): boolean => request === editorRequestRef.current
      && editorSnapshotRef.current.projectPath === snapshot.projectPath
      && editorSnapshotRef.current.path === snapshot.path && editorSnapshotRef.current.content === snapshot.content
    try {
      if (editorDirty && selectedFile && selectedFile !== node.path) {
        await writeEditorSnapshot(selectedFile, editorContent, editorProjectPath)
      }
      if (!stillCurrent()) return
      if (!isEditablePath(node.path)) {
        setSelectedFile(node.path)
        setEditorContent('')
        setEditorDirty(false)
        setEditorError('')
        setNotice('该文件不是可编辑文本，可使用工具栏在文件管理器中显示')
        return
      }
      const content = await window.modmind.project.readFile(node.path, editorProjectPath)
      if (!stillCurrent()) { recordUiContentDiagnostic('editor-read-discarded', { projectPath: editorProjectPath, relativePath: node.path, requestId: String(request) }, content); return }
      recordUiContentDiagnostic('editor-read-applied', { projectPath: editorProjectPath, relativePath: node.path, requestId: String(request) }, content)
      setSelectedFile(node.path)
      setEditorContent(content)
      setEditorDirty(false)
      setEditorError('')
    } catch (error) {
      if (stillCurrent()) setEditorError(`无法打开文件：${errorMessage(error)}`)
    }
  }

  const openEditorFile = async (relativePath: string): Promise<void> => {
    const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '')
    navigateToView('code')
    setProjectLauncherOpen(false)
    await selectFile({ name: normalized.split('/').at(-1) ?? normalized, path: normalized, type: 'file' })
    void refreshFiles()
  }

  const openFeatureFile: FeaturePageContext['openFile'] = (contentPath, relativeTo) => {
    if (!contentPath) {
      navigateToView('code')
      setProjectLauncherOpen(false)
      void refreshFiles()
      return
    }
    // Older inventory pages omit the path kind. Keybinds already return a project-relative path.
    const inventoryPath = relativeTo ? relativeTo === 'inventory' : view !== 'modpack-client' && featurePlugins.modules['modpack-content']?.pages.some(page => page.id === view)
    if (!inventoryPath) {
      void openEditorFile(contentPath)
      return
    }
    const projectPath = project?.path
    void window.modmind.modpack.contentProjectPath(contentPath)
      .then(relative => { if (projectPathRef.current === projectPath) return openEditorFile(relative) })
      .catch((error) => setNotice(`无法打开内容文件：${errorMessage(error)}`))
  }

  const createModpackContentFile = async (contentPath: string, initialContent?: string): Promise<void> => {
    try {
      const suggestedPath = await window.modmind.modpack.contentProjectPath(contentPath)
      const relativePath = (await requestPrompt({ title: '新建整合包文件', message: '输入项目相对路径；文件创建后会直接在代码编辑器中打开', value: suggestedPath, inputLabel: '项目相对路径', confirmLabel: '新建文件' }))?.trim()
      if (!relativePath) return
      const result = await window.modmind.project.createFile(relativePath, initialContent, project?.path)
      await openEditorFile(result.path)
      setNotice(`已创建 ${result.path}`)
    } catch (error) {
      setNotice(`无法创建内容文件：${errorMessage(error)}`)
    }
  }


  const saveFile = async (): Promise<void> => {
    const editorProjectPath = project?.path
    if (!selectedFile || !editorProjectPath) return
    const snapshot = editorSnapshotRef.current
    try {
      await writeEditorSnapshot(selectedFile, editorContent, editorProjectPath)
      const current = editorSnapshotRef.current
      if (current.projectPath !== snapshot.projectPath || current.path !== snapshot.path) return
      if (current.content === snapshot.content) setEditorDirty(false)
      setEditorError('')
      setNotice(current.content === snapshot.content ? '文件已保存' : '已保存，后续输入仍未保存')
    } catch (error) {
      if (editorSnapshotRef.current.projectPath === snapshot.projectPath && editorSnapshotRef.current.path === snapshot.path) setEditorError(`保存失败：${errorMessage(error)}`)
    }
  }

  const createProjectFile = async (): Promise<void> => {
    const editorProjectPath = project?.path
    if (!editorProjectPath) return
    const suggestedDirectory = selectedFile.includes('/') ? selectedFile.slice(0, selectedFile.lastIndexOf('/') + 1) : 'src/main/'
    const relativePath = (await requestPrompt({ title: '创建文件', message: '输入新文件的项目相对路径', value: `${suggestedDirectory}NewFile.java`, inputLabel: '项目相对路径', confirmLabel: '创建文件' }))?.trim()
    if (!relativePath) return
    try {
      const result = await window.modmind.project.createFile(relativePath, undefined, editorProjectPath)
      if (projectPathRef.current !== editorProjectPath) return
      await refreshFiles()
      await selectFile({ name: result.path.split('/').at(-1) ?? result.path, path: result.path, type: 'file' })
      setNotice(`已创建 ${result.path}`)
    } catch (error) {
      setNotice(`创建文件失败：${errorMessage(error)}`)
    }
  }

  const createProjectDirectory = async (): Promise<void> => {
    const suggestedDirectory = selectedFile.includes('/') ? selectedFile.slice(0, selectedFile.lastIndexOf('/')) : 'src/main'
    const relativePath = (await requestPrompt({ title: '创建目录', message: '输入新目录的项目相对路径', value: `${suggestedDirectory}/new-directory`, inputLabel: '项目相对路径', confirmLabel: '创建目录' }))?.trim()
    if (!relativePath) return
    try {
      const result = await window.modmind.project.createDirectory(relativePath, project?.path)
      await refreshFiles()
      setNotice(`已创建 ${result.path}`)
    } catch (error) {
      setNotice(`创建目录失败：${errorMessage(error)}`)
    }
  }

  const renameSelectedFile = async (): Promise<void> => {
    const editorProjectPath = project?.path
    if (!selectedFile || !editorProjectPath) return
    const nextPath = (await requestPrompt({ title: '重命名文件', message: '输入新的项目相对路径', value: selectedFile, inputLabel: '项目相对路径', confirmLabel: '重命名' }))?.trim()
    if (!nextPath || nextPath === selectedFile) return
    try {
      if (editorDirty) await writeEditorSnapshot(selectedFile, editorContent, editorProjectPath)
      const result = await window.modmind.project.renamePath(selectedFile, nextPath, editorProjectPath)
      if (editorSnapshotRef.current.projectPath !== editorProjectPath || editorSnapshotRef.current.path !== selectedFile) return
      editorRequestRef.current += 1
      setSelectedFile(result.path)
      if (editorSnapshotRef.current.content === editorContent) setEditorDirty(false)
      await refreshFiles()
      setNotice(`已重命名为 ${result.path}`)
    } catch (error) {
      setNotice(`重命名失败：${errorMessage(error)}`)
    }
  }

  const deleteSelectedFile = async (): Promise<void> => {
    if (!selectedFile || !await requestConfirm({ title: `删除“${selectedFile}”？`, message: '此操作不会删除受保护的项目目录', confirmLabel: '删除文件', tone: 'danger' })) return
    try {
      await window.modmind.project.deletePath(selectedFile, project?.path)
      setSelectedFile('')
      setEditorContent('')
      setEditorDirty(false)
      await refreshFiles()
      setNotice('文件已删除')
    } catch (error) {
      if (((error as { code?: string })?.code === 'TRASH_UNAVAILABLE' || errorMessage(error).includes('回收站')) && await requestConfirm({ title: `回收站不可用，永久删除“${selectedFile}”？`, message: '系统回收站不可用。再次确认后将永久删除此文件，且无法恢复。', confirmLabel: '永久删除文件', tone: 'danger' })) {
        try {
          await window.modmind.project.deletePathPermanent(selectedFile, project?.path)
          setSelectedFile(''); setEditorContent(''); setEditorDirty(false); await refreshFiles(); setNotice('文件已永久删除')
        } catch (permanentError) { setNotice(`删除失败：${errorMessage(permanentError)}`) }
        return
      }
      setNotice(`删除失败：${errorMessage(error)}`)
    }
  }

  const performBuild = async (showBuildView = false): Promise<{ success: true } | { success: false; error: string }> => {
    if (!project) return { success: false, error: '没有打开的项目' }
    const buildProject = project
    const buildProjectPath = buildProject.path
    const javaProject = isJavaLoader(buildProject.loader) || isServerPluginPlatform(buildProject.loader)
    const artifactKind = javaProject ? 'Gradle artifact' : buildProject.loader === 'bedrock' ? 'Bedrock artifact' : 'NetEase archive'
    setBuilding(true)
    setBuildResult(null)
    setBuildError('')
    setMinecraftEvents([])
    setEvents((current) => [
      {
        id: `build-start-${Date.now()}`,
        stage: 'building',
        title: '正在构建项目',
        detail: javaProject ? '执行托管 Gradle build' : buildProject.loader === 'bedrock' ? '校验并打包 .mcaddon' : '校验并生成网易工作台归档',
        status: 'running',
        time: new Date().toISOString()
      },
      ...current
    ])
    try {
      const artifact = await window.modmind.minecraft.buildProject(buildProjectPath)
      if (isForegroundProject(buildProjectPath)) setExportArtifactAvailable(true)
      const result = await window.modmind.build.preflight(buildProjectPath)
      result.logs.unshift(`PASS  ${artifactKind}: ${artifact.name}`)
      result.summary = result.success ? (javaProject ? 'Gradle 构建成功，项目预检通过' : `${platformLabel(buildProject.loader)} 归档成功，项目预检通过`) : result.summary
      if (!isForegroundProject(buildProjectPath)) {
        const key = normalizeProjectPath(buildProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, building: false, buildResult: result, buildError: result.success ? '' : '项目预检未通过', exportArtifactAvailable: true})
        return result.success ? {success: true} : {success: false, error: result.summary}
      }
      setBuildResult(result)
      if (!result.success) {
        const detail = javaProject ? 'Gradle 已生成有效 JAR，但项目预检未通过；本次构建不标记为成功' : '平台归档已生成，但项目预检未通过；本次构建不标记为成功'
        setBuildError(detail)
        setEvents((current) => [
          {
            id: `build-preflight-error-${Date.now()}`,
            stage: 'error',
            title: '项目构建未通过',
            detail,
            status: 'error',
            time: new Date().toISOString()
          },
          ...current
        ])
        if (showBuildView) setView('build')
        return { success: false, error: detail }
      }
      setEvents((current) => [
        {
          id: `build-success-${Date.now()}`,
          stage: 'complete',
          title: '项目构建成功',
          detail: artifact.name,
          status: 'success',
          time: new Date().toISOString()
        },
        ...current
      ])
      if (showBuildView) setView('build')
      return { success: true }
    } catch (error) {
      const detail = errorMessage(error)
      if (!isForegroundProject(buildProjectPath)) {
        const key = normalizeProjectPath(buildProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, building: false, buildError: detail})
        return {success: false, error: detail}
      }
      setBuildError(detail)
      setEvents((current) => [
        {
          id: `build-error-${Date.now()}`,
          stage: 'error',
          title: '项目构建失败',
          detail,
          status: 'error',
          time: new Date().toISOString()
        },
        ...current
      ])
      if (showBuildView) setView('build')
      return { success: false, error: detail }
    } finally {
      if (isForegroundProject(buildProjectPath)) setBuilding(false)
      else {
        const key = normalizeProjectPath(buildProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, building: false})
      }
    }
  }

  useEffect(() => {
    if (isDetachedWindow) return
    return window.modmind.plugins.onWorkbenchRequest((request) => {
      try {
        if (!project || !activeWorkbenchConversationId || !aiOutputHistoryKey || aiHistoryLoadedKey !== aiOutputHistoryKey
          || workbenchPersistenceState === 'loading' || workbenchPersistenceState === 'error') {
          throw new Error('当前工作台对话尚未就绪')
        }
        if (request.target && (request.target.projectPath !== project.path || request.target.conversationId !== activeWorkbenchConversationId)) {
          throw new Error('当前项目或对话已切换，请重新读取对话后重试')
        }
        if (request.operation === 'setDraft') {
          if (planning || preparingConversations.current.has(preparationKey)) throw new Error('工作台正在执行任务，请稍后填写输入框')
          const text = request.text ?? ''
          setPrompt((current) => request.mode === 'replace' ? text : current ? `${current}\n${text}` : text)
          setView('workspace')
          window.modmind.plugins.respondWorkbench({ requestId: request.requestId, ok: true, result: { updated: true } })
        } else {
          window.modmind.plugins.respondWorkbench({ requestId: request.requestId, ok: true, result: {
            projectPath: project.path,
            conversationId: activeWorkbenchConversationId,
            title: workbenchConversations.find((item) => item.id === activeWorkbenchConversationId)?.title ?? '',
            busy: planning || draftPreparing,
            draft: prompt,
            messages: workbenchFinalDialogue(aiTimelineRef.current).slice(-200).map((item) => ({
              id: item.id, role: item.kind === 'user' ? 'user' : 'assistant', content: item.content.slice(0, 16000)
            }))
          } })
        }
      } catch (error) {
        window.modmind.plugins.respondWorkbench({ requestId: request.requestId, ok: false, error: errorMessage(error) })
      }
    })
  })

  const captureIdea = async (phase?: 'engineering' | 'discussion', initialPrompt?: string, queued?: { turn: QueuedTurn; accepted: () => void }): Promise<void> => {
    const sourceProjectPath = project?.path
    const sourceConversationId = activeWorkbenchConversationId
    const isSourceCurrent = (): boolean => projectPathRef.current === sourceProjectPath
      && activeWorkbenchConversationIdRef.current === sourceConversationId
    if (preparingConversations.current.has(preparationKey) || !isSourceCurrent()) return
    preparingConversations.current.add(preparationKey)
    refreshPreparing(n => n + 1)
    let preparing = true
    const finishPreparing = (): void => {
      if (!preparing) return
      preparing = false
      preparingConversations.current.delete(preparationKey)
      refreshPreparing(n => n + 1)
    }
    try {
      await submitWorkbenchIdea(phase, initialPrompt, isSourceCurrent, finishPreparing, queued)
    } finally {
      finishPreparing()
    }
  }

  const submitWorkbenchIdea = async (
    phase: 'engineering' | 'discussion' | undefined,
    initialPrompt: string | undefined,
    isSourceCurrent: () => boolean,
    finishPreparing: () => void,
    queued?: { turn: QueuedTurn; accepted: () => void }
  ): Promise<void> => {
    if (queued && aiTimelineRef.current.some(item => item.runId === queued.turn.id && item.kind === 'user')) { queued.accepted(); return }
    let requestAiSelection = workbenchSelectionRef.current
    const submittedPrompt = initialPrompt ?? (phase === 'engineering' ? '开始制作' : prompt)
    const submittedAttachments = queued ? queued.turn.attachments ?? [] : aiAttachments
    if ((!submittedPrompt.trim() && !submittedAttachments.length) || !project || savingAiPreferences || cancellations.current.has(JSON.stringify([project?.path, activeWorkbenchConversationId]))) return
    const sourceTimeline = aiTimelineRef.current
    const sourcePage = workbenchHistoryPageRef.current
    let targetPage = sourcePage
    let taskProject = project
    const purpose = workbenchConversations.find(item => item.id === activeWorkbenchConversationId)?.purpose
    const reviewConversation = purpose === 'review' || purpose === 'collaboration-review'
    const legacyBeginnerAgent = !reviewConversation && workbenchConversations.find(item => item.id === activeWorkbenchConversationId)?.agentMode === 'beginner'
    let discussion = reviewConversation || (purpose === 'discussion' && phase !== 'engineering') || isWorkbenchDiscussion(project, phase, legacyBeginnerAgent)
    const taskProjectPath = project.path
    if (!aiOutputHistoryKey || aiHistoryLoadedKey !== aiOutputHistoryKey || workbenchPersistenceState === 'loading' || workbenchPersistenceState === 'error') {
      setNotice(workbenchPersistenceState === 'error' ? workbenchPersistenceMessage : '对话历史尚未完成安全加载')
      return
    }
    if (planning) {
      setNotice('这条对话正在执行，可追加下一条消息')
      return
    }
    const switching = pendingModelSwitches.current.get(preparationKey)
    if (switching) {
      setWorkbenchModelSwitchMessage('等待模型就绪…')
      if (!await switching.ready || switching.cancelled) return
      requestAiSelection = workbenchSelectionRef.current
      if (isSourceCurrent()) setWorkbenchModelSwitchMessage('')
    }
    const selectedBackend = requestAiSelection.backend
    const usesQuota = selectedBackend === 'quota'
    const managedTier = selectedWorkbenchTier(requestAiSelection)
    const useManagedModel = Boolean(managedTier)
    if (usesQuota && deviceState.status !== 'connected') {
      setNotice('请先连接 ModMind 账号')
      return
    }
    let preparedPaidRoute: import('../../shared/aiSelection').PaidTaskRoute | undefined
    if (usesQuota && !useManagedModel) {
      try {
        if (deviceState.provider !== 'custom') preparedPaidRoute = await window.modmind.device.prepareModelForSend(requestAiSelection)
        if (!preparedPaidRoute) await window.modmind.beginnerCodex.prepare(taskProjectPath, requestAiSelection, activeWorkbenchConversationId)
        if (isSourceCurrent()) {
          if (JSON.stringify(workbenchSelectionRef.current) !== JSON.stringify(requestAiSelection)) return
          setWorkbenchModelSwitchMessage('')
        }
      } catch (error) {
        if (isSourceCurrent()) setWorkbenchModelSwitchMessage(modelCatalogFailure(error))
        return
      }
    }
    let draftRequest: import('../../shared/types').AiCreateCodeOptions['draftRequest']
    if (project.draft && !legacyBeginnerAgent && !reviewConversation) {
      taskProject = { ...project, draft: { ...project.draft, target: draftTargetFromMessage(project.draft.target, submittedPrompt) } }
      const initialize = phase === 'engineering' && missingDraftDetails(taskProject).length === 0
      discussion = !initialize
      draftRequest = { message: submittedPrompt, initialize }
    }
    if (isSourceCurrent()) workbenchAttachmentRestoreTokenRef.current += 1
    let activeConversation = workbenchConversations.find((item) => item.id === activeWorkbenchConversationId)
    let nextConversations = workbenchConversations
    if (!activeConversation) {
      const created = createWorkbenchConversation(workbenchConversations, new Date(), legacyBeginnerAgent ? 'beginner' : undefined)
      nextConversations = created.conversations
      activeConversation = created.conversation
    }
    const idea = submittedPrompt.trim() || '请分析并使用我上传的附件'
    const requestPrompt = `${idea}${formatAiAttachmentContext(submittedAttachments)}`
    let promptHistoryKey = workbenchPromptHistoryStorageKey(taskProjectPath, activeConversation)
    let taskPromptHistory = workspacePromptHistoryRef.current.get(promptHistoryKey) ?? []
    try {
      const saved = JSON.parse(localStorage.getItem(promptHistoryKey) ?? '[]') as unknown
      if (Array.isArray(saved)) taskPromptHistory = saved.filter((value): value is string => typeof value === 'string').slice(-50)
    } catch { /* Keep the in-memory history. */ }
    const editItemId = pendingWorkbenchEdit?.conversationId === activeConversation.id ? pendingWorkbenchEdit.itemId : ''
    const editIndex = editItemId ? sourceTimeline.findIndex((item) => item.id === editItemId) : -1
    const resetSession = sessionResetConversationIdsRef.current.delete(activeConversation.id)
    const needsReset = Boolean(editItemId) || resetSession
    let baseTimeline = editIndex >= 0 ? sourceTimeline.slice(0, editIndex) : editItemId ? [] : sourceTimeline
    const isRewind = needsReset
    const dialogueContext = isRewind ? workbenchDialogueToText(workbenchFinalDialogue(baseTimeline)) : ''
    const fallbackDialogue = (timeline: AiTimelineItem[]): string => [targetPage?.dialoguePrefix ?? '', workbenchDialogueToText(workbenchFinalDialogue(timeline).map(item => item.kind === 'answer' || item.kind === 'response' ? { ...item, content: splitDiscussionChoices(item.content).content } : item))].filter(Boolean).join('\n').slice(-120_000)
    let fallbackDialogueContext = fallbackDialogue(baseTimeline)
    const repeated = isRepeatedAiPrompt(requestPrompt, taskPromptHistory)
    let promptForAgent = isRewind
      ? `用户已重置对话上下文。项目文件保持当前状态，并且是判断现状的唯一依据。${dialogueContext ? `\n\n保留的最近对话：\n${dialogueContext}` : ''}\n\n最新请求：\n${requestPrompt}`
      : requestPrompt
    const historyFallback = (history: string): string => history
      ? `以下为备用的可见对话记录。需要从文字历史接续时使用，不要重复已经完成的工作。项目文件是当前实现状态的唯一依据。\n\n保留的最近对话：\n${history}\n\n最新请求：\n${requestPrompt}`
      : requestPrompt
    let fallbackPromptForAgent = historyFallback(fallbackDialogueContext)
    if (editItemId) {
      if (!isSourceCurrent()) return
      const source = activeConversation
      const selected = pendingWorkbenchEdit?.item ?? sourceTimeline[editIndex]
      try {
        if (sourcePage) await persistPagedWorkbenchWindow(taskProjectPath, source.id, sourceTimeline, sourcePage)
        if (!isSourceCurrent()) return
        const fork = await window.modmind.conversations.fork(taskProjectPath, {
          sourceConversationId: source.id,
          ...(sourcePage ? { historyItemId: editItemId } : {}),
          ...(selected?.turnId ? { beforeTurnId: selected.turnId } : { throughSequence: Math.max(0, editIndex - 1) }),
          view: { timeline: baseTimeline },
          backend: selectedBackend
        })
        if (!isSourceCurrent()) return
        activeConversation = { id: fork.id, title: fork.title, createdAt: fork.createdAt, updatedAt: fork.updatedAt, sessionScope: workbenchSessionScope(fork.id), ...(legacyBeginnerAgent ? { agentMode: 'beginner' as const } : {}) }
        targetPage = null
        if (sourcePage && window.modmind.conversations.historyPage) {
          const branch = await readWorkbenchHistoryWindow(window.modmind.conversations, taskProjectPath, fork.id, { includeTurnOutline: true }, () => false, parseStoredWorkbenchTimeline, humanizeActivity, humanizeOutput)
          if (!branch) throw new Error('分支历史无法读取')
          if (!isSourceCurrent()) return
          baseTimeline = branch.timeline
          targetPage = branch.page
        } else if (Array.isArray(fork.view.timeline)) {
          baseTimeline = parseStoredWorkbenchTimeline(fork.view.timeline)
        }
        fallbackDialogueContext = fallbackDialogue(baseTimeline)
        fallbackPromptForAgent = historyFallback(fallbackDialogueContext)
        promptForAgent = fork.parent?.nativeMode === 'native' ? requestPrompt : fallbackPromptForAgent
        nextConversations = [...nextConversations, activeConversation]
        promptHistoryKey = workbenchPromptHistoryStorageKey(taskProjectPath, activeConversation)
        setPendingWorkbenchEdit(null)
      } catch (error) {
        setNotice(`无法安全创建编辑分支，消息未发送：${errorMessage(error)}`)
        return
      }
    }
    if (discussion) {
      promptForAgent = discussionPrompt(requestPrompt, fallbackDialogueContext, taskProject)
      fallbackPromptForAgent = promptForAgent
    } else if (phase === 'engineering') {
      const handoffAttachments = baseTimeline.flatMap(item => item.kind === 'user' ? item.replay?.attachments ?? [] : [])
      promptForAgent = engineeringHandoffPrompt(`${fallbackDialogueContext}${formatAiAttachmentContext(handoffAttachments)}\n\n用户本次选择：\n${requestPrompt}`)
      fallbackPromptForAgent = promptForAgent
    }
    const sessionId = queued?.turn.id ?? `${discussion ? 'discussion' : 'coding'}-${crypto.randomUUID()}`
    nextConversations = touchWorkbenchConversation(
      nextConversations,
      activeConversation!.id,
      !activeConversation.titleSource && nextConversations.find((item) => item.id === activeConversation!.id)?.title === '新的对话' ? { title: titleFromUserText(idea) } : {}
    )
    const visibleRequest = submittedAttachments.length
      ? `${idea}\n\n附件：${submittedAttachments.map((attachment) => attachment.name).join('、')}`
      : idea
    const nextTimeline = appendUserTurn(baseTimeline, visibleRequest, sessionId, undefined, {
      prompt: idea,
      ...(submittedAttachments.length ? { attachments: submittedAttachments.map((attachment) => ({ ...attachment })) } : {})
    })
    const nextHistoryPath = `.modmind/workbench-timeline-${activeConversation.id}.json`
    const nextHistoryKey = `${taskProjectPath}:${activeConversation.id}`
    let conversationGeneration: number | undefined
    try {
      const conversationDocument = (targetPage?.document.id === activeConversation.id ? targetPage.document : null) ?? await ensureConversationProjection(taskProjectPath, {
        id: activeConversation.id,
        surface: 'workspace',
        title: nextConversations.find((item) => item.id === activeConversation!.id)?.title,
        titleSource: activeConversation.titleSource,
        view: { timeline: nextTimeline }
      })
      conversationGeneration = conversationDocument.generation
      if (isSourceCurrent()) conversationGenerationRef.current.set(panelsKey(taskProjectPath, activeConversation.id), conversationGeneration)
      if (targetPage?.document.id === activeConversation.id && window.modmind.conversations.saveHistoryWindow) {
        await persistPagedWorkbenchWindow(taskProjectPath, activeConversation.id, nextTimeline, targetPage)
      } else await saveConversationProjection(taskProjectPath, activeConversation.id, conversationGeneration, { timeline: nextTimeline }, nextConversations.find(item => item.id === activeConversation.id)?.title)
    } catch (error) {
      if (!isSourceCurrent()) return
      if (workbenchHistoryPageRef.current) { setNotice(`消息未发送，旧历史已保留：${errorMessage(error)}`); return }
      setWorkbenchPersistenceMessage(`统一对话存储暂不可用，将保留兼容历史：${errorMessage(error)}`)
    }
    try {
      await Promise.all([
        isSourceCurrent() ? requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(taskProjectPath, nextConversations), '对话索引') : Promise.resolve(),
        targetPage ? Promise.resolve() : requireRedundantWorkbenchWrite(() => persistWorkbenchTimelineNow(taskProjectPath, nextHistoryPath, nextHistoryKey, nextTimeline), '用户消息')
      ])
    } catch (error) {
      if (!isSourceCurrent()) return
      if (resetSession) sessionResetConversationIdsRef.current.add(activeConversation.id)
      setWorkbenchPersistenceState('error')
      setWorkbenchPersistenceMessage(`消息未能双重保存：${errorMessage(error)}`)
      setNotice('消息未发送：未能完成双重落盘')
      return
    }
    if (isSourceCurrent() && pendingWorkbenchEdit?.conversationId === activeConversation.id) setPendingWorkbenchEdit(null)
    queued?.accepted()
    taskPromptHistory = [...taskPromptHistory, requestPrompt].slice(-50)
    workspacePromptHistoryRef.current.set(promptHistoryKey, taskPromptHistory)
    try { localStorage.setItem(promptHistoryKey, JSON.stringify(taskPromptHistory)) } catch { /* repetition history is optional */ }
    const owner = activeConversation.id
    const runToken = nextAiRunToken(taskProjectPath, owner)
    const showingTurn = (): boolean => isCurrentAiRunToken(taskProjectPath, runToken, owner)
    if (isSourceCurrent()) {
      workspaceSessionRef.current = sessionId
      setWorkbenchConversations(nextConversations)
      if (owner !== activeWorkbenchConversationId) {
        workbenchHistoryCancelRef.current()
        setActiveWorkbenchConversationId(owner)
        try { localStorage.setItem('modmind-selected-chat:' + taskProjectPath, owner) } catch { /* Selection remains available in memory. */ }
      }
      void pageWorkbenchHistory('latest')
      setAiTimeline(nextTimeline)
      if (!queued) { setPrompt(''); setAiAttachments([]) }
      // A follow-up turn has its own report and Todo state. The conversation
      // timeline remains intact, but it must not present the prior turn as this
      // turn's code change while the new request is running.
      setAiPlan(null)
      setAiTodo([])
      setBeginnerTaskState('working')
      setRunningBackend(selectedBackend)
      setPlanning(true)
      setEvents((current) => [
        {
          id: `idea-${Date.now()}`,
          stage: 'planning',
          title: '需求已记录',
          detail: '已写入 docs/idea.md',
          status: 'success',
          time: new Date().toISOString()
        },
        ...current
      ])
      setAiOutputStatus('running')
      setEvents((current) => [
        {
          id: `plan-${Date.now()}`,
          stage: 'planning',
          title: 'AI 正在分析请求',
          detail: selectedBackend === 'quota' ? deviceState.provider === 'custom' ? '正在连接自定义 API' : '正在使用 ModMind 额度启动 Codex' : 'Codex 正在判断任务意图',
          status: 'running',
          time: new Date().toISOString()
        },
        ...current
      ])
    } else if (!queued) {
      const key = JSON.stringify([taskProjectPath, owner])
      const saved = conversationDrafts.current.get(key)
      if (saved?.text === submittedPrompt && saved.files === submittedAttachments) conversationDrafts.current.delete(key)
    }
    try {
      const operation = window.modmind.ai.createCode(
        promptForAgent,
        sessionId,
        selectedBackend,
        usesQuota ? 'beginner-unlimited' : 'standard',
        { managedTier: requestAiSelection.managedTier, ...workbenchFlowOptions(discussion), requestId: sessionId, displayPrompt: visibleRequest, draftRequest, captureRequest: discussion ? undefined : phase === 'engineering' ? promptForAgent : requestPrompt, routingRequest: requestPrompt, preparedPaidRoute, ...(legacyBeginnerAgent ? { agentMode: 'beginner' as const } : {}), modelSelection: useManagedModel ? undefined : requestAiSelection, ...(legacyBeginnerAgent ? {} : { workbenchFeatures }), ...(discussion ? { inspirationQuestion: idea } : {}), sessionScope: activeConversation.sessionScope, resumeSession: !isRewind, projectPath: taskProjectPath, fallbackPrompt: fallbackPromptForAgent, conversationId: activeConversation.id, ...(conversationGeneration !== undefined ? { generation: conversationGeneration } : {}), turnId: `turn-${sessionId}` }
      )
      finishPreparing()
      const plan = await operation
      if (!showingTurn()) {
        const panels = readPanels(taskProjectPath, owner)
        conversationPanels.current.set(panelsKey(taskProjectPath, owner), { ...panels, aiPlan: plan, aiTodo: plan.todo ?? panels.aiTodo, beginnerTaskState: 'success' })
        return
      }
      storeProjectPlan(taskProjectPath, plan)
      const informational = plan.intent === 'informational'
      if (isForegroundProject(taskProjectPath)) setEvents((current) => [
        {
          id: `plan-done-${Date.now()}`,
          stage: 'planning',
          title: informational ? 'AI 已完成回答' : '本轮处理已结束',
          detail: informational ? '已识别为咨询任务，没有修改或构建项目' : `${plan.files.length} 个文件有变化；构建和测试结果见回复`,
          status: 'success',
          time: new Date().toISOString()
        },
        ...current
      ])
      await refreshFilesFor(taskProjectPath)
      if (showingTurn()) {
        // A completed turn consumes or replaces the interrupted checkpoint, so
        // the composer must stop offering to resume it.
        setAiRecovery(null)
        setNotice(informational ? 'AI 已完成回答，项目未发生修改' : '本轮处理已结束，请查看回复中的修改结果和验证情况')
      }
    } catch (error) {
      if (!showingTurn()) return
      if (await handleContextPause(error, taskProjectPath, owner)) return
      if (!showingTurn()) return
      const failureDetail = aiFailureMessage(error)
      if (isWorkflowAuditRejection(error)) {
        if (isForegroundProject(taskProjectPath)) {
          setBeginnerTaskState('idle')
          setAiOutputStatus('idle')
          setNotice('还差最后一步验证。点输入框里的「继续」，AI 会把这项做完。')
        }
        const recovery = await window.modmind.ai.getRecovery(taskProjectPath, owner).catch(() => ({ pending: false, snapshot: null, sessionId: undefined }))
        if (recovery.pending && showingTurn()) setAiRecovery(recovery)
        return
      }
      storeProjectFailure(taskProjectPath, failureDetail, sessionId)
      if (shouldOfferAiRecovery(error)) {
        const recovery = await window.modmind.ai.getRecovery(taskProjectPath, owner).catch(() => ({ pending: false, snapshot: null, sessionId: undefined }))
        if (recovery.pending && showingTurn()) setAiRecovery(recovery)
      }
    } finally {
      if (showingTurn()) setPlanning(false)
    }
  }

  const deviceAuthorize = async (): Promise<void> => {
    setDeviceBusy(true)
    try {
      setDeviceState(await window.modmind.device.authorize())
    } catch (error) {
      setNotice(`连接失败：${errorMessage(error)}`)
    } finally {
      setDeviceBusy(false)
    }
  }

  const deviceCancel = async (): Promise<void> => {
    setDeviceBusy(true)
    try {
      setDeviceState(await window.modmind.device.cancelAuthorization())
    } catch (error) {
      setNotice(`取消失败：${errorMessage(error)}`)
    } finally {
      setDeviceBusy(false)
    }
  }

  const deviceDisconnect = async (): Promise<void> => {
    setDeviceBusy(true)
    try {
      setDeviceState(await window.modmind.device.disconnectLocal())
    } catch (error) {
      setNotice(`断开失败：${errorMessage(error)}`)
    } finally {
      setDeviceBusy(false)
    }
  }

  const deviceRefresh = async (): Promise<void> => {
    setDeviceBusy(true)
    try {
      setDeviceState(await window.modmind.device.refreshUsage({ balanceOnly: true }))
    } finally {
      setDeviceBusy(false)
    }
  }

  const deviceOpenSite = (): void => { void window.modmind.device.openSite().catch((error) => setErrorNotice(errorMessage(error))) }

  const mcpBridgeToggle = async (enabled: boolean): Promise<void> => {
    setMcpBridgeBusy(true)
    try {
      setMcpBridgeState(await window.modmind.mcpBridge.setEnabled(enabled))
    } catch (error) {
      setNotice(`MCP 接入设置失败：${errorMessage(error)}`)
    } finally {
      setMcpBridgeBusy(false)
    }
  }

  const runPreflight = async (): Promise<void> => {
    if (!project || building) return
    const result = await performBuild(true)
    if (!result.success) {
      setNotice('项目构建失败，错误已保留在构建输出中')
    }
  }

  const showExportSuccess = (message: string): void => {
    if (offerAfterExport()) setStarExportMessage(message)
    else setNotice(message)
  }

  const exportArtifact = async (existing = false): Promise<void> => {
    const targetProject = project
    if (!targetProject) return
    dismissStarInvite()
    try {
      const target = await window.modmind.project.exportArtifact(existing ? { existing: true, projectPath: targetProject.path } : undefined)
      if (target) {
        if (!existing) window.dispatchEvent(new Event(RELEASE_SETTINGS_CHANGED))
        showExportSuccess(`已导出到 ${target}`)
      }
    } catch (error) {
      setNotice(`导出失败：${errorMessage(error)}`)
    }
  }

  const exportServerPack = async (): Promise<void> => {
    dismissStarInvite()
    try {
      const target = await window.modmind.modpack.exportServerPack()
      if (target) showExportSuccess(`服务端包已导出：${target}`)
    } catch (error) {
      setNotice(`服务端包导出失败：${errorMessage(error)}`)
    }
  }

  const repairBuildWithAi = async (): Promise<void> => {
    if (!project || !buildError || planning || building) return
    const taskProjectPath = project.path
    let failure = buildError
    const sessionId = `build-repair-${Date.now()}`
    workspaceSessionRef.current = sessionId
    const selectedBackend = workbenchSelectionRef.current.backend
    setRunningBackend(selectedBackend)
    const usesQuota = selectedBackend === 'quota'
    const useManagedModel = Boolean(workbenchAiSelection.managedTier) || !workbenchAiOverride && usesQuota && managesWorkbenchModel
    const requestAiSelection = workbenchSelectionRef.current
    const runToken = nextAiRunToken(taskProjectPath)
    setPlanning(true)
    setAiOutputStatus('running')
    try {
      if (usesQuota && !useManagedModel) await window.modmind.beginnerCodex.prepare(taskProjectPath, requestAiSelection, activeWorkbenchConversationId)
      for (let round = 1; round <= MAX_AUTO_REPAIR_ROUNDS; round += 1) {
        if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
        const repairEvent: PipelineEvent = {
          id: `repair-build-${round}-${Date.now()}`,
          stage: 'planning',
          title: `AI 自动修复 ${round}/${MAX_AUTO_REPAIR_ROUNDS}`,
          detail: '读取编译错误和当前工程文件',
          status: 'running',
          time: new Date().toISOString()
        }
        if (isForegroundProject(taskProjectPath)) setEvents((current) => [repairEvent, ...current])
        else {
          const key = normalizeProjectPath(taskProjectPath)
          const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
          projectWorkbenchCacheRef.current.set(key, {...current, events: [repairEvent, ...current.events].slice(0, 500), planning: true, aiOutputStatus: 'running'})
        }
        const repairRoundInstruction = `Automatic build repair round ${round}/${MAX_AUTO_REPAIR_ROUNDS}. Fix every reported build error.`
        const result = await window.modmind.ai.createCode(
          `${repairRoundInstruction} Preserve the requested mod behavior and make the smallest complete source changes needed.\n\nBUILD FAILURE\n${failure}`,
          sessionId,
          selectedBackend,
          usesQuota ? 'beginner-unlimited' : 'standard',
          { managedTier: requestAiSelection.managedTier, surface: 'workspace', modelSelection: useManagedModel ? undefined : requestAiSelection, projectPath: taskProjectPath, conversationId: activeWorkbenchConversationId || undefined, runId: `repair-${runToken}`, workbenchFeatures }
        )
        if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
        storeProjectPlan(taskProjectPath, result)
        await refreshFilesFor(taskProjectPath)
        const build = await performBuild()
        if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
        if (build.success) {
          if (isForegroundProject(taskProjectPath)) setNotice(`AI 修复 ${round} 轮后构建成功`)
          return
        }
        failure = build.error
        if (isForegroundProject(taskProjectPath)) setAiOutputStatus('running')
      }
      if (isForegroundProject(taskProjectPath)) {
        setView('build')
        setNotice(`已自动修复 ${MAX_AUTO_REPAIR_ROUNDS} 轮，最后一次错误已保留`)
      }
    } catch (error) {
      if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
      if (await handleContextPause(error, taskProjectPath, activeWorkbenchConversationId)) return
      if (!isCurrentAiRunToken(taskProjectPath, runToken)) return
      const detail = aiFailureMessage(error)
      storeProjectFailure(taskProjectPath, detail, sessionId)
      if (!isForegroundProject(taskProjectPath)) {
        const key = normalizeProjectPath(taskProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, buildError: detail})
      }
    } finally {
      if (isCurrentAiRunToken(taskProjectPath, runToken) && isForegroundProject(taskProjectPath)) setPlanning(false)
      else if (isCurrentAiRunToken(taskProjectPath, runToken)) {
        const key = normalizeProjectPath(taskProjectPath)
        const current = projectWorkbenchCacheRef.current.get(key) ?? emptyProjectWorkbenchState()
        projectWorkbenchCacheRef.current.set(key, {...current, planning: false})
      }
    }
  }

  const createSnapshot = async (): Promise<void> => {
    if (!project || creatingSnapshot) return
    const projectPath = project.path
    setCreatingSnapshot(true)
    try {
      const result = await window.modmind.snapshots.create('手动快照', projectPath)
      if (isForegroundProject(projectPath)) {
        setNotice(`已保存 ${result.fileCount} 个文件`)
      }
    } catch (error) {
      if (isForegroundProject(projectPath)) setNotice(`快照失败：${errorMessage(error)}`)
    } finally { setCreatingSnapshot(false) }
  }


  const managedWorkbenchModel: WorkbenchModelChoices | undefined = beginnerManagedTiers.length ? {
    tier: workbenchDefaultBackend === 'quota' && managesWorkbenchModel && !workbenchAiOverride ? settings.workbenchTier ?? 'balanced' : undefined,
    availableTiers: beginnerManagedTiers,
    disabled: savingAiPreferences || workbenchModelSwitching,
    onTierChange: (workbenchTier: WorkbenchTier) => {
      if (savingAiPreferences) return Promise.resolve(false)
      const task = saveSettingsPatch({ codingBackend: 'quota', workbenchModelMode: 'managed', workbenchManagedExplicit: true, workbenchTier }).then(saved => {
        if (saved) {
          workbenchOverrideRef.current = undefined
          setWorkbenchAiOverride(undefined)
          setWorkbenchModelSwitchMessage('')
        }
        return saved
      })
      trackWorkbenchModelSwitch(task)
      return task
    }
  } : undefined
  const conversationWorkbenchModel = managedWorkbenchModel && {
    ...managedWorkbenchModel,
    tier: workbenchAiSelection.managedTier ?? managedWorkbenchModel.tier,
    onTierChange: async (tier: WorkbenchTier) => {
      const next = { backend: 'quota' as const, managedTier: tier, model: tier, reasoningLevel: DEFAULT_REASONING_EFFORT }
      modelSwitchQueues.current.delete(preparationKey)
      pendingModelSwitches.current.delete(preparationKey)
      workbenchSelectionRef.current = next
      workbenchOverrideRef.current = next
      setWorkbenchAiOverride(next)
      setWorkbenchModelSwitchMessage('')
      return true
    }
  }
  const managedInspirationModel: Omit<WorkbenchModelChoices, 'onTierChange'> | undefined = beginnerManagedTiers.length || settings.inspirationManagedTier ? {
    tier: settings.inspirationManagedTier ?? undefined,
    availableTiers: beginnerManagedTiers,
    disabled: savingAiPreferences
  } : undefined
  const saveSettingsPatch = async (patch: Partial<AgentSettings>): Promise<boolean> => {
    if (!settingsPendingPatchesRef.current.size) settingsConfirmedRef.current = settingsRef.current
    const update = agentSettingsPatch(settingsRef.current, patch)
    const mutation = settingsMutationRef.current + 1
    settingsMutationRef.current = mutation
    settingsPendingPatchesRef.current.set(mutation, update)
    const next = mergeAgentSettingsPatch(settingsRef.current, update)
    settingsRef.current = next
    setSettings(next)
    setSettingsFeedback('正在保存偏好…')
    settingsSavePendingRef.current += 1
    const save = settingsSaveTailRef.current.catch(() => undefined).then(async () => {
      let success = false
      try {
        const saved = await window.modmind.settings.saveAgent(update)
        verifySettingsSave(patch, saved)
        settingsConfirmedRef.current = saved
        success = true
      } catch (error) {
        setNotice(`配置保存失败：${errorMessage(error)}`)
      } finally {
        settingsPendingPatchesRef.current.delete(mutation)
        const visible = [...settingsPendingPatchesRef.current.values()].reduce(mergeAgentSettingsPatch, settingsConfirmedRef.current)
        settingsRef.current = visible
        setSettings(visible)
        settingsSavePendingRef.current -= 1
        setSettingsFeedback(settingsPendingPatchesRef.current.size ? '正在保存偏好…' : success ? '偏好已保存' : '偏好保存失败，请重试')
      }
      return success
    })
    settingsSaveTailRef.current = save.then(() => undefined).catch(() => undefined)
    return save
  }

  const saveNetworkProxy = async (): Promise<void> => {
    if (networkProxySaving) return
    setNetworkProxySaving(true)
    setNetworkProxyFeedback('正在保存…')
    const saved = await saveSettingsPatch({ networkProxyUrl: networkProxyDraft })
    if (saved) {
      networkProxyDirtyRef.current = false
      setNetworkProxyDraft(settingsRef.current.networkProxyUrl ?? '')
    }
    setNetworkProxyFeedback(saved ? '代理配置已保存' : '保存失败，输入已保留，请重试')
    setNetworkProxySaving(false)
  }

  const scanJavaHomes = (): void => {
    setJavaScanState('scanning')
    window.modmind.settings.scanJavaHomes()
      .then((homes) => { setDetectedJavaHomes(homes); setJavaScanState('done') })
      .catch(() => setJavaScanState('failed'))
  }

  useEffect(() => {
    if (view !== 'settings' || javaScanRequestedRef.current) return
    javaScanRequestedRef.current = true
    scanJavaHomes()
  }, [view])

  const updateJavaPreference = (scenario: keyof JavaPreferences) => (value: string): void => {
    const base = settings.javaPreferences ?? { game: '', build: '', tools: '' }
    void saveSettingsPatch({ javaPreferences: { ...base, [scenario]: value } })
  }

  const codexProfiles = (settings.codexProfiles ?? []) as CodexProfileSummary[]
  const activeCodexProfileId = settings.activeCodexProfileId ?? null
  const selectedCodexProfileId = settings.codingBackend === 'codex' ? activeCodexProfileId : null
  const confirmDiscardConnectionDraft = async (): Promise<boolean> => {
    const active = settings.codexProfiles?.find(profile => profile.id === activeCodexProfileId)
    if (!draftIsNew && activeCodexProfileId === LOCAL_CODEX_ACCOUNT) return true
    const dirty = Boolean(agentDraft.apiKey?.trim()) || (agentDraft.baseUrl ?? '') !== (settings.externalAgents?.codex?.baseUrl ?? '') || agentDraftName !== (active?.name ?? '')
    if (!dirty || draftIsNew && !agentDraft.apiKey?.trim() && !agentDraft.baseUrl?.trim() && !agentDraftName.trim()) return true
    return requestConfirm({ title: '放弃未保存的连接修改？', message: '当前填写的连接信息尚未保存。', confirmLabel: '放弃并切换' })
  }

  const updateCodexConnection = async (mutate: () => Promise<unknown>): Promise<AgentSettings> => {
    ++localCodexScanGeneration.current
    localCodexScanInFlight.current = null
    setLocalCodexScanning(false)
    const save = settingsSaveTailRef.current.catch(() => undefined).then(async () => {
      await mutate()
      const refreshed = await window.modmind.settings.getAgent()
      settingsConfirmedRef.current = refreshed
      const visible = [...settingsPendingPatchesRef.current.values()].reduce(mergeAgentSettingsPatch, refreshed)
      settingsRef.current = visible
      setSettings(visible)
      return refreshed
    })
    settingsSaveTailRef.current = save.then(() => undefined, () => undefined)
    return save
  }

  const handleSaveConnection = async (): Promise<void> => {
    if (configuringAgents.codex) return
    const baseUrl = agentDraft.baseUrl?.trim()
    if (!baseUrl) { setNotice('请填写 Base URL'); return }
    const inherited = !draftIsNew && settings.externalAgents?.codex?.model?.trim() || ''
    const tested = connectionTest?.ok ? connectionTest.models : []
    const model = agentDraft.model?.trim() || (tested.includes(inherited) ? inherited : tested[0] || inherited)
    if (!model) { setNotice('请填写模型 ID，或测试连接后选择模型'); return }
    if (draftIsNew && !agentDraft.apiKey?.trim()) { setNotice('请填写 API Key'); return }
    const id = pendingNewProfileId ?? activeCodexProfileId ?? crypto.randomUUID()
    setConfiguringAgents(current => ({ ...current, codex: true }))
    try {
      const existing = draftIsNew ? undefined : settings.codexProfiles?.find(profile => profile.id === id)
      const refreshed = await updateCodexConnection(async () => {
        const reasoningEffort = existing?.model === model ? existing.reasoningEffort : DEFAULT_REASONING_EFFORT
        await window.modmind.externalAgents.saveProfile({ ...existing, id, name: agentDraftName.trim() || '默认连接', mode: 'hosted', baseUrl, model, reasoningEffort, apiKey: agentDraft.apiKey })
        await window.modmind.externalAgents.setActiveProfile(id)
      })
      setAgentDraft({ baseUrl: refreshed.externalAgents?.codex?.baseUrl ?? '', apiKey: '' })
      setDraftIsNew(false)
      setPendingNewProfileId(null)
      setLocalCodexScan(null)
      setNotice('连接已保存')
      void scanLocalCodex()
    } catch (error) { setNotice(`保存连接失败：${errorMessage(error)}`) }
    finally { setConfiguringAgents(current => ({ ...current, codex: false })) }
  }

  const handleSelectProfile = async (id: string): Promise<void> => {
    if (!await confirmDiscardConnectionDraft()) return
    invalidateConnectionTest()
    if (draftIsNew) {
      setDraftIsNew(false)
      setPendingNewProfileId(null)
    }
    if (settings.codingBackend === 'codex' && id === activeCodexProfileId && settings.externalAgents?.codex?.mode === 'hosted') {
      setAgentDraft({ baseUrl: settings.externalAgents?.codex?.baseUrl ?? '', apiKey: '' })
      const profile = codexProfiles.find((p) => p.id === id)
      if (profile) setAgentDraftName(profile.name)
      return
    }
    setConfiguringAgents((current) => ({ ...current, codex: true }))
    try {
      const refreshed = await updateCodexConnection(() => window.modmind.externalAgents.setActiveProfile(id))
      setAgentDraft({ baseUrl: refreshed.externalAgents?.codex?.baseUrl ?? '', apiKey: '' })
      const profile = refreshed.codexProfiles?.find((p) => p.id === id)
      setAgentDraftName(profile?.name ?? '')
      setNotice(id === LOCAL_CODEX_ACCOUNT ? '已选择本机 Codex 账号' : `已切换到连接：${profile?.name ?? ''}`)
      localCodexScanGeneration.current += 1
      localCodexScanInFlight.current = null
      setLocalCodexScan(null)
      void scanLocalCodex()
    } catch (error) {
      setNotice(`切换连接失败：${errorMessage(error)}`)
    } finally {
      setConfiguringAgents((current) => ({ ...current, codex: false }))
    }
  }

  const handleDeleteProfile = async (id: string): Promise<void> => {
    const target = codexProfiles.find((p) => p.id === id)
    const confirmed = await requestConfirm({
      title: '删除自定义 API 连接',
      message: `确定删除“${target?.name || target?.baseUrl || '该连接'}”吗？`,
      detail: '保存的 API Key 会同时从本机加密存储中移除，此操作无法撤销。',
      confirmLabel: '删除',
      tone: 'danger',
      actionIcon: 'delete'
    })
    if (!confirmed) return
    try {
      const refreshed = await updateCodexConnection(() => window.modmind.externalAgents.deleteProfile(id))
      if (id === activeCodexProfileId) {
        setDraftIsNew(false)
        setPendingNewProfileId(null)
        setAgentDraft({ baseUrl: refreshed.externalAgents?.codex?.baseUrl ?? '', apiKey: '' })
        const profile = refreshed.codexProfiles?.find((p) => p.id === refreshed.activeCodexProfileId)
        if (profile) setAgentDraftName(profile.name)
      }
      setNotice('已删除自定义 API 连接')
    } catch (error) {
      setNotice(`删除连接失败：${errorMessage(error)}`)
    }
  }

  const handleAddProfile = async (): Promise<void> => {
    if (draftIsNew) return
    if (!await confirmDiscardConnectionDraft()) return
    setDraftIsNew(true)
    setPendingNewProfileId(`p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`)
    setAgentDraft({ baseUrl: '', apiKey: '' })
    setAgentDraftName('')
    invalidateConnectionTest()
  }

  const handleCancelNewProfile = (): void => {
    setDraftIsNew(false)
    setPendingNewProfileId(null)
    setAgentDraft({ baseUrl: settings.externalAgents?.codex?.baseUrl ?? '', apiKey: '' })
    const profile = codexProfiles.find((p) => p.id === activeCodexProfileId)
    setAgentDraftName(profile?.name ?? '')
    invalidateConnectionTest()
  }

  // The IPC layer rewrites `error` into a generic sentence, so build the diagnostic
  // line from the structured fields instead — that is the whole point of the button.
  const describeConnectionTest = (result: CodexConnectionTestResult): string => {
    const status = result.httpStatus
    if (result.failureKind === 'credential-required') return '地址已改变，请为新地址填写 API Key 后再测试'
    if (result.failureKind === 'invalid-payload') return '返回的不是有效模型目录，请确认接口地址'
    if (status === 401) return 'HTTP 401 · API Key 无效，或该密钥已被吊销'
    if (status === 403) return 'HTTP 403 · 密钥没有访问权限，或该地区被限制'
    if (status === 404) return 'HTTP 404 · 这个地址没有 /models 接口，请确认 Base URL（多数服务以 /v1 结尾）'
    if (status === 429) return 'HTTP 429 · 请求过于频繁或额度不足，稍后再试'
    if (typeof status === 'number' && status >= 500) return `HTTP ${status} · 服务端出错，不是本地配置问题`
    if (typeof status === 'number') return `HTTP ${status} · 接口拒绝了请求`
    const code = result.failureCode ?? ''
    if (result.failureKind === 'timeout') return '连接超时 · 20 秒内没有响应，地址可能不通，或被网络/代理拦截'
    if (code === 'ECONNREFUSED') return '连接被拒绝 · 该端口没有服务在监听，请检查地址和端口'
    if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败 · 请检查地址拼写、DNS 或代理设置'
    if (/CERT|TLS|SSL/.test(code)) return '证书校验失败 · 可能是自签证书或代理拦截了连接'
    if (result.failureKind === 'network') return '无法连接 · 网络不通或请求被拦截，请检查 Base URL 与代理'
    return result.error || '未知错误'
  }

  const handleTestConnection = async (): Promise<void> => {
    const baseUrl = agentDraft.baseUrl?.trim() || settings.externalAgents?.codex?.baseUrl || ''
    if (!baseUrl) {
      setNotice('请先填写 Base URL 再测试连接')
      return
    }
    invalidateConnectionTest()
    const generation = connectionTestGeneration.current
    setTestingConnection(true)
    try {
      const result = await window.modmind.externalAgents.testConnection({
        baseUrl,
        apiKey: agentDraft.apiKey?.trim() || undefined,
        id: draftIsNew ? undefined : activeCodexProfileId ?? undefined
      })
      if (generation !== connectionTestGeneration.current) return
      setConnectionTest(result)
      if (!result.ok) setConnectionTestError(describeConnectionTest(result))
    } catch (error) {
      const message = errorMessage(error)
      if (generation !== connectionTestGeneration.current) return
      setConnectionTestError(message)
      setConnectionTest({ ok: false, baseUrl, models: [], latencyMs: 0, error: message })
    } finally {
      if (generation === connectionTestGeneration.current) setTestingConnection(false)
    }
  }

  const exportDiagnosticLogs = async (): Promise<void> => {
    if (diagnosticExporting) return
    setDiagnosticExporting(true)
    try {
      const current = capturePageSnapshot()
      if (current?.state) {
        let timer: ReturnType<typeof setTimeout> | undefined
        current.state.imageWorkflows = await Promise.race([imageWorkflowDiagnosticState().catch(error => ({ error: String(error) })), new Promise(resolve => { timer = setTimeout(() => resolve({ status: 'timeout' }), 3000) })]).finally(() => clearTimeout(timer))
      }
      // Include the current enriched capture and any failed writes directly;
      // the main process reads the other visited pages from disk, one at a time.
      const pages = [...pageSnapshotsRef.current.values()].filter(page => page.state?.projectPath === project?.path && page !== current)
      if (current) pages.push(current)
      const target = await window.modmind.diagnostics.exportLogs(pages, diagnosticOptions)
      if (target) setNotice(`诊断日志已导出：${target}`)
    } catch (error) {
      setNotice(`诊断日志导出失败：${errorMessage(error)}`)
    } finally {
      setDiagnosticExporting(false)
    }
  }

  const saveBeginnerAiPreference = async (patch: Partial<BeginnerAiPreferences>): Promise<void> => {
    if (savingAiPreferences) return
    const previous = beginnerAiPreferences
    const next = { ...beginnerAiPreferences, ...patch }
    if (patch.model && patch.model !== previous.model) next.reasoningLevel = DEFAULT_REASONING_EFFORT
    // Keep budget drafts mounted until validation succeeds, including failed saves.
    if (!Object.prototype.hasOwnProperty.call(patch, 'modelContextWindows') && !Object.prototype.hasOwnProperty.call(patch, 'modelAutoCompactTokenLimits')) setBeginnerAiPreferences(next)
    setSavingAiPreferences(true)
    setSettingsFeedback('正在保存 AI 偏好…')
    try {
      setBeginnerAiPreferences(await window.modmind.device.saveAiPreferences(next))
      if (patch.model !== undefined) {
        if (settingsRef.current.codingBackend !== 'quota' && !await saveSettingsPatch({ codingBackend: 'quota' })) return
        resetSurfaceAiSelections()
      }
      setSettingsFeedback('AI 偏好已保存')
    } catch (error) {
      setBeginnerAiPreferences(previous)
      setNotice(`ModMind 设置保存失败：${errorMessage(error)}`)
      setSettingsFeedback('AI 偏好保存失败，请重试')
    } finally {
      setSavingAiPreferences(false)
    }
  }

  const scanLocalCodex = (readOnly = false): Promise<LocalCodexScan | null> => {
    if (localCodexScanInFlight.current) return localCodexScanInFlight.current
    const generation = ++localCodexScanGeneration.current
    setLocalCodexScanning(true)
    setLocalCodexScanError('')
    const scannedConnection = settingsRef.current.externalAgents?.codex
    let timer: ReturnType<typeof setTimeout>
    const timeout = new Promise<never>((_, reject) => {
      // The first account scan can include downloading and unpacking the managed runtime.
      timer = setTimeout(() => reject(new Error('模型列表读取超时，请重试')), scannedConnection?.mode === 'hosted' ? 30_000 : 600_000)
    })
    const request = Promise.race([window.modmind.externalAgents.scanLocal(readOnly), timeout]).then(async result => {
      if (generation !== localCodexScanGeneration.current) return null
      setLocalCodexScan(result)
      setLocalCodexScanError(result.modelsError ?? (result.models.length ? '' : '服务没有返回可用模型，可手动输入模型 ID'))
      setExternalAgents(current => [...current.filter(agent => agent.kind !== 'codex'), result.status])
      setExternalAgentsReady(true)
      if (readOnly) return result
      const current = settingsRef.current.externalAgents?.codex
      if (settingsRef.current.activeCodexProfileId === LOCAL_CODEX_ACCOUNT && result.models.length && result.model && current?.model !== result.model) {
        await saveLocalCodexPreference({ model: result.model, reasoningEffort: DEFAULT_REASONING_EFFORT })
      }
      if (scannedConnection?.mode === 'hosted' && current?.mode === 'hosted' && current.baseUrl === scannedConnection.baseUrl && result.models.length) {
        if (!current.model?.trim() && result.defaultModel) {
          await saveLocalCodexPreference({ model: result.defaultModel, reasoningEffort: DEFAULT_REASONING_EFFORT })
        }
      }
      return result
    }).catch(error => {
      if (generation !== localCodexScanGeneration.current) return null
      setLocalCodexScan(current => current ? { ...current, models: [] } : null)
      setLocalCodexScanError(errorMessage(error))
      return null
    }).finally(() => {
      clearTimeout(timer)
      if (generation === localCodexScanGeneration.current) {
        setLocalCodexScanning(false)
        localCodexScanInFlight.current = null
      }
    })
    localCodexScanInFlight.current = request
    return request
  }

  const saveLocalCodexPreference = async (patch: Partial<ExternalAgentConfiguration>, selectModel = false): Promise<void> => {
    const current = settingsRef.current
    const saved = await saveSettingsPatch({ ...(selectModel && { codingBackend: 'codex' }), externalAgents: { ...current.externalAgents, codex: { ...current.externalAgents?.codex, mode: current.externalAgents?.codex?.mode ?? 'local', ...patch } } })
    if (saved && patch.model !== undefined) resetSurfaceAiSelections()
  }

  useEffect(() => {
    if (visibleAiSettingsTab !== 'codex' || view !== 'settings' || draftIsNew) return
    const storedUrl = settings.externalAgents?.codex?.baseUrl ?? ''
    const preferredUrl = settings.externalAgents?.codex?.mode === 'hosted' ? storedUrl || localCodexScan?.baseUrl || '' : localCodexScan?.baseUrl || storedUrl
    setAgentDraft(current => current.baseUrl?.trim() && current.baseUrl !== storedUrl ? current : {
      ...current, baseUrl: preferredUrl
    })
  }, [visibleAiSettingsTab, view, localCodexScan?.baseUrl, settings.externalAgents?.codex?.baseUrl, settings.externalAgents?.codex?.mode, draftIsNew])

  useEffect(() => {
    if (view === 'settings' && visibleAiSettingsTab === 'codex') void scanLocalCodex(true)
  }, [visibleAiSettingsTab, view])

  const launchExternalAgent = async (kind: ExternalAgentKind): Promise<void> => {
    try {
      await window.modmind.externalAgents.launch(kind)
      setNotice(`${externalAgentLabel(kind)} 已在项目目录启动`)
    } catch (error) {
      setErrorNotice(errorMessage(error))
    }
  }

  const installExternalAgent = async (kind: ExternalAgentKind): Promise<void> => {
    setInstallingAgents((current) => ({ ...current, [kind]: true }))
    setNotice(`正在安装 ${externalAgentLabel(kind)}…`)
    try {
      const status = await window.modmind.externalAgents.install(kind)
      setExternalAgents((current) => [...current.filter((item) => item.kind !== kind), status])
      ++localCodexScanGeneration.current
      localCodexScanInFlight.current = null
      void scanLocalCodex()
      setNotice(`${status.label} ${status.version ?? ''} 安装完成`)
    } catch (error) {
      setNotice(`安装失败：${errorMessage(error)}`)
    } finally {
      setInstallingAgents((current) => ({ ...current, [kind]: false }))
    }
  }

  const openExternalAgentDocs = async (kind: ExternalAgentKind): Promise<void> => {
    try {
      await window.modmind.externalAgents.openDocs(kind)
    } catch (error) {
      setNotice(`无法打开安装教程：${errorMessage(error)}`)
    }
  }

  const scanBeginnerModels = async (refresh = false): Promise<void> => {
    if (scanningBeginnerModels || deviceState.status !== 'connected') return
    setScanningBeginnerModels(true)
    setBeginnerModelScanMessage('正在读取线路…')
    try {
      const catalog = deviceState.provider === 'custom' ? undefined : await loadQuotaModelCatalog(applyBeginnerCatalog, refresh)
      const models = catalog?.models ?? await window.modmind.device.listModels(true)
      if (catalog) applyBeginnerCatalog(catalog)
      else setBeginnerAvailableModels(models)
      setBeginnerAiPreferences(await window.modmind.device.getAiPreferences())
      setBeginnerModelScanMessage(models.length ? `发现 ${new Set(models.map(model => model.id)).size} 个可用模型` : '账号服务没有返回可用模型')
    } catch (error) {
      setBeginnerModelScanMessage(aiFailureMessage(error))
    } finally {
      setScanningBeginnerModels(false)
    }
  }
  function trackWorkbenchModelSwitch(task: Promise<boolean>): void {
    const pending = { ready: task, cancelled: false }
    pendingModelSwitches.current.set(preparationKey, pending)
    refreshPreparing(n => n + 1)
    void task.finally(() => {
      if (pendingModelSwitches.current.get(preparationKey) === pending) {
        pendingModelSwitches.current.delete(preparationKey)
        refreshPreparing(n => n + 1)
      }
    })
  }

  const performModelSwitch = async (model: string, option: QuotaModelSelection, isCurrent: () => boolean): Promise<QuotaModelSwitchResult> => {
    // Another surface of the same account may hold the main-process mutex; that is a
    // wait, not a failure, so retry once before showing the message to the user.
    let result = await window.modmind.device.selectModel(model, option, option.scope === 'workspace' && project && activeWorkbenchConversationId ? { projectPath: project.path, conversationId: activeWorkbenchConversationId } : undefined)
    if (result.status !== 'ok' && /另一个界面正在切换模型|正在切换模型/.test(result.message)) {
      await new Promise(resolve => setTimeout(resolve, 1200))
      result = await window.modmind.device.selectModel(model, option, option.scope === 'workspace' && project && activeWorkbenchConversationId ? { projectPath: project.path, conversationId: activeWorkbenchConversationId } : undefined)
    }
    if (result.status !== 'ok' || !isCurrent()) return result
    applyBeginnerCatalog(result.catalog)
    if (option.scope === 'settings') {
      if (result.preferences) setBeginnerAiPreferences(result.preferences)
      resetSurfaceAiSelections()
    } else {
      const next = { backend: 'quota' as const, ...(result.selection ?? { model, reasoningLevel: DEFAULT_REASONING_EFFORT, account: option.account, billing: option.billing, group: option.group }) }
      workbenchSelectionRef.current = next
      workbenchOverrideRef.current = next
      setWorkbenchAiOverride(next)
    }
    if (option.scope === 'settings' && (settingsRef.current.codingBackend !== 'quota' || settingsRef.current.workbenchModelMode !== 'manual') && !await saveSettingsPatch({ codingBackend: 'quota', workbenchModelMode: 'manual', workbenchManagedExplicit: false })) throw new Error('模型线路已更新，手动选择未保存，请重试')
    if (projectPathRef.current === project?.path && activeWorkbenchConversationIdRef.current === activeWorkbenchConversationId) setWorkbenchModelSwitchMessage('')
    return result
  }

  const selectListedModel = (model: string, option: QuotaModelSelection): Promise<QuotaModelSwitchResult | null> => {
    if (savingAiPreferences) return Promise.reject(new Error('正在保存模型偏好，请稍候'))
    const key = option.scope === 'settings' ? 'settings' : preparationKey
    const previous = modelSwitchQueues.current.get(key)
    const run: Promise<QuotaModelSwitchResult | null> = Promise.resolve(previous).catch(() => null).then(() => {
      if (modelSwitchQueues.current.get(key) !== run) return null
      return performModelSwitch(model, option, () => modelSwitchQueues.current.get(key) === run)
    }).finally(() => {
      if (modelSwitchQueues.current.get(key) === run) modelSwitchQueues.current.delete(key)
    })
    modelSwitchQueues.current.set(key, run)
    if (option.scope !== 'settings') trackWorkbenchModelSwitch(run.then(result => result?.status === 'ok', () => false))
    return run
  }

  const selectWorkbenchModel = async (model: string, option?: QuotaModelSelection & ComposerModelRoute): Promise<boolean> => {
    if (option?.codexProfileId) {
      modelSwitchQueues.current.delete(preparationKey)
      pendingModelSwitches.current.delete(preparationKey)
      const next = { backend: 'codex' as const, codexProfileId: option.codexProfileId, model, reasoningLevel: DEFAULT_REASONING_EFFORT }
      workbenchSelectionRef.current = next
      workbenchOverrideRef.current = next
      setWorkbenchAiOverride(next)
      setWorkbenchModelSwitchMessage('')
      return true
    }
    try {
      const result = await selectListedModel(model, { ...option, scope: 'workspace' })
      // A newer click superseded this one; the newer switch reports its own result.
      if (!result) return false
      if (result.status !== 'ok') throw new Error(result.message)
      return true
    } catch (error) {
      if (projectPathRef.current === project?.path && activeWorkbenchConversationIdRef.current === activeWorkbenchConversationId) setWorkbenchModelSwitchMessage(modelCatalogFailure(aiFailureMessage(error)))
      void window.modmind.device.getModelCatalog().then(applyBeginnerCatalog).catch(() => undefined)
      return false
    }
  }

  const saveGiteeBuildSettings = async (): Promise<void> => {
    setGiteeBuildBusy('save')
    try {
      const saved = await window.modmind.production.remoteBuild.saveGiteeSettings(giteeSettings)
      setGiteeSettings(saved)
      setGiteeValidation(null)
      setNotice('Gitee 构建配置已保存')
    } catch (error) {
      setNotice(`Gitee 配置保存失败：${errorMessage(error)}`)
    } finally {
      setGiteeBuildBusy('')
    }
  }

  const validateGitee = async (): Promise<void> => {
    setGiteeBuildBusy('validate')
    try {
      const result = await window.modmind.production.remoteBuild.validateGitee(giteeSettings)
      setGiteeValidation(result)
      setNotice(result.detail)
    } catch (error) {
      setGiteeValidation({ valid: false, detail: errorMessage(error) })
      setNotice(`Gitee 校验失败：${errorMessage(error)}`)
    } finally {
      setGiteeBuildBusy('')
    }
  }

  const triggerGiteeBuild = async (): Promise<void> => {
    if (!giteeSettings.repositoryUrl.trim()) {
      setNotice('请先填写 Gitee 仓库地址')
      return
    }
    setGiteeBuildBusy('build')
    setGiteeBuildResult(null)
    try {
      const saved = await window.modmind.production.remoteBuild.saveGiteeSettings(giteeSettings)
      setGiteeSettings(saved)
      const result = await window.modmind.production.remoteBuild.triggerGitee()
      setGiteeBuildResult(result)
      setNotice(result.detail)
    } catch (error) {
      setNotice(`Gitee 远程构建失败：${errorMessage(error)}`)
    } finally {
      setGiteeBuildBusy('')
    }
  }

  const buildEvents = events.filter(event => event.id.startsWith('build-'))
  const activeStudio = project && !project.draft ? resolveStudio(studioRecords(featurePlugins.catalog), project) : undefined
  const modpackProject = project?.kind === 'modpack'
  const pluginProject = project?.kind === 'server-plugin'
  const workspacePromptHeading = modpackProject ? '描述整合包的下一步' : '描述你想要的 Mod'
  const workspacePromptDescription = modpackProject
    ? 'AI 会读取当前整合包，并直接修改任务、配置、资源或脚本'
    : 'AI 将读取现有工程，直接创建或修改代码与资源文件'
  const workspacePromptPlaceholder = pluginProject ? '例如：制作每日签到插件，包含权限、奖励、重复领取检查与数据保存…' : modpackProject
    ? '例如：加入一条新手任务线，并为每一步配置奖励'
    : '例如：制作一个可以储存经验值的水晶方块，右键存入，Shift 右键取出…'
  const navigationProject = projectLauncherOpen ? null : project
  const { entries: navigationEntries, navLabelMap } = useMemo(
    () => buildNavigationDefinitions({ project: navigationProject, uiMode, plugins: pluginSnapshot.plugins, featurePages: installedPages, studio: navigationProject ? resolveStudio(studioRecords(featurePlugins.catalog), navigationProject)?.definition : undefined }),
    [navigationProject, uiMode, pluginSnapshot, installedPages, featurePlugins.catalog]
  )
  const projectNotice = navigationNotice?.path === project?.path ? navigationNotice : undefined
  const noticePage = projectLauncherOpen && projectNotice?.label && project
    ? installedPages.find(page => page.id === projectNotice.view && featurePageApplies(page, project, uiMode))
    : undefined
  const railEntries = noticePage && !navigationEntries.some(item => item.id === noticePage.id)
    ? [...navigationEntries, { id: noticePage.id as ViewId, label: noticePage.label, icon: noticePage.icon, featureId: noticePage.featureId }]
    : navigationEntries
  const detachedWindowTitle = navLabelMap[view] ?? 'ModMind'

  const toggleDetachedAlwaysOnTop = (): void => {
    void window.modmind.app.setDetachedWindowAlwaysOnTop(!detachedAlwaysOnTop)
      .then((state) => setDetachedAlwaysOnTop(state.alwaysOnTop))
      .catch(setErrorNotice)
  }

  const buildLogs = buildResult?.logs ?? []
  const workspaceWriting = planning && !workspaceSessionRef.current.startsWith('discussion-')
  const featureContext: Omit<FeaturePageContext, 'visible'> = {
    project, darkMode: settings.darkMode, uiMode, deviceState, exportArtifact: () => { void exportArtifact() },
    routeData: featureRouteData[view],
    hasPage: id => installedPages.some(page => page.id === id && (!page.supports || page.supports(project, uiMode))),
    navigate: (id, data) => { if (data !== undefined) setFeatureRouteData(current => ({ ...current, [id]: data })); navigateToView(id as ViewId); setProjectLauncherOpen(false) },
    openSettings: section => { setSettingsInitialSection(section ?? ''); navigateToView('settings') },
    filesChanged: () => { void refreshFiles().catch(error => setNotice(`项目文件读取失败：${errorMessage(error)}`)) },
    openFile: openFeatureFile,
    createFile: (path, content) => { void createModpackContentFile(path, content) },
    openProject: created => { setProject(created); setProjectLauncherOpen(false); setView('workspace'); void refreshRecentProjects() },
    refreshRecentProjects,
    sendToWorkbench: async (value, options) => {
      if (options?.reviewTitle || options?.taskTitle) {
        if (!workbenchConversationsLoadedRef.current) throw new Error('对话列表正在读取，请稍后重试')
        const path = projectPathRef.current
        if (!path) throw new Error('请先打开项目')
        const created = createWorkbenchConversation(workbenchConversations)
        created.conversation.title = options.reviewTitle ? `审查 · ${options.reviewTitle.slice(0, 120)}` : options.taskTitle!.slice(0, 120)
        created.conversation.titleSource = 'manual'
        if (options.reviewTitle) created.conversation.purpose = 'review'
        await requireRedundantWorkbenchWrite(() => persistWorkbenchIndexNow(path, created.conversations), '任务对话索引')
        if (projectPathRef.current !== path) throw new Error('项目已切换，请重新打开原任务')
        setWorkbenchConversations(created.conversations)
        activateWorkbenchConversation(created.conversation.id)
        setAiAttachments([])
      }
      setPrompt(value); setView('workspace')
    },
    setNotice,
    setNavigationNotice: (path,view,label) => {
      if (projectPathRef.current === path) setNavigationNotice(previous => previous?.path === path && previous.view === view && previous.label === label ? previous : {path,view,label})
    },
    backgroundSyncSafe: !editorDirty && !selectedFile && !building && !workspaceWriting,
    projectBusy: building || workspaceWriting,
    snapshotRestoreBuildBusy: building,
    saveBeforeRestore: async () => { if (editorDirty && selectedFile && project) await window.modmind.project.writeFile(selectedFile, editorContent, project.path) },
    projectRestored: restored => {
      if (projectPathRef.current !== restored.path) return
      setProject(restored); setSelectedFile(''); setEditorContent(''); setEditorDirty(false)
      setBuildResult(null); setBuildError(''); setEvents([]); setMinecraftEvents([]); setAiRecovery(null)
      void refreshFilesFor(restored.path)
    }
  }
  const beginMokoInspiration = async (): Promise<void> => {
    if (!project) throw new Error('项目还没有准备好，请先完成项目创建。')
    const conversationId = onboarding.session.inspirationConversationId ?? `moko-${crypto.randomUUID()}`
    onboarding.update({ inspirationConversationId: conversationId })
    setOnboardingTransitionPending(true)
    try {
      await waitForAppLoadingCover()
      if (onboarding.session.modelChoice && deviceState.status === 'connected' && deviceState.provider !== 'custom' && settings.codingBackend !== 'quota' && !await saveSettingsPatch({ codingBackend: 'quota' })) throw new Error('模型来源暂未保存，请重试进入灵感台。')
      await ensureConversationProjection(project.path, { id: conversationId, surface: 'inspiration', title: '和茉可开始创作', view: { messages: [] } })
      setProjectLauncherOpen(false)
      setView('inspiration')
      onboarding.update({ phase: 'inspiration', projectPath: project.path, inspirationConversationId: conversationId })
      // The real inspiration history releases the cover once it has hydrated.
    } catch (error) { setOnboardingTransitionPending(false); throw error }
  }
  const projectIndependentView = view === 'settings' || view === 'plugins' || view === 'features' || view === 'account' || installedPages.some(page => page.id === view && (!page.supports || page.supports(null, uiMode)))
    || view.startsWith('plugin:')
  const conversationRail = !isDetachedWindow && !projectLauncherOpen ? {
    expanded: railPanel === 'chats',
    onToggle: () => setRailPanel(current => current === 'chats' ? null : 'chats')
  } : undefined

  // The conversation panel belongs to the two creation surfaces. Feature pages and the
  // pages beside them (account, settings, plugins) own their full width, so a persisted
  // 'chats' rail must not squeeze them. Without a project, workspace is the project page,
  // which keeps the cross-project conversation list.
  const showConversationPanel = railPanel === 'chats' && !projectLauncherOpen && (view === 'workspace' || view === 'inspiration')
  useLayoutEffect(() => {
    if (expandedChatProjects === null && showConversationPanel && project && !developerOpen && !isDetachedWindow && !projectTransitionPending && !openingProject) {
      setExpandedChatProjects(new Set([project.path]))
    }
  }, [expandedChatProjects, showConversationPanel, project, developerOpen, isDetachedWindow, projectTransitionPending, openingProject])
  const showLauncher = !isDetachedWindow && !projectIndependentView && (projectLauncherOpen || !project || (featurePlugins.ready && !project.draft && !activeStudio?.available) || (Boolean(project.draft) && view !== 'workspace' && view !== 'inspiration'))
  const showProjectContent = !developerOpen && !showLauncher
  const { showStarInvite, offerAfterExport, dismissStarInvite } = useProjectStarInvite(showProjectContent && starProjectPath ? JSON.stringify([starProjectPath, view]) : undefined)
  const starExportResult = showStarInvite ? <div className="project-export-star-result">
    <div role="status"><Check size={16} aria-hidden="true" /><span>{starExportMessage}</span></div>
    <ModMindStarInvite onDismiss={dismissStarInvite} />
  </div> : null
  const sidebarSurface: AiSurface = showProjectContent && (view === 'inspiration' || view === 'workspace') ? view : lastSidebarSurface
  useLayoutEffect(() => {
    if (!showProjectContent || !project || isDetachedWindow || bootstrapping || openingProject || projectTransitionPending
      || (view !== 'inspiration' && view !== 'workspace')) return
    setLastSidebarSurface(view)
    try { localStorage.setItem(projectChatSurfaceKey(project.path), view) } catch { /* Storage may be unavailable. */ }
  }, [showProjectContent, project?.path, view, isDetachedWindow, bootstrapping, openingProject, projectTransitionPending])


  return (
    <ComposerConnections.Provider value={connectionCatalog}><div className={`app-shell ${settings.darkMode ? 'dark-mode' : ''} ${isDetachedWindow ? 'detached-window' : ''}`}>
      {!isDetachedWindow ? <PluginOverlayLayer snapshot={pluginSnapshot} theme={settings.darkMode ? 'dark' : 'light'} /> : null}
      {!isDetachedWindow && !bootstrapping && <CollaborationInvitation open={async (path, warning) => {
        await featureContext.saveBeforeRestore()
        if (!await openLocalProject(() => window.modmind.project.openRecent(path), 'workspace', path)) throw new Error('请处理当前项目后重试')
        featureContext.navigate('collaboration', { projectPath: path })
        if (warning) setNotice(warning)
      }} />}
      {isDetachedWindow ? <header className="titlebar detached-titlebar">
        <div className="titlebar-name"><img src={settings.darkMode ? appLogoDark : appLogo} alt="ModMind" draggable={false} />{detachedWindowTitle === 'ModMind' ? null : detachedWindowTitle}</div>
        <div className="titlebar-actions">
          <button className={`detached-pin ${detachedAlwaysOnTop ? 'active' : ''}`} type="button" title={detachedAlwaysOnTop ? '取消窗口置顶' : '窗口置顶'} aria-label={detachedAlwaysOnTop ? '取消窗口置顶' : '窗口置顶'} aria-pressed={detachedAlwaysOnTop} onClick={toggleDetachedAlwaysOnTop}>{detachedAlwaysOnTop ? <Pin size={14} /> : <PinOff size={14} />}</button>
          <span className="titlebar-divider" />
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control" title="最小化" onClick={() => void window.modmind.app.minimize()}><Minus size={15} /></button>}
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control" title="最大化" onClick={() => void window.modmind.app.maximize()}><Square size={13} /></button>}
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control close" title="关闭" onClick={() => void window.modmind.app.close()}><X size={16} /></button>}
        </div>
      </header> : null}
      {!isDetachedWindow ? <header className="titlebar">
        <div className="titlebar-name"><img src={settings.darkMode ? appLogoDark : appLogo} alt="ModMind" draggable={false} /></div>
        <div className="titlebar-actions">
          {deviceState.status === 'connected' && (
            <button type="button" className="titlebar-icon titlebar-balance" onClick={openAccountPage} title="打开账户页">
              <span>余额</span> {balanceText}
            </button>
          )}
          {!projectLauncherOpen && !isDetachedWindow && (view === 'inspiration' || view === 'workspace') && <button data-tour="titlebar-sidebar-toggle" className="titlebar-icon titlebar-sidebar-toggle"
            title={railPanel === 'chats' ? '收起工作台侧栏' : '展开工作台侧栏'} aria-label={railPanel === 'chats' ? '收起工作台侧栏' : '展开工作台侧栏'}
            aria-expanded={railPanel === 'chats'} aria-controls="workbench-panel" onClick={() => setRailPanel(current => current === 'chats' ? null : 'chats')}><PanelLeft size={15}/></button>}
          <button data-tour="titlebar-replay-20" className="titlebar-icon" type="button" title="重放 2.0 开场" aria-label="重放 2.0 开场" onClick={() => {
            setTitlebarMenuOpen(false)
            setChangelogTour(null)
            setChangelogTarget(null)
            void window.modmind.app.getChangelog()
              .then(snapshot => setChangelog({ ...snapshot, currentVersion: '2.0.0', automatic: false, releases: snapshot.releases.length ? snapshot.releases : APP_CHANGELOG }))
              .catch(() => setChangelog({ currentVersion: '2.0.0', automatic: false, updatedVersions: ['2.0.0'], releases: APP_CHANGELOG }))
          }}><Sparkles size={15} /></button>
          <button data-onboarding="tutorial-help" className="titlebar-icon" type="button" title={onboarding.session.status === 'paused' ? '继续新手教程' : '播放新手教程'} aria-label="新手教程" onClick={() => { setTitlebarMenuOpen(false); if (onboarding.session.status === 'paused') onboarding.update(resumeOnboarding(onboarding.session, project?.path)); else onboarding.restart() }}><CircleHelp size={16} /></button>
          <div className="titlebar-menu-wrap" ref={titlebarMenuRef}>
            <button data-onboarding="more" className="titlebar-icon" title="更多操作" aria-label="更多操作" aria-expanded={titlebarMenuOpen} onClick={() => setTitlebarMenuOpen((current) => !current)}><MoreHorizontal size={16} /></button>
            {titlebarMenuOpen ? <div className="titlebar-menu" role="menu">
              <button data-onboarding-nav="features" type="button" role="menuitem" onClick={() => { navigateToView('features'); setTitlebarMenuOpen(false) }}><LayoutGrid size={14} />功能与下载</button>
              <button data-onboarding="new-project" type="button" role="menuitem" onClick={() => { setShowCreate(true); setTitlebarMenuOpen(false) }}><Plus size={14} />新建项目</button>
              <button type="button" role="menuitem" onClick={() => { if (onboarding.session.status === 'paused') onboarding.update(resumeOnboarding(onboarding.session, project?.path)); else onboarding.restart(); setTitlebarMenuOpen(false) }}><Sparkles size={14} />{onboarding.session.status === 'paused' ? '继续新手教程' : '新手教程'}</button>
              <button type="button" role="menuitem" onClick={() => { setView('settings'); setTitlebarMenuOpen(false) }}><Settings size={14} />打开设置</button>
              <button type="button" role="menuitem" onClick={openAccountPage}><CloudDownload size={14} />管理云空间</button>
              <button type="button" role="menuitem" onClick={() => { void saveSettingsPatch({ darkMode: !settings.darkMode }); setTitlebarMenuOpen(false) }}><Sparkles size={14} />切换深色模式</button>
              {project ? <button type="button" role="menuitem" onClick={() => { void window.modmind.project.reveal(undefined, project.path); setTitlebarMenuOpen(false) }}><FolderOpen size={14} />打开项目目录</button> : null}
            </div> : null}
          </div>
          <span className="titlebar-divider" />
          <button type="button" className="window-control" title={fullScreen ? '退出全屏 (F11)' : '全屏 (F11)'} onClick={() => void window.modmind.app.setFullScreen(!fullScreen)}>{fullScreen ? <Minimize size={15} /> : <Maximize size={15} />}</button>
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control" title="最小化" onClick={() => void window.modmind.app.minimize()}><Minus size={15} /></button>}
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control" title="最大化" onClick={() => void window.modmind.app.maximize()}><Square size={13} /></button>}
          {window.modmind.app.getPlatformInfo().os !== 'macos' && <button className="window-control close" title="关闭" onClick={() => void window.modmind.app.close()}><X size={16} /></button>}
        </div>
      </header> : null}

      <div className="app-body">
        {developerOpen ? <Suspense fallback={null}><DeveloperWorkbench leaveRef={leaveDeveloperWorkbench} darkMode={settings.darkMode} ai={{ settings, preferences: workbenchAiPreferences, models: beginnerAvailableModels, providers: beginnerModelProviders, deviceState, onOpenAccount: openAccountPage, onRefreshModels: () => { void scanBeginnerModels(true) } }} onLoadingChange={setDeveloperTransitionPending} onClose={() => { void closeDeveloperWorkbench() }} /></Suspense> : <>

        {featureActions && <div className="rail-context" role="menu" aria-label={featureActions.label} style={{left:featureActions.x,top:featureActions.y}} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFeatureActions(undefined) }} onKeyDown={e => { if (e.key === 'Escape') setFeatureActions(undefined) }}>
          <button type="button" role="menuitem" autoFocus onClick={() => { navigateToView(featureActions.id); setProjectLauncherOpen(false); setFeatureActions(undefined) }}>打开{featureActions.label}</button>
          {isPinnableRailTool(featureActions.id) && <button type="button" role="menuitem" onClick={() => { toggleRailPin(featureActions.id); setFeatureActions(undefined) }}>{railPins.includes(featureActions.id) ? '取消固定' : '固定到侧栏'}</button>}</div>}
        {!isDetachedWindow && <ConversationRail project={project} projects={recentProjects} notice={projectNotice}
          expandedProjects={expandedChatProjects}
          onToggleProject={path => setExpandedChatProjects(previous => {
            const next = new Set(previous)
            if (next.has(path)) next.delete(path)
            else next.add(path)
            return next
          })}
          update={railUpdate}
          quota={quota}
          tools={railEntries} pinIds={railPins} onPin={toggleRailPin} onOrder={reorderRailPins}
          onTool={item => { ++navigationIntent.current; setProjectLauncherOpen(false); navigateToView(item.id) }}
          view={projectLauncherOpen ? 'home' : view === 'workspace' || view === 'inspiration' ? 'chats' : view}
          surface={sidebarSurface} showChats={showConversationPanel}
          selected={view === 'workspace' ? activeWorkbenchConversationId : inspirationSelection?.path === project?.path ? inspirationSelection?.id : undefined}
          onOpen={openSidebarThread} onTab={surface => { ++navigationIntent.current; setLastSidebarSurface(surface); navigateToView(surface) }}
          onStore={showNotices => {
            ++navigationIntent.current
            if (showNotices && view === 'features') setFeatureNoticeRequest(value => value + 1)
            setProjectLauncherOpen(false)
            navigateToView('features')
          }}
          onCreateProject={() => setShowCreate(true)} onRenameProject={setRenamingProject}
          dark={settings.darkMode} connected={deviceState.status === 'connected'} username={accountProfile?.username ?? deviceState.username}
          renderAvatar={placement => <AccountAvatar profile={accountProfile ?? deviceState} name={accountProfile?.username ?? deviceState.username}
            size={placement === 'rail' ? 34 : 27} />}
          onAccount={openAccountPage} onTheme={() => void saveSettingsPatch({darkMode: !settings.darkMode})}
          onDelete={async (owner,row) => {
            if (!await requestConfirm({title:'永久删除这条对话？', message:owner.name+' · '+row.title, confirmLabel:'永久删除', tone:'danger'})) return false
            await window.modmind.conversations.delete(owner.path, row.id)
            return true
          }}
          onNavigate={id => {
            ++navigationIntent.current
            if (id === 'chats') { setRailPanel('chats'); setProjectLauncherOpen(false); navigateToView(sidebarSurface); return }
            if (id === 'home') { setRailPanel('chats'); setProjectLauncherOpen(true); setView('workspace'); void refreshRecentProjects() }
            else { setProjectLauncherOpen(false); navigateToView(id) }
          }}
          onChange={(owner,row) => {
            if (!project || normalizeProjectPath(owner.path) !== normalizeProjectPath(project.path)) return
            setSidebarChange({ project: project.path, row })
            if (row.surface !== 'workspace') return
            const remaining = workbenchConversations.filter(entry => entry.id !== row.id)
            if (row.archived && activeWorkbenchConversationId === row.id) {
              if (remaining.length) activateWorkbenchConversation(remaining[0].id)
              else { setWorkbenchIndexRetry(value => value + 1); return }
            }
            setWorkbenchConversations(current => row.archived ? current.filter(entry => entry.id !== row.id) : mergeWorkbenchConversationIndexes(current, [row]))
          }}
        />}
        {showLauncher && (
          <ProjectLauncher
            projects={recentProjects}
            activeProject={project}
            editorDirty={editorDirty}
            importFeedback={projectBackupRestore}
            onCreate={() => setShowCreate(true)}
            onOpen={async () => { await openLocalProject(() => window.modmind.project.open(), 'workspace') }}
            onAdopt={() => { if (!restoringProjectBackup) setExistingImportPicker(true) }}
            onManageStudios={() => setView('features')}
            onDeveloper={() => void openDeveloperWorkbench()}
            featureContext={featureContext}
            featureActions={Object.values(featurePlugins.modules).flatMap(module => module.launcherActions ?? []).map((Action, index) => <Action key={index} {...featureContext} supportsLauncherLibrary visible />)}
            uiMode={uiMode}
            featureAccountKey={JSON.stringify([deviceState.siteUrl, deviceState.provider, deviceState.providerId, deviceState.status, deviceState.account, deviceState.username, accountProfile?.accountId])}
            onFeatureAction={async (recent, action) => {
              if (!installedPages.some(page => page.id === action.view && featurePageApplies(page, recent, uiMode))) throw new Error('此项目的功能页面暂不可用')
              if (await openRecentProject(recent)) featureContext.navigate(action.view, action.routeData)
            }}
            onSelect={async recent => { await openRecentProject(recent) }}
            onUnlink={unlinkRecentProject}
            onDelete={deleteRecentProject}
            onRename={setRenamingProject}
            onRefresh={refreshRecentProjects}
          />
        )}
        </>}
        <main ref={mainContentRef} className="main-content" data-view={view} hidden={!showProjectContent}>
          {showProjectContent && <>
            {view !== 'build' ? starExportResult : null}
            <FeaturePluginRoutes pages={installedPages} view={view} context={featureContext} routeData={featureRouteData} />
            {project && knowledgeRoute?.projectPath === project.path ? <ProjectKnowledgePage
              key={project.path}
              projectPath={project.path}
              visible={view === 'project-knowledge'}
              origin={knowledgeRoute.origin}
              collection={knowledgeRoute.collection}
              providers={knowledgeProviders}
              accountKey={JSON.stringify([deviceState.siteUrl, deviceState.provider, deviceState.providerId, deviceState.status, deviceState.account, deviceState.username, accountProfile?.accountId])}
              onBack={() => navigateToView(knowledgeRoute.origin)}
            /> : null}
            {project && !project.draft && featurePlugins.ready && (!activeStudio || !activeStudio.available) && (view === 'workspace' || view === 'inspiration') ? <div className="inline-error studio-availability" role="status"><CircleAlert size={15} /><span>{activeStudio?.definition.name ?? '此项目的工作台'}未就绪，项目文件已保留</span><button className="secondary-button compact" onClick={() => setView('features')}>管理工作台</button></div> : null}


            {view === 'workspace' && project && specialistRoute?.projectPath === project.path ? <SpecialistSession
              key={`${project.path}:${specialistRoute.taskId}`}
              projectPath={project.path}
              taskId={specialistRoute.taskId}
              title={specialistRoute.title}
              parentTitle={workbenchConversations.find(item => item.id === activeWorkbenchConversationId)?.title ?? '主代理对话'}
              conversationRail={conversationRail}
              onBack={() => setSpecialistRoute(null)}
              onOpenFile={(path) => { void openEditorFile(path) }}
            /> : null}
            <div className="keep-alive-route" hidden={Boolean(specialistRoute?.projectPath === project?.path)}>
            {view === 'workspace' && project && normalizeProjectPath(activeWorkbenchProjectRef.current) === normalizeProjectPath(project.path) ? <AgentWorkbench
              managedModel={conversationWorkbenchModel}
              key={project.path}
              project={project}
              onOpenProjectKnowledge={() => openProjectKnowledge('workspace')}
              composerActions={<FeatureComposerActions modules={featurePlugins.modules} context={{ ...featureContext, visible: view === 'workspace' }} surface="workbench" />}
              modpack={project.kind === 'modpack'}
              prompt={prompt}
              setPrompt={setPrompt}
              attachments={aiAttachments}
              setAttachments={setAiAttachments}
              planning={planning}
              taskState={beginnerTaskState}
              aiPlan={aiPlan}
              aiTodo={aiTodo}
              starDelivery={starProjectPath && workbenchStarDelivery?.projectPath === starProjectPath &&
                workbenchStarDelivery.conversationId === activeWorkbenchConversationId && !specialistRoute ? workbenchStarDelivery : undefined}
              onOfferDeliveryStar={offerWorkbenchStar}
              aiTimeline={aiHistoryLoadedKey === aiOutputHistoryKey && aiOutputHistoryKey ? workbenchHistoryBrowse?.timeline ?? aiTimeline : emptyTimeline}
              historyPage={workbenchHistoryPageRef.current ? {
                hasOlder: (workbenchHistoryBrowse?.page ?? workbenchHistoryPageRef.current).nextBefore !== null,
                hasNewer: Boolean(workbenchHistoryBrowse && workbenchHistoryBrowse.page.end < workbenchHistoryPageRef.current.end),
                browsing: browsingHistory,
                generation: workbenchHistoryPageRef.current.document.generation,
                outline: workbenchHistoryPageRef.current.turnOutline,
                liveTurns: liveOutlineTurns,
                onLocate: mark => { void pageWorkbenchHistory(mark) },
                onCancelLoad: () => {
                  ++workbenchHistoryPageRequestRef.current
                  workbenchHistoryPagingRef.current = false
                  setWorkbenchHistoryPaging(false)
                  setWorkbenchHistoryPageError('')
                },
                windowStart: (workbenchHistoryBrowse?.page ?? workbenchHistoryPageRef.current).start,
                busy: workbenchHistoryPaging,
                error: workbenchHistorySaveError || workbenchHistoryPageError,
                onOlder: () => { void pageWorkbenchHistory('older') },
                onNewer: () => { void pageWorkbenchHistory('newer') },
                onLatest: () => { void pageWorkbenchHistory('latest') },
                onRetry: () => {
                  if (workbenchHistorySaveError) {
                    if (!planning && !preparingConversations.current.has(preparationKey) && !workbenchHistoryWrites.current.has(panelsKey(project.path, activeWorkbenchConversationId))) {
                      void saveCurrentWorkbenchHistory(project.path, activeWorkbenchConversationId, aiTimelineRef.current)
                    }
                  } else void pageWorkbenchHistory(workbenchHistoryDirectionRef.current)
                }
              } : undefined}
              processingSessionId={workspaceSessionRef.current}
              aiOutputStatus={aiOutputStatus}
              aiRecovery={aiRecovery}
              conversations={workbenchConversations}
              activeConversationId={activeWorkbenchConversationId}
              conversationRail={conversationRail}
              persistenceState={workbenchPersistenceState}
              persistenceMessage={workbenchPersistenceMessage}
              historyState={workbenchPersistenceState === 'error' ? 'error' : !aiOutputHistoryKey || aiHistoryLoadedKey !== aiOutputHistoryKey ? 'loading' : workbenchHistoryState}
              historyMessage={workbenchPersistenceMessage}
              onRetryHistory={() => workbenchConversationsLoadedRef.current ? setWorkbenchHistoryRetry(value => value + 1) : setWorkbenchIndexRetry(value => value + 1)}
              onSelectConversation={selectWorkbenchConversation}
              onPreviewConversation={conversation => setWorkbenchHistoryPreview({ ...conversation, projectPath: project.path })}
              onNewConversation={startWorkbenchConversation}
              onDeleteConversation={(conversationId) => deleteWorkbenchConversation(conversationId)}
              onRenameConversation={conversationId => void renameWorkbenchConversation(conversationId)}
              onTogglePinConversation={conversationId => void toggleWorkbenchPin(conversationId)}
              backend={workbenchDefaultBackend}
              runningBackend={runningBackend}
              onStart={() => void captureIdea()}
              queueGeneration={conversationGenerationRef.current.get(workbenchTimelineKey)}
              onFollowup={!workbenchHistoryBrowse ? (turn, accepted) => captureIdea(undefined, turn.text, { turn, accepted }) : undefined}
              workbenchFeatures={workbenchFeatures}
              smartWorkflow={settings.smartWorkflow !== false}
              onSmartWorkflowChange={smartWorkflow => void saveSettingsPatch({ smartWorkflow })}
              approvalControl={<ComposerApproval mode={normalizeAgentApprovalMode(settings.codexApprovalMode)} onChange={codexApprovalMode => void saveSettingsPatch({ codexApprovalMode })} />}
              onWorkbenchFeaturesChange={changeWorkbenchFeatures}
              onDiscussionChoice={choice => void captureIdea(choice.action, choice.prompt)}
              onCancel={cancelAi}
              onResume={() => void resumeInterruptedAi()}
              onRename={() => setRenamingProject(project)}
              onSnapshot={() => void createSnapshot()}
              onExport={() => void exportArtifact(workspaceWriting && project.kind !== 'modpack')}
              onExportServerPack={() => void exportServerPack()}
              onExportLogs={() => void exportDiagnosticLogs()}
              onTest={() => void openProjectTest()}
              onAttachmentError={(error) => setNotice(`无法添加附件：${errorMessage(error)}`)}
              canExportArtifact={exportArtifactAvailable}
              projectWriting={workspaceWriting}
              building={building}
              deviceState={deviceState}
              onOpenAccount={openAccountPage}
              beginnerAiPreferences={workbenchAiPreferences}
              codexProfileId={workbenchAiSelection.backend === 'codex' ? workbenchAiSelection.codexProfileId ?? LOCAL_CODEX_ACCOUNT : undefined}
              beginnerModelProviders={beginnerModelProviders}
              beginnerAvailableModels={beginnerAvailableModels}
              scanningBeginnerModels={scanningBeginnerModels}
              catalogLoading={initialCatalogLoading}
              savingAiPreferences={savingAiPreferences || draftPreparing}
              preparing={draftPreparing}
              beginnerModelScanMessage={beginnerModelScanMessage}
              contextModel={workbenchAiSelection.backend === 'codex' ? workbenchAiSelection.model : undefined}
              onScanBeginnerModels={() => void scanBeginnerModels(true)}
              onModelChange={(model, option) => selectWorkbenchModel(model, option)}
              modelSwitching={workbenchModelSwitching}
              modelSwitchMessage={workbenchModelSwitchMessage}
              onCancelModelWaiting={() => { const pending = pendingModelSwitches.current.get(preparationKey); if (pending) pending.cancelled = true; setWorkbenchModelSwitchMessage('') }}
              onReasoningLevelChange={reasoningLevel => chooseEffort(workbenchAiSelection, reasoningLevel)}
              onResetAiSelection={() => { setWorkbenchAiOverride(undefined) }}
              placeholder={workspacePromptPlaceholder}
              humanizeActivity={humanizeActivity}
              onEditTimelineItem={handleEditTimelineItem}
              onDeleteTimelineItem={handleDeleteTimelineItem}
              onRewindTimelineTo={handleRewindTimelineTo}
              onOpenItems={featureContext.hasPage('item-editor') ? id => featureContext.navigate('item-editor', { id, projectPath: project.path }) : undefined}
              onOpenChangedFile={(path) => { void openEditorFile(path) }}
              onOpenSpecialist={(taskId, request) => setSpecialistRoute({ projectPath: project.path, taskId, title: request })}
            /> : null}
            </div>

          </>}

          {[...new Map([...(project ? [project] : []), ...recentProjects].map((entry) => [normalizeProjectPath(entry.path), entry])).values()].map((inspirationProject) => {
            const key = normalizeProjectPath(inspirationProject.path)
            const visible = showProjectContent && view === 'inspiration' && Boolean(project && normalizeProjectPath(project.path) === key)
            return <KeepAliveRoute key={key} active={visible}>
              <InspirationWorkspace
                project={inspirationProject}
                onSelected={setInspirationSelection}
                sidebarRequest={sidebarRequest}
                sidebarChange={sidebarChange?.project === inspirationProject.path ? sidebarChange.row : undefined}
                conversationRail={conversationRail}
                visible={visible}
                deviceState={deviceState}
                codingBackend={settings.codingBackend}
                aiDefaults={beginnerAiPreferences}
                externalAgents={settings.externalAgents}
                activeProfileId={settings.activeCodexProfileId ?? undefined}
                codexProfiles={settings.codexProfiles}
                defaultModels={beginnerAvailableModels}
                catalogLoading={initialCatalogLoading}
                defaultProviders={beginnerModelProviders}
                managedModel={managedInspirationModel}
                mokoIntro={onboarding.session.inspirationConversationId && onboarding.session.projectPath === inspirationProject.path ? (() => {
                  const goalEntry = onboardingGoals.find(item => item.id === onboarding.session.goal)
                  const taskEntry = onboardingTaskFor(onboarding.session.goal, onboarding.session.task)
                  const aiReady = deviceState.status === 'connected' || (settings.codingBackend === 'codex' && Boolean(settings.activeCodexProfileId === LOCAL_CODEX_ACCOUNT || settings.externalAgents?.codex?.baseUrl && settings.externalAgents?.codex?.model))
                  return {
                    conversationId: onboarding.session.inspirationConversationId,
                    active: !developerOpen && onboarding.session.status === 'running' && onboarding.session.phase === 'inspiration',
                    goalName: goalEntry?.name,
                    taskName: taskEntry?.name,
                    starters: taskEntry?.starters,
                    aiReady,
                    handoffTipPending: onboarding.session.handoffTipPending,
                    onDismissHandoffTip: () => onboarding.update({ handoffTipPending: undefined }),
                    onOpenAccount: openAccountPage,
                    onOpenCustomApi: () => { setProjectLauncherOpen(false); setAiSettingsTab('codex'); setSettingsInitialSection('settings-ai'); setSettingsInitialTarget('custom-api-connections'); setSettingsNavigationKey(value => value + 1); navigateToView('settings') },
                    onPrepared: () => setOnboardingTransitionPending(false),
                    onComplete: () => onboarding.update({ status: 'done', handoffTipPending: true })
                  }
                })() : undefined}
                onBusyChange={() => undefined}
                onConnectionRequired={openAccountPage}
                composerActions={<FeatureComposerActions modules={featurePlugins.modules} context={{ ...featureContext, visible }} surface="inspiration" />}
                onOpenProjectKnowledge={content => {
                  if (project?.path === inspirationProject.path) openProjectKnowledge('inspiration', content)
                }}
                onSendToCoding={async codingPrompt => {
                  if (!project || normalizeProjectPath(projectPathRef.current) !== key) throw new Error('请切回灵感所在的项目后重试')
                  if (!workbenchConversationsLoadedRef.current || workbenchIndexProjectRef.current !== project.path) throw new Error('请先在工作台加载对话列表，再重试交接')
                  const intent = ++navigationIntent.current
                  const target = await ensureConversationProjection(project.path, { surface: 'workspace', title: '新的对话', view: { timeline: [] } })
                  conversationDrafts.current.set(JSON.stringify([project.path, target.id]), { text: codingPrompt, files: [] })
                  if (navigationIntent.current !== intent || projectPathRef.current !== project.path) return
                  await openSidebarThread(project, 'workspace', target)
                }}
              />
            </KeepAliveRoute>
          })}

          {showProjectContent && <>
            {view === 'code' && project ? (
              <div className="code-layout">
                <aside className="file-panel">
                  <div className="panel-title"><span>项目文件</span><div className="file-panel-actions">
                    {featureContext.hasPage('project-git') ? <button type="button" className="text-button" onClick={() => featureContext.navigate('project-git')}>Git</button> : null}
                    <button className="icon-button" title="新建文件" onClick={() => void createProjectFile()}><FilePlus2 size={14} /></button>
                    <button className="icon-button" title="新建目录" onClick={() => void createProjectDirectory()}><FolderPlus size={14} /></button>
                    <button className="icon-button" title="刷新文件树" onClick={() => void refreshFiles()}><RotateCcw size={14} /></button>
                  </div></div>
                  <FileTree key={project.path} treeState={fileTreeState} nodes={files} selectedPath={selectedFile} onSelect={node => void selectFile(node)} projectPath={project.path} revision={treeRevision} />
                </aside>
                <section className="editor-panel">
                  <div className="editor-toolbar">
                    <span className="editor-path"><FileCode2 size={14} />{selectedFile || '选择一个文件开始编辑'}{editorDirty ? <i title="有未保存修改" /> : null}</span>
                    <span className="editor-status" role="status" title={editorError}>{editorError}</span>
                    <div className="editor-actions">
                      <button className="icon-button" title="在文件管理器中显示" disabled={!selectedFile} onClick={() => void window.modmind.project.reveal(selectedFile, project.path)}><FolderOpen size={14} /></button>
                      <button className="secondary-button compact" title="在 VS Code 中打开完整项目" onClick={() => void window.modmind.project.openIde().catch((error) => setErrorNotice(errorMessage(error)))}><ExternalLink size={14} />VS Code</button>
                      <button className="icon-button" title="重命名文件" disabled={!selectedFile} onClick={() => void renameSelectedFile()}><Pencil size={14} /></button>
                      <button className="icon-button danger" title="删除文件" disabled={!selectedFile} onClick={() => void deleteSelectedFile()}><Trash2 size={14} /></button>
                      <button className="secondary-button compact" disabled={!editorDirty} onClick={() => void saveFile()}><Save size={14} />保存</button>
                    </div>
                  </div>
                  {selectedFile ? <FeatureFilePreview key={project.path + ':' + selectedFile} file={{ project, path: selectedFile,
                    origin: 'project', content: isEditablePath(selectedFile) ? editorContent : undefined }} uiMode={uiMode} navigate={featureContext.navigate} /> : null}
                  {selectedFile && isEditablePath(selectedFile) ? (
                    <Suspense fallback={<div className="editor-empty"><LoaderCircle className="spin" size={22} /><p>正在载入本地编辑器...</p></div>}><MonacoCodeEditor
                      key={selectedFile}
                      path={selectedFile}
                      language={editorLanguage(selectedFile)}
                      darkMode={settings.darkMode}
                      value={editorContent}
                      onChange={(value) => { setEditorContent(value); setEditorDirty(true) }}
                      onSave={() => void saveFile()}
                    /></Suspense>
                  ) : selectedFile ? (
                    <div className="editor-empty"><File size={28} /><p>该文件不是可编辑文本，可在文件管理器中查看</p></div>
                  ) : (
                    <div className="editor-empty"><FileCode2 size={28} /><p>从左侧文件树中选择源码或配置文件</p></div>
                  )}
                </section>
              </div>
            ) : null}

            {view === 'build' && project ? (
              <div className="standard-page">
                  <div className="content-toolbar">
                    <h1 className="visually-hidden">构建与导出</h1><span className="toolbar-context">{platformLabel(project.loader)} · {project.minecraftVersion}</span>
                    <div className="toolbar-actions">
                      <button className="secondary-button" title={workspaceWriting && project.kind !== 'modpack' ? '导出上次构建的文件' : undefined} disabled={building || (workspaceWriting ? project.kind === 'modpack' || !exportArtifactAvailable : !buildResult?.success)} onClick={() => void exportArtifact(workspaceWriting)}><Download size={16} />{workspaceWriting && project.kind !== 'modpack' ? '导出上次构建' : isJavaLoader(project.loader) ? '导出 Mod JAR' : project.loader === 'bedrock' ? '导出 .mcaddon' : '导出工作台归档'}</button>
                      {buildError ? (
                      <button className="secondary-button" disabled={planning || building} onClick={() => void repairBuildWithAi()}>
                        {planning ? <LoaderCircle className="spin" size={16} /> : <Sparkles size={16} />}AI 修复
                      </button>
                    ) : null}
                    <button className="primary-button" disabled={building || workspaceWriting} onClick={() => void runPreflight()}>
                      {building ? <LoaderCircle className="spin" size={16} /> : <Play size={16} />}构建项目
                    </button>
                  </div>
                </div>
                <section className="build-status-band">
                  <div className={`build-state ${buildResult?.success ? 'success' : buildError || buildResult ? 'error' : ''}`}>
                    {building ? <LoaderCircle className="spin" size={22} /> : buildResult?.success ? <Check size={22} /> : buildError || buildResult ? <X size={22} /> : <Hammer size={22} />}
                    <div><strong>{building ? minecraftEvents.at(-1)?.message || '正在准备构建环境' : buildResult?.success ? buildResult.summary : buildError ? buildResult && !buildResult.success ? '构建未通过' : '构建失败' : '等待运行'}</strong><span>{buildError ? '错误详情已保留在下方输出中' : buildResult?.reportPath || '尚未生成预检报告'}</span></div>
                  </div>
                  <div className="build-metrics"><span><strong>{buildResult?.logs.filter((line) => line.startsWith('PASS')).length ?? 0}</strong>通过</span><span><strong>{buildResult?.logs.filter((line) => line.startsWith('FAIL')).length ?? 0}</strong>失败</span></div>
                </section>
                {starExportResult}
                <section className="log-section">
                  <div className="section-title-row"><h2>输出</h2><span>Preflight</span></div>
                  <pre>{buildLogs.join('\n') || [
                    ...minecraftEvents.map((event) => `[${formatTime(event.time)}] ${event.message}`),
                    ...(buildError ? ['', buildError] : [])
                  ].join('\n') || (isJavaLoader(project.loader) ? '点击“构建项目”下载所需运行时并执行 Gradle build' : project.loader === 'bedrock' ? '点击“构建项目”校验双 Pack 并生成 .mcaddon' : '点击“构建项目”校验工程并生成网易开发者工作台归档')}</pre>
                </section>
                {isJavaLoader(project.loader) && project.kind !== 'modpack' && project.kind !== 'server-plugin' ? <BuildDeliverySettings key={project.path} project={project} onFilesChanged={() => { void refreshFiles() }} /> : null}
                <section className="pipeline-list">
                  <h2>任务时间线</h2>
                  {!buildEvents.length ? <p className="pipeline-empty">暂无构建记录</p> : null}
                  {buildEvents.map((event) => (
                    <div className="pipeline-row" key={event.id}><span className={`status-dot ${event.status}`} /><div><strong>{event.title}</strong><p>{event.detail}</p></div><time>{formatTime(event.time)}</time></div>
                  ))}
                </section>
              </div>
            ) : null}


            {view === 'features' && <FeaturesPage initialTab={openMyExtensions ? 'custom' : 'features'} noticeRequest={featureNoticeRequest}
              project={project} uiMode={uiMode} plugins={pluginSnapshot.plugins}
              tutorialActive={false}
              onOpen={id => navigateToView(id as ViewId)} onSettings={id => { setSettingsInitialSection(id); setView('settings') }} />}

            {view === 'account' ? <div className="account-route-wrap">
              {changelogTarget === 'cloud' && <div className="app-changelog-return"><button className="secondary-button compact" type="button" onClick={() => setChangelogTarget(null)}>返回更新日志</button></div>}
              <Suspense fallback={<p role="status">正在读取账号…</p>}><AccountPage
                key={accountProfile?.accountId ?? deviceState.account ?? 'account'}
                state={deviceState} profile={accountProfile} busy={deviceBusy}
                onAuthorize={() => void deviceAuthorize()} onCancel={() => void deviceCancel()}
                onDisconnect={() => void deviceDisconnect()} onRefresh={deviceRefresh}
                onOpenSite={deviceOpenSite}
                onOpenSettings={() => { setSettingsInitialSection('settings-ai'); setView('settings') }} /></Suspense>
            </div> : null}


            {view.startsWith('plugin:') ? (() => {
              const pluginId = view.slice('plugin:'.length)
              const plugin = pluginSnapshot.plugins.find((entry) => entry.manifest.id === pluginId)
              if (!plugin) {
                return <div className="large-empty"><Puzzle size={26} /><h3>插件未安装或已卸载</h3></div>
              }
              return <PluginPanelHost plugin={plugin} theme={settings.darkMode ? 'dark' : 'light'} />
            })() : null}

            {view === 'settings' ? (
              <div className="settings-page">
                <h1 className="visually-hidden">设置</h1>
                {changelogTarget && <div className="app-changelog-return"><button className="secondary-button compact" type="button" onClick={() => setChangelogTarget(null)}>返回更新日志</button></div>}
                <Suspense fallback={<div className="editor-empty" role="status">正在打开设置…</div>}><SettingsSections feedback={settingsFeedback} initialSection={settingsInitialSection} initialTarget={changelogTarget ? settingsInitialTarget : ''} navigationKey={settingsNavigationKey} extraSections={installedSettings}>
                <section id="settings-feature-install" className="settings-section">
                  <div className="settings-heading"><h2>官方功能安装</h2></div>
                  <div className="settings-form"><label className="field-label" htmlFor="automatic-feature-install">允许 AI 按需下载并安装官方功能
                    <select id="automatic-feature-install" value={settings.allowAutomaticFeatureInstall === false || settings.allowAutomaticFeatureInstall === 'beginner' ? 'false' : 'true'} onChange={(event) => {
                      void saveSettingsPatch({ allowAutomaticFeatureInstall: event.target.value === 'true' })
                    }}>
                      <option value="true">工作台和灵感台（默认）</option>
                      <option value="false">关闭</option>
                    </select>
                  </label></div>
                </section>
                <section id="settings-ai" className="settings-section settings-ai-models">
                  <div className="settings-heading"><h2>AI 模型</h2></div>
                  <div className="ai-model-tabs" role="tablist" aria-label="AI 模型" onKeyDown={event => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                    event.preventDefault()
                    const tab = event.key === 'Home' ? 'quota' : event.key === 'End' ? 'codex' : visibleAiSettingsTab === 'quota' ? 'codex' : 'quota'
                    setAiSettingsTab(tab)
                    event.currentTarget.querySelector<HTMLButtonElement>(`#ai-model-tab-${tab}`)?.focus()
                  }}>
                    {(['quota', 'codex'] as const).map(tab => <button key={tab} id={`ai-model-tab-${tab}`} type="button" role="tab"
                      aria-selected={visibleAiSettingsTab === tab}
                      aria-controls="ai-model-panel" tabIndex={visibleAiSettingsTab === tab ? 0 : -1}
                      onClick={() => setAiSettingsTab(tab)}>{tab === 'quota' ? 'ModMind' : '自定义 API'}</button>)}
                  </div>
                  <div id="ai-model-panel" role="tabpanel" aria-labelledby={`ai-model-tab-${visibleAiSettingsTab}`}>
                  {visibleAiSettingsTab === 'quota' ? <QuotaModelPicker active={settings.codingBackend === 'quota'} managedModel={managedWorkbenchModel} workspaceSelection={workbenchAiOverride?.backend === 'quota' ? workbenchAiOverride : undefined} preferences={beginnerAiPreferences} device={deviceState} disabled={savingAiPreferences} onSelectModel={(model, option) => selectListedModel(model, { ...option, scope: 'settings' })}>
                  <ProductionSettingsPanel
                    hideModel={deviceState.provider !== 'custom'}
                    sourceActive={settings.codingBackend === 'quota'}
                    aiSettings={beginnerAiPreferences}
                    deviceState={deviceState}
                    availableModels={beginnerAvailableModels}
                    scanningModels={scanningBeginnerModels}
                    savingAiPreferences={savingAiPreferences}
                    modelScanMessage={beginnerModelScanMessage}
                    onScanModels={() => void scanBeginnerModels(true)}
                    onModelChange={(model) => void saveBeginnerAiPreference({ model })}
                    onReasoningLevelChange={(reasoningLevel) => void saveBeginnerAiPreference({ reasoningLevel })}
                    onFastModeChange={(fastMode) => void saveBeginnerAiPreference({ fastMode })}
                  />
                  <ReasoningEffortSettings value={selectedReasoningEfforts(beginnerAiPreferences.model, beginnerAiPreferences.reasoningEffortOptions)} disabled={savingAiPreferences}
                    onChange={(efforts: ReasoningEffort[]) => {
                      const reasoningEffortOptions = { ...beginnerAiPreferences.reasoningEffortOptions }
                      if (efforts.join(',') === DEFAULT_CODEX_REASONING_EFFORTS.join(',')) delete reasoningEffortOptions[beginnerAiPreferences.model]
                      else reasoningEffortOptions[beginnerAiPreferences.model] = efforts
                      void saveBeginnerAiPreference({ reasoningEffortOptions })
                    }} />
                  <ModelContextSetting
                    key={`${beginnerAiPreferences.model}:${beginnerAiPreferences.modelContextWindows?.[beginnerAiPreferences.model] ?? 'auto'}:${beginnerAiPreferences.modelAutoCompactTokenLimits?.[beginnerAiPreferences.model] ?? 'auto'}`}
                    model={beginnerAiPreferences.model}
                    value={beginnerAiPreferences.modelContextWindows?.[beginnerAiPreferences.model]}
                    compactValue={beginnerAiPreferences.modelAutoCompactTokenLimits?.[beginnerAiPreferences.model]}
                    allowLongerContext={Boolean(settings.allowLongerContext)}
                    saving={savingAiPreferences}
                    onAllowLongerContextChange={allowLongerContext => void saveSettingsPatch({ allowLongerContext })}
                    onSave={(value, compactValue) => {
                      const modelContextWindows = { ...beginnerAiPreferences.modelContextWindows }
                      if (value === undefined) delete modelContextWindows[beginnerAiPreferences.model]
                      else modelContextWindows[beginnerAiPreferences.model] = value
                      const modelAutoCompactTokenLimits = { ...beginnerAiPreferences.modelAutoCompactTokenLimits }
                      if (compactValue === undefined) delete modelAutoCompactTokenLimits[beginnerAiPreferences.model]
                      else modelAutoCompactTokenLimits[beginnerAiPreferences.model] = compactValue
                      void saveBeginnerAiPreference({ modelContextWindows, modelAutoCompactTokenLimits })
                    }}
                  />
                  </QuotaModelPicker> : <div className="codex-settings-gate">
                  <fieldset className="codex-ai-settings" aria-label="自定义 API 设置"><div className="local-codex-settings">
                    <div className="beginner-ai-preferences">
                      <label className="beginner-model-control"><span>模型</span><div>{!draftIsNew && localCodexScan?.models.length ? <select value={settings.codingBackend === 'codex' ? settings.externalAgents?.codex?.model || localCodexScan.model || '' : ''} disabled={configuringAgents.codex || draftIsNew} onChange={(event) => void saveLocalCodexPreference({ model: event.target.value, reasoningEffort: DEFAULT_REASONING_EFFORT }, true)}>
                        <option value="" disabled>请选择当前服务的模型</option>
                        {settings.externalAgents?.codex?.model && !localCodexScan.models.includes(settings.externalAgents.codex.model) ? <option value={settings.externalAgents.codex.model}>{settings.externalAgents.codex.model}</option> : null}
                        {localCodexScan.models.map(model => <option key={model} value={model}>{model}</option>)}
                      </select> : <input key={draftIsNew ? pendingNewProfileId : settings.externalAgents?.codex?.model ?? localCodexScan?.model ?? ''} defaultValue={draftIsNew ? agentDraft.model ?? '' : settings.externalAgents?.codex?.model ?? localCodexScan?.model ?? ''} placeholder="输入模型 ID" disabled={configuringAgents.codex} onBlur={event => { const model = event.target.value.trim(); if (draftIsNew) setAgentDraft(current => ({ ...current, model })); else if (model && model !== event.currentTarget.defaultValue.trim()) void saveLocalCodexPreference({ model, reasoningEffort: DEFAULT_REASONING_EFFORT }, true) }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur() }} />}<button type="button" className="icon-button" title="刷新当前服务的模型" disabled={localCodexScanning || configuringAgents.codex || draftIsNew} onClick={() => void scanLocalCodex()}>{localCodexScanning ? <LoaderCircle className="spin" size={14} /> : <RotateCcw size={14} />}</button></div></label>
                      <div className="beginner-reasoning-control"><span>思考强度</span><ReasoningControl value={draftIsNew ? DEFAULT_REASONING_EFFORT : settings.externalAgents?.codex?.reasoningEffort ?? DEFAULT_REASONING_EFFORT} allowedEfforts={draftIsNew ? DEFAULT_CODEX_REASONING_EFFORTS : selectedReasoningEfforts(settings.externalAgents?.codex?.model ?? '', settings.externalAgents?.codex?.reasoningEffortOptions)} disabled={configuringAgents.codex || draftIsNew} onChange={reasoningEffort => void saveLocalCodexPreference({ reasoningEffort })} /></div>
                    </div>
                    {localCodexScanError ? <p role="alert">{localCodexScanError} <button className="secondary-button compact" type="button" onClick={() => void scanLocalCodex()}>重试</button></p> : null}
                    <ModelContextSetting
                      key={`codex:${settings.externalAgents?.codex?.mode}:${settings.externalAgents?.codex?.model}:${settings.externalAgents?.codex?.modelContextWindows?.[settings.externalAgents?.codex?.model ?? ''] ?? settings.externalAgents?.codex?.declaredModelContextWindows?.[settings.externalAgents?.codex?.model ?? ''] ?? (settings.externalAgents?.codex?.mode !== 'hosted' ? localCodexScan?.contextWindow : undefined) ?? 'auto'}:${settings.externalAgents?.codex?.modelAutoCompactTokenLimits?.[settings.externalAgents?.codex?.model ?? ''] ?? (settings.externalAgents?.codex?.mode !== 'hosted' ? localCodexScan?.autoCompactTokenLimit : undefined) ?? 'auto'}`}
                      model={settings.externalAgents?.codex?.model ?? localCodexScan?.model ?? ''}
                      value={settings.externalAgents?.codex?.modelContextWindows?.[settings.externalAgents?.codex?.model ?? ''] ?? settings.externalAgents?.codex?.declaredModelContextWindows?.[settings.externalAgents?.codex?.model ?? ''] ?? (settings.externalAgents?.codex?.mode !== 'hosted' ? localCodexScan?.contextWindow : undefined)}
                      compactValue={settings.externalAgents?.codex?.modelAutoCompactTokenLimits?.[settings.externalAgents?.codex?.model ?? ''] ?? (settings.externalAgents?.codex?.mode !== 'hosted' ? localCodexScan?.autoCompactTokenLimit : undefined)}
                      allowLongerContext={Boolean(settings.allowLongerContext)}
                      saving={Boolean(configuringAgents.codex) || draftIsNew}
                      onAllowLongerContextChange={allowLongerContext => void saveSettingsPatch({ allowLongerContext })}
                      onSave={(value, compactValue) => {
                        const model = settings.externalAgents?.codex?.model ?? localCodexScan?.model ?? ''
                        const modelContextWindows = { ...settings.externalAgents?.codex?.modelContextWindows }
                        const modelAutoCompactTokenLimits = { ...settings.externalAgents?.codex?.modelAutoCompactTokenLimits }
                        if (value === undefined) delete modelContextWindows[model]; else modelContextWindows[model] = value
                        if (compactValue === undefined) delete modelAutoCompactTokenLimits[model]; else modelAutoCompactTokenLimits[model] = compactValue
                        void saveLocalCodexPreference({ modelContextWindows, modelAutoCompactTokenLimits })
                      }}
                    />
                  </div>
                  <div className="external-agent-settings">
                    <div className="codex-profile-manager" id="custom-api-connections">
                      <div className="codex-profile-manager-head">
                        <h3>自定义 API 连接</h3>
                        <button className="secondary-button compact" type="button" onClick={handleAddProfile} disabled={draftIsNew}><Plus size={14} />新增连接</button>
                      </div>
                      <div className="codex-profile-list">
                        <div className={`codex-profile-row${selectedCodexProfileId === LOCAL_CODEX_ACCOUNT ? ' active' : ''}`}>
                          <button className="codex-profile-main" type="button" disabled={configuringAgents.codex} aria-pressed={selectedCodexProfileId === LOCAL_CODEX_ACCOUNT} onClick={() => void handleSelectProfile(LOCAL_CODEX_ACCOUNT)}>
                            <span className="codex-profile-name">使用本机 Codex 账号{selectedCodexProfileId === LOCAL_CODEX_ACCOUNT && <span className="codex-profile-badge"><Plug size={12} />当前</span>}</span>
                          </button>
                        </div>
                        {codexProfiles.map((profile) => (
                          <div className={`codex-profile-row${profile.id === selectedCodexProfileId ? ' active' : ''}`} key={profile.id}>
                            <button className="codex-profile-main" type="button" disabled={configuringAgents.codex} aria-pressed={profile.id === selectedCodexProfileId} onClick={() => void handleSelectProfile(profile.id)}>
                              <span className="codex-profile-name">{profile.name}{profile.id === selectedCodexProfileId && <span className="codex-profile-badge"><Plug size={12} />当前</span>}</span>
                              <span className="codex-profile-url">{profile.baseUrl || '（未填写地址）'}{profile.hasStoredKey ? ' · 已保存密钥' : ''}</span>
                            </button>
                            <div className="codex-profile-actions">
                              <button className="icon-button" type="button" title="删除该连接" disabled={configuringAgents.codex} onClick={() => void handleDeleteProfile(profile.id)}><Trash2 size={15} /></button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                    {(draftIsNew || activeCodexProfileId !== LOCAL_CODEX_ACCOUNT) && <div className="codex-connection-settings">
                        <div className="external-agent-editor-form">
                          <label className="field-label">连接名称<input value={agentDraftName} onChange={event => setAgentDraftName(event.target.value)} placeholder="例如：公司网关 / OpenRouter" /></label>
                          <label className="field-label">Base URL<input value={agentDraft.baseUrl ?? ''} onChange={event => { setAgentDraft(current => ({ ...current, baseUrl: event.target.value })); invalidateConnectionTest() }} placeholder="https://api.example.com/v1" /></label>
                          <label className="field-label">API Key<SecretInput secretKey="codex" stored={!draftIsNew && localCodexHasStoredKey} value={agentDraft.apiKey ?? ''} onChange={event => { setAgentDraft(current => ({ ...current, apiKey: event.target.value })); invalidateConnectionTest() }} placeholder={!draftIsNew && localCodexHasStoredKey ? '已发现凭证，留空保持不变' : '输入 API Key'} /></label>
                        </div>
                        <div className="settings-actions editor-actions"><span role="status">{draftIsNew ? '正在新建连接' : localCodexHasStoredKey ? '凭证已保存' : ''}</span><div className="settings-button-group">{draftIsNew && <button className="secondary-button compact" type="button" onClick={handleCancelNewProfile}>取消</button>}<button className="secondary-button compact" type="button" disabled={testingConnection} onClick={() => void handleTestConnection()}>{testingConnection ? <LoaderCircle className="spin" size={14} /> : <Plug size={14} />}测试连接</button><button className="primary-button compact" type="button" disabled={configuringAgents.codex} onClick={() => void handleSaveConnection()}>{configuringAgents.codex ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}{draftIsNew ? '新增连接' : '保存连接'}</button></div></div>
                        <div className="codex-test-slot">{connectionTest && (
                          <div className={`codex-test-result ${connectionTest.ok ? 'ok' : 'fail'}`} role={connectionTest.ok ? 'status' : 'alert'}>
                            {connectionTest.ok ? <CheckCircle2 size={15} /> : <XCircle size={15} />}
                            <span>{connectionTest.ok ? (connectionTest.models.length ? `目录可访问 · 耗时 ${connectionTest.latencyMs} ms · 候选模型 ${connectionTest.models.length} 个` : `接口可达 · 耗时 ${connectionTest.latencyMs} ms，但没有返回模型列表`) : `连接失败：${connectionTestError || connectionTest.error || '未知错误'}`}</span>
                          </div>
                        )}</div>
                    </div>}
                  </div></fieldset>
                  </div>}
                  </div>
                </section>
                <section id="settings-agent-info" className="settings-section">
                  <div className="settings-heading"><h2>外部 Agent</h2></div>
                  <div className="external-agent-settings">
                    <div className="external-agent-list">
                      {EXTERNAL_AGENT_OPTIONS.map((agent) => {
                        const status = externalAgents.find((item) => item.kind === agent.kind)
                        const configured = settings.externalAgents?.[agent.kind]
                        return <div className="external-agent-row" key={agent.kind}>
                          <div className="external-agent-name"><span className={`status-dot ${status?.installed && status.compatible !== false ? 'success' : 'warning'}`} /><div><strong>{agent.label}</strong><p>{status?.compatible === false ? status.detail : status?.installed ? `${status.version ?? '已就绪'} · ${configured?.baseUrl && configured.mode !== 'local' ? '已设置 ModMind 服务' : '使用本机登录与用户配置'}` : externalAgentsReady ? '首次使用时准备托管运行时' : '正在检测…'}</p></div></div>
                          <div className="external-agent-row-actions">
                            {status?.installed ? <button className="icon-button" type="button" title={`打开 ${agent.label}`} onClick={() => void launchExternalAgent(agent.kind)}><TerminalSquare size={15} /></button> : <button className="icon-button" type="button" title={`安装 ${agent.label}`} disabled={!externalAgentsReady || installingAgents[agent.kind]} onClick={() => void installExternalAgent(agent.kind)}>{installingAgents[agent.kind] ? <LoaderCircle className="spin" size={15} /> : <Download size={15} />}</button>}
                            <button className="icon-button" type="button" title={`${agent.label} 文档`} onClick={() => void openExternalAgentDocs(agent.kind)}><ExternalLink size={15} /></button>
                          </div>
                        </div>
                      })}
                    </div>
                    <div className="settings-agent-info" role="note">配置请前往 <button type="button" data-settings-target="settings-ai">AI 与图像</button></div>
                  </div>
                </section>
                <section id="settings-mcp" className="settings-section">
                  <div className="settings-heading"><h2>MCP 接入</h2><p>在本机 coding agent 中选择项目、读取 skill 和调用工作台工具</p></div>
                  <div className="external-agent-list">
                    <div className="external-agent-row">
                      <div className="external-agent-name">
                        <span className={`status-dot ${mcpBridgeState.running ? 'success' : mcpBridgeState.enabled ? 'warning' : ''}`} />
                        <div>
                          <strong>外部 MCP 桥接</strong>
                          <p>
                            {mcpBridgeState.error || (mcpBridgeState.running
                              ? (mcpBridgeState.projectName ? '运行中 · ' + mcpBridgeState.projectName : '运行中 · 可从外部选择项目')
                              : mcpBridgeState.enabled ? '正在启动…' : '未开启')}
                          </p>
                        </div>
                      </div>
                      <div className="external-agent-row-actions">
                        <button
                          className={`toggle${mcpBridgeState.enabled ? ' on' : ''}`}
                          type="button"
                          role="switch"
                          aria-label="外部 MCP 接入"
                          aria-checked={mcpBridgeState.enabled}
                          disabled={mcpBridgeBusy}
                          onClick={() => void mcpBridgeToggle(!mcpBridgeState.enabled)}
                        ><span /></button>
                      </div>
                    </div>
                  </div>
                  {mcpBridgeState.enabled ? (
                    <div className="mcp-bridge-detail">
                      {mcpBridgeState.mcpConfigPath ? (
                        <>
                          <p>外部客户端配置</p>
                          <code className="mcp-bridge-path">{mcpBridgeState.mcpConfigPath}</code>
                          <div className="settings-actions mcp-bridge-actions">
                            {mcpBridgeState.clientConfig && <button className="secondary-button compact" type="button" onClick={() => void navigator.clipboard.writeText(mcpBridgeState.clientConfig!).then(() => setNotice('已复制 MCP 配置')).catch(() => setNotice('复制失败，请打开配置文件'))}><Copy size={14} />复制配置</button>}
                            <button className="secondary-button compact" type="button" onClick={() => void navigator.clipboard?.writeText(mcpBridgeState.mcpConfigPath ?? '').then(() => setNotice('已复制 MCP 配置路径')).catch(() => setNotice('复制失败，请手动复制'))}><Copy size={14} />复制路径</button>
                          </div>
                        </>
                      ) : null}
                      {mcpBridgeState.error && <button className="secondary-button compact" disabled={mcpBridgeBusy} onClick={() => void mcpBridgeToggle(true)}>重试</button>}
                    </div>
                  ) : null}
                 </section>
                {installedSettings.map(definition => <FeatureSettingsSection key={definition.id} id={definition.id} definition={definition} context={{ ...featureContext, visible: true }} />)}
                <section id="settings-feature-plugins" className="settings-section"><div className="settings-heading"><h2>应用功能</h2></div><button className="secondary-button compact" onClick={() => setView('features')}>打开功能管理</button></section>
                <section id="settings-build" className="settings-section">
                  <div className="settings-heading"><h2>构建工具</h2></div>
                  <div className="appearance-row"><div><strong>项目 Gradle Wrapper</strong></div><span className="status-dot success" /></div>
                </section>
                <section id="settings-java" className="settings-section">
                  <div className="settings-heading"><h2>Java 运行时</h2></div>
                  <div className="settings-actions">
                    <span>
                      <Info size={14} />
                      {javaScanState === 'scanning' ? '正在扫描本机 Java…'
                        : javaScanState === 'failed' ? '扫描失败：下方仍可手动填写 Java 目录'
                        : detectedJavaHomes.length ? `检测到 ${detectedJavaHomes.length} 个本机 Java` : '未检测到本机 Java，可选择自动或手动填写目录'}
                    </span>
                    <button className="secondary-button compact" type="button" disabled={javaScanState === 'scanning'} onClick={scanJavaHomes}>
                    {javaScanState === 'scanning' ? <LoaderCircle className="spin" size={14} /> : <RefreshCw size={14} />}重新扫描
                    </button>
                  </div>
                  <JavaHomePreferenceRow
                    label="游戏运行时"
                    value={settings.javaPreferences?.game ?? ''}
                    homes={detectedJavaHomes}
                    scanning={javaScanState === 'scanning'}
                    onChange={updateJavaPreference('game')}
                  />
                  <JavaHomePreferenceRow
                    label="Gradle 构建 JDK"
                    value={settings.javaPreferences?.build ?? ''}
                    homes={detectedJavaHomes}
                    scanning={javaScanState === 'scanning'}
                    onChange={updateJavaPreference('build')}
                  />
                  <JavaHomePreferenceRow
                    label="内置工具"
                    value={settings.javaPreferences?.tools ?? ''}
                    homes={detectedJavaHomes}
                    scanning={javaScanState === 'scanning'}
                    onChange={updateJavaPreference('tools')}
                  />
                </section>
                <section id="settings-network" className="settings-section">
                  <div className="settings-heading"><h2>网络</h2></div>
                  <form className="settings-connection-form" onSubmit={event => { event.preventDefault(); void saveNetworkProxy() }}>
                    <label className="field-label">HTTP 代理地址<input value={networkProxyDraft} disabled={networkProxySaving} onChange={(event) => { networkProxyDirtyRef.current = true; setNetworkProxyDraft(event.target.value); setNetworkProxyFeedback('有未保存的修改') }} placeholder="http://127.0.0.1:7890" /><small>留空直连，仅支持 HTTP / HTTPS</small></label>
                    <div className="settings-actions"><span className="settings-connection-status" role="status">{networkProxyFeedback}</span><button className="secondary-button compact" type="submit" disabled={networkProxySaving || networkProxyDraft === (settings.networkProxyUrl ?? '')}>{networkProxySaving ? <LoaderCircle className="spin" size={14} /> : <Save size={14} />}{networkProxySaving ? '正在保存…' : '保存代理配置'}</button></div>
                  </form>
                </section>
                <section id="settings-diagnostics" className="settings-section">
                  <div className="settings-heading"><h2>诊断日志</h2></div>
                  <div className="settings-actions"><button className="secondary-button" type="button" disabled={diagnosticExporting} onClick={() => void exportDiagnosticLogs()}>{diagnosticExporting ? <LoaderCircle className="spin" size={16} /> : <Archive size={16} />}导出诊断日志</button></div>
                  <DiagnosticOptions options={diagnosticOptions} onChange={setDiagnosticOptions} />
                </section>
                <section id="settings-appearance" className="settings-section">
                  <AppearanceSettings settings={settings} onSave={saveSettingsPatch} />
                </section>
                <section id="settings-project-storage" className="settings-section">
                  <ProjectStorageSettings project={project} recent={recentProjects} editorDirty={editorDirty} onRelocated={() => void refreshRecentProjects()} />
                </section>
                <section id="settings-notifications" className="settings-section close-settings-section">
                  <div className="settings-heading"><h2>关闭与通知</h2></div>
                  {window.modmind.app.getPlatformInfo().os !== 'macos' ? <label className="field-label">关闭窗口<select value={settings.closeBehavior} onChange={(event) => void saveSettingsPatch({ closeBehavior: event.target.value as AgentSettings['closeBehavior'] })}><option value="ask">每次询问</option><option value="tray">最小化到系统托盘</option><option value="quit">直接关闭</option></select></label> : <p>关闭窗口后任务继续运行；点击 Dock 图标恢复，按 ⌘Q 退出应用。</p>}
                  <div className="appearance-row"><div><strong>任务完成通知</strong></div><button className={`toggle ${settings.notificationsEnabled ? 'on' : ''}`} type="button" role="switch" aria-label="任务完成通知" aria-checked={settings.notificationsEnabled} onClick={() => void saveSettingsPatch({ notificationsEnabled: !settings.notificationsEnabled })}><span /></button></div>
                </section>
                <section id="settings-remote" className="settings-section remote-build-section">
                  <div className="settings-heading"><h2>远程构建</h2></div>
                  <div className="remote-build-card">
                    <div className="remote-build-card-heading"><div><strong>推荐：Gitee Go</strong></div><span className="status-dot warning" /></div>

                    <div className="remote-build-form">
                      <label className="field-label">Gitee 仓库地址<input value={giteeSettings.repositoryUrl} onChange={(event) => { setGiteeSettings({ ...giteeSettings, repositoryUrl: event.target.value }); setGiteeValidation(null) }} placeholder="https://gitee.com/用户名/仓库名" /></label>
                      <label className="field-label">构建分支<input value={giteeSettings.branch} onChange={(event) => setGiteeSettings({ ...giteeSettings, branch: event.target.value })} placeholder="main" /></label>
                      <label className="field-label remote-build-token-field">Gitee Personal Access Token<SecretInput secretKey="gitee" stored={Boolean(giteeSettings.hasStoredToken)} value={giteeSettings.token} onChange={(event) => setGiteeSettings({ ...giteeSettings, token: event.target.value })} placeholder={giteeSettings.hasStoredToken ? '已安全保存，留空则保持不变' : '粘贴 Gitee Token'} /><small>需要仓库读写权限</small></label>
                    </div>
                    <div className="remote-build-actions"><div className="remote-build-button-group"><button className="secondary-button compact" type="button" onClick={() => window.open('https://gitee.com/profile/personal_access_tokens', '_blank')}><ExternalLink size={14} />创建 Token</button><button className="secondary-button compact" type="button" disabled={Boolean(giteeBuildBusy) || !giteeSettings.repositoryUrl.trim()} onClick={() => void validateGitee()}>{giteeBuildBusy === 'validate' ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}校验连接</button><button className="secondary-button compact" type="button" disabled={Boolean(giteeBuildBusy) || !giteeSettings.repositoryUrl.trim()} onClick={() => void saveGiteeBuildSettings()}><Save size={14} />保存</button></div><span>{giteeValidation ? (giteeValidation.valid ? `已连接 ${giteeValidation.repository}` : giteeValidation.detail) : ''}</span></div>
                    <div className="remote-build-primary-action"><button className="primary-button" type="button" disabled={Boolean(giteeBuildBusy) || !giteeSettings.repositoryUrl.trim() || (!giteeSettings.token.trim() && !giteeSettings.hasStoredToken)} onClick={() => void triggerGiteeBuild()}>{giteeBuildBusy === 'build' ? <LoaderCircle className="spin" size={15} /> : <CloudUpload size={15} />}推送并开始远程构建</button>{giteeBuildResult?.pipelineUrl ? <button className="secondary-button compact" type="button" onClick={() => window.open(giteeBuildResult.pipelineUrl, '_blank')}><ExternalLink size={14} />打开 Gitee 流水线</button> : null}</div>
                    <details className="remote-build-guide">
                      <summary>配置 Gitee Go</summary>

                      <div className="remote-build-account-list">
                        <div><strong>推荐路径</strong><span>注册 Gitee 账号，创建私有仓库并启用 Gitee Go</span></div>


                      </div>

                    </details>
                  </div>
                </section>
                <section id="settings-contributions" className="settings-section"><ContributionSettings /></section>
                <section id="settings-updates" className="settings-section"><AppMaintenanceSettings onOpenChangelog={snapshot => { setChangelogTarget(null); setChangelog(snapshot) }} /></section>
                <section id="settings-legal" className="settings-section">
                  <div className="settings-heading"><h2>许可证与版权</h2></div>
                  <div className="settings-actions"><span><Info size={15} />当前版本原创源码按 AGPL-3.0-only 授权。软件按“现状”提供，不提供任何明示或默示保证。</span><div className="settings-button-group"><button className="secondary-button compact" type="button" onClick={() => window.open('https://github.com/waterpail114514/modmind/blob/main/LICENSE', '_blank')}><ExternalLink size={14} />查看许可证</button><button className="secondary-button compact" type="button" onClick={() => window.open('https://github.com/waterpail114514/modmind', '_blank')}><ExternalLink size={14} />获取对应源码</button></div></div>
                  <div className="settings-actions"><span>1.4.3 及更早版本仍按发布时的 MIT 许可证提供；第三方组件和随包工具以其各自许可证为准。</span><button className="secondary-button compact" type="button" onClick={() => window.open('https://github.com/waterpail114514/modmind/blob/main/THIRD_PARTY_NOTICES.md', '_blank')}><ExternalLink size={14} />第三方声明</button></div>
                </section>
                <section id="settings-support" className="settings-section">
                  <div className="settings-heading"><h2>支持 ModMind</h2></div>
                  <ModMindStarLink />
                </section>
                <section id="settings-authors" className="settings-section">
                  <div className="settings-heading"><h2>关于作者</h2></div>
                  <AboutAuthors />
                </section>
                </SettingsSections></Suspense>
              </div>
            ) : null}
          </>}
        </main>
      </div>

      <GlobalDownloadIndicator />
      <FeaturePluginInstallGate tutorialActive={false} />
      <FeaturePluginBackgrounds modules={featurePlugins.modules} context={{ ...featureContext, visible: false }} />

      {showCreate ? <CreateProjectDialog initialStudioId={onboarding.session.status === 'running' ? onboardingGoals.find(goal => goal.id === onboarding.session.goal)?.studioId : undefined} onClose={() => setShowCreate(false)} onCreated={(created) => { if (onboarding.session.status === 'running' && onboarding.session.goal && onboarding.session.task) onboarding.update({ projectPath: created.path, phase: 'complete' }); setProject(created); setShowCreate(false); setProjectLauncherOpen(false); setView('workspace'); void refreshRecentProjects() }} /> : null}
      {!developerOpen && !isDetachedWindow && !['done', 'skipped'].includes(onboarding.session.status) ? <Suspense fallback={null}><OnboardingGuide session={onboarding.session} update={onboarding.update} account={deviceState} onAccountChange={setDeviceState} onModelApplied={preferences => { setBeginnerAiPreferences(preferences); resetSurfaceAiSelections(); void scanBeginnerModels() }} onModelChoiceApplied={async (choice: OnboardingModelChoice, tier) => {
        if (choice === 'sol' && tier) {
          await saveSettingsPatch({ codingBackend: 'quota', workbenchModelMode: 'managed', workbenchManagedExplicit: true, workbenchTier: tier, inspirationManagedTier: tier })
        } else if (choice === 'deepseek') {
          await saveSettingsPatch({ codingBackend: 'quota', workbenchModelMode: 'manual', workbenchManagedExplicit: false, inspirationManagedTier: null })
        }
      }} onCustomApiConfigured={async () => {
        await saveSettingsPatch({ codingBackend: 'codex' })
        const detected = await window.modmind.externalAgents.detect().catch(() => null)
        if (detected) setExternalAgents(detected)
        void scanLocalCodex()
      }} onBeginInspiration={beginMokoInspiration} project={project} ready={!bootstrapping && !openingProject && !projectTransitionPending && startupChangelogChecked && !changelog && !changelogTour && !updateInfo && !updateDownloadedOpen && !showCreate} onCreated={created => { setProject(created, { cover: false }); setProjectLauncherOpen(false); setView('workspace'); void refreshRecentProjects() }} onNavigate={id => { navigateToView(id as ViewId); if (project) setProjectLauncherOpen(false) }} /></Suspense> : null}
      {renamingProject ? <RenameProjectDialog project={renamingProject} onClose={() => setRenamingProject(null)} onRenamed={projectRenamed} /> : null}
      {existingImportPicker ? <ExistingImportPicker onClose={() => setExistingImportPicker(false)} onSelect={(sourceType) => { setExistingImportPicker(false); if (sourceType === 'backup') void restoreProjectBackup(); else void inspectExistingProject(sourceType) }} /> : null}
      {existingInspecting ? <ProjectInspectionDialog kind="project" progress={existingInspectionProgress} error={existingInspectionError} onClose={() => setExistingInspecting(false)} onRetry={() => void inspectExistingProject(existingInspectionSource)} /> : null}
      {existingAnalysis ? <AdoptProjectDialog analysis={existingAnalysis} onClose={() => setExistingAnalysis(null)} onAdopted={(adopted) => { setExistingAnalysis(null); setProject(adopted); setProjectLauncherOpen(false); setView('workspace'); void refreshRecentProjects() }} /> : null}
      {changelog && (isMajorRelease20(changelog.currentVersion, changelog.previousVersion) ? (
          <Release20Showcase
            snapshot={changelog}
            settings={changelogSettingsReady ? settings : null}
            open={!changelogTarget}
            immediateOverlay={bootstrapping}
            onCurtainReady={() => {
              setRelease20CurtainReady(true)
              if (bootstrappingRef.current) setAppLoading(false, true)
            }}
            onToggleSetting={async (setting, enabled) => {
              await saveSettingsPatch(setting === 'smartWorkflow' ? { smartWorkflow: enabled } : { allowAutomaticFeatureInstall: enabled })
            }}
            onStartTour={() => {
              const currentSnapshot = changelog
              void window.modmind.app.markChangelogPresented().catch(error => console.warn('更新日志展示记录保存失败', error))
              setChangelog(null)
              setChangelogTarget(null)
              setChangelogTour(buildChangelogTourSteps(changelogTourTrack(currentSnapshot.previousVersion), {
                hasProject: Boolean(project),
                hasRecentProjects: recentProjects.length > 0
              }))
            }}
            onNavigate={target => {
              const destination = appChangelogSettingsTargets[target]
              if (target === 'cloud') { setChangelogTarget('cloud'); setProjectLauncherOpen(false); navigateToView('account'); return }
              setChangelogTarget(target)
              setSettingsInitialSection(destination.section)
              setSettingsInitialTarget(destination.target)
              setSettingsNavigationKey(value => value + 1)
              if (target === 'custom-api') setAiSettingsTab('codex')
              setProjectLauncherOpen(false)
              navigateToView('settings')
            }}
            onClose={() => { setChangelog(null); setChangelogTarget(null) }}
            onPresented={() => { void window.modmind.app.markChangelogPresented().catch(error => console.warn('更新日志展示记录保存失败', error)) }}
          />
      ) : <AppChangelogDialog snapshot={changelog} settings={changelogSettingsReady ? settings : null} open={!changelogTarget} onToggleSetting={async (setting, enabled) => {
        await saveSettingsPatch(setting === 'smartWorkflow' ? { smartWorkflow: enabled } : { allowAutomaticFeatureInstall: enabled })
      }} onStartTour={supportsChangelogTour(changelog.currentVersion, changelog.previousVersion) ? () => {
        const currentSnapshot = changelog
        void window.modmind.app.markChangelogPresented().catch(error => console.warn('更新日志展示记录保存失败', error))
        setChangelog(null)
        setChangelogTarget(null)
        setChangelogTour(buildChangelogTourSteps(changelogTourTrack(currentSnapshot.previousVersion), {
          hasProject: Boolean(project),
          hasRecentProjects: recentProjects.length > 0
        }))
      } : undefined} onNavigate={target => {
        const destination = appChangelogSettingsTargets[target]
        if (target === 'cloud') { setChangelogTarget('cloud'); setProjectLauncherOpen(false); navigateToView('account'); return }
        setChangelogTarget(target)
        setSettingsInitialSection(destination.section)
        setSettingsInitialTarget(destination.target)
        setSettingsNavigationKey(value => value + 1)
        if (target === 'custom-api') setAiSettingsTab('codex')
        setProjectLauncherOpen(false)
        navigateToView('settings')
      }} onClose={() => { setChangelog(null); setChangelogTarget(null) }} onPresented={() => { void window.modmind.app.markChangelogPresented().catch(error => console.warn('更新日志展示记录保存失败', error)) }} />)}
      {changelogTour ? <AppChangelogTour
        steps={changelogTour}
        onNavigateStep={step => {
          if (step.route === 'home') {
            setProjectLauncherOpen(true)
            setView('workspace')
          } else if (step.route === 'account') {
            setProjectLauncherOpen(false)
            navigateToView('account')
          } else if (step.route === 'features') {
            setProjectLauncherOpen(false)
            navigateToView('features')
          } else if (step.route === 'settings') {
            setProjectLauncherOpen(false)
            setSettingsInitialSection('settings-appearance')
            setSettingsInitialTarget('')
            setSettingsNavigationKey(value => value + 1)
            navigateToView('settings')
          } else if (step.route === 'settings-ai') {
            setProjectLauncherOpen(false)
            setSettingsInitialSection('settings-ai')
            setSettingsInitialTarget('settings-ai')
            setSettingsNavigationKey(value => value + 1)
            navigateToView('settings')
          } else if (step.route === 'workspace' && project) {
            setProjectLauncherOpen(false)
            navigateToView('workspace')
          } else if (step.route === 'workspace-panel' && project) {
            setProjectLauncherOpen(false)
            navigateToView('workspace')
            setRailPanel('chats')
          } else if (step.route === 'inspiration' && project) {
            setProjectLauncherOpen(false)
            navigateToView('inspiration')
            setRailPanel('chats')
          }
        }}
        onClose={() => {
          setChangelogTour(null)
          if (onboarding.session.status === 'running' && onboarding.session.phase === 'experience' && !onboarding.session.introStep) {
            onboarding.update({ experience: 'returning', status: 'done' })
          }
        }}
      /> : null}
      {startupChangelogChecked && !changelog && updateInfo ? <div className="modal-backdrop"><div className="dialog update-dialog" role="dialog" aria-modal="true" aria-labelledby="update-dialog-title"><div className="dialog-header"><div><h2 id="update-dialog-title">{updateInfo.upgradeToStable20 ? '升级到 ModMind 2.0 正式版' : '发现新版本'}</h2><p>ModMind {updateInfo.latestVersion} 已发布</p></div><CloudDownload size={21} /></div><p className="recovery-copy">当前版本为 {updateInfo.currentVersion}。安装包将在后台下载，期间可以收起下载悬浮窗继续工作。</p><div className="dialog-footer"><button className="secondary-button" disabled={updateActionBusy} onClick={() => setUpdateDialog(null)}>暂不下载</button><button className="primary-button" disabled={updateActionBusy} onClick={downloadAppUpdate}>{updateActionBusy ? <LoaderCircle className="spin" size={16} /> : <Download size={16} />}下载更新</button></div></div></div> : null}
      {startupChangelogChecked && !changelog && updateDownloadedOpen ? <div className="modal-backdrop"><div className="dialog update-dialog update-ready-dialog" role="dialog" aria-modal="true" aria-labelledby="update-ready-dialog-title"><div className="dialog-header"><div><h2 id="update-ready-dialog-title">更新已下载</h2><p>ModMind {appUpdateState.latestVersion} 已准备好</p></div><PackageOpen size={21} /></div><p className="recovery-copy">安装包已经校验完成。可以立即重启安装；选择稍后时，下次启动 ModMind 会自动进入安装。</p><div className="dialog-footer"><button className="secondary-button" disabled={updateActionBusy} onClick={() => setUpdateDialog(null)}>稍后</button><button className="primary-button" disabled={updateActionBusy} onClick={installAppUpdate}>{updateActionBusy ? <LoaderCircle className="spin" size={16} /> : <RotateCcw size={16} />}重启并安装</button></div></div></div> : null}
      {!isDetachedWindow ? <PhoneTransferNotice/> : null}
      {appDialogRequest ? <AppDialog request={appDialogRequest} onResolve={resolveAppDialog} /> : null}
      {workbenchHistoryPreview && project?.path === workbenchHistoryPreview.projectPath ? <ConversationHistoryPreview key={`${project.path}:${workbenchHistoryPreview.id}`} projectPath={project.path} surface={workbenchHistoryPreview.surface ?? 'workspace'} target={workbenchHistoryPreview} onClose={() => setWorkbenchHistoryPreview(undefined)} /> : null}
      {confirmDialog}
      {promptDialog}
      {!isDetachedWindow ? <CloseWindowDialog /> : null}
      {notice ? <div className="toast">{notice}</div> : null}
    </div></ComposerConnections.Provider>
  )
}
