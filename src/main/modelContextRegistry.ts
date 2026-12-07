import snapshot from './modelContextRegistry.json'
import { validModelContext } from '../shared/modelContext'
import { compareModelVersions, parseModelFamily, type ModelFamily } from './modelFamily'

type Limit = [context: number, input: number | null, output: number | null, source: number]
interface Provider { api?: string; docs?: string; models: Record<string, Limit> }
export interface ModelBudgetOptions { baseUrl?: string; contextWindow?: number; declaredContextWindow?: number; declaredMaxInputTokens?: number; declaredMaxOutputTokens?: number; allowLongerContext?: boolean }
export interface ModelContextBudget {
  contextWindow: number
  autoCompactTokenLimit: number
  source: 'override' | 'declared' | 'provider' | 'registry' | 'inferred' | 'fallback'
  /** Present only for a same-family estimate, never an advertised capacity. */
  inferredFrom?: string
  inferredProvider?: string
}

export const UNKNOWN_MODEL_CONTEXT = 524_288
// Leave room for the next turn before providers' 272K input pricing boundary.
export const STANDARD_AUTO_COMPACT_LIMIT = 256_000

interface FamilyCandidate { model: string; provider: string; family: ModelFamily; limit: Limit }
function buildIndexes(providers: Record<string, Provider>) {
  const byModel = new Map<string, Limit[]>()
  const familyCandidates = new Map<string, FamilyCandidate[]>()
  const byOrigin = new Map<string, { id: string; prefix: string }[]>()
  for (const [id, provider] of Object.entries(providers)) {
    if (!provider.api) continue
    const url = new URL(provider.api)
    const endpoints = byOrigin.get(url.origin) ?? []
    endpoints.push({ id, prefix: url.pathname.replace(/\/$/, '') })
    byOrigin.set(url.origin, endpoints)
  }
  for (const [provider, record] of Object.entries(providers)) for (const [model, limit] of Object.entries(record.models)) {
    const entries = byModel.get(model) ?? []
    entries.push(limit)
    byModel.set(model, entries)
    const family = parseModelFamily(model)
    if (!family || limit[3] !== 0) continue
    const candidates = familyCandidates.get(family.key) ?? []
    candidates.push({ model, provider, family, limit })
    familyCandidates.set(family.key, candidates)
  }
  return { providers, byModel, familyCandidates, byOrigin }
}
// 官网 modelContextRegistry.json 独立更新上下文和输入输出上限。这里预建随包索引，供首次启动和请求失败时直接使用。
const localIndexes = buildIndexes(snapshot.providers as unknown as Record<string, Provider>)
let indexes = localIndexes
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const tokenCount = (v: unknown) => Number.isSafeInteger(v) && Number(v) > 0 && Number(v) <= 100_000_000

export function installModelContextRegistry(value?: unknown): void {
  if (value === undefined) { indexes = localIndexes; return }
  if (!record(value) || value.schemaVersion !== 1 || !record(value.providers)) throw new Error('Invalid context registry')
  const providers = Object.entries(value.providers)
  if (!providers.length || providers.length > 2048) throw new Error('Invalid context providers')
  let count = 0
  for (const [id, entry] of providers) {
    if (!id || !record(entry) || !record(entry.models)) throw new Error('Invalid context provider')
    if (entry.api !== undefined && (typeof entry.api !== 'string' || !['http:', 'https:'].includes(new URL(entry.api).protocol))) throw new Error('Invalid provider URL')
    for (const [model, row] of Object.entries(entry.models)) {
      if (++count > 100_000 || !model || model.length > 512 || !Array.isArray(row) || row.length !== 4 ||
        !tokenCount(row[0]) || !row.slice(1, 3).every(v => v === null || tokenCount(v)) || ![0, 1].includes(row[3])) throw new Error('Invalid context limits')
    }
  }
  if (!count) throw new Error('Empty context registry')
  indexes = buildIndexes(value.providers as unknown as Record<string, Provider>)
}

function inferFamilyLimit(model: string, baseUrl?: string): FamilyCandidate | undefined {
  const family = parseModelFamily(model)
  if (!family) return undefined
  const candidates = (indexes.familyCandidates.get(family.key) ?? [])
    .filter(entry => compareModelVersions(entry.family.version, family.version) <= 0)
  let matchedProviders: string[] = [], specificity = -1
  if (baseUrl) {
    try {
      const url = new URL(baseUrl)
      for (const { id, prefix } of indexes.byOrigin.get(url.origin) ?? []) {
        if (!(url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) continue
        if (prefix.length > specificity) { specificity = prefix.length; matchedProviders = [] }
        if (prefix.length === specificity) matchedProviders.push(id)
      }
    } catch { /* An unrecognized endpoint uses manufacturer metadata. */ }
  }
  const local = candidates.filter(entry => matchedProviders.includes(entry.provider))
  const manufacturer = candidates.filter(entry => entry.provider === family.provider)
  const eligible = local.length ? local : manufacturer.length ? manufacturer : candidates
  // Numeric versions, not lexicographic order; retain a smaller limit on ties.
  return eligible.sort((a, b) => compareModelVersions(b.family.version, a.family.version)
    || a.limit[0] - b.limit[0] || (a.limit[1] ?? a.limit[0]) - (b.limit[1] ?? b.limit[0])
    || (b.limit[2] ?? 8192) - (a.limit[2] ?? 8192) || a.model.localeCompare(b.model))[0]
}

function limitsForProvider(model: string, baseUrl?: string): Limit[] {
  if (!baseUrl) return []
  let url: URL
  try { url = new URL(baseUrl) } catch { return [] }
  let specificity = -1
  let matches: Limit[] = []
  for (const { id, prefix } of indexes.byOrigin.get(url.origin) ?? []) {
    const provider = indexes.providers[id]
    if (!Object.hasOwn(provider.models, model)) continue
    if (!(url.pathname === prefix || url.pathname.startsWith(prefix + '/'))) continue
    if (prefix.length > specificity) { specificity = prefix.length; matches = [] }
    if (prefix.length === specificity) matches.push(provider.models[model])
  }
  return matches
}

export function resolveModelContextBudget(model: string, options: ModelBudgetOptions = {}): ModelContextBudget {
  const { providers, byModel } = indexes
  if (options.contextWindow !== undefined && !validModelContext(options.contextWindow)) throw new Error('上下文窗口必须是 1,024–100,000,000 之间的整数')
  // A capacity the endpoint advertises outranks every local guess, but never a value the user typed.
  const declared = options.contextWindow === undefined && validModelContext(options.declaredContextWindow) ? options.declaredContextWindow : undefined
  const declaredOutput = validModelContext(options.declaredMaxOutputTokens) ? options.declaredMaxOutputTokens : undefined
  // Local tables describe other deployments of the same name; mixing them into an advertised
  // window would reserve output space the endpoint never promised.
  const providerLimits = declared === undefined ? limitsForProvider(model, options.baseUrl) : []
  let limits = declared === undefined ? (providerLimits.length ? providerLimits : byModel.get(model) ?? []) : []
  // Resolve exact provider-qualified aliases before attempting family inference.
  if (!limits.length && declared === undefined && model.includes('/')) {
    const slash = model.indexOf('/')
    const providerId = model.slice(0, slash)
    const provider = Object.hasOwn(providers, providerId) ? providers[providerId] : undefined
    const id = model.slice(slash + 1)
    if (provider && Object.hasOwn(provider.models, id)) limits = [provider.models[id]]
  }
  // Prefer explicit total-context metadata; legacy input-only records fill gaps.
  if (limits.some(limit => limit[3] === 0)) limits = limits.filter(limit => limit[3] === 0)
  const inferred = !limits.length && options.contextWindow === undefined && declared === undefined ? inferFamilyLimit(model, options.baseUrl) : undefined
  if (inferred) limits = [inferred.limit]
  const followsAdvertisedWindow = options.contextWindow !== undefined || declared !== undefined
  const contextWindow = options.contextWindow ?? declared ?? (limits.length ? Math.min(...limits.map(limit => limit[0])) : UNKNOWN_MODEL_CONTEXT)
  // Reserve the documented maximum output (up to half the window), plus 5% safety
  // below the runtime's effective window. Separate input ceilings are also respected.
  const output = declaredOutput ?? (limits.length ? Math.max(...limits.map(limit => limit[2] ?? 8192)) : 8192)
  const reserve = Math.min(output, Math.floor(contextWindow / 2))
  const input = Math.min(validModelContext(options.declaredMaxInputTokens) ? options.declaredMaxInputTokens : contextWindow,
    followsAdvertisedWindow ? contextWindow : Math.min(contextWindow, ...limits.map(limit => limit[1] ?? limit[0])))
  const calculatedLimit = Math.max(1, Math.floor(Math.min(contextWindow * 0.9, input * 0.9, contextWindow - reserve) * 0.95))
  const autoCompactTokenLimit = options.allowLongerContext ? calculatedLimit : Math.min(calculatedLimit, STANDARD_AUTO_COMPACT_LIMIT)
  return {
    contextWindow, autoCompactTokenLimit,
    source: options.contextWindow !== undefined ? 'override' : declared !== undefined ? 'declared' : providerLimits.length ? 'provider' : inferred ? 'inferred' : limits.length ? 'registry' : 'fallback',
    ...(inferred ? { inferredFrom: inferred.model, inferredProvider: inferred.provider } : {})
  }
}
