import { CloudUpload, Code2, FolderOpen, Hammer, LayoutGrid, Lightbulb, MessageSquareText, Puzzle, Settings, type LucideIcon } from 'lucide-react'
import type { ProjectInfo, SidebarViewId, UiMode } from '../../shared/types'
import type { PluginRecord } from '../../shared/plugins'
import type { FeaturePageDefinition } from './featurePluginTypes'
import type { StudioDefinition } from '../../shared/studios'

export interface NavigationEntry { id: SidebarViewId; label: string; icon: LucideIcon; featureId?: string }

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
  const projectOrder: Record<string, number> = { production: 44, 'modpack-migration': 46, 'project-migration': 46, snapshots: 50 }
  for (const page of [...featurePages].sort((a, b) => (projectOrder[a.id] ?? a.order ?? 50) - (projectOrder[b.id] ?? b.order ?? 50))) {
    if (page.id === 'project-git') continue
    if (!project && page.sidebarWithoutProject === false) continue
    if (page.supports && !page.supports(project, uiMode)) continue
    // Keep creation focused on the two AI surfaces, including with older installed manifests.
    const groupLabel = Object.hasOwn(projectOrder, page.id) ? '项目' : page.group === '创作' ? '资源' : page.group
    let group = groups.find(entry => entry.label === groupLabel)
    if (!group) {
      group = { label: groupLabel, items: [] }
      groups.splice(Math.max(1, groups.length - 1), 0, group)
    }
    const label = page.id === 'snapshots' ? '备份' : page.id === 'production' ? '发布' : page.label
    group.items.push({ id: page.id as SidebarViewId, featureId: page.featureId, label, icon: page.id === 'production' ? CloudUpload : page.icon })
  }
  groups.push({ label: '插件', items: plugins.filter(plugin => plugin.enabled && !plugin.error && plugin.manifest.panel)
    .map(plugin => ({ id: `plugin:${plugin.manifest.id}` as SidebarViewId, label: plugin.manifest.name, icon: Puzzle })) })
  const entries = groups.flatMap(group => group.items)
  // The account page opens from the rail avatar and the titlebar balance, so it stays out of the sidebar list while the detached window still needs its name.
  const navLabelMap = { ...Object.fromEntries(entries.map(item => [item.id, item.label])), account: '个人主页' } as Partial<Record<SidebarViewId, string>>
  return { entries, navLabelMap }
}
