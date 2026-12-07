import { modelPolicy } from '../shared/modelPolicy'
import { createHash } from 'node:crypto'
import { beginnerReasoningLevelFor, migrateLegacyReasoningLevel } from '../shared/aiPreferences'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort, normalizeReasoningEffortOptions, reasoningSelectionEffort, selectedReasoningEfforts } from '../shared/modelReasoning'
import { normalizeModelAutoCompactTokenLimits, normalizeModelContextWindows } from '../shared/modelContext'
import type { AiModelInfo, BeginnerAiPreferences, BeginnerReasoningLevel } from '../shared/types'
import { validProviderAccount, validProviderKind } from '../shared/providerAccounts'

export interface StoredQuotaModelPreferences {
  version: 3
  current: BeginnerAiPreferences
  profiles: Record<string, BeginnerAiPreferences>
}

type LegacyPreferences = Partial<BeginnerAiPreferences> & { reasoningEffort?: unknown }

function reasoningLevel(value: unknown, model: string, legacyEffort: unknown, fallback: BeginnerReasoningLevel): BeginnerReasoningLevel {
  if (value === 'auto') return DEFAULT_REASONING_EFFORT
  if (isReasoningEffort(value)) return value
  if (legacyEffort !== undefined) return beginnerReasoningLevelFor(model, legacyEffort)
  return fallback
}

export function normalizeQuotaModelPreferences(value: unknown, fallback: BeginnerAiPreferences): BeginnerAiPreferences {
  const record = value && typeof value === 'object' ? value as LegacyPreferences : {}
  const model = typeof record.model === 'string' && record.model.trim()
    ? record.model.trim().slice(0, 256)
    : fallback.model
  const modelContextWindows = normalizeModelContextWindows(record.modelContextWindows)
  const modelAutoCompactTokenLimits = normalizeModelAutoCompactTokenLimits(record.modelAutoCompactTokenLimits)
  const reasoningEffortOptions = normalizeReasoningEffortOptions(record.reasoningEffortOptions)
  const selectedLevel = reasoningLevel(record.reasoningLevel, model, record.reasoningEffort, fallback.reasoningLevel)
  return {
    model,
    ...(validProviderAccount(record.account) && validProviderKind(record.account, record.billing === 'free' ? 'free' : 'paid') ? { account: record.account, billing: record.billing === 'free' ? 'free' as const : 'quota' as const } : {}),
    ...(validProviderKind(record.account, 'paid') && record.billing !== 'free' && typeof record.group === 'string' && record.group.trim() && record.group.length <= 512 && !/[\x00-\x1f\x7f]/.test(record.group) ? { group: record.group } : {}),
    reasoningLevel: reasoningSelectionEffort(selectedLevel, undefined, selectedReasoningEfforts(model, reasoningEffortOptions)),
    fastMode: typeof record.fastMode === 'boolean' ? record.fastMode : fallback.fastMode,
    ...(modelContextWindows ? { modelContextWindows } : {}),
    ...(modelAutoCompactTokenLimits ? { modelAutoCompactTokenLimits } : {}),
    ...(reasoningEffortOptions ? { reasoningEffortOptions } : {})
  }
}

export function parseStoredQuotaModelPreferences(value: unknown, defaults: BeginnerAiPreferences): StoredQuotaModelPreferences {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const read = (value: unknown): BeginnerAiPreferences => {
    const normalized = normalizeQuotaModelPreferences(value, defaults)
    if (record.version === 3) return normalized
    const old = value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const migrated = old.reasoningEffort !== undefined
      ? beginnerReasoningLevelFor(normalized.model, old.reasoningEffort)
      : migrateLegacyReasoningLevel(normalized.model, old.reasoningLevel)
    return { ...normalized, reasoningLevel: reasoningSelectionEffort(migrated, undefined, selectedReasoningEfforts(normalized.model, normalized.reasoningEffortOptions)) }
  }
  if ((record.version === 2 || record.version === 3) && record.current && typeof record.current === 'object') {
    const current = read(record.current)
    const profiles: Record<string, BeginnerAiPreferences> = {}
    if (record.profiles && typeof record.profiles === 'object') {
      for (const [key, profile] of Object.entries(record.profiles as Record<string, unknown>)) {
        if (/^[a-f0-9]{24}$/.test(key)) profiles[key] = read(profile)
      }
    }
    return { version: 3, current, profiles }
  }
  return { version: 3, current: read(value), profiles: {} }
}

export function quotaPreferenceKey(baseUrl: string, apiKey: string): string {
  return createHash('sha256').update(`${baseUrl.trim()}\n${apiKey.trim()}`).digest('hex').slice(0, 24)
}

export function quotaProfileKey(siteUrl: string, username: string, baseUrl: string): string {
  return createHash('sha256').update(JSON.stringify([siteUrl, username, baseUrl])).digest('hex').slice(0, 24)
}

export function activeQuotaModelPreferences(store: StoredQuotaModelPreferences, preferenceKey?: string): BeginnerAiPreferences {
  if (!preferenceKey) return store.current
  if (store.profiles[preferenceKey]) return store.profiles[preferenceKey]
  // A new route can reuse model choices, but not another deployment's limits.
  const { modelContextWindows: _windows, modelAutoCompactTokenLimits: _compactLimits, reasoningEffortOptions: _reasoningOptions, ...preferences } = store.current
  return preferences
}

export function chooseAvailableQuotaModel(ids: string[], preferred = modelPolicy().defaultModel): string | undefined {
  const available = ids.filter(id => !/auto[-_]?review/i.test(id))
  if (available.includes(preferred)) return preferred
  return modelPolicy().replacementOrder.find(id => available.includes(id)) ?? available[0]
}

export function resolveQuotaModelPreferences(
  store: StoredQuotaModelPreferences,
  preferenceKey: string,
  models: AiModelInfo[]
): { store: StoredQuotaModelPreferences; preferences: BeginnerAiPreferences; modelChanged: boolean; restored: boolean } {
  const restored = Boolean(store.profiles[preferenceKey])
  const preferred = activeQuotaModelPreferences(store, preferenceKey)
  const available = chooseAvailableQuotaModel(models.map(model => model.id), preferred.model)
  if (models.length && !available) throw new Error('当前线路没有可用于任务的模型')
  const model = available ?? preferred.model
  const preferences = { ...preferred, model, ...(model !== preferred.model ? { reasoningLevel: DEFAULT_REASONING_EFFORT } : {}) }
  return {
    store: { version: 3, current: preferences, profiles: { ...store.profiles, [preferenceKey]: preferred } },
    preferences,
    modelChanged: model !== preferred.model,
    restored
  }
}

export function updateQuotaModelPreferences(
  store: StoredQuotaModelPreferences,
  preferences: BeginnerAiPreferences,
  preferenceKey?: string
): StoredQuotaModelPreferences {
  return {
    version: 3,
    current: preferences,
    profiles: preferenceKey ? { ...store.profiles, [preferenceKey]: preferences } : store.profiles
  }
}
