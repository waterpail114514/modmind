import type { BlockbenchAction, BlockbenchBounds, BlockbenchBridgeStatus } from './blockbench'
import type { AccountAppearance, AccountProfile } from './accountProfile'
import type { LinkDeviceOverview, LinkExchangeView, LinkPackagePreview, LinkProjectTransfer, LinkReceivedPreview, LinkStorageVersionView } from './deviceLink'
import type { LocalServerEvent, LocalServerState, LocalTestApi, MinecraftApi, MinecraftRuntimeState } from './minecraft'
import type { MappingsApi } from './mappings'
import type { ProductionApi, ProjectFileMutationResult } from './production'
import type { ServerFixtureJar } from './serverScenario'
import type { ImageGenerationRequest, ImageGenerationResult, ImageHistoryItem, ImageProcessingOptions, ImageProcessingResult, ImageStudioCapabilities, ImageStudioSettings, ImageStudioSettingsInput } from './imageStudio'
import type { AssetIntentCandidate, AssetIntentPreview, AssetIntentProgram, AssetRefinementCandidate, AssetRefinementPreview, AssetRefinementProgram } from './assetIntent'
import type {AdvancedAssetCandidate, AdvancedAssetComparison, AdvancedAssetPreviewOptions, AdvancedAssetProgram, AssetVisualReview, ReferenceImageAssetCandidate, ReferenceImageAssetProgram} from './advancedAsset'
import type { PatchouliBookInput } from './patchouli'

export type JavaLoaderKind = 'fabric' | 'quilt' | 'forge' | 'neoforge'
export type AddonPlatformKind = 'bedrock' | 'netease-pc' | 'netease-mobile'
export type ServerPluginPlatform = 'paper' | 'spigot' | 'folia' | 'velocity'
export type LoaderKind = JavaLoaderKind | AddonPlatformKind | ServerPluginPlatform | (string & {})
export type ProjectKind = 'mod' | 'modpack' | 'server-plugin' | (string & {})

export type LoaderSupportTier = 'stable' | 'experimental'
export type LoaderDistribution = 'ornithe-gen2'

export interface LoaderVersionOption {
  loader: LoaderKind
  minecraftVersion: string
  loaderVersion: string
  loaderDistribution?: LoaderDistribution
  apiVersion?: string
  qslVersion?: string
  javaVersion: number
  channel: 'release' | 'beta'
  supportTier: LoaderSupportTier
  notes: string[]
}

export interface ProjectInfo {
  studioName?: string
  studioValues?: Record<string, string>
  /** Optional domain provider; old projects resolve by kind and platform. */
  studioId?: string
  /** Stable identity retained when relocating the project. */
  projectId?: string
  /** Conversation-only project; loader/version fields are not build targets until initialized. */
  draft?: { target: Partial<ProjectCreateInput> }
  kind?: ProjectKind
  name: string
  path: string
  loader: LoaderKind
  minecraftVersion: string
  namespace: string
  /** Origin of the namespace; explicit user choices are never automatically replaced. */
  namespaceSource?: 'generated' | 'ai' | 'manual'
  createdAt: string
  loaderVersion?: string
  loaderDistribution?: LoaderDistribution
  apiVersion?: string
  qslVersion?: string
  javaVersion?: number
  projectVersion?: string
  toolDataDirectory?: '.modmind'
}

export interface RecentProjectEntry {
  path: string
  name: string
  pinned: boolean
  project: ProjectInfo | null
}

export interface ProjectLocationCheck {
  success: boolean
  issues: string[]
}

export interface ProjectCreateInput {
  studioValues?: Record<string, string>
  studioId?: string
  name: string
  namespace?: string
  loader: LoaderKind
  minecraftVersion: string
  /** Optional version detected from an existing project's build metadata. */
  loaderVersion?: string
  kind?: ProjectKind
}

export interface ProjectRenameInput {
  name: string
  namespace: string
  projectPath?: string
}

export interface ModpackManagedMod {
  fileName: string
  sha256: string
  size: number
  addedAt: string
}

export type ModpackModuleSide = 'client' | 'server' | 'both' | 'unknown'

export interface ModpackLocalModule {
  name: string
  namespace: string
  path: string
  /** Linked modules use an absolute path to the original project. */
  linked?: boolean
  createdAt: string
  /** Missing values from older manifests are normalized to `both`. */
  side?: ModpackModuleSide
}

/**
 * `archive` is the directory layout produced by Modrinth/CurseForge pack
 * archives: runtime files, including local JARs, live below `overrides/`.
 */
export type ModpackLayout = 'workspace' | 'instance' | 'archive'
export type ModpackImportFormat = 'workspace' | 'instance' | 'prism' | 'multimc' | 'curseforge' | 'modrinth' | 'hmcl' | 'pcl' | 'packwiz'

export interface ModpackImportSource {
  format: ModpackImportFormat
  layout: ModpackLayout
  importedAt: string
  unresolvedDependencies?: number
}

export interface ModpackImportStatus {
  total: number
  installed: number
  requiredPending: number
  failures: Array<{ projectId: number; fileId: number; path?: string; required: boolean; error?: string }>
  compatibilityWarnings: string[]
}

export interface ModpackManifest {
  version: 1
  name: string
  minecraftVersion: string
  loader: JavaLoaderKind
  mods: ModpackManagedMod[]
  modules: ModpackLocalModule[]
  source?: ModpackImportSource
}

/** Manifest written only after the initial server-pack synchronization completes. */
export interface ServerPackManifest {
  version: number
  name: string
  minecraftVersion: string
  loader: JavaLoaderKind
  loaderVersion: string
  engine: string
  engineVersion: string
  port: number
  onlineMode: boolean
  eulaAccepted: boolean
  mods: string[]
  skippedClientMods: string[]
  directMods?: string[]
  generatedAt: string
  engineLog?: string
}

export type ModpackContentKind =
  | 'config'
  | 'scripts'
  | 'datapacks'
  | 'quests'
  | 'resourcepacks'
  | 'shaderpacks'
  | 'ui'
  | 'worlds'
  | 'client'
  | 'server'
  | 'other'

export type ModpackContentScope = 'common' | 'client' | 'server'
export type ModpackContentDelivery = 'embedded' | 'remote'

export interface ModpackContentItem {
  id: string
  path: string
  kind: ModpackContentKind
  scope: ModpackContentScope
  delivery: ModpackContentDelivery
  directory?: boolean
  sourceUrl?: string
  sha1?: string
  sha512?: string
  size?: number
  addedAt: string
}

export interface ModpackContentInventory {
  version: 1
  items: ModpackContentItem[]
}

export type FtbQuestBookFormat = 'snbt' | 'json5'

export interface FtbQuestDiagnostic {
  severity: 'error' | 'warning'
  code: string
  message: string
  chapterId?: string
  questId?: string
}

export interface FtbQuestTaskDocument {
  id: string
  type: string
  title?: string
  /** 所有类型专属字段（item、count、entity、value…）都保存在 raw 中并原样读写。 */
  raw: Record<string, unknown>
}

export interface FtbQuestRewardDocument {
  id: string
  type: string
  title?: string
  /** 所有类型专属字段（item、count、xp、command…）都保存在 raw 中并原样读写。 */
  raw: Record<string, unknown>
}

export interface FtbQuestDocumentQuest {
  id: string
  title: string
  /** A display-only title derived from the first task; do not write it unless the user edits it. */
  titleIsFallback: boolean
  subtitle: string
  description: string
  icon: string
  shape: string
  x: number
  y: number
  dependencies: string[]
  /** 完成依赖任务的最少数量；未设置时表示需要全部完成。 */
  minRequiredTasks?: number
  /** 隐藏依赖连线（游戏中只显示依赖图标）。 */
  hideDependencyLines?: boolean
  tasks: FtbQuestTaskDocument[]
  rewards: FtbQuestRewardDocument[]
  raw: Record<string, unknown>
}

export interface FtbQuestDocumentChapter {
  id: string
  title: string
  subtitle: string
  icon: string
  group: string
  filename: string
  source: string
  quests: FtbQuestDocumentQuest[]
  raw: Record<string, unknown>
}

export interface FtbQuestBook {
  /** Content revision returned by read; optional for legacy callers. */
  baseline?: string
  format: FtbQuestBookFormat
  root: string
  chapters: FtbQuestDocumentChapter[]
  /** 奖励表（reward_tables/ 目录，每表一个文件）。 */
  rewardTables: FtbQuestRewardTable[]
  diagnostics: FtbQuestDiagnostic[]
}

/** 奖励表中的单个条目：一个奖励 + 抽取权重。 */
export interface FtbQuestRewardTableEntry {
  id: string
  type: string
  title?: string
  /** 抽取权重（游戏默认 1.0）。 */
  weight: number
  /** 类型专属字段（item、count、xp…）原样读写。 */
  raw: Record<string, unknown>
}

/** FTB Quests 奖励表，存储于 reward_tables/{filename}.snbt/json5。 */
export interface FtbQuestRewardTable {
  id: string
  filename: string
  source: string
  title: string
  useTitle: boolean
  hideTooltip: boolean
  emptyWeight: number
  lootSize: number
  lootCrate: { stringId: string; itemName: string; color: number; glow: boolean; passive: number; monster: number; boss: number } | null
  rewards: FtbQuestRewardTableEntry[]
  raw: Record<string, unknown>
}

export interface FtbQuestSaveResult {
  baseline?: string
  written: string[]
  removed: string[]
  diagnostics: FtbQuestDiagnostic[]
}

export interface ModpackContentImportResult {
  items: ModpackContentItem[]
  copiedFiles: number
}

export interface ModpackContentDownloadInput {
  kind: ModpackContentKind
  scope?: ModpackContentScope
  url: string
  targetPath?: string
  extract?: boolean
}

export interface ModpackContentDownloadResult {
  item: ModpackContentItem
  downloadedBytes: number
  extractedFiles?: number
}

export interface ModpackKeybindConflict {
  key: string
  bindings: string[]
}

export interface ModpackKeybindState {
  path: string
  bindings: Record<string, string>
  conflicts: ModpackKeybindConflict[]
}

export interface ModpackProviderInfo {
  id: 'modrinth' | 'curseforge'
  label: string
  configured: boolean
  supportsDependencies: boolean
}

export type ModpackSearchProvider = 'modrinth' | 'curseforge' | 'mcmod'

export interface ModpackSearchHit {
  provider: ModpackSearchProvider
  projectId: string
  slug: string
  name: string
  summary: string
  projectUrl: string
  downloads: number
  clientSide: 'client' | 'server' | 'both' | 'unknown'
  serverSide: 'client' | 'server' | 'both' | 'unknown'
  iconUrl?: string
  updatedAt?: string
  createdAt?: string
  author?: string
}

export type ModpackCatalogSort = 'downloads' | 'newest' | 'updated'
export type ModpackCatalogCategory = 'optimization' | 'utility' | 'technology' | 'magic' | 'adventure' | 'worldgen' | 'decoration' | 'library'
export interface ModpackCatalogSearch {
  offset: number
  sort?: ModpackCatalogSort
  category?: ModpackCatalogCategory
  refresh?: boolean
}

export interface ModpackCatalogProject {
  name: string
  projectUrl: string
  description?: string
  descriptionFormat?: 'markdown' | 'html'
  summary?: string
  license?: string
}

export interface ModpackCatalogSelection {
  provider: 'modrinth' | 'curseforge'
  projectId: string
  versionId: string
  projectPath?: string
}

export interface ModpackCatalogPlan {
  catalogPlanId?: string
  root: string
  entries: Array<{ id: string; provider: 'modrinth' | 'curseforge'; projectId: string; name: string; version?: string; versionId?: string; status: 'installed' | 'new' | 'update' | 'unresolved'; bytes?: number }>
  relationships: Array<{ from: string; to: string; kind: 'required' | 'optional' | 'incompatible' | 'embedded' }>
  issues: string[]
}

export interface ModpackSearchResponse {
  provider: ModpackSearchProvider
  total: number
  hits: ModpackSearchHit[]
  error?: string
  stale?: boolean
}

export interface ModpackFileOption {
  provider: 'modrinth' | 'curseforge'
  projectId: string
  versionId: string
  versionName: string
  filename: string
  side: 'client' | 'server' | 'both' | 'unknown'
  size?: number
  publishedAt?: string
  channel?: 'release' | 'beta' | 'alpha'
}

export type ModpackMigrationStatus = 'compatible' | 'replacement' | 'source-port' | 'missing' | 'unknown'
export type ModpackMigrationContentStatus = 'compatible' | 'review' | 'blocked'

export interface ModpackMigrationCandidate {
  provider: 'modrinth' | 'curseforge'
  projectId: string
  versionId: string
  versionName: string
  fileName: string
  name: string
  side: ModpackModuleSide
  relation: 'same-project' | 'search-candidate' | 'mcmod-alias'
  confidence: 'exact' | 'candidate'
}

export interface ModpackMigrationJarEvidence {
  sha1: string
  sha512: string
  loader: JavaLoaderKind
  classCount: number
  packages: string[]
  dependencies: Array<{ modId?: string; provider?: 'modrinth' | 'curseforge'; projectId?: string; versionId?: string; kind: 'required' | 'optional' | 'incompatible' | 'embedded' }>
  warnings: string[]
}

export interface ModpackMigrationModAssessment {
  id: string
  sourceFileName: string
  sourceName: string
  sourceVersion: string
  sourceSha256: string
  sourceSize: number
  sourceJar?: ModpackMigrationJarEvidence
  sourceProvider?: 'modrinth' | 'curseforge' | 'mcmod'
  sourceProjectId?: string
  sourceModIds?: string[]
  sourceUrl?: string
  sourceLicense?: string
  identityEvidence: 'lock' | 'hash' | 'metadata' | 'mcmod' | 'unknown'
  mcmodMatches?: McmodSearchResult[]
  status: ModpackMigrationStatus
  reason: string
  compatible?: ModpackMigrationCandidate
  alternatives: ModpackMigrationCandidate[]
}

export interface ModpackMigrationModuleAssessment {
  id: string
  name: string
  namespace: string
  path: string
  status: 'source-port'
  reason: string
}

export interface ModpackMigrationContentAssessment {
  kind: ModpackContentKind
  count: number
  paths: string[]
  status: ModpackMigrationContentStatus
  reason: string
  copyByDefault: boolean
}

export interface ModpackMigrationAssessment {
  source: Pick<ProjectInfo, 'loader' | 'minecraftVersion' | 'loaderVersion'>
  target: LoaderVersionOption
  direction: 'upgrade' | 'downgrade' | 'loader-change'
  mods: ModpackMigrationModAssessment[]
  modules: ModpackMigrationModuleAssessment[]
  content: ModpackMigrationContentAssessment[]
  summary: Record<ModpackMigrationStatus, number>
  warnings: string[]
}

export interface ModpackMigrationProgress {
  phase: 'inventory' | 'identifying' | 'content' | 'complete'
  completed: number
  total: number
  message: string
}

export type ModpackMigrationModDecision =
  | { modId: string; action: 'use-compatible'; candidate: ModpackMigrationCandidate }
  | { modId: string; action: 'use-replacement'; candidate: ModpackMigrationCandidate }
  | { modId: string; action: 'manual-file'; filePath: string }
  | { modId: string; action: 'create-compat-module' }
  | { modId: string; action: 'defer' }
  | { modId: string; action: 'remove' }

export interface ModpackMigrationModuleDecision {
  moduleId: string
  action: 'port-source' | 'remove'
}

export interface ModpackMigrationContentDecision {
  kind: ModpackContentKind
  action: 'copy' | 'exclude'
}

export interface ModpackMigrationCreateInput {
  loader: JavaLoaderKind
  minecraftVersion: string
  mode?: ModpackMigrationMode
  mods: ModpackMigrationModDecision[]
  modules: ModpackMigrationModuleDecision[]
  content: ModpackMigrationContentDecision[]
}

export type ModpackMigrationMode = 'backup' | 'direct'
export type ModpackMigrationProjectStatus = 'complete' | 'incomplete'

export interface ModpackMigrationRecord {
  id: string
  mode: ModpackMigrationMode
  status: ModpackMigrationProjectStatus | 'undone'
  source: Pick<ProjectInfo, 'loader' | 'minecraftVersion' | 'loaderVersion'>
  target: Pick<ProjectInfo, 'loader' | 'minecraftVersion' | 'loaderVersion'>
  sourceSnapshotId?: string
  preUndoSnapshotId?: string
  reportPath: string
  deferred: string[]
  createdAt: string
  completedAt: string
  undoneAt?: string
}

export interface ModpackMigrationManualFile {
  filePath: string
  fileName: string
  displayName: string
  version: string
  loader: JavaLoaderKind
  modIds: string[]
  sha256: string
  warnings: string[]
}

export interface ModpackMigrationCreateResult {
  project: ProjectInfo
  migrationId: string
  mode: ModpackMigrationMode
  status: ModpackMigrationProjectStatus
  sourceSnapshotId?: string
  canUndo: boolean
  reportPath: string
  installed: string[]
  manualFiles: string[]
  removed: string[]
  deferred: string[]
  portedModules: string[]
  copiedContent: string[]
  warnings: string[]
}

export interface ModpackMigrationUndoResult {
  migration: ModpackMigrationRecord
  restoredProject: ProjectInfo
  preUndoSnapshot: SnapshotInfo
}

export interface ProjectMigrationInput {
  loader: LoaderKind
  minecraftVersion: string
}

export interface ProjectMigrationPreview {
  source: Pick<ProjectInfo, 'loader' | 'minecraftVersion'>
  target: LoaderVersionOption
  automaticChanges: string[]
  warnings: string[]
  blockers: string[]
}

export interface ProjectMigrationResult {
  project: ProjectInfo
  snapshot: SnapshotInfo
  reportPath: string
  changedFiles: string[]
  warnings: string[]
}

export type ExistingProjectKind = 'complete' | 'partial' | 'api-docs' | 'modpack'

export interface ExistingModpackAnalysis {
  blockedReason?: string
  format: ModpackImportFormat
  layout: ModpackLayout
  loaderVersion?: string
  modCount: number
  overrideCount: number
  unresolvedDependencyCount: number
}

export interface AdoptionProgress {
  id: string
  phase: 'checking' | 'scanning' | 'copying' | 'finishing'
  files?: number
  totalFiles?: number
  bytes?: number
  totalBytes?: number
}

export interface ExistingProjectAnalysis {
  copyPreview?: {files:number; bytes:number}
  minecraftVersions?: string[]
  loaders?: JavaLoaderKind[]
  studio?: { id: string; name: string; pluginId: string; available: boolean }
  sourcePath: string
  sourceName: string
  kind: ExistingProjectKind
  fileCount: number
  sourceFileCount: number
  documentCount: number
  detectedFiles: string[]
  reasons: string[]
  inferred: Omit<ProjectCreateInput, 'loader'> & { namespace: string; loader?: ProjectCreateInput['loader'] }
  modpack?: ExistingModpackAnalysis
}

export type ExistingProjectInspection = ExistingProjectAnalysis | {
  existingProject: ProjectInfo
  archive: boolean
}

export interface ExistingProjectInspectionProgress {
  phase: 'extracting' | 'analyzing'
  sourceName: string
  percent?: number
}

export interface ExistingProjectAdoptInput extends ProjectCreateInput {
  adoptionId?: string
  sourcePath: string
  namespace: string
}

export interface FileNode {
  name: string
  path: string
  type: 'file' | 'directory'
  children?: FileNode[]
}

export interface ProjectImageAsset {
  path: string
  size: number
}

export interface AiAttachment {
  id: string
  name: string
  path: string
  size: number
  isImage: boolean
  isDirectory?: boolean
  /** Generated from the validated local attachment, never trusted from input. */
  diagnosticSummary?: string
}

/** 从整合包 mod jar 提取出的物品图标。动画贴图为纵向精灵图，渲染端按帧裁剪并播放。 */
export interface FtbQuestIconResult {
  modelPreview?: { elements: unknown[]; display: Record<string, unknown>; textures: Record<string, string> }
  quality?: 'resolved' | 'approximate'
  reason?: string
  sources?: string[]
  url: string
  frameWidth: number
  frameHeight: number
  frameCount: number
  frametimeMs: number
  animated: boolean
}

export interface FtbQuestIconInspection {
  icon: FtbQuestIconResult | null
  reason: string
  sources: string[]
  generation: number
}

/** 任务节点形状的三层贴图。 */
export interface FtbQuestShapeSet {
  shape: string
  background: string
  outline: string
}

/** Structured user-turn data retained for edit, resend, and context rebuilds. */
export interface AiTurnReplay {
  prompt: string
  attachments?: AiAttachment[]
}

export type AiAttachmentSelectionKind = 'files' | 'directory'

export type PipelineStage = 'planning' | 'writing' | 'checking' | 'building' | 'complete' | 'error'

/**
 * Retained so feature-plugin hosts keep passing a stable value; the product now
 * has a single UI surface. Read it as "not simplified", never as a mode switch.
 */
export type UiMode = 'advanced'

export type BeginnerTaskState = 'idle' | 'working' | 'success' | 'error'

export interface PipelineEvent {
  timing?: import('./aiRunTiming').AiRunTiming
  /** Files changed during this completed turn; empty for an ordinary reply. */
  changedFiles?: string[]
  notice?: AiNotice
  id: string
  sessionId?: string
  projectPath?: string
  runId?: string
  conversationId?: string
  generation?: number
  turnId?: string
  sequence?: number
  eventId?: string
  /** Backend that actually produced this event. */
  backend?: CodingBackend
  stage: PipelineStage
  title: string
  detail: string
  time: string
  status: 'running' | 'success' | 'warning' | 'error'
  /** Error-like progress can be recoverable and should remain inside steps. */
  terminal?: boolean
  recoverable?: boolean
  todo?: Array<{ id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }>
}

export interface PreflightResult {
  success: boolean
  summary: string
  logs: string[]
  reportPath?: string
}

export interface SnapshotInfo {
  id: string
  label: string
  createdAt: string
  fileCount: number
}

export interface SnapshotBatchDeleteResult {
  deletedIds: string[]
  failed: { id: string; message: string }[]
  snapshots: SnapshotInfo[]
}

export interface SnapshotStorageInfo {
  projectPath: string
  snapshotCount: number
  logicalBytes: number
  uniqueBytes: number
  incomplete: boolean
  warning: boolean
}

export interface SnapshotRestoreResult {
  snapshot: SnapshotInfo
  backup: SnapshotInfo
  project: ProjectInfo
}

export interface AiRecoveryRequest {
  requestId: string
  snapshotId: string
  contextRevision: number
  automatic: boolean
}

export interface AiRecoveryInfo {
  pending: boolean
  snapshot: SnapshotInfo | null
  sessionId?: string
  /** Workbench conversation the interrupted task belongs to. */
  conversationId?: string
  /** Backend that last owned the unified recovery checkpoint. */
  backend?: CodingBackend
  /** Monotonic unified-context revision. */
  contextRevision?: number
  lifecycle?: 'running' | 'waiting_retry' | 'repairing' | 'action_required' | 'paused'
  retry?: {
    category: 'rate-limit' | 'server' | 'connection' | 'no-output' | 'compatibility' | 'process' | 'policy' | 'action-required' | 'cancelled'
    attempt: number
    message: string
    nextAttemptAt?: string
  }
}

export interface BeginnerTaskStatus {
  state: BeginnerTaskState
  label: string
  detail: string
}

export type BeginnerCodexStage = 'checking' | 'downloading' | 'verifying' | 'configuring' | 'ready' | 'error'

export interface BeginnerCodexProgress {
  conversationId?: string
  stage: BeginnerCodexStage
  title: string
  detail: string
  status: 'running' | 'success' | 'warning' | 'error'
  projectPath?: string
}

export interface BeginnerCodexPreparationResult {
  ready: boolean
  version: string
  configChanged: boolean
  configSource: 'device' | 'local-settings'
}

export type DeviceConnectionStatus = 'disconnected' | 'authorizing' | 'connected' | 'error'
export type DeviceKeyStatus = 'ACTIVE' | 'FROZEN'

export interface DeviceConnectionState extends AccountAppearance {
  modelCatalogRevision?: number
  account?: string
  status: DeviceConnectionStatus
  configured: boolean
  provider?: 'custom'
  providerId?: string
  billing?: 'quota' | 'free' | 'custom'
  model?: string
  siteUrl?: string
  username?: string
  balanceCents?: string
  walletBalanceCents?: string
  balanceCheckedAt?: string
  keyStatus?: DeviceKeyStatus
  frozenReason?: string | null
  checkedAt?: string
  expiresAt?: string
  message?: string
}

export type RemoteConnectionStatus = 'disabled' | 'disconnected' | 'connecting' | 'authenticating' | 'ready' | 'backoff' | 'error'

export interface RemoteConnectionState {
  status: RemoteConnectionStatus
  enabled: boolean
  endpoint?: string
  deviceId?: string
  protocolVersion?: number
  activeRequestId?: string
  lastError?: string
  reconnectAt?: string
}

/** 外部 MCP 接入桥（--mcp-bridge）的运行状态，供设置页开关展示。 */
export interface McpBridgeState {
  clientConfig?: string
  error?: string
  /** 用户偏好：是否允许外部 MCP 客户端接入。 */
  enabled: boolean
  /** 桥接服务当前是否正在监听。 */
  running: boolean
  /** 桥接绑定的项目路径（未运行时为 null）。 */
  projectPath: string | null
  projectName: string | null
  /** mcp-config.json 的位置，外部 MCP 客户端从这里读取接入配置。 */
  mcpConfigPath: string | null
  startedAt: string | null
}

export interface AppVersionCheckResult {
  currentVersion: string
  latestVersion: string
  updateAvailable: boolean
  currentChannel: 'stable' | 'beta'
  targetChannel: 'stable' | 'beta'
  downloadUrl?: string
  feedUrl?: string
  signedRelease?: import('./releaseCatalog').AppRelease
  upgradeToStable20?: boolean
  reinstallVersion?: string
}

export type AppUpdatePhase = 'idle' | 'checking' | 'up-to-date' | 'available' | 'downloading' | 'downloaded' | 'installing' | 'error'

export interface AppUpdateState {
  phase: AppUpdatePhase
  upgradeToStable20?: boolean
  operation?: 'update' | 'reinstall'
  installAfterDownload?: boolean
  currentVersion: string
  latestVersion?: string
  targetChannel?: 'stable' | 'beta'
  downloadedBytes?: number
  totalBytes?: number
  bytesPerSecond?: number
  message?: string
}

export interface DeviceUsage extends AccountAppearance {
  keyStatus: DeviceKeyStatus
  frozenReason: string | null
  balanceCents: string
  usedQuota: string
  remainQuota: string
  billedCentsTotal: string
  lastSeenUsedQuota: string
  quotaSyncedAt: string | null
  checkedAt: string
}

export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'ultra'
export type BeginnerReasoningLevel = ReasoningEffort
export type AiExecutionProfile = 'standard' | 'beginner-unlimited'
export type ExternalAgentKind = 'codex'
export type CodingBackend = 'quota' | ExternalAgentKind
export type ExternalAgentProvider = ExternalAgentKind

export interface ExternalAgentConfiguration {
  executable?: string
  mode?: 'local' | 'hosted'
  baseUrl?: string
  model?: string
  /** Actual runtime context limits keyed by exact model ID; absent means registry lookup. */
  modelContextWindows?: Record<string, number>
  /** Capacities the endpoint advertised on its model list; refreshed on every scan, never user-typed. */
  declaredModelContextWindows?: Record<string, number>
  /** Output ceilings the endpoint advertised, keyed by exact model ID. */
  declaredModelContextOutputTokens?: Record<string, number>
  declaredModelContextInputTokens?: Record<string, number>
  /** Monotonic identity of the saved endpoint/credential, used to reject late scan results. */
  connectionRevision?: number
  /** Independent auto-compaction overrides; absent means automatic calculation. */
  modelAutoCompactTokenLimits?: Record<string, number>
  reasoningEffortOptions?: Record<string, ReasoningEffort[]>
  reasoningEffort?: ReasoningEffort
  apiKey?: string
  /** Save input only: remove the previous connection's encrypted credential. */
  clearApiKey?: boolean
  hasStoredKey?: boolean
}

/**
 * A saved custom API connection ("自定义 API" / Codex hosted mode).
 * Multiple profiles can coexist; the active one is mirrored into
 * `AgentSettings.externalAgents.codex` so existing consumers keep working.
 */
export interface CodexProfile {
  id: string
  name: string
  mode: 'hosted' | 'local'
  baseUrl: string
  model: string
  reasoningEffortOptions?: Record<string, ReasoningEffort[]>
  modelContextWindows?: Record<string, number>
  declaredModelContextWindows?: Record<string, number>
  declaredModelContextInputTokens?: Record<string, number>
  declaredModelContextOutputTokens?: Record<string, number>
  modelAutoCompactTokenLimits?: Record<string, number>
  reasoningEffort?: ReasoningEffort
}

/** A profile as returned to the renderer: never includes the plaintext key. */
export interface CodexProfileSummary extends CodexProfile {
  hasStoredKey: boolean
}

/** A profile submitted from the renderer; `apiKey` is optional (blank = keep stored key). */
export interface CodexProfileInput extends CodexProfile {
  apiKey?: string
  clearApiKey?: boolean
}

/** Why a connection probe failed. Kept separate from `error` because the IPC layer
 *  rewrites `error` into a generic sentence for end users. */
export type CodexConnectionFailureKind =
  | 'credential-required'
  | 'network'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'rate-limit'
  | 'server'
  | 'client'
  | 'invalid-payload'

export interface CodexConnectionTestResult {
  ok: boolean
  baseUrl: string
  models: string[]
  latencyMs: number
  /** HTTP status of the answer that ended the probe, when the host answered at all. */
  httpStatus?: number
  failureKind?: CodexConnectionFailureKind
  /** Underlying network error code (ECONNREFUSED, ENOTFOUND, CERT_HAS_EXPIRED, ...). */
  failureCode?: string
  error?: string
}

export interface BeginnerAiPreferences {
  model: string
  account?: string
  group?: string
  billing?: 'quota' | 'free'
  reasoningLevel: BeginnerReasoningLevel
  fastMode: boolean
  /** Manual runtime context limits for exact model IDs on the active route. */
  modelContextWindows?: Record<string, number>
  /** Independent auto-compaction overrides for exact model IDs on this route. */
  modelAutoCompactTokenLimits?: Record<string, number>
  reasoningEffortOptions?: Record<string, ReasoningEffort[]>
}

export interface JavaPreferences {
  game: string
  build: string
  tools: string
}

export interface AgentSettings {
  smartWorkflow?: boolean
  workbenchModelMode?: import('./smartWorkflow').WorkbenchModelMode
  workbenchTier?: import('./smartWorkflow').WorkbenchTier
  workbenchManagedExplicit?: boolean
  inspirationManagedTier?: import('./smartWorkflow').WorkbenchTier | null
  codingBackend: CodingBackend
  /** Unset allows automatic installation on both desktop AI surfaces. */
  allowAutomaticFeatureInstall?: boolean | 'beginner'
  /** Permits automatic context compaction beyond the standard 256K budget. */
  allowLongerContext?: boolean
  /** Historical storage key; applies to both workbench engines, never inspiration or external terminals. */
  codexApprovalMode?: import('./agentApproval').AgentApprovalMode
  externalAgents?: Partial<Record<ExternalAgentKind, ExternalAgentConfiguration>>
  /** Saved custom API connection profiles (multi-slot). */
  codexProfiles?: CodexProfile[]
  /** Which profile is currently mirrored into `externalAgents.codex`. */
  activeCodexProfileId?: string | null
  /** @deprecated Legacy storage compatibility; builds use the managed automatic policy. */
  allowBuildScriptChanges: boolean
  /** @deprecated Legacy storage compatibility; not an effective runtime preference. */
  preferLocalGradle: boolean
  gradleExecutable?: string
  gradleDownloadSource: 'auto' | 'china' | 'official'
  networkProxyUrl?: string
  javaPreferences: JavaPreferences
  darkMode: boolean
  themePreset?: import('./appTheme').ThemePreset
  fontScale?: number
  customThemeColors?: import('./appTheme').CustomThemeColors
  background?: import('./appTheme').AppBackground
  closeBehavior: 'ask' | 'tray' | 'quit'
  notificationsEnabled: boolean
}

export interface DetectedJavaHome {
  home: string
  major: number
}

export interface JavaProbeOutcome {
  valid: boolean
  major: number
}

export interface ExternalAgentStatus {
  kind: ExternalAgentKind
  label: string
  installed: boolean
  executable: string
  version?: string
  compatible?: boolean
  detail: string
}

export interface LocalCodexScan {
  status: ExternalAgentStatus
  home: string
  model: string
  baseUrl?: string
  hasApiKey: boolean
  contextWindow?: number
  autoCompactTokenLimit?: number
  reasoningEffort?: string
  models: string[]
  /** Safe default candidate; absent when the directory only contains unusable endpoints. */
  defaultModel?: string
  modelsError?: string
}

export interface ExternalAgentProviderSetup {
  kind: ExternalAgentProvider
  executable?: string
  configPath?: string
  detail: string
  settings?: AgentSettings
}

export interface AiModelInfo {
  codexProfileId?: string
  policyDisplay?: boolean
  id: string
  name?: string
  family?: string
  description?: string
  recommended?: boolean
  optionKey?: string
  account?: string
  group?: string | null
  groupLabel?: string
  routeCurrent?: boolean
  modelEvidence?: 'verified' | 'unknown'
  /** Last successful website catalog used by this route. Null means the timestamp is unavailable. */
  cachedCatalogUpdatedAt?: string | null
  billing?: 'quota' | 'free'
  available?: boolean
  unavailableReason?: string
  providerLabel?: string
  ownedBy?: string
  reasoning?: ModelReasoningCapabilities
  /** Explicit provider statement about function calling. Absent means the provider did not say. */
  toolCalling?: boolean
  /** Embedding, rerank, speech or moderation endpoints listed in a model catalog; not usable as an agent. */
  nonChat?: boolean
  /** Context window the provider advertises in its catalog. Absent means the provider states none. */
  declaredContextWindow?: number
  /** Maximum output tokens the provider advertises in its catalog. */
  declaredMaxOutputTokens?: number
  declaredMaxInputTokens?: number
}

export interface ModelReasoningCapabilities {
  efforts: ReasoningEffort[]
  controls: Array<'effort' | 'toggle' | 'budget_tokens'>
  source: 'provider' | 'registry' | 'unknown'
  supported?: boolean
  defaultEffort?: ReasoningEffort
  budgetTokens?: { min: number; max: number }
}

export interface McmodSearchResult {
  projectId: string
  name: string
  summary: string
  pageUrl: string
  iconUrl?: string
  englishName?: string
}

export interface McmodFileInfo {
  fileId: string
  projectId: string
  fileKey: string
  filename: string
  minecraftVersion: string
  loaders: string[]
  sha256: string
  size?: number
}

export interface McmodManualRequirement {
  request: string
  reason: string
  matches: McmodSearchResult[]
}

export interface McmodCaptchaChallenge {
  sessionId: string
  file: McmodFileInfo
  captchaDataUrl: string
  attemptsRemaining: number
  expiresAt: string
}

export interface McmodDownloadResult {
  success: boolean
  message: string
  attemptsRemaining: number
  captchaDataUrl?: string
  fileName?: string
  sha256?: string
  filePath?: string
}

export interface GradleInstallation {
  path: string
  version?: string
}

export interface RecentReplyRate {
  count: number
  tps: number | null
}

export interface AiTokenUsage {
  inputTokens?: number
  cachedInputTokens?: number
  outputTokens?: number
  contextWindow?: number
  /** Size of the active input including cached input, not cumulative billing. */
  contextTokens?: number
  cumulative?: boolean
  model?: string
  backend?: CodingBackend
  contextWindowSource?: 'configuration' | 'runtime'
}

export interface AiNotice {
  /** Stable within one user run; used only for display aggregation. */
  key: string
  detail: string
  occurrences?: number
}

export interface AiOutputEvent {
  timing?: import('./aiRunTiming').AiRunTiming
  inspirationArtifact?: import('./inspirationSubmission').InspirationArtifact
  activity?: import('./aiActivity').AiActivity
  inspirationFeatures?: import('./inspirationFeatures').InspirationFeatures
  notice?: AiNotice
  kind: 'start' | 'stream-start' | 'delta' | 'response' | 'answer' | 'retry' | 'tool' | 'warning' | 'error' | 'usage' | 'reasoning'
  reasoning?: AiReasoningUpdate
  content: string
  time: string
  sessionId?: string
  projectPath?: string
  runId?: string
  /** Durable conversation routing. Events without these fields are legacy-only. */
  conversationId?: string
  generation?: number
  turnId?: string
  /** Monotonic within one conversation generation; used for replay and dedupe. */
  sequence?: number
  eventId?: string
  /** Stable provider item identity. Deltas for one item may update its projection. */
  itemId?: string
  /** Stable stream identity used to merge only the active streaming item. */
  streamId?: string
  /** Backend that actually produced this event. */
  backend?: CodingBackend
  /** Latest CLI-reported token usage; lets the workbench show context occupancy. */
  usage?: AiTokenUsage
  /** Only terminal failures should become the workbench's red error state. */
  terminal?: boolean
  recoverable?: boolean
}

export type AiReasoningUpdate =
  | { phase: 'start' }
  | { phase: 'delta'; channel: 'summary' | 'text'; index: number }
  | { phase: 'completed'; summary: string[]; text: string[] }

export interface AgentReasoningContent { summary: string[]; text: string[] }

export interface InspirationChatMessage {
  timing?: import('./aiRunTiming').AiRunTiming
  projectMoveNotice?: boolean
  /** Native text identity; progress never becomes a tool receipt. */
  itemId?: string
  streamId?: string
  phase?: 'commentary' | 'final_answer'
  activity?: import('./aiActivity').AiActivity
  inspirationArtifact?: import('./inspirationSubmission').InspirationArtifact
  /** Host-authored onboarding dialogue, never an upstream model completion. */
  onboarding?: { speaker: 'moko' | 'model'; character: 'sol' | 'deepseek' | 'other'; complete: boolean; advanced?: boolean }
  /** Selection snapshot for this turn; history never adopts later capability choices. */
  inspirationFeatures?: import('./inspirationFeatures').InspirationFeatures
  generation?: number
  promptEdit?: string
  usage?: AiTokenUsage
  notice?: AiNotice
  role: 'user' | 'assistant'
  kind?: 'tool' | 'reasoning'
  reasoning?: AgentReasoningContent
  reasoningCompleted?: boolean
  id?: string
  time?: string
  sessionId?: string
  turnId?: string
  sequence?: number
  content: string
  status?: 'streaming' | 'completed' | 'warning' | 'error' | 'cancelled'
  dedupeKey?: string
  replay?: AiTurnReplay
  /** Only the completed answer for a turn can be sent to the workbench. */
  isFinal?: boolean
}

export type AiSurface = 'workspace' | 'inspiration'

export type ConversationEventKind = 'user' | 'progress' | 'output' | 'system'

export interface ConversationEventRecord {
  eventId: string
  conversationId: string
  generation: number
  turnId: string
  runId?: string
  sequence: number
  kind: ConversationEventKind
  time: string
  payload: unknown
}

export interface ConversationNativeState {
  sessionId: string
  sessionHome?: string
  lastModmindTurnId?: string
  /** Native turn corresponding to the latest completed ModMind turn. */
  lastTurnId?: string
  updatedAt: string
}

export interface ConversationBranchPoint {
  conversationId: string
  generation: number
  turnId?: string
  nativeTurnId?: string
  boundary?: 'before' | 'through'
  sequence?: number
  nativeMode: 'native' | 'visible-history-rebuild'
}

export interface ConversationSummary {
  agentMode?: 'beginner'
  id: string
  surface: AiSurface
  title: string
  createdAt: string
  updatedAt: string
  generation: number
  pinned?: boolean
  titleSource?: 'ai' | 'manual' | 'local'
  archived?: boolean
  archiving?: boolean
  parent?: ConversationBranchPoint
}

export interface ConversationDocument extends ConversationSummary {
  schemaVersion: 2
  outgoingMove?: { id: string; target: string }
  projectMove?: { id: string; from: string; to: string; message: string; priorNotices?: Partial<Record<CodingBackend, string[]>>; delivered?: Partial<Record<CodingBackend, boolean>> }
  lastSequence: number
  checkpointSequence: number
  events: ConversationEventRecord[]
  /** Renderer-owned projection. Durable events remain the recovery authority. */
  view: { timeline?: unknown[]; messages?: InspirationChatMessage[] }
  native: Partial<Record<CodingBackend, ConversationNativeState>>
  nativeTurns: Record<string, Partial<Record<CodingBackend, string>>>
  /** First native attempt per user turn; nativeTurns retains the latest attempt. */
  nativeTurnStarts?: Record<string, Partial<Record<CodingBackend, string>>>
  /** A native fork is consumed once by the first turn on this branch. */
  nativeForkPending?: boolean
}

export interface ConversationCreateInput {
  agentMode?: 'beginner'
  id?: string
  surface: AiSurface
  title?: string
  titleSource?: ConversationSummary['titleSource']
  view?: ConversationDocument['view']
}

export interface ConversationTurnAnchor { id: string; offset: number }
export interface ConversationTurnPreview { id: string; title: string; excerpt: string }

export interface ConversationHistoryPageInput {
  includeTurnOutline?: boolean
  before?: number
  after?: number
  limit?: number
  token?: string
  generation?: number
}

export interface ConversationHistoryPage {
  document: ConversationDocument
  items: unknown[]
  start: number
  end: number
  total: number
  token: string
  nextBefore: number | null
  /** User turns before start. The renderer derives the editable tail from its live timeline. */
  turnOutline?: ConversationTurnAnchor[]
  /** Bounded dialogue from rows before the visible window, for provider fallback. */
  dialoguePrefix?: string
  writeResult?: WorkbenchDataWriteResult
}

export interface ConversationForkInput {
  sourceConversationId: string
  /** For a paged workbench: the host retains the entire prefix, including unloaded rows. */
  historyItemId?: string
  id?: string
  title?: string
  beforeTurnId?: string
  throughTurnId?: string
  throughSequence?: number
  view: ConversationDocument['view']
  /** Backend selected for the first turn on the branch. */
  backend?: CodingBackend
}

export interface ConversationEventsPage {
  conversationId: string
  generation: number
  checkpointSequence: number
  events: ConversationEventRecord[]
  nextSequence: number | null
}

export interface ActiveTurnInput {
  text: string
  attachments?: AiAttachment[]
  expectedTurnId?: string
}

export interface WorkbenchQueuedTurn {
  /** Captured by the main process from the owning run. */
  route?: Pick<AiCreateCodeOptions, 'workbenchPhase' | 'modelSelection' | 'workbenchFeatures' | 'managedTier'> & { backend: CodingBackend; profile: AiExecutionProfile }
  id: string
  text: string
  attachments?: AiAttachment[]
  status?: 'waiting' | 'sending' | 'paused'
  detail?: string
}

export interface AiCreateCodeOptions {
  managedTier?: import('./smartWorkflow').WorkbenchTier
  requestId?: string
  displayPrompt?: string
  draftRequest?: { message: string; initialize: boolean }
  captureRequest?: string
  preparedPaidRoute?: import('./aiSelection').PaidTaskRoute
  /** Current user utterance for routing, separate from fallback conversation history. */
  routingRequest?: string
  /** Fixed host guidance for the first inspiration exchange and its retries. */
  onboarding?: 'moko-inspiration'
  /** Optional goal/task labels chosen during onboarding to keep the first reply contextual. */
  onboardingContext?: { goalName?: string; taskName?: string }
  /** Conversation guidance, not a separate execution lane or permission mode. */
  agentMode?: 'beginner'
  modelSelection?: import('./aiSelection').AiModelSelection
  inspirationFeatures?: import('./inspirationFeatures').InspirationFeatures
  workbenchFeatures?: import('./workbenchFeatures').WorkbenchFeatures
  surface?: AiSurface
  /** Read-only inspiration policy inside the existing workspace conversation. */
  workbenchPhase?: 'discussion'
  sessionScope?: string
  resumeSession?: boolean
  /** Unwrapped inspiration question used for per-turn latency policy. */
  inspirationQuestion?: string
  /** Allows an independently opened workbench to bind a task to its project. */
  projectPath?: string
  /** Original request used if a persisted CLI session is no longer available. */
  fallbackPrompt?: string
  /** Internal identity shared by all retry attempts of one AI run. */
  runId?: string
  /** Required by current renderers; optional only for legacy IPC callers. */
  conversationId?: string
  generation?: number
  turnId?: string
  /** Pending native branch operation created by edit/rewind. */
  forkFrom?: { sessionId: string; lastTurnId?: string; beforeTurnId?: string; nativeMode: 'native' | 'visible-history-rebuild' }
}

export interface AiProjectRun {
  runId: string
  projectPath: string
  conversationId?: string
  generation?: number
  turnId?: string
  sessionId?: string
  startedAt: string
  surface: AiSurface
  backend: CodingBackend
  access: 'read' | 'write'
  status: 'queued' | 'running' | 'approval' | 'stopping'
}

export interface AiProjectTaskState {
  revision?: number
  runs?: AiProjectRun[]
  externalTodo?: PipelineEvent['todo']
  codingSessionId?: string
  /** Stable start time of the active workspace run, including pre-session setup. */
  startedAt?: string
  /** Workbench conversation owning the active task, parsed from its session scope. */
  activeConversationId?: string
  /** Backend of the currently running workspace process. */
  backend?: CodingBackend
  readOnlyTaskCount: number
}

export interface WorkbenchDataReadResult {
  status: 'ok' | 'missing' | 'unavailable'
  content?: string
  revision: number
  source: 'project-store' | 'user-mirror' | 'legacy' | 'tombstone' | 'none'
  recovered?: boolean
  warning?: string
  message?: string
}

export interface WorkbenchDataWriteResult {
  revision: number
  bytes: number
  durability: 'redundant' | 'degraded'
  copies: {
    project: boolean
    mirror: boolean
    compatibility: boolean
  }
  warning?: string
}

export interface AiBackendSwitchResult {
  status: 'completed' | 'idle' | 'superseded' | 'rejected'
  backend: CodingBackend
  result?: CodingResult
  message?: string
  activeBackend?: CodingBackend
  activeSwitchId?: number
  activeReady?: boolean
}

export interface AiBackendReadyEvent {
  conversationId?: string
  backend: CodingBackend
  projectPath: string
  switchId?: number
}

export interface AiCancellationResult {
  status: 'idle' | 'stopped' | 'timed_out'
  matched: number
  remaining: number
}

export interface AiPlan {
  itemEditorIds?: string[]
  summary: string
  tasks: string[]
  files: Array<{ path: string; purpose: string }>
  tests: string[]
  warnings: string[]
}

export interface CodingResult extends AiPlan {
  inspirationArtifact?: import('./inspirationSubmission').InspirationArtifact
  snapshot: SnapshotInfo
  changedFiles: string[]
  intent?: 'engineering' | 'informational'
  finalResponse?: string
  todo?: Array<{ id: string; title: string; status: 'pending' | 'in_progress' | 'completed' }>
  /** Set when this turn passed the stage review of a staged plan; the host may start the next stage. */
  stagedPlanAdvance?: { planId: string; stageId: string }
}

export interface DiagnosticPageSnapshot {
  view: string
  title: string
  url: string
  capturedAt: string
  html: string
  state?: Record<string, unknown>
}

export type SidebarViewId =
  | 'workspace'
  | 'item-editor'
  | 'sounds'
  | 'relationships'
  | 'modpack-content'
  | 'ftb-quests'
  | 'patchouli'
  | 'modpack-automation'
  | 'modpack-migration'
  | 'modpack-server'
  | 'modpack-mod-list'
  | 'third-party-mods'
  | 'modpack-manifest'
  | 'modpack-config'
  | 'modpack-scripts'
  | 'modpack-datapacks'
  | 'modpack-resourcepacks'
  | 'modpack-shaders'
  | 'modpack-ui'
  | 'modpack-worlds'
  | 'modpack-client'
  | 'modpack-server-content'
  | 'modpack-files'
  | 'inspiration'
  | 'project-knowledge'
  | 'image-studio'
  | 'blockbench'
  | 'minecraft'
  | 'mappings'
  | 'code'
  | 'build'
  | 'snapshots'
  | 'production'
  | 'settings'
  | 'features'
  | 'account'
  | 'plugins'
  | `plugin:${string}`
  | 'decompile'

export type DetachedWindowTarget = string

export interface DetachedWindowState {
  alwaysOnTop: boolean
}

export type DownloadActivityStatus = 'downloading' | 'completed' | 'failed' | 'cancelled'
export type TransferDirection = 'upload' | 'download' | 'sync'

export interface DownloadActivity {
  direction?: TransferDirection
  progressUnit?: 'bytes' | 'files'
  id: string
  label: string
  detail?: string
  status: DownloadActivityStatus
  retryable?: boolean
  cancellable?: boolean
  restartable?: boolean
  downloadedBytes: number
  totalBytes?: number
  startedAt: string
  updatedAt: string
  finishedAt?: string
  error?: string
}

export interface DownloadActivitySnapshot {
  activities: DownloadActivity[]
}

/**
 * A renderer-owned application dialog.  Main-process workflows use this
 * instead of Electron's native message box so that confirmations and notices
 * inherit ModMind's theme and keyboard/focus behavior.
 */
export interface AppDialogRequest {
  id: string
  kind: 'confirm' | 'info'
  title: string
  message: string
  detail?: string
  /** Short category shown above the subject, for example a submission kind. */
  subjectLabel?: string
  /** The item the dialog is about, shown once above a list of its entries. */
  subject?: string
  /** Ordered entries rendered as a numbered list instead of the detail text. */
  items?: string[]
  /** One closing line such as what happens after confirming. */
  note?: string
  confirmLabel?: string
  cancelLabel?: string
}

export interface ModMindApi {
  community: import('./community').CommunityApi
  developer: import('./developerWorkbench').DeveloperApi
  stagedPlans: import('./stagedPlanApi').StagedPlanApi
  skills: {
    list: () => Promise<import('./userSkills').UserSkill[]>
    read: (name: string) => Promise<import('./userSkills').UserSkillDocument>
    save: (input: import('./userSkills').UserSkillSaveInput) => Promise<import('./userSkills').UserSkillDocument>
    import: (kind: 'folder' | 'file') => Promise<import('./userSkills').UserSkillDocument | null>
    setEnabled: (name: string, enabled: boolean) => Promise<import('./userSkills').UserSkillDocument>
    remove: (name: string, revision: string) => Promise<void>
  }
  itemEditor: import('./itemEditor').ItemEditorApi
  resourcePacks: import('./resourcePack').ResourcePackApi
  serverPlugin: import('./serverPlugin').ServerPluginApi
  app: {
    getPlatformInfo: () => Readonly<import('./platform').RuntimePlatformInfo>
    getVersion: () => Promise<string>
    getChangelog: () => Promise<import('./appChangelog').AppChangelogSnapshot>
    markChangelogPresented: () => Promise<void>
    checkForUpdates: () => Promise<AppVersionCheckResult | null>
    getUpdateState: () => Promise<AppUpdateState>
    downloadUpdate: () => Promise<AppUpdateState>
    installUpdate: () => Promise<boolean>
    updateNow: () => Promise<AppUpdateState>
    reinstallLatest: (confirmed: true) => Promise<AppUpdateState | null>
    onUpdateState: (listener: (state: AppUpdateState) => void) => () => void
    onOpenSettings: (listener: () => void) => () => void
    onOpenView: (listener: (view: SidebarViewId) => void) => () => void
    onDialogRequest: (listener: (request: AppDialogRequest) => void) => () => void
    resolveDialog: (requestId: string, confirmed: boolean) => Promise<void>
    onCloseRequested: (listener: () => void) => () => void
    resolveClose: (choice: 'tray' | 'quit' | 'cancel', remember: boolean) => Promise<void>
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    getFullScreen: () => Promise<boolean>
    setFullScreen: (value: boolean) => Promise<void>
    onFullScreenChanged: (listener: (value: boolean) => void) => () => void
    close: () => Promise<void>
    openDetachedWindow: (target: DetachedWindowTarget, title: string) => Promise<DetachedWindowState>
    getDetachedWindowState: () => Promise<DetachedWindowState | null>
    setDetachedWindowAlwaysOnTop: (alwaysOnTop: boolean) => Promise<DetachedWindowState>
  }
  downloads: {
    list: () => Promise<DownloadActivitySnapshot>
    retry: (id: string) => Promise<DownloadActivitySnapshot>
    cancel: (id: string) => Promise<DownloadActivitySnapshot>
    restart: (id: string) => Promise<DownloadActivitySnapshot>
    dismiss: (id: string) => Promise<DownloadActivitySnapshot>
    clearFinished: () => Promise<DownloadActivitySnapshot>
    onChanged: (listener: (snapshot: DownloadActivitySnapshot) => void) => () => void
  }
  project: {
    getDirectory: () => Promise<string>
    chooseDirectory: () => Promise<string | null>
    resetDirectory: () => Promise<string>
    relocate: (projectPath: string) => Promise<ProjectInfo | null>
    relocateTo: (projectPath: string) => Promise<ProjectInfo | null>
    relink: (projectPath: string) => Promise<ProjectInfo | null>
    duplicate: (projectPath: string) => Promise<ProjectInfo | null>
    listLibrary: () => Promise<RecentProjectEntry[]>
    pinRecent: (projectPath: string, pinned: boolean) => Promise<void>
    checkLocation: (projectPath: string) => Promise<ProjectLocationCheck>
    exportBackup: (projectPath: string) => Promise<string | null>
    restoreBackup: () => Promise<ProjectInfo | null>
    listLoaderVersions: (refresh?: boolean) => Promise<LoaderVersionOption[]>
    create: (input: ProjectCreateInput) => Promise<ProjectInfo | null>
    createDraft: (message: string) => Promise<ProjectInfo>
    recordDraftMessage: (message: string, projectPath: string) => Promise<ProjectInfo>
    initializeDraft: (projectPath: string, backend?: AgentSettings['codingBackend'], modelSelection?: import('./aiSelection').AiModelSelection) => Promise<ProjectInfo>
    rename: (input: ProjectRenameInput) => Promise<ProjectInfo>
    open: () => Promise<ProjectInfo | null>
    openRecent: (projectPath: string) => Promise<ProjectInfo>
    listRecent: () => Promise<ProjectInfo[]>
    removeRecent: (projectPath: string) => Promise<ProjectInfo[]>
    deleteProject: (projectPath: string) => Promise<ProjectInfo[]>
    deleteProjectPermanent: (projectPath: string) => Promise<ProjectInfo[]>
    inspectExisting: (sourceType?: 'folder' | 'zip') => Promise<ExistingProjectInspection | null>
    onInspectionProgress: (listener: (progress: ExistingProjectInspectionProgress) => void) => () => void
    onAdoptionProgress: (listener: (progress: AdoptionProgress) => void) => () => void
    cancelAdoption: (id: string) => Promise<boolean>
    adoptExisting: (input: ExistingProjectAdoptInput) => Promise<ProjectInfo | null>
    current: () => Promise<ProjectInfo | null>
    listChildren: (projectPath: string, relative: string) => Promise<FileNode[]>
    listFiles: (projectPath?: string) => Promise<FileNode[]>
    listImageAssets: () => Promise<ProjectImageAsset[]>
    readImageAsset: (relativePath: string, projectPath?: string, rendition?: 'thumbnail' | 'preview') => Promise<string>
    readModelAsset: (relativePath: string, projectPath: string) => Promise<import('./projectModels').ProjectModelPreview>
    readFile: (relativePath: string, projectPath?: string) => Promise<string>
    writeFile: (relativePath: string, content: string, projectPath?: string) => Promise<void>
    /** Reads only ModMind-owned workbench data files under .modmind. */
    readWorkbenchData: (relativePath: string, projectPath?: string) => Promise<WorkbenchDataReadResult>
    /** Writes only ModMind-owned workbench data files under .modmind. */
    writeWorkbenchData: (relativePath: string, content: string, projectPath?: string) => Promise<WorkbenchDataWriteResult>
    createFile: (relativePath: string, content?: string, projectPath?: string) => Promise<ProjectFileMutationResult>
    createDirectory: (relativePath: string, projectPath?: string) => Promise<ProjectFileMutationResult>
    renamePath: (from: string, to: string, projectPath?: string) => Promise<ProjectFileMutationResult>
    deletePath: (relativePath: string, projectPath?: string) => Promise<void>
    deletePathPermanent: (relativePath: string, projectPath?: string) => Promise<void>
    /** Removes only ModMind-owned workbench data files under .modmind. */
    deleteWorkbenchData: (relativePath: string, projectPath?: string) => Promise<void>
    reveal: (relativePath?: string, projectPath?: string) => Promise<void>
    buildArtifacts: (projectPath: string) => Promise<import('./creationFeedback').BuildArtifactLink[]>
    fileLinkAction: (projectPath: string, target: import('./projectFileLinks').ProjectFileTarget, action: 'reveal' | 'menu') => Promise<void | 'unavailable'>
    hasExportArtifact: (projectPath?: string) => Promise<boolean>
    exportArtifact: (input?: { existing: true; projectPath: string }) => Promise<string | null>
    prepareIde: () => Promise<string[]>
    openIde: (projectPath?: string) => Promise<void>
    captureIdea: (prompt: string, projectPath?: string) => Promise<void>
    previewMigration: (input: ProjectMigrationInput) => Promise<ProjectMigrationPreview>
    migrate: (input: ProjectMigrationInput) => Promise<ProjectMigrationResult | null>
    onChanged: (listener: (project: ProjectInfo | null) => void) => () => void
  }
  modpack: {
    get: () => Promise<ModpackManifest>
    readModsManifest: () => Promise<ModpackManifest>
    refreshMods: () => Promise<ModpackManifest>
    resumeImport: () => Promise<ModpackManifest>
    cancelImport: () => Promise<void>
    importStatus: () => Promise<ModpackImportStatus | null>
    getServerPackManifest: () => Promise<ServerPackManifest | null>
    addServerPackMods: () => Promise<ServerPackManifest | null>
    removeServerPackMod: (fileName: string) => Promise<ServerPackManifest>
    exportServerPack: () => Promise<string | null>
    importMods: () => Promise<ModpackManifest>
    removeMod: (fileName: string) => Promise<ModpackManifest>
    createModule: (name: string) => Promise<ModpackManifest>
    importModule: (mode: 'copy' | 'link') => Promise<ModpackManifest | null>
    updateModuleSide: (namespace: string, side: ModpackModuleSide) => Promise<ModpackManifest>
    removeModule: (namespace: string) => Promise<ModpackManifest>
    openModule: (namespace: string) => Promise<ProjectInfo>
    sync: () => Promise<MinecraftRuntimeState>
    listContent: (refresh?: boolean) => Promise<ModpackContentInventory>
    configModIdentities: (projectPath: string) => Promise<import('./contentFileFilters').ModConfigIdentity[]>
    onModsChanged: (listener: (projectPath: string) => void) => () => void
    contentProjectPath: (contentPath: string) => Promise<string>
    importContent: (kind: ModpackContentKind, scope?: ModpackContentScope) => Promise<ModpackContentImportResult | null>
    downloadContent: (input: ModpackContentDownloadInput) => Promise<ModpackContentDownloadResult>
    removeContent: (id: string) => Promise<ModpackContentInventory>
    getKeybinds: () => Promise<ModpackKeybindState>
    readLock: () => Promise<unknown>
    auditLock: () => Promise<unknown>
    manageLock: (operation: 'inspect' | 'repair', projectPath: string) => Promise<import('./modpackLock').ModpackLockResult>
    providers: () => Promise<ModpackProviderInfo[]>
    recommendProviders: () => Promise<ModpackSearchResponse[]>
    recommendMcmod: () => Promise<McmodSearchResult[]>
    searchProviders: (query: string, providers?: Array<'modrinth' | 'curseforge'>, options?: ModpackCatalogSearch) => Promise<ModpackSearchResponse[]>
    providerDetails: (provider: 'modrinth' | 'curseforge', projectId: string) => Promise<ModpackCatalogProject>
    providerReleaseNotes: (provider: 'modrinth' | 'curseforge', projectId: string, versionId: string) => Promise<string>
    listProviderFiles: (provider: 'modrinth' | 'curseforge', projectId: string) => Promise<ModpackFileOption[]>
    installProviderFile: (provider: 'modrinth' | 'curseforge', projectId: string, versionId: string) => Promise<ModpackManifest>
    previewMigration: (input: Pick<ModpackMigrationCreateInput, 'loader' | 'minecraftVersion'>) => Promise<ModpackMigrationAssessment>
    selectMigrationJar: (input: Pick<ModpackMigrationCreateInput, 'loader' | 'minecraftVersion'>) => Promise<ModpackMigrationManualFile | null>
    createMigration: (input: ModpackMigrationCreateInput) => Promise<ModpackMigrationCreateResult | null>
    undoMigration: (migrationId: string) => Promise<ModpackMigrationUndoResult>
    migrationHistory: () => Promise<ModpackMigrationRecord[]>
    onMigrationProgress: (listener: (progress: ModpackMigrationProgress) => void) => () => void
    plan: (concept: unknown) => Promise<unknown>
    applyPlan: (plan: unknown) => Promise<unknown>
    readFtbQuestBook: (projectPath?: string) => Promise<FtbQuestBook>
    listFtbQuestBackups: (projectPath: string) => Promise<Array<{ id: string; createdAt: string; files: number }>>
    restoreFtbQuestBackup: (projectPath: string, id: string, baseline: string) => Promise<FtbQuestBook>
    ftbQuestIcon: (itemId: string | import('./ftbIcon').FtbIconDescriptor, projectPath?: string) => Promise<FtbQuestIconResult | null>
    inspectFtbQuestIcon: (input: unknown, projectPath: string, remote?: boolean) => Promise<FtbQuestIconInspection>
    refreshFtbQuestResources: (projectPath: string, input?: unknown) => Promise<void>
    /** 批量解析模组物品/流体显示名（zh_cn 优先，en_us 兜底）；原版命名空间由渲染端 CDN 处理。 */
    ftbQuestItemNames: (itemIds: string[], projectPath?: string) => Promise<Record<string, string>>
    ftbDependencyTexture: (projectPath?: string) => Promise<string | null>
    ftbQuestShapes: (projectPath?: string) => Promise<Record<string, FtbQuestShapeSet>>
    saveFtbQuestBook: (book: FtbQuestBook, projectPath?: string) => Promise<FtbQuestSaveResult>
    writeFtbQuest: (input: unknown) => Promise<string>
    writePatchouliBook: (input: unknown) => Promise<string[]>
    readPatchouliBooks: () => Promise<PatchouliBookInput[]>
    applyKeybindPreset: (input: unknown, allowConflicts?: boolean) => Promise<unknown>
    buildServerPack: (input: unknown) => Promise<unknown>
    installServerRuntime: (input: unknown) => Promise<unknown>
    verifyServerJoin: (input: unknown) => Promise<unknown>
    runServerScenario: (input: unknown) => Promise<unknown>
    pickScenarioJars: () => Promise<ServerFixtureJar[]>
    removeScenarioJar: (file: string) => Promise<ServerFixtureJar[]>
    getServerState: () => Promise<LocalServerState>
    startServer: (input: unknown) => Promise<LocalServerState>
    stopServer: () => Promise<LocalServerState>
    restartServer: (input: unknown) => Promise<LocalServerState>
    sendServerCommand: (command: string) => Promise<LocalServerState>
    onServerState: (listener: (state: LocalServerState) => void) => () => void
    onServerEvent: (listener: (event: LocalServerEvent) => void) => () => void
    listOptimizationProfiles: () => Promise<unknown>
    applyOptimizationProfile: (input: unknown) => Promise<unknown>
    listManualMods: () => Promise<McmodManualRequirement[]>
    searchMcmod: (query: string) => Promise<McmodSearchResult[]>
    listMcmodFiles: (projectId: string) => Promise<McmodFileInfo[]>
    beginMcmodDownload: (projectId: string, fileKey: string) => Promise<McmodCaptchaChallenge>
    refreshMcmodCaptcha: (sessionId: string) => Promise<McmodCaptchaChallenge>
    submitMcmodCaptcha: (sessionId: string, captcha: string) => Promise<McmodDownloadResult>
  }
  build: {
    preflight: (projectPath?: string) => Promise<PreflightResult>
    onProgress: (listener: (event: PipelineEvent) => void) => () => void
  }
  snapshots: {
    create: (label: string, projectPath?: string) => Promise<SnapshotInfo>
    list: (projectPath?: string) => Promise<SnapshotInfo[]>
    storage: (projectPath?: string) => Promise<SnapshotStorageInfo>
    onStorageChanged: (listener: (status: SnapshotStorageInfo) => void) => () => void
    restore: (id: string, projectPath?: string) => Promise<SnapshotRestoreResult>
    delete: (id: string, projectPath?: string) => Promise<SnapshotInfo[]>
    deleteMany: (ids: string[], projectPath?: string) => Promise<SnapshotBatchDeleteResult>
  }
  settings: {
    revealSecret: (key: 'codex' | 'image' | 'gitee' | 'modrinthToken' | 'curseForgeToken' | 'githubToken') => Promise<string>
    getAgent: () => Promise<AgentSettings>
    saveAgent: (settings: import('./agentSettingsPatch').AgentSettingsPatch) => Promise<AgentSettings>
    onAppearanceChanged: (listener: (appearance: import('./appTheme').AppAppearance) => void) => () => void
    pickBackground: () => Promise<import('./appTheme').BackgroundMedia | null>
    listAgentModels: (kind: ExternalAgentKind, configuration: ExternalAgentConfiguration) => Promise<AiModelInfo[]>
    scanGradle: () => Promise<GradleInstallation[]>
    scanJavaHomes: () => Promise<DetectedJavaHome[]>
    probeJavaHome: (home: string) => Promise<JavaProbeOutcome>
    pickJavaHome: () => Promise<string | null>
  }
  contributions: {
    getState: () => Promise<import('./contributions').ContributionState>
    beginConsent: () => Promise<import('./contributions').ContributionChallenge>
    enable: (token: string, termsVersion: string) => Promise<import('./contributions').ContributionState>
    disable: () => Promise<import('./contributions').ContributionState>
    preview: () => Promise<import('./contributions').ContributionPreview>
  }
  diagnostics: {
    reportError: (error: import('./diagnostics').DiagnosticErrorPayload, operation?: string) => void
    reportEvent: (event: import('./diagnostics').DiagnosticUiEvent) => void
    savePageSnapshot: (page: DiagnosticPageSnapshot) => Promise<void>
    pickAttachments: () => Promise<import('./diagnostics').DiagnosticAttachment[]>
    readState: (limit?: number) => Promise<unknown>
    exportLogs: (pages?: DiagnosticPageSnapshot[], options?: import('./diagnostics').DiagnosticExportOptions) => Promise<string | null>
  }
  device: {
    getState: () => Promise<DeviceConnectionState>
    getProfile: (force?: boolean) => Promise<AccountProfile | null>
    authorize: () => Promise<DeviceConnectionState>
    cancelAuthorization: () => Promise<DeviceConnectionState>
    disconnectLocal: () => Promise<DeviceConnectionState>
    refreshUsage: (options?: { force?: boolean; account?: string; balanceOnly?: boolean }) => Promise<DeviceConnectionState>
    getAiPreferences: () => Promise<BeginnerAiPreferences>
    saveAiPreferences: (preferences: BeginnerAiPreferences) => Promise<BeginnerAiPreferences>
    listModels: (force?: boolean) => Promise<AiModelInfo[]>
    getModelPolicy: () => Promise<import('./modelPolicy').ModelPolicy>
    onModelPolicy: (listener: (value: import('./modelPolicy').ModelPolicy) => void) => () => void
    getModelCatalog: (force?: boolean, cached?: boolean) => Promise<import('./quotaModels').QuotaModelCatalog>
    discoverModels: () => Promise<import('./quotaModels').QuotaModelCatalog>
    refreshConnections: () => Promise<import('./quotaModels').QuotaModelCatalog>
    resetModelSelection: (surface: 'workspace' | 'inspiration') => Promise<void>
    onAiPreferences: (listener: (preferences: BeginnerAiPreferences) => void) => () => void
    onAiSelection: (listener: (value: { surface: 'workspace' | 'inspiration'; selection?: import('./aiSelection').AiModelSelection }) => void) => () => void
    selectModel: (model: string, selection?: import('./quotaModels').QuotaModelSelection, target?: { projectPath: string; conversationId: string }) => Promise<import('./quotaModels').QuotaModelSwitchResult>
    prepareModelForSend: (selection: import('./aiSelection').AiModelSelection) => Promise<import('./aiSelection').PaidTaskRoute | undefined>
    openSite: (path?: string) => Promise<void>
    onState: (listener: (state: DeviceConnectionState) => void) => () => void
  }
  remote: {
    collaborationInvite: {
      current(): Promise<string | null>
      advance(id: string, login: boolean): Promise<{ phase: 'login' } | {phase: 'ready'; path: string; warning?: string}>
      finish(id: string): Promise<void>
      onChanged(listener: () => void): () => void
    }
    getState: () => Promise<RemoteConnectionState>
    start: () => Promise<RemoteConnectionState>
    stop: () => Promise<RemoteConnectionState>
    onState: (listener: (state: RemoteConnectionState) => void) => () => void
    overview: (refresh?: boolean) => Promise<LinkDeviceOverview>
    register: (reauthorize?: boolean) => Promise<LinkDeviceOverview>
    disconnect: () => Promise<LinkDeviceOverview>
    cloud: {
      connect: () => Promise<import('./cloudStorage').CloudOverview>
      overview: () => Promise<import('./cloudStorage').CloudOverview>
      prices: () => Promise<import('./cloudStorage').CloudPrices>
      quote: (spec?: import('./cloudStorage').CloudSpec) => Promise<import('./cloudStorage').CloudOrder>
      orders: (cursor?: string) => Promise<{ items: import('./cloudStorage').CloudOrder[]; nextCursor?: string | null }>
      order: (id: string) => Promise<import('./cloudStorage').CloudOrder>
      openOrder: (id: string) => Promise<void>
      openSite: (destination: 'storage' | 'redeem' | 'drive') => Promise<void>
      rememberKey: (projectId: string, recoveryKey: string, versionId?: string) => Promise<void>
      migrateLegacyKeys: (approve?: boolean) => Promise<{ enabled: boolean; migrated: number }>
      uploadProject: (path: string) => Promise<import('./deviceLink').LinkCloudProjectUpload>
      openProject: (id: string, key?: string) => Promise<import('./deviceLink').LinkCloudProjectOpen>
    }
    exchange: {
      activePhoneTransfer: () => Promise<LinkProjectTransfer | null>
      cancelPhoneTransfer: (id: string) => Promise<void>
      onPhoneTransfer: (listener: (value: LinkProjectTransfer | null) => void) => () => void
      overview: () => Promise<LinkExchangeView>
      progress: () => Promise<LinkExchangeView['progress']>
      projects: () => Promise<{ id: string; name: string }[]>
      projectId: (path: string) => Promise<string>
      conversations: (projectId: string) => Promise<{ id: string; title: string }[]>
      prepare: (projectId: string, conversations: string[], baseRevision?: string) => Promise<LinkPackagePreview>
      localPackages: () => Promise<Pick<LinkExchangeView, 'packages' | 'received'>>
      previewReceived: (id: string, projectPath?: string) => Promise<LinkReceivedPreview>
      removeLocal: (id: string) => Promise<void>
      pause: () => Promise<void>
      saveStorage: (packageId: string, kind: 'backup' | 'private', recoveryKey: string, retentionDays?: number) => Promise<LinkStorageVersionView>
      restoreStorage: (id: string, recoveryKey?: string, projectPath?: string) => Promise<LinkReceivedPreview>
      installCopy: (id: string) => Promise<{ name: string; projectId: string }>
      apply: (id: string, localRevision: string) => Promise<{ name: string; recovery: string }>
      applyStorage: (id: string, localRevision: string, projectPath: string) => Promise<{ name: string; recovery: string; project: ProjectInfo }>
      deleteStorageVersion: (id: string) => Promise<void>
      openStorage: () => Promise<void>
    }
  }
  mcpBridge: {
    getState: () => Promise<McpBridgeState>
    setEnabled: (enabled: boolean) => Promise<McpBridgeState>
    onState: (listener: (state: McpBridgeState) => void) => () => void
  }
  ai: {
    listQuestions: () => Promise<import('./agentQuestion').WorkbenchQuestionRequest[]>
    answerQuestion: (context: import('./agentQuestion').WorkbenchQuestionContext, answers: import('./agentQuestion').AgentQuestionAnswers) => Promise<boolean>
    dismissQuestion: (context: import('./agentQuestion').WorkbenchQuestionContext) => Promise<boolean>
    onQuestionsChanged: (listener: () => void) => () => void
    listApprovals: () => Promise<import('./agentApproval').WorkbenchApprovalRequest[]>
    respondApproval: (id: string, decision: import('./agentApproval').AgentApprovalDecision) => Promise<boolean>
    onApprovalsChanged: (listener: () => void) => () => void
    createCode: (prompt: string, sessionId?: string, backend?: CodingBackend, executionProfile?: AiExecutionProfile, options?: AiCreateCodeOptions) => Promise<CodingResult>
    pickAttachments: (kind: AiAttachmentSelectionKind, projectPath?: string) => Promise<AiAttachment[]>
    importAttachments: (files: File[], projectPath?: string) => Promise<AiAttachment[]>
    validateAttachments: (attachments: AiAttachment[], projectPath?: string) => Promise<AiAttachment[]>
    cancelCode: (sessionId?: string, projectPath?: string, conversationId?: string, expectedRunId?: string) => Promise<AiCancellationResult>
    clearQuotaCredentials: () => Promise<void>
    onRunElapsed?: (listener: (values: import('./aiRunTiming').LiveRunElapsed[]) => void) => () => void
    onTaskStateChanged?: (listener: (projectPath: string, revision: number, conversationId?: string) => void) => () => void
    getRecovery: (projectPath?: string, conversationId?: string) => Promise<AiRecoveryInfo>
    steer: (projectPath: string, conversationId: string, generation: number, input: ActiveTurnInput) => Promise<{ historyWarning?: string }>
    followups: (projectPath: string, conversationId: string, generation: number, action: 'list' | 'add' | 'remove' | 'send', value?: WorkbenchQueuedTurn | string) => Promise<WorkbenchQueuedTurn[]>
    getProjectTaskState: (projectPath?: string, conversationId?: string) => Promise<AiProjectTaskState>
    updateModelSelection: (selection: import('./aiSelection').SurfaceAiSelection, target: { projectPath: string; surface: 'workspace' | 'inspiration'; conversationId: string }) => Promise<{ updated: boolean }>
    resumeRecovery: (projectPath?: string, conversationId?: string, features?: import('./workbenchFeatures').WorkbenchFeatures, modelSelection?: import('./aiSelection').SurfaceAiSelection, request?: AiRecoveryRequest) => Promise<CodingResult>
    switchBackend: (backend: CodingBackend, projectPath?: string, sessionScope?: string, switchId?: number, modelSelection?: import('./aiSelection').SurfaceAiSelection) => Promise<AiBackendSwitchResult>
    onBackendReady: (listener: (event: AiBackendReadyEvent) => void) => () => void
    restoreRecovery: (conversationId?: string, projectPath?: string) => Promise<SnapshotInfo | null>
    onProgress: (listener: (event: PipelineEvent) => void) => () => void
    onOutput: (listener: (event: AiOutputEvent) => void) => () => void
  }
  conversations: {
    /** Read-only trajectory of one specialist receipt, paged by event offset. */
    specialistSession?: (projectPath: string, taskId: string, offset?: number, limit?: number) => Promise<import('./specialistSession').SpecialistSessionPage>
    onRemoteUser?: (listener: (event: { projectPath: string; surface?: AiSurface; record: ConversationEventRecord }) => void) => () => void
    onTitleUpdated?: (listener: (event: { projectPath: string; conversationId: string; surface?: AiSurface; title: string; titleSource?: 'ai' | 'manual' | 'local' }) => void) => () => void
    list: (projectPath: string, surface?: AiSurface, includeArchived?: boolean) => Promise<ConversationSummary[]>
    read: (projectPath: string, conversationId: string) => Promise<ConversationDocument | null>
    readProjection?: (projectPath: string, conversationId: string) => Promise<ConversationDocument | null>
    historyPage?: (projectPath: string, conversationId: string, input?: ConversationHistoryPageInput) => Promise<ConversationHistoryPage | null>
    turnPreviews?: (projectPath: string, conversationId: string, generation: number, anchors: ConversationTurnAnchor[]) => Promise<ConversationTurnPreview[]>
    saveHistoryWindow?: (projectPath: string, conversationId: string, generation: number, token: string, start: number, items: unknown[]) => Promise<ConversationHistoryPage | null>
    deleteHistoryItem?: (projectPath: string, conversationId: string, generation: number, itemId: string) => Promise<ConversationDocument>
    create: (projectPath: string, input: ConversationCreateInput) => Promise<ConversationDocument>
    ensureProjection?: (projectPath: string, input: ConversationCreateInput) => Promise<ConversationDocument>
    saveView: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view'], title?: string) => Promise<ConversationDocument>
    saveProjection?: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view'], title?: string) => Promise<ConversationDocument>
    replaceView: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view']) => Promise<ConversationDocument>
    recentReplyRate: (projectPath: string, conversationId: string) => Promise<RecentReplyRate>
    eventsSince: (projectPath: string, conversationId: string, generation: number, afterSequence?: number, limit?: number) => Promise<ConversationEventsPage>
    fork: (projectPath: string, input: ConversationForkInput) => Promise<ConversationDocument>
    move: (source: string, target: string, conversationId: string) => Promise<ConversationSummary>
    archive: (projectPath: string, conversationId: string, archived: boolean) => Promise<ConversationDocument>
    rename: (projectPath: string, conversationId: string, title: string) => Promise<ConversationDocument>
    pin: (projectPath: string, conversationId: string, pinned: boolean) => Promise<ConversationDocument>
    generateTitle: (projectPath: string, conversationId: string, userText: string, answer: string, backend: CodingBackend, modelSelection?: import('./aiSelection').AiModelSelection) => Promise<ConversationSummary>
    delete: (projectPath: string, conversationId: string) => Promise<void>
    flush: () => Promise<void>
  }
  beginnerCodex: {
    prepare: (projectPath?: string, selection?: import('./aiSelection').AiModelSelection, conversationId?: string) => Promise<BeginnerCodexPreparationResult>
    onProgress: (listener: (progress: BeginnerCodexProgress) => void) => () => void
  }
  externalAgents: {
    detect: () => Promise<ExternalAgentStatus[]>
    scanLocal: (readOnly?: boolean) => Promise<LocalCodexScan>
    configure: (kind: ExternalAgentProvider, settings: ExternalAgentConfiguration) => Promise<ExternalAgentProviderSetup>
    history: (kind: ExternalAgentKind) => Promise<string>
    install: (kind: ExternalAgentKind) => Promise<ExternalAgentStatus>
    openDocs: (kind: ExternalAgentKind) => Promise<void>
    launch: (kind: ExternalAgentKind) => Promise<void>
    listProfiles: () => Promise<CodexProfileSummary[]>
    saveProfile: (profile: CodexProfileInput) => Promise<CodexProfileSummary[]>
    deleteProfile: (id: string) => Promise<CodexProfileSummary[]>
    setActiveProfile: (id: string) => Promise<CodexProfileSummary[]>
    testConnection: (input: { baseUrl: string; apiKey?: string; id?: string }) => Promise<CodexConnectionTestResult>
  }
  blockbench: {
    show: (bounds: BlockbenchBounds) => Promise<void>
    hide: () => Promise<void>
    openProject: () => Promise<void>
    openYsm: () => Promise<{ name: string; animations: number } | null>
    saveProject: () => Promise<void>
    setTheme: (theme: 'light' | 'dark', preset?: import('./appTheme').ThemePreset, custom?: import('./appTheme').CustomThemeColors) => Promise<void>
    runAction: (action: string) => Promise<void>
    execute: (action: BlockbenchAction) => Promise<unknown>
    executeActions: (actions: BlockbenchAction[], expectedRevision?: string) => Promise<import('./blockbench').BlockbenchActionBatchResult>
    projectState: () => Promise<import('./blockbench').BlockbenchProjectState>
    validate: () => Promise<import('./blockbench').BlockbenchValidationResult>
    captureViews: (request?: import('./blockbench').BlockbenchCaptureRequest) => Promise<import('./blockbench').BlockbenchCaptureResult>
    setAssetMetadata: (metadata: import('./blockbench').BlockbenchAssetMetadata) => Promise<import('./blockbench').BlockbenchActionResult>
    saveAssetBundle: (request: import('./blockbench').BlockbenchAssetSaveRequest) => Promise<import('./blockbench').BlockbenchAssetSaveResult>
    history: () => Promise<import('./blockbench').BlockbenchHistoryEntry[]>
    createCheckpoint: (label?: string) => Promise<import('./blockbench').BlockbenchHistoryEntry>
    restoreHistory: (id: string) => Promise<{restored: import('./blockbench').BlockbenchHistoryEntry; revision: string}>
    getState: () => Promise<BlockbenchBridgeStatus & Record<string, unknown>>
    onState: (listener: (state: BlockbenchBridgeStatus & Record<string, unknown>) => void) => () => void
  }
  assetIntent: {
    compile: (intent: AssetIntentProgram) => Promise<AssetIntentCandidate>
    preview: (intent: AssetIntentProgram, request?: import('./blockbench').BlockbenchCaptureRequest, expectedRevision?: string) => Promise<AssetIntentCandidate | AssetIntentPreview>
    apply: (intent: AssetIntentProgram, expectedRevision?: string) => Promise<AssetIntentCandidate & {execution?: import('./blockbench').BlockbenchActionBatchResult}>
  }
  assetRefinement: {
    compile: (refinement: AssetRefinementProgram) => Promise<AssetRefinementCandidate>
    preview: (refinement: AssetRefinementProgram, request?: import('./blockbench').BlockbenchCaptureRequest, expectedRevision?: string) => Promise<AssetRefinementCandidate | AssetRefinementPreview>
    apply: (refinement: AssetRefinementProgram, expectedRevision?: string) => Promise<AssetRefinementCandidate & {execution?: import('./blockbench').BlockbenchActionBatchResult}>
  }
  advancedAsset: {
    compile: (program: AdvancedAssetProgram, variantId?: string) => Promise<AdvancedAssetCandidate>
    preview: (program: AdvancedAssetProgram, request?: import('./blockbench').BlockbenchCaptureRequest, options?: AdvancedAssetPreviewOptions, expectedRevision?: string) => Promise<AdvancedAssetComparison>
    apply: (program: AdvancedAssetProgram, variantId?: string, expectedRevision?: string) => Promise<AdvancedAssetCandidate & {execution?: import('./blockbench').BlockbenchActionBatchResult}>
  }
  referenceAsset: {
    compile: (program: ReferenceImageAssetProgram) => Promise<ReferenceImageAssetCandidate>
    preview: (program: ReferenceImageAssetProgram, request?: import('./blockbench').BlockbenchCaptureRequest, expectedRevision?: string) => Promise<unknown>
    apply: (program: ReferenceImageAssetProgram, expectedRevision?: string) => Promise<ReferenceImageAssetCandidate & {execution?: import('./blockbench').BlockbenchActionBatchResult}>
  }
  assetVisualReview: {
    current: (request?: import('./blockbench').BlockbenchCaptureRequest) => Promise<import('./blockbench').BlockbenchCaptureResult & {review: AssetVisualReview}>
  }
  mappings: MappingsApi
  minecraft: MinecraftApi
  localTest: LocalTestApi
  production: ProductionApi
  inspiration: {
    readWorkflow: (projectPath: string, identity: { conversationId: string; turnId: string; generation: number }) => Promise<import('./inspirationKnowledge').InspirationWorkflowRecord | null>
    commitWorkflow: (projectPath: string, identity: { conversationId: string; turnId: string; generation: number }, edits: Array<{ index: number; title: string; content: string }>, undo?: boolean) => Promise<import('./inspirationKnowledge').InspirationWorkflowRecord>
    listModels: (backend: CodingBackend, codexProfileId?: string) => Promise<AiModelInfo[]>
    readEvidence: (projectPath: string, input: import('./inspirationEvidence').InspirationEvidenceRequest) => Promise<import('./inspirationEvidence').InspirationEvidence>
    readKnowledge: (projectPath: string) => Promise<import('./inspirationKnowledge').InspirationNote[]>
    onKnowledgeChanged: (listener: (event: { projectPath: string; notes: import('./inspirationKnowledge').InspirationNote[] }) => void) => () => void
    updateKnowledge: (projectPath: string, input: import('./inspirationKnowledge').InspirationKnowledgeUpdate) => Promise<import('./inspirationKnowledge').InspirationNote[]>
  }
  decompile: {
    pickJar: () => Promise<string | null>
    inspect: (jarPath: string) => Promise<import('./decompile').DecompileInspectResult>
    start: (input: { jarPath: string; skipRemap?: boolean; minecraftVersion?: string }) => Promise<import('./decompile').DecompileRunResult>
    cancel: (jarPath: string) => Promise<boolean>
    listFiles: (sourceSha256: string) => Promise<import('./decompile').DecompileFileEntry[]>
    readFile: (sourceSha256: string, relativePath: string) => Promise<string>
    scanReferences: (jarPath: string, knownPackages?: Array<{ modId: string; packages: string[] }>) => Promise<import('./decompile').DecompileReferenceReport & { scannedClasses: number }>
    onProgress: (listener: (event: import('./decompile').DecompileProgressEvent) => void) => () => void
    getTerms: (sourceFileName?: string) => Promise<import('./decompileModuleExport').DecompileTermsPayload>
    createModuleFromJar: (input: { sourceSha256: string; moduleName: string; termsAcknowledgement: { termsVersion: string; acknowledged: true; origin?: 'user-workspace' | 'ai-action' } }) => Promise<import('./decompileModuleExport').CreatedModuleFromDecompiled>
    createProjectFromJar: (input: import('./decompileModuleExport').CreateProjectFromDecompiledInput) => Promise<ProjectInfo | null>
  }
  featurePlugins: import('./featurePlugins').FeaturePluginApi
  studios: import('./studios').StudioApi
  imageStudio: {
    getSettings: () => Promise<ImageStudioSettings>
    saveSettings: (settings: ImageStudioSettingsInput) => Promise<ImageStudioSettings>
    capabilities: (canvasRoute?: string) => Promise<ImageStudioCapabilities>
    cancelGeneration?: (id: string) => Promise<void>
    generate: (request: ImageGenerationRequest) => Promise<ImageGenerationResult>
    process: (operation: 'perfect-pixel' | 'remove-background', dataUrl: string, options?: ImageProcessingOptions) => Promise<ImageProcessingResult>
    history: () => Promise<ImageHistoryItem[]>
    saveAsset: (dataUrl: string, suggestedName: string) => Promise<string | null>
    saveToProject: (dataUrl: string, suggestedName: string) => Promise<string>
  }
  plugins: {
    list: () => Promise<import('./plugins').PluginSnapshot>
    setEnabled: (pluginId: string, enabled: boolean) => Promise<import('./plugins').PluginSnapshot>
    importZip: (scope: 'global' | 'project' | 'auto', confirm: (preview: import('./plugins').PluginImportPreview) => Promise<boolean>) => Promise<{ imported: string } | { cancelled: true }>
    reload: () => Promise<import('./plugins').PluginSnapshot>
    openDirectory: () => Promise<void>
    invokeTool: (pluginId: string, toolName: string, input?: unknown) => Promise<unknown>
    activate: (pluginId: string) => Promise<import('./plugins').PluginDiagnostics>
    restart: (pluginId: string) => Promise<import('./plugins').PluginDiagnostics>
    diagnostics: (pluginId: string) => Promise<import('./plugins').PluginDiagnostics>
    clearDiagnostics: (pluginId: string) => Promise<import('./plugins').PluginDiagnostics>
    recordLog: (pluginId: string, source: import('./plugins').PluginLogSource, level: 'info' | 'warn' | 'error', message: string) => Promise<void>
    handleContextOp: (pluginId: string, op: string, args?: Record<string, unknown>) => Promise<unknown>
    getProjectInfo: (pluginId: string) => Promise<unknown>
    copyToClipboard: (pluginId: string, text: string) => Promise<unknown>
    export: (pluginId: string) => Promise<string | null>
    exportDoc: (content: string) => Promise<string>
    delete: (pluginId: string) => Promise<import('./plugins').PluginSnapshot>
    getOverlayWindows: () => Promise<import('./plugins').PluginOverlayWindowState[]>
    setOverlayVisible: (pluginId: string, visible: boolean) => Promise<import('./plugins').PluginOverlayWindowState>
    onWorkbenchRequest: (listener: (request: import('./plugins').PluginWorkbenchRequest) => void) => () => void
    respondWorkbench: (result: import('./plugins').PluginWorkbenchResult) => void
    openOverlayWindow: (pluginId: string) => Promise<import('./plugins').PluginOverlayWindowState>
    closeOverlayWindow: (pluginId: string) => Promise<import('./plugins').PluginOverlayWindowState>
    setOverlayAlwaysOnTop: (pluginId: string, alwaysOnTop: boolean) => Promise<import('./plugins').PluginOverlayWindowState>
    onChanged: (listener: (snapshot: import('./plugins').PluginSnapshot) => void) => () => void
    onDiagnosticsChanged: (listener: (diagnostics: import('./plugins').PluginDiagnostics) => void) => () => void
    onOverlayWindowsChanged: (listener: (states: import('./plugins').PluginOverlayWindowState[]) => void) => () => void
  }
}
