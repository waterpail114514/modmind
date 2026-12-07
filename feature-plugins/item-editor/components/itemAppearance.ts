import type { FtbQuestIconResult } from '../../../src/shared/types'

export type ItemAppearance = {
  dataUrl: string
  model?: FtbQuestIconResult['modelPreview']
  reason: string
}

export function appearanceMessage(reason: string): string {
  if (reason.includes('network failure')) return '原版资源获取失败，请检查网络后重试'
  if (reason.includes('entity renderer') || reason.includes('requires renderer')) return '此外观需要在游戏中查看'
  const missing = /^(?:Model|Texture) unavailable: (.+)$/.exec(reason)
  if (missing) return `缺少${reason.startsWith('Model') ? '模型' : '贴图'}：${missing[1]}`
  return /[\u3400-\u9fff]/.test(reason) ? reason : '模型或贴图未能解析'
}

export function createAppearanceLoader(projectPath: string, refresh = false) {
  const cache = new Map<string, Promise<ItemAppearance>>()
  let refreshNext = refresh
  async function inspect(action: string, input: Record<string, unknown>): Promise<ItemAppearance> {
    const value = await window.modmind.featurePlugins.invoke('item-editor', action, input, projectPath) as ItemAppearance
    if (!value.model || value.dataUrl) return value
    const { renderFtbModel } = await import('../../../src/renderer/src/lib/ftbModelPreview')
    try { return { ...value, dataUrl: await renderFtbModel(value.model) } }
    catch { return value }
  }
  function get(key: string, load: () => Promise<ItemAppearance>): Promise<ItemAppearance> {
    const cached = cache.get(key)
    if (cached) {
      cache.delete(key)
      cache.set(key, cached)
      return cached
    }
    const task = load()
    cache.set(key, task)
    if (cache.size > 64) cache.delete(cache.keys().next().value!)
    void task.catch(() => { if (cache.get(key) === task) cache.delete(key) })
    return task
  }
  return async (resource: string, allowRemote: boolean): Promise<ItemAppearance> => {
    if (resource.startsWith('src/')) return get(resource, async () => ({
      dataUrl: await window.modmind.project.readImageAsset(resource, projectPath), reason: ''
    }))
    const local = await get(resource, () => {
      const reload = refreshNext
      refreshNext = false
      return inspect('query', { operation: 'preview', id: resource, refresh: reload })
    })
    if (!allowRemote || local.dataUrl || local.model || !/unavailable: assets\/minecraft\//.test(local.reason)) return local
    return get('remote:' + resource, () => inspect('preview-reference', { id: resource }))
  }
}
