import type { AutomaticModPlatform, ModDependency, ModFile, ModProviderRegistry, ModSearchQuery } from '../../../../src/main/modProviderService'
import { lockedModIdentities, readModpackLock, type LockedMod } from '../../../../src/main/modpackLockService'
import { isJavaLoader } from '../../../../src/shared/projectPlatform'
import type { ProjectInfo } from '../../../../src/shared/types'

type Registry = Pick<ModProviderRegistry, 'search' | 'versions' | 'details' | 'releaseNotes'>
type Target = Pick<ModSearchQuery, 'loader' | 'minecraftVersion'>
type Reference = { provider: AutomaticModPlatform; projectId: string }

function queriesFrom(value: unknown): string[] {
  if (!Array.isArray(value) || !value.length || value.length > 3 || value.some(q => typeof q !== 'string' || !q.trim() || q.length > 120)) {
    throw new Error('请提供 1 至 3 个搜索词，每个最多 120 字符')
  }
  const queries = new Map<string, string>()
  for (const query of value as string[]) {
    const term = query.trim()
    if (!queries.has(term.toLowerCase())) queries.set(term.toLowerCase(), term)
  }
  return [...queries.values()]
}

function referencesFrom(value: unknown): Reference[] {
  if (!Array.isArray(value) || !value.length || value.length > 4) throw new Error('每次可核对 1 至 4 个目录候选')
  const refs = new Map<string, Reference>()
  for (const ref of value) {
    if (!ref || (ref.provider !== 'modrinth' && ref.provider !== 'curseforge') || typeof ref.projectId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,120}$/.test(ref.projectId) || (ref.provider === 'curseforge' && !/^\d+$/.test(ref.projectId))) throw new Error('需要有效的平台和项目 ID')
    refs.set(`${ref.provider}:${ref.projectId}`, { provider: ref.provider, projectId: ref.projectId })
  }
  return [...refs.values()]
}

async function search(registry: Registry, target: Target, queries: string[]) {
  const requests = [...queries.map(query => ({ query, index: undefined })), { query: queries[0], index: 'updated' as const }]
  const lanes = (await Promise.all(requests.map(async ({ query, index }) => {
    const results = await registry.search({ ...target, query, index, limit: 10 })
    return results.map(result => ({ ...result, query, sort: index ?? 'default' }))
  }))).flat()
  const candidates = new Map<string, { provider: AutomaticModPlatform; projectId: string; name: string; summary: string; projectUrl: string; downloads: number; matchedQueries: string[] }>()
  // Give each search phrase, provider and sorting method a turn before taking second-place hits.
  for (let rank = 0; rank < 10; rank++) {
    for (const lane of lanes) {
      const hit = lane.hits[rank]
      if (!hit) continue
      const key = `${hit.provider}:${hit.projectId}`
      const previous = candidates.get(key)
      if (previous) {
        if (!previous.matchedQueries.includes(lane.query)) previous.matchedQueries.push(lane.query)
      } else if (candidates.size < 12) {
        const { provider, projectId, name, summary, projectUrl, downloads } = hit
        candidates.set(key, { provider, projectId, name, summary, projectUrl, downloads, matchedQueries: [lane.query] })
      }
    }
  }
  return { target, searches: lanes.map(({ query, sort, provider, total, error }) => ({ query, sort, provider, total, error })), candidates: [...candidates.values()] }
}

function vanillaClientFit(environment?: string): 'supported' | 'unsupported' | 'unknown' {
  if (['server_only', 'dedicated_server_only', 'server_only_client_optional', 'client_or_server', 'client_or_server_prefers_both'].includes(environment ?? '')) return 'supported'
  if (['client_and_server', 'client_only', 'client_only_server_optional', 'singleplayer_only'].includes(environment ?? '')) return 'unsupported'
  return 'unknown'
}

function indexLock(mods: LockedMod[]) {
  const identities = new Map<string, { versionId: string; fileName: string }>()
  const dependents = new Map<string, { fileName: string; dependency: ModDependency }[]>()
  for (const mod of mods) {
    for (const identity of lockedModIdentities(mod)) {
      identities.set(`${identity.provider}:${identity.projectId}`, { versionId: identity.versionId, fileName: mod.fileName })
    }
    for (const dependency of mod.dependencies ?? []) {
      const key = `${dependency.provider}:${dependency.projectId}`
      const entries = dependents.get(key) ?? []
      entries.push({ fileName: mod.fileName, dependency })
      dependents.set(key, entries)
    }
  }
  return { identities, dependents }
}

function lockEvidence(file: ModFile, id: Reference, index: ReturnType<typeof indexLock>) {
  const key = `${id.provider}:${id.projectId}`
  const locked = index.identities.get(key)
  const conflicts = new Set<string>()
  const required = []
  for (const dep of file.dependencies ?? []) {
    const installed = index.identities.get(`${dep.provider}:${dep.projectId}`)
    if (dep.kind === 'required') {
      required.push({ provider: dep.provider, projectId: dep.projectId, versionId: dep.versionId, lockedVersion: installed?.versionId })
      if (installed && dep.versionId && installed.versionId !== dep.versionId) conflicts.add(installed.fileName)
    }
    if (dep.kind === 'incompatible' && installed && (!dep.versionId || installed.versionId === dep.versionId)) conflicts.add(installed.fileName)
  }
  for (const { fileName, dependency } of index.dependents.get(key) ?? []) {
    if (dependency.kind === 'incompatible' && (!dependency.versionId || dependency.versionId === file.versionId)
      || dependency.kind === 'required' && dependency.versionId && dependency.versionId !== file.versionId) conflicts.add(fileName)
  }
  return { lockedVersion: locked?.versionId, declaredRequired: required.slice(0, 20), declaredRequiredCount: required.length, conflicts: [...conflicts] }
}

async function inspect(registry: Registry, target: Target, ref: Reference, index: ReturnType<typeof indexLock>, vanillaClients: boolean) {
  try {
    const details = await registry.details(ref.provider, ref.projectId)
    if (details.projectType && details.projectType !== 'mod') return { ...details, status: 'not-a-mod' }
    const files = await registry.versions(ref.provider, details.projectId, target)
    if (!files.length) return { ...details, status: 'no-compatible-file' }
    const options = files.map(file => ({ file, fit: vanillaClientFit(file.environment), lock: lockEvidence(file, details, index) }))
    const fitOrder = { supported: 0, unknown: 1, unsupported: 2 }
    const channelOrder = { release: 0, beta: 1, alpha: 2, unknown: 3 }
    options.sort((a, b) =>
      Number(!!a.lock.conflicts.length) - Number(!!b.lock.conflicts.length)
      || (vanillaClients ? fitOrder[a.fit] - fitOrder[b.fit] : 0)
      || Number(b.file.versionId === b.lock.lockedVersion) - Number(a.file.versionId === a.lock.lockedVersion)
      || Number(!!a.file.archived) - Number(!!b.file.archived)
      || channelOrder[a.file.channel ?? 'unknown'] - channelOrder[b.file.channel ?? 'unknown']
      || (b.file.publishedAt ?? '').localeCompare(a.file.publishedAt ?? ''))
    const { file, fit, lock } = options[0]
    const status = lock.conflicts.length ? 'declared-lock-conflict' : vanillaClients && fit !== 'supported' ? `vanilla-clients-${fit}` : 'file-found'
    const versionUrl = details.provider === 'modrinth' ? `${details.projectUrl}/version/${file.versionId}` : `${details.projectUrl}/files/${file.versionId}`
    let releaseNotes: string | undefined
    let releaseNotesUnavailable = false
    try { releaseNotes = await registry.releaseNotes(ref.provider, details.projectId, file.versionId) }
    catch { releaseNotesUnavailable = true }
    return { ...details, status, file: {
      versionId: file.versionId, versionName: file.versionName, filename: file.filename, channel: file.channel, publishedAt: file.publishedAt,
      environment: file.environment, archived: file.archived, versionUrl, target,
      declaredGameVersions: file.gameVersions?.length && file.gameVersions.length <= 24 ? file.gameVersions : undefined,
      releaseNotes, releaseNotesUnavailable
    }, ...lock }
  } catch (error) {
    return { ...ref, status: 'lookup-failed', error: error instanceof Error ? error.message : String(error) }
  }
}

export async function discoverModpackMods(registry: Registry, project: ProjectInfo, input: Record<string, unknown>, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (project.kind !== 'modpack' || project.draft || !isJavaLoader(project.loader) || !project.minecraftVersion) throw new Error('需要已确定游戏版本和加载器的 Java 整合包项目')
  const target = { minecraftVersion: project.minecraftVersion, loader: project.loader }
  if (input.operation === 'search' && input.projects === undefined && input.vanillaClients === undefined) return search(registry, target, queriesFrom(input.queries))
  if (input.operation !== 'check' || input.queries !== undefined || (input.vanillaClients !== undefined && typeof input.vanillaClients !== 'boolean')) throw new Error('search 使用 queries，check 使用 projects 和可选的 vanillaClients')
  const refs = referencesFrom(input.projects)
  const { mods } = await readModpackLock(project)
  signal?.throwIfAborted()
  const index = indexLock(mods)
  const checked = await Promise.all(refs.map(ref => inspect(registry, target, ref, index, input.vanillaClients === true)))
  return { target, checked }
}
