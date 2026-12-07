export { PACKAGE_ARCHIVE_MAX_BYTES as FEATURE_PLUGIN_ARCHIVE_LIMIT, EXTENSION_UNPACKED_MAX_BYTES as FEATURE_PLUGIN_UNPACKED_LIMIT } from './packageLimits'
export const FEATURE_PLUGIN_API = 2
export const FEATURE_PLUGIN_HOST = '1.5.0-plugintest'
export type FeaturePluginSurface = 'workbench' | 'inspiration'
export type FeaturePluginPermission = 'read' | 'write' | 'network' | 'process'
export type FeaturePluginSchema = Record<string, unknown>
export interface FeaturePluginScope { studioIds?: string[]; loaders?: string[] }
export interface FeaturePluginCapability { id: string; name: string; description: string }
export interface FeaturePluginView extends FeaturePluginScope { id: string; label: string; component: string; icon: string; group?: string; order?: number; keepAlive?: boolean }
export interface FeaturePluginSettings extends FeaturePluginScope { id: string; label: string; component: string; category: string; keywords?: string }
export interface FeaturePluginAction extends FeaturePluginScope {
  id: string
  handler: string
  inputSchema: FeaturePluginSchema
  permission: FeaturePluginPermission
  projectRequired?: boolean
  surfaces?: FeaturePluginSurface[]
  inspirationOutput?: boolean
  stagedSubmission?: boolean
}
export interface FeaturePluginTool { name: string; action: string; description: string }
export interface FeatureKnowledgeSource { label: string; read: string; update?: string; changeEvent?: string }
export interface FeatureKnowledgeEntry { id: string; title: string; content?: string; updatedAt: string; revision?: string; contentError?: string }
export interface FeatureKnowledgeSnapshot { scope: string; entries: FeatureKnowledgeEntry[]; writable?: boolean; status?: string; detail?: string }
export function parseFeatureKnowledgeEntry(value: unknown): FeatureKnowledgeEntry {
  const entry = value as Partial<FeatureKnowledgeEntry> | null
  if (typeof entry?.id !== 'string' || !entry.id || entry.id.length > 135 || typeof entry.title !== 'string' || typeof entry.updatedAt !== 'string'
    || (entry.content !== undefined && typeof entry.content !== 'string') || (entry.revision !== undefined && typeof entry.revision !== 'string')) throw new Error('插件返回的知识条目无效')
  return { id: entry.id, title: entry.title.slice(0, 160), updatedAt: entry.updatedAt, content: entry.content?.slice(0, 20000),
    revision: entry.revision?.slice(0, 200), contentError: typeof entry.contentError === 'string' ? entry.contentError.slice(0, 1000) : undefined }
}
export function parseFeatureKnowledgeSnapshot(value: unknown): FeatureKnowledgeSnapshot | null {
  if (value === null) return null
  const source = value as Partial<FeatureKnowledgeSnapshot> | undefined
  if (typeof source?.scope !== 'string' || !source.scope || source.scope.length > 200 || !Array.isArray(source.entries)) throw new Error('插件返回的知识来源无效')
  return { scope: source.scope, entries: source.entries.slice(0, 100).map(parseFeatureKnowledgeEntry), writable: source.writable === true,
    status: typeof source.status === 'string' ? source.status.slice(0, 160) : undefined, detail: typeof source.detail === 'string' ? source.detail.slice(0, 1000) : undefined }
}
export interface FeatureProjectStatus { label?: string; attention?: boolean; data?: Record<string, unknown> }
export type FeatureRecentProjectStatuses = Record<string, Record<string, FeatureProjectStatus>>
export interface FeaturePluginContributions {
  /** Optional workbench skills under assets/skills/<name>/SKILL.md. */
  workbenchSkills?: string[]
  studios?: import('./studios').StudioDefinition[]
  capabilities?: FeaturePluginCapability[]
  views?: FeaturePluginView[]
  settings?: FeaturePluginSettings[]
  actions?: FeaturePluginAction[]
  tools?: FeaturePluginTool[]
  events?: string[]
  projectKnowledge?: FeatureKnowledgeSource
  recentProjectStatus?: { changeEvent?: string }
}
export interface FeaturePluginManifest extends FeaturePluginContributions, FeaturePluginScope {
  format: 'modmind-feature'
  apiVersion: number
  hostVersion: string
  id: string
  name: string
  version: string
  main: 'main.cjs'
  /** All renderer contributions are pages fully described in views. */
  rendererLoading?: 'pages-only'
  renderer: 'renderer.js'
  style: 'renderer.css'
  files: Record<string, string>
  dependencies?: string[]
  hostCapabilities?: string[]
  assets?: Record<string, string>
  target?: { platform: string; arch: string }
}
export type FeaturePluginDefinition = Omit<FeaturePluginManifest, 'files'>
export interface FeaturePluginRecord {
  builtin?: boolean
  /** Verified package identity; changes even when a local rebuild keeps its version. */
  contentHash?: string
  id: string
  name: string
  version: string
  enabled: boolean
  error?: string
  manifest?: FeaturePluginDefinition
}
export interface FeaturePluginCatalogEntry extends FeaturePluginRecord {
  /** The ID appears in the feature directory shipped with this host. */
  inHostCatalog?: boolean
  /** Shipped catalog version, independent of an installed local override. */
  hostCatalogVersion?: string
  /** Official means the installed fingerprint matches a verified download receipt. */
  installationSource?: 'builtin' | 'official' | 'local'
  /** Confirmed official installation absent from the last valid official catalog. Never an uninstall instruction. */
  withdrawn?: boolean
  description?: string
  installed: boolean
  available: boolean
  state: 'not-installed' | 'disabled' | 'ready' | 'error' | 'dependency-missing'
  installHint: string
  download?: { available: boolean; latestVersion?: string; updateAvailable: boolean; message?: string }
}
export interface FeaturePluginDiscoveredTool extends FeaturePluginTool {
  pluginId: string
  inputSchema: FeaturePluginSchema
  permission: FeaturePluginPermission
  projectRequired: boolean
  inspirationOutput?: boolean
  stagedSubmission?: boolean
}
export interface FeatureSubmissionReview {
  title: string
  detail: string
  confirmLabel: string
  userCommand?: string
  /** Optional structure so the host can render the submission instead of flat text. */
  subjectLabel?: string
  subject?: string
  items?: string[]
  note?: string
}
export interface FeaturePluginInvocationContext { projectPath?: string | null; readOnly?: boolean; surface?: FeaturePluginSurface; allowInspirationOutput?: boolean; submissionSurface?: FeaturePluginSurface; submissionAuthorization?: { id: string; accountId: string }; signal?: AbortSignal; windowId?: number }
export interface FeaturePluginRuntime {
  actions?: Record<string, (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => unknown>
  describeSubmission?: (action: string, input: Record<string, unknown>) => FeatureSubmissionReview
  recentProjectStatus?: (project: Readonly<import('./types').ProjectInfo>) => Promise<FeatureProjectStatus | null>
  dispose?: () => void | Promise<void>
  projectChanged?: (projectPath: string | null) => void | Promise<void>
  stopForSignal?: (signal: AbortSignal) => void | Promise<void>
  isBusy?: () => boolean
}
export interface FeaturePluginApi {
  store: () => Promise<import('./featureStore').FeatureStoreSnapshot>
  refreshStore: () => Promise<import('./featureStore').FeatureStoreSnapshot>
  installOfficial: (id: string) => Promise<FeaturePluginRecord[]>
  cancelDownload: () => Promise<void>
  onStoreChanged: (callback: (snapshot: import('./featureStore').FeatureStoreSnapshot) => void) => () => void
  list: () => Promise<FeaturePluginRecord[]>
  catalog: () => Promise<FeaturePluginCatalogEntry[]>
  recentProjectStatuses: () => Promise<FeatureRecentProjectStatuses>
  invoke: (id: string, action: string, input: Record<string, unknown>, expectedProjectPath?: string) => Promise<unknown>
  onEvent: (id: string, event: string, callback: (value: unknown) => void) => () => void
  install: (expectedId?: string) => Promise<FeaturePluginRecord[] | null>
  onInstallPreview: (callback: (requestId: string, preview: FeaturePluginInstallPreview) => void) => () => void
  confirmInstall: (requestId: string, accepted: boolean) => void
  setEnabled: (id: string, enabled: boolean) => Promise<FeaturePluginRecord[]>
  uninstall: (id: string) => Promise<FeaturePluginRecord[]>
  onChanged: (callback: () => void) => () => void
}

export interface FeaturePluginInstallPreview {
  name: string
  version: string
  fileName: string
}
