import type * as React from 'react'

export interface ProjectInfo {
  name: string; path: string; loader: string; minecraftVersion: string; namespace: string; createdAt: string
  kind?: string; studioId?: string; studioName?: string; studioValues?: Record<string, string>
}
export interface FeaturePageContext {
  project: ProjectInfo | null; visible: boolean; darkMode: boolean; uiMode: 'beginner' | 'advanced'
  deviceState: { status: string; siteUrl?: string; account?: string; username?: string }
  navigate: (id: string, data?: unknown) => void
  filesChanged: () => void; setBusy: (busy: boolean) => void
  routeData?: unknown
}
export interface FeaturePage {
  id: string; exportName?: string; label: string; group?: string; icon?: React.ComponentType<any>
  scope?: 'application' | 'project'; keepAlive?: boolean; sidebarWithoutProject?: boolean
  component: React.ComponentType<FeaturePageContext>
  supports?: (project: ProjectInfo | null) => boolean
}
export type FeaturePluginSurface = 'workbench' | 'inspiration'
export interface FeatureProjectStatus { label?: string; attention?: boolean; data?: Record<string, unknown> }
export interface FeatureProjectMenuAction { id: string; label: string; icon?: React.ComponentType<any>; view: string; routeData?: unknown }
export interface FeatureFileSnapshot { project: Readonly<ProjectInfo>; path: string; origin: 'project' | 'review'; content?: string }
export interface FeatureFilePreviewDefinition {
  id: string; label: string
  matches: (file: FeatureFileSnapshot) => boolean
  component?: React.ComponentType<FeatureFileSnapshot>
  openView?: (file: FeatureFileSnapshot) => Pick<FeatureProjectMenuAction, 'view' | 'routeData'>
}
export interface FeatureRendererModule {
  apiVersion: 2; pages: FeaturePage[]; settings?: FeaturePage[]
  composerActions?: React.ComponentType<FeaturePageContext & { surface: FeaturePluginSurface }>[]
  recentProjectActions?: (project: ProjectInfo, data?: Readonly<Record<string, unknown>>) => FeatureProjectMenuAction[]
  filePreviews?: FeatureFilePreviewDefinition[]
}
export function registerFeature(id: string, module: FeatureRendererModule): void
export function FeatureFilePreview(props: { file: FeatureFileSnapshot; uiMode: FeaturePageContext['uiMode']; navigate?: FeaturePageContext['navigate'] }): React.JSX.Element | null
export interface FeatureKnowledgeEntry { id: string; title: string; updatedAt: string; content?: string; revision?: string; contentError?: string }
export interface FeatureKnowledgeSnapshot { scope: string; entries: FeatureKnowledgeEntry[]; writable?: boolean; status?: string; detail?: string }
export interface FeatureSubmissionReview { title: string; detail: string; confirmLabel: string; userCommand?: string }
export interface InvocationContext {
  projectPath?: string | null; readOnly?: boolean; surface?: FeaturePluginSurface; signal?: AbortSignal; windowId?: number
  submissionSurface?: FeaturePluginSurface; submissionAuthorization?: { id: string; accountId: string }
}
export interface FeaturePluginRuntime {
  actions?: Record<string, (input: Record<string, unknown>, context: InvocationContext) => unknown | Promise<unknown>>
  recentProjectStatus?: (project: Readonly<ProjectInfo>) => Promise<FeatureProjectStatus | null>
  describeSubmission?: (action: string, input: Record<string, unknown>) => FeatureSubmissionReview
  dispose?: () => void | Promise<void>
  projectChanged?: (path: string | null) => void | Promise<void>
}
export interface StudioProvider {
  templateFiles?: (project: ProjectInfo, includeStarter: boolean) => Record<string, string>
  scaffold?: (project: ProjectInfo) => Promise<void>
}
export interface StudioRuntime extends FeaturePluginRuntime { studios: Record<string, StudioProvider> }
export interface ActivateOptions {
  pluginId: string; pluginDirectory: string; assetBaseUrl: string; userDataDir: string
  projectRoot: () => string | null
  emitEvent: (name: string, payload: unknown, windowId?: number) => void
}
declare global {
  interface Window {
    modmind: {
      featurePlugins: {
        invoke: (id: string, action: string, input: Record<string, unknown>, expectedProjectPath?: string) => Promise<any>
        onEvent: (id: string, event: string, callback: (value: any) => void) => () => void
      }
    }
  }
}
