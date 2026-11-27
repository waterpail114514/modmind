import { Code2, FileOutput, FolderOpen, Hammer, LayoutGrid, Lightbulb, MessageSquareText, Puzzle, Settings, type LucideIcon } from 'lucide-react'
import type { ProjectInfo, SidebarViewId, UiMode } from '../../shared/types'
import type { PluginRecord } from '../../shared/plugins'
import type { FeaturePageDefinition } from './featurePluginTypes'
import type { StudioDefinition } from '../../shared/studios'

export interface NavigationEntry { id: SidebarViewId; label: string; icon: LucideIcon }

export function buildNavigationDefinitions({ project, uiMode, plugins, featurePages = [], studio }: {
  project: ProjectInfo | null
  uiMode: UiMode
  plugins: PluginRecord[]
  featurePages?: FeaturePageDefinition[]
  studio?: StudioDefinition
  imageStudioEnabled?: boolean
}): {
  entries: NavigationEntry[]
  navLabelMap: Partial<Record<SidebarViewId, string>>
} {
  const groups: Array<{ label: string; items: NavigationEntry[] }> = project ? [
    { label: '创作', items: [{ id: 'workspace', label: '工作台', icon: MessageSquareText }, { id: 'inspiration', label: '灵感台', icon: Lightbulb }] },
    { label: '开发', items: [{ id: 'code', label: '代码', icon: Code2 }] },
    { label: '测试与构建', items: [
      { id: 'build', label: '构建与导出', icon: Hammer }
    ] },
    { label: '项目', items: [{ id: 'features', label: '功能', icon: LayoutGrid }, { id: 'settings', label: '设置', icon: Settings }] }
  ] : [
    { label: '项目', items: [{ id: 'workspace', label: '项目', icon: FolderOpen }] },
    { label: '应用', items: [{ id: 'features', label: '功能', icon: LayoutGrid }, { id: 'settings', label: '设置', icon: Settings }] }
  ]
  for (const group of groups) group.items = group.items.filter(item => !studio?.navigation?.hideCoreViews.includes(item.id as 'build'))
  for (const page of [...featurePages].sort((a, b) => (a.order ?? 50) - (b.order ?? 50))) {
    if (!project && page.sidebarWithoutProject === false) continue
    if (page.supports && !page.supports(project, uiMode)) continue
    // Keep creation focused on the two AI surfaces, including with older installed manifests.
    const groupLabel = page.group === '创作' ? '资源' : page.group
    let group = groups.find(entry => entry.label === groupLabel)
    if (!group) {
      group = { label: groupLabel, items: [] }
      groups.splice(Math.max(1, groups.length - 1), 0, group)
    }
    const localExport = page.id === 'production' && project?.kind === 'modpack'
    group.items.push({ id: page.id as SidebarViewId, label: localExport ? '版本与导出' : page.label, icon: localExport ? FileOutput : page.icon })
  }
  groups.push({ label: '插件', items: [
    ...plugins.filter(plugin => plugin.enabled && !plugin.error && plugin.manifest.panel).map(plugin => ({ id: `plugin:${plugin.manifest.id}` as SidebarViewId, label: plugin.manifest.name, icon: Puzzle })),
    { id: 'plugins', label: '管理插件', icon: Puzzle }
  ] })
  const entries = groups.flatMap(group => group.items)
  const navLabelMap = Object.fromEntries(entries.map(item => [item.id, item.label])) as Partial<Record<SidebarViewId, string>>
  return { entries, navLabelMap }
}
