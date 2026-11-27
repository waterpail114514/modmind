import type { ComponentType } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { DeviceConnectionState, ProjectInfo, UiMode } from '../../shared/types'
import type { FeaturePluginSurface } from '../../shared/featurePlugins'

export interface FeaturePageContext {
  project: ProjectInfo | null
  visible: boolean
  darkMode: boolean
  uiMode: UiMode
  deviceState: DeviceConnectionState
  routeData: unknown
  hasPage: (id: string) => boolean
  navigate: (id: string, data?: unknown) => void
  openSettings: (section?: string) => void
  filesChanged: () => void
  openFile: (path?: string) => void
  createFile: (path: string, content?: string) => void
  openProject: (project: ProjectInfo) => void
  sendToWorkbench: (prompt: string, options?: { reviewTitle?: string; taskTitle?: string }) => void | Promise<void>
  setNotice: (notice: string) => void
  exportArtifact: () => void
  projectBusy: boolean
  saveBeforeRestore: () => Promise<void>
  projectRestored: (project: ProjectInfo) => void
}

export interface FeaturePageDefinition {
  id: string
  label: string
  group: string
  icon: LucideIcon
  order?: number
  keepAlive?: boolean
  scope?: 'application' | 'project'
  sidebarWithoutProject?: boolean
  className?: string
  supports?: (project: ProjectInfo | null, uiMode: UiMode) => boolean
  component: ComponentType<FeaturePageContext>
  exportName?: string
}

export interface FeatureSettingsDefinition {
  id: string
  category: 'general' | 'ai' | 'development' | 'integrations' | 'about'
  keywords: string
  className?: string
  supports?: (project: ProjectInfo | null, uiMode: UiMode) => boolean
  component: ComponentType<FeaturePageContext>
  exportName?: string
}

export interface FeatureProjectMenuAction {
  id: string
  label: string
  icon?: LucideIcon
  view: string
  routeData?: unknown
}

export interface FeatureFileSnapshot {
  project: Readonly<ProjectInfo>
  path: string
  origin: 'project' | 'review'
  content?: string
}

export interface FeatureFilePreviewDefinition {
  id: string
  label: string
  matches: (file: FeatureFileSnapshot) => boolean
  component?: ComponentType<FeatureFileSnapshot>
  openView?: (file: FeatureFileSnapshot) => Pick<FeatureProjectMenuAction, 'view' | 'routeData'>
}

export interface FeatureRendererModule {
  apiVersion: 2
  supports?: (project: ProjectInfo | null, uiMode: UiMode) => boolean
  pages: FeaturePageDefinition[]
  settings?: FeatureSettingsDefinition[]
  launcherActions?: ComponentType<FeaturePageContext>[]
  backgroundComponents?: ComponentType<FeaturePageContext>[]
  composerActions?: ComponentType<FeaturePageContext & { surface: FeaturePluginSurface }>[]
  recentProjectActions?: (project: ProjectInfo, status?: Readonly<Record<string, unknown>>) => FeatureProjectMenuAction[]
  filePreviews?: FeatureFilePreviewDefinition[]
}
