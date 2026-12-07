import { dialog, type BrowserWindow } from 'electron'
import type { FeatureStoreService } from './featureStoreService'
import type { FeaturePluginService } from './featurePluginService'

const optionalComponents = {
  'server-pack-runtime': '服务端打包组件',
  'media-runtime': '媒体处理组件',
  'mc-game-assets': '游戏资源库'
} as const

export type OptionalComponent = keyof typeof optionalComponents

/** Only called from an explicit desktop action that needs this component. */
export async function requestOptionalComponent(id: OptionalComponent, plugins: FeaturePluginService, store: FeatureStoreService, parent: BrowserWindow, assertCurrent: () => void): Promise<boolean> {
  if (!Object.hasOwn(optionalComponents, id)) throw new Error('未知的可选组件')
  if (plugins.enabled(id)) return true
  const installed = new Map(plugins.list().map(record => [record.id, record]))
  const installedTree = (key: string, ancestors = new Set<string>()): boolean => {
    if (ancestors.has(key)) throw new Error('组件依赖存在循环')
    const visited = new Set(ancestors).add(key)
    const record = installed.get(key)
    return Boolean(record?.manifest && !record.error && (record.manifest.dependencies ?? []).every(child => installedTree(child, visited)))
  }
  const readyOffline = installedTree(id)
  const snapshot = readyOffline ? store.snapshot() : await store.refresh()
  const entries = new Map(snapshot.entries.map(entry => [entry.id, entry]))
  const order: string[] = []
  let bytes = 0
  const visiting = new Set<string>()
  const visit = (key: string) => {
    if (visiting.has(key)) throw new Error('组件依赖存在循环')
    if (plugins.enabled(key) || order.includes(key)) return
    const local = installed.get(key)
    const release = entries.get(key)?.release
    if (!local?.manifest || local.error) {
      if (!release) throw new Error(snapshot.error || `功能目录中缺少 ${key}，可在「功能与下载」中安装后重试`)
      bytes += release.size
    }
    visiting.add(key)
    for (const dependency of (local?.manifest && !local.error ? local.manifest.dependencies : release?.dependencies) ?? []) visit(dependency)
    visiting.delete(key)
    order.push(key)
  }
  visit(id)
  assertCurrent()
  const action = bytes ? '安装' : '启用'
  const result = await dialog.showMessageBox(parent, {
    type: 'question', message: `${action}「${optionalComponents[id]}」？`,
    detail: bytes ? `本次操作需要下载 ${(bytes / 1024 / 1024).toFixed(1)} MiB。` : '将使用本机已有的组件。',
    buttons: [action + '并继续', '取消'], defaultId: 0, cancelId: 1
  })
  if (result.response !== 0) return false
  for (const key of order) {
    assertCurrent()
    if (plugins.enabled(key)) continue
    const local = installed.get(key)
    if (!local?.manifest || local.error) await store.installOfficial(key)
    if (!plugins.enabled(key)) await plugins.setEnabled(key, true)
  }
  assertCurrent()
  return true
}
