import { describe, expect, it } from 'vitest'
import { WandSparkles, LibraryBig } from 'lucide-react'
import type { ProjectInfo } from '../../shared/types'
import type { FeaturePageDefinition } from './featurePluginTypes'
import { buildNavigationDefinitions } from './navigationDefinitions'
import { resolveFeatureModule } from './featurePluginDefinitions'
import catalog from '../../shared/featurePluginCatalog.json'
import type { FeaturePluginDefinition } from '../../shared/featurePlugins'

const project = { path: 'test-project', name: 'Test', namespace: 'test', loader: 'fabric', kind: 'mod', minecraftVersion: '1.20.1' } as ProjectInfo
const image: FeaturePageDefinition = { id: 'image-studio', label: '图像工坊', group: '资源', icon: WandSparkles, component: () => null }
const quests: FeaturePageDefinition = { id: 'ftb-quests', label: 'FTB 任务书', group: '内容', icon: LibraryBig, component: () => null, supports: value => value?.kind === 'modpack' }
const ids = (value: ReturnType<typeof buildNavigationDefinitions>) => value.entries.map(item => item.id)
describe('feature plugin navigation', () => {
  it('retains building previews from older resource manifests in the tool directory', () => {
    const manifest = catalog.find(entry => entry.id === 'mc-preview') as FeaturePluginDefinition
    expect(manifest.views?.[0].group).toBe('资源')
    const featurePages = resolveFeatureModule({ id: manifest.id, name: manifest.name, version: manifest.version, enabled: true, manifest }, { PreviewWorkspace: () => null }).pages
    // An already-installed package can still declare the former group.
    for (const group of ['资源', '创作']) {
      const value = buildNavigationDefinitions({ project, uiMode: 'advanced', plugins: [], featurePages: featurePages.map(page => ({ ...page, group })) })
      expect(ids(value).slice(0, 2)).toEqual(['workspace', 'inspiration'])
      expect(ids(value)).toContain('preview')
    }
  })
  it('shows installed quest and guide pages in an empty modpack', () => {
    const featurePages = ['ftb-quests', 'patchouli'].flatMap(id => {
      const manifest = catalog.find(entry => entry.id === id) as FeaturePluginDefinition
      return resolveFeatureModule({ id, name: manifest.name, version: manifest.version, enabled: true, manifest }, { [id]: () => null }).pages
    })
    const input = { project: { ...project, kind: 'modpack' as const }, uiMode: 'advanced' as const, plugins: [], featurePages }
    expect(ids(buildNavigationDefinitions(input))).toEqual(expect.arrayContaining(['ftb-quests', 'patchouli']))
    expect(ids(buildNavigationDefinitions({ ...input, featurePages: [] }))).not.toEqual(expect.arrayContaining(['ftb-quests', 'patchouli']))
    expect(ids(buildNavigationDefinitions({ ...input, project }))).not.toEqual(expect.arrayContaining(['ftb-quests', 'patchouli']))
  })
  it('uses studio-declared delivery navigation while preserving both AI surfaces and the editor', () => {
    const value = buildNavigationDefinitions({ project: { ...project, kind: 'shader', studioId: 'minecraft-shader', loader: 'iris' }, uiMode: 'advanced', plugins: [], studio: { navigation: { hideCoreViews: ['build'] } } as import('../../shared/studios').StudioDefinition })
    expect(ids(value)).not.toContain('build')
    expect(ids(value)).toEqual(['workspace', 'inspiration', 'code', 'features', 'settings', 'plugins'])
  })
  it('keeps only core surfaces when no feature modules are installed', () => {
    expect(ids(buildNavigationDefinitions({ project, uiMode: 'advanced', plugins: [] }))).toEqual(['workspace', 'inspiration', 'code', 'build', 'features', 'settings', 'plugins'])
    expect(ids(buildNavigationDefinitions({ project: null, uiMode: 'advanced', plugins: [] }))).toEqual(['workspace', 'features', 'settings', 'plugins'])
  })
  it('keeps a feature out of the sidebar until a project is selected when declared', () => {
    const featurePages = [{ ...image, id: 'collaboration', group: '项目' }]
    const input = { uiMode: 'advanced' as const, plugins: [], featurePages }
    const projectOnly = { ...input, featurePages: featurePages.map(page => ({ ...page, sidebarWithoutProject: false })) }
    expect(ids(buildNavigationDefinitions({ ...projectOnly, project: null }))).not.toContain('collaboration')
    expect(ids(buildNavigationDefinitions({ ...projectOnly, project }))).toContain('collaboration')
    expect(ids(buildNavigationDefinitions({ ...input, project: null }))).toContain('collaboration')
  })
  it('discovers pages from feature declarations and removes them when a module disappears', () => {
    const installed = buildNavigationDefinitions({ project, uiMode: 'advanced', plugins: [], featurePages: [image, quests] })
    expect(ids(installed)).toContain('image-studio')
    expect(ids(installed)).not.toContain('ftb-quests')
    expect(installed.navLabelMap['image-studio']).toBe('图像工坊')
    expect(ids(buildNavigationDefinitions({ project: { ...project, kind: 'modpack' }, uiMode: 'advanced', plugins: [], featurePages: [image, quests] }))).toContain('ftb-quests')
    expect(ids(buildNavigationDefinitions({ project, uiMode: 'advanced', plugins: [] }))).not.toContain('image-studio')
  })
  it('does not mutate feature metadata or share navigation entries between builds', () => {
    const input = { project, uiMode: 'advanced' as const, plugins: [], featurePages: [image] }
    const before = JSON.stringify(input)
    const first = buildNavigationDefinitions(input)
    const second = buildNavigationDefinitions(input)
    first.entries[0].label = 'Changed'
    first.entries.pop()
    expect(buildNavigationDefinitions(input)).toEqual(second)
    expect(JSON.stringify(input)).toBe(before)
  })
})
