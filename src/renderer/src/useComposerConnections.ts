import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { LOCAL_CODEX_ACCOUNT } from '../../shared/aiSelection'
import type { AiModelInfo, CodexProfile } from '../../shared/types'

export interface ComposerConnection { id: string; name: string; model?: string; revision: string }
export const ComposerConnections = createContext<readonly ComposerConnection[]>([])

export function composerConnections(profiles: CodexProfile[] = [], revision = 0): ComposerConnection[] {
  return [{ id: LOCAL_CODEX_ACCOUNT, name: '本机 Codex 账号', revision: '' }, ...profiles.map(profile => ({
    id: profile.id, name: profile.name, model: profile.model, revision: JSON.stringify([profile.baseUrl, profile.model, revision])
  }))]
}

const cache = new Map<string, { expires: number; request: Promise<AiModelInfo[]> }>()

function fetchModels(source: ComposerConnection, refresh: boolean): Promise<AiModelInfo[]> {
  const key = JSON.stringify([source.id, source.revision])
  const cached = cache.get(key)
  if (cached && (!refresh || cached.expires === Infinity) && cached.expires > Date.now()) return cached.request
  const request = window.modmind.inspiration.listModels('codex', source.id).then(result =>
    result.filter(model => !model.nonChat && model.toolCalling !== false).slice(0, 512)
  )
  cache.set(key, { expires: Infinity, request })
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
  void request.then(() => {
    const entry = cache.get(key)
    if (entry?.request === request) entry.expires = Date.now() + 60_000
  }, () => { if (cache.get(key)?.request === request) cache.delete(key) })
  return request
}

export function useComposerConnections(open: boolean) {
  const sources = useContext(ComposerConnections)
  const [catalog, setCatalog] = useState(new Map<string, AiModelInfo[]>())
  const [refresh, setRefresh] = useState(0)
  const [completed, setCompleted] = useState<{ sources: readonly ComposerConnection[]; refresh: number }>()
  const processedRefresh = useRef(0)
  useEffect(() => {
    if (!open || !sources.length) { setCompleted(undefined); return }
    let active = true
    let offset = 0
    const force = refresh !== processedRefresh.current
    processedRefresh.current = refresh
    const sourceKeys = new Set(sources.map(source => JSON.stringify([source.id, source.revision])))
    setCatalog(previous => new Map([...previous].filter(([key]) => sourceKeys.has(key))))
    const worker = async (): Promise<void> => {
      while (active && offset < sources.length) {
        const source = sources[offset++]
        const models = await fetchModels(source, force).catch(() => [])
        if (active) setCatalog(previous => new Map(previous).set(JSON.stringify([source.id, source.revision]), models))
      }
    }
    void Promise.all(Array.from({ length: Math.min(4, sources.length) }, worker)).then(() => {
      if (active) setCompleted({ sources, refresh })
    })
    return () => { active = false }
  }, [open, sources, refresh])
  return useMemo(() => {
    const models: AiModelInfo[] = []
    for (const source of sources) {
      const discovered = catalog.get(JSON.stringify([source.id, source.revision])) ?? []
      const preferred = discovered.find(entry => entry.id === source.model)
      const entries = preferred ? [preferred, ...discovered.filter(entry => entry.id !== preferred.id)] : discovered
      for (const entry of entries) models.push({ ...entry, codexProfileId: source.id, providerLabel: source.name, optionKey: JSON.stringify(['codex', source.id, entry.id]) })
    }
    const loading = open && sources.length > 0 && (completed?.sources !== sources || completed.refresh !== refresh)
    return { sources, models, loading, reload: () => setRefresh(value => value + 1) }
  }, [sources, catalog, completed, open, refresh])
}
