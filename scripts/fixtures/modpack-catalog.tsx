import React from 'react'
import { createRoot } from 'react-dom/client'
import ThirdPartyModsWorkspace from '../../feature-plugins/modpack-mods/components/ThirdPartyModsWorkspace'
import { applyAppearance } from '../../src/renderer/src/theme'
import '../../src/renderer/src/theme-tokens.css'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/workspace-chrome.css'
import '../../src/renderer/src/palette.css'

const project = { kind: 'modpack', path: 'fixture', name: '测试整合包', namespace: 'fixture', loader: 'fabric', minecraftVersion: '1.20.1', createdAt: '' } as const
const jar = { fileName: 'sodium.jar', sha256: 'fixture', size: 2048, addedAt: '' }
const mods: typeof jar[] = []
let offline = sessionStorage.getItem('catalogOffline') === '1'
const curseforge = new URLSearchParams(location.search).get('curseforge')
let releaseSlow = () => {}
const slow = new Promise<void>(resolve => { releaseSlow = resolve })
let releaseVersion = () => {}
let holdVersion: Promise<void> | undefined
let releaseInstall = () => {}
let holdInstall: Promise<void> | undefined
const calls: unknown[][] = []
const api = {
  providers: async () => (curseforge === 'hidden' ? ['modrinth'] : ['modrinth', 'curseforge']).map(id => ({ id })),
  readModsManifest: async () => ({ mods: [...mods] }),
  readLock: async () => ({ mods: mods.map(entry => ({ ...entry, provider: 'modrinth', projectId: 'sodium', versionId: 'release', versionName: '1.0.0' })) }),
  listManualMods: async () => [],
  refreshMods: async () => ({ mods: [...mods] }),
  onModsChanged: () => () => {},
  searchProviders: async (query: string, [provider]: string[], options: { offset: number }) => {
    calls.push(['search', query, provider, options])
    if (provider === 'curseforge') {
      if (curseforge === 'unavailable') return []
      await slow
    }
    if (offline) throw new Error('离线夹具')
    const items = [{ provider, projectId: 'sodium', slug: 'sodium', name: 'Sodium', summary: '优化客户端渲染与帧率。', author: 'CaffeineMC', downloads: 11200, projectUrl: 'https://modrinth.com/mod/sodium' }]
    return [{ provider, total: 44, hits: options.offset ? [{ ...items[0], projectId: 'second', name: 'Second page', slug: 'second' }] : items }]
  },
  searchMcmod: async () => [],
  recommendMcmod: async () => [{ projectId: '1', name: '手动模组', pageUrl: 'https://www.mcmod.cn/class/1.html' }],
  listMcmodFiles: async () => [{ projectId: '1', fileKey: 'manual', filename: 'manual.jar', minecraftVersion: '1.20.1', loaders: ['Fabric'] }],
  beginMcmodDownload: async () => ({ sessionId: 'session', captchaDataUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', attemptsRemaining: 3 }),
  submitMcmodCaptcha: async (_id: string, value: string) => value === 'ABCD' ? { success: true, message: '手动模组已加入整合包' } : { success: false, message: '验证码错误' },
  listProviderFiles: async (_provider: string, id: string) => ['release', 'beta'].map((channel, i) => ({
    provider: 'modrinth', projectId: id, versionId: channel, versionName: i ? '1.1.0-beta' : '1.0.0', filename: id + '.jar',
    publishedAt: '2025-01-0' + (i + 1), side: 'client', channel, size: 2048
  })),
  providerDetails: async (provider: string, projectId: string) => {
    calls.push(['details', provider, projectId])
    return { name: 'Sodium', description: '# 渲染优化\n\n支持 **Fabric**。<iframe src="https://invalid.test"></iframe>', descriptionFormat: 'markdown', projectUrl: 'https://modrinth.com/mod/sodium' }
  },
  providerReleaseNotes: async () => '版本修复了 **渲染顺序**。',
  plan: async (input: { scanInstalled?: boolean; catalogVersion?: { projectId: string; versionId: string } }) => {
    if (input.scanInstalled) return { canInstall: true, scanned: 34, identified: 33, missing: [{ fileName: 'fabric-api.jar', provider: 'modrinth', parent: '示例模组' }], conflicts: [], unresolved: [], dependencyScanId: 'scan' }
    const selected = input.catalogVersion!
    if (selected.versionId === 'beta' && holdVersion) await holdVersion
    const prefix = 'modrinth:'
    const id = prefix + selected.projectId
    const entries = [{ id, provider: 'modrinth', projectId: selected.projectId, name: selected.projectId, versionId: selected.versionId, version: '1.0.0', status: mods.length ? 'installed' : 'new' }]
    if (selected.projectId === 'sodium') entries.push({ ...entries[0], id: prefix + 'fabric-api', name: 'Fabric API', projectId: 'fabric-api' })
    return { catalogPlanId: 'receipt-' + selected.versionId, root: id, entries, relationships: selected.projectId === 'sodium' ? [{ from: id, to: prefix + 'fabric-api', kind: 'required' }] : [], issues: [] }
  },
  applyPlan: async (input: { catalogPlanId?: string; dependencyScanId?: string }) => {
    calls.push(['install', input])
    if (input.dependencyScanId) return { canInstall: false, scanned: 34, identified: 33, missing: [], conflicts: [], unresolved: [], installed: ['fabric-api.jar'], status: 'complete' }
    await holdInstall
    mods.push(jar)
    return { installed: ['sodium.jar', 'fabric-api.jar'] }
  }
}

Object.defineProperty(window, 'modmind', { value: { modpack: api } })
Object.defineProperty(window, 'catalogFixture', { value: {
  calls, releaseSlow, offline: () => { offline = true; sessionStorage.setItem('catalogOffline', '1') }, online: () => { sessionStorage.removeItem('catalogOffline') },
  holdVersion: () => { holdVersion = new Promise<void>(resolve => { releaseVersion = resolve }) },
  releaseVersion: () => releaseVersion(),
  holdInstall: () => { holdInstall = new Promise<void>(resolve => { releaseInstall = resolve }) },
  releaseInstall: () => releaseInstall()
} })
const dark = new URLSearchParams(location.search).has('dark')
applyAppearance({ themePreset: 'neutral', darkMode: dark })
document.body.style.margin = '0'
const root = createRoot(document.getElementById('root')!)
window.addEventListener('catalog-visibility', event => renderCatalog((event as CustomEvent<boolean>).detail))
function renderCatalog(visible: boolean) {
  root.render(
  <div className={dark ? 'app-shell dark-mode' : 'app-shell'} style={{ display: 'grid', gridTemplateColumns: '170px minmax(0, 1fr)', width: '100vw', height: '100vh', minHeight: 0 }}>
    <div aria-hidden="true" style={{ padding: 15, borderRight: '1px solid var(--line)' }}>模组下载</div>
    <div className="third-party-route" style={{ minWidth: 0 }}>
      <ThirdPartyModsWorkspace project={project} visible={visible} />
    </div>
  </div>
)
}
renderCatalog(true)
