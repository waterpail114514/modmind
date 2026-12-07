import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Code2, Hammer, LayoutGrid } from 'lucide-react'
import { describe, expect, it } from 'vitest'
import type { NavigationEntry } from '../navigationDefinitions'
import { ConversationRail, isPinnableRailTool } from './ConversationRail'

const sampleTools: NavigationEntry[] = [
  { id: 'code', label: '代码', icon: Code2 },
  { id: 'build', label: '构建与导出', icon: Hammer },
  { id: 'features', label: '功能', icon: LayoutGrid },
]

const renderRail = (overrides: Partial<Parameters<typeof ConversationRail>[0]> = {}): string =>
  renderToStaticMarkup(
    createElement(ConversationRail, {
      tools: sampleTools,
      pinIds: ['code'],
      onPin: () => undefined,
      onOrder: () => undefined,
      onTool: () => undefined,
      onStore: () => undefined,
      onCreateProject: () => undefined,
      onRenameProject: () => undefined,
      onAccount: () => undefined,
      onTheme: () => undefined,
      dark: false,
      connected: true,
      renderAvatar: () => createElement('span', null, 'M'),
      onDelete: async () => false,
      projects: [],
      expandedProjects: null,
      onToggleProject: () => undefined,
      project: null,
      view: 'home',
      surface: 'workspace',
      showChats: false,
      onNavigate: () => undefined,
      onTab: () => undefined,
      onOpen: async () => undefined,
      onChange: () => undefined,
      ...overrides,
    }),
  )

describe('ConversationRail feature store entry', () => {
  it('treats feature store as non-pinnable while keeping project tools pinnable', () => {
    expect(isPinnableRailTool('features')).toBe(false)
    expect(isPinnableRailTool('code')).toBe(true)
    expect(isPinnableRailTool('build')).toBe(true)
  })

  it('marks the tools grid button as current when viewing the feature store', () => {
    const html = renderRail({ view: 'features' })
    expect(html).toMatch(/data-tour="rail-tools"[^>]*aria-current="page"/)
  })

  it('never renders features as a duplicate pinned icon even if present in legacy pinIds', () => {
    const html = renderRail({ pinIds: ['code', 'features'] })
    const pinnedNav = html.match(/<nav id="pinned-rail-nav"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect(pinnedNav).toContain('data-onboarding-nav="code"')
    expect(pinnedNav).not.toContain('data-onboarding-nav="features"')
  })
})
