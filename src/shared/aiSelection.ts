import { isWorkbenchTier, type WorkbenchTier } from './smartWorkflow'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort } from './modelReasoning'
import { validateQuotaModelSelection } from './quotaModels'
import type { AgentSettings, BeginnerAiPreferences, BeginnerReasoningLevel, CodingBackend } from './types'

export const LOCAL_CODEX_ACCOUNT = '@local'
export interface ComposerModelRoute { codexProfileId?: string }
export interface AiModelSelection extends ComposerModelRoute { model: string; reasoningLevel: BeginnerReasoningLevel; account?: string; billing?: 'quota' | 'free'; group?: string }
export interface SurfaceAiSelection extends AiModelSelection { backend: CodingBackend; managedTier?: WorkbenchTier }
export interface PaidTaskRoute { owner: string; account: string; group: string | null; localSwitch: number }

export function normalizeAiModelSelection(value: unknown): AiModelSelection | undefined {
  if (value === undefined || value === null) return undefined
  if (!value || typeof value !== 'object') throw new Error('AI 选择无效')
  const record = value as Record<string, unknown>
  const model = typeof record.model === 'string' ? record.model.trim() : ''
  if (!model || model.length > 256 || /[\x00-\x1f]/.test(model)) throw new Error('请选择模型')
  const reasoningLevel = record.reasoningLevel === 'auto' || record.reasoningLevel === undefined ? DEFAULT_REASONING_EFFORT : record.reasoningLevel
  if (!isReasoningEffort(reasoningLevel)) throw new Error('思考强度无效')
  const route = validateQuotaModelSelection({ ...(record.account !== undefined ? { account: record.account } : {}), ...(record.billing !== undefined ? { billing: record.billing } : {}), ...(record.group !== undefined ? { group: record.group } : {}) })
  const profile = record.codexProfileId
  if (profile !== undefined && (typeof profile !== 'string' || (profile !== LOCAL_CODEX_ACCOUNT && !/^[a-zA-Z0-9_-]{1,100}$/.test(profile)) || record.backend === 'quota' || Object.keys(route).length)) throw new Error('模型连接无效')
  return { model, reasoningLevel, ...route, ...(typeof profile === 'string' ? { codexProfileId: profile } : {}) }
}

export function readSurfaceAiSelection(value: string | null): SurfaceAiSelection | undefined {
  try {
    const record = JSON.parse(value ?? 'null')
    const selection = normalizeAiModelSelection(record)
    return selection && ['quota', 'codex'].includes(record.backend) ? { ...selection, backend: record.backend, ...(record.backend === 'quota' && isWorkbenchTier(record.managedTier) ? { managedTier: record.managedTier } : {}) } : undefined
  } catch { return undefined }
}

export function codexProfileReasoningOptions(id: string | undefined, activeId: string | null | undefined, agents: AgentSettings['externalAgents'], profiles: AgentSettings['codexProfiles']) {
  if (!id || id === activeId) return agents?.codex?.reasoningEffortOptions
  return profiles?.find(profile => profile.id === id)?.reasoningEffortOptions
}

export function defaultAiSelection(backend: CodingBackend, preferences: BeginnerAiPreferences, agents?: AgentSettings['externalAgents']): SurfaceAiSelection {
  const external = backend === 'quota' ? undefined : agents?.[backend]
  return { backend, model: backend === 'quota' ? preferences.model : external?.model ?? '', reasoningLevel: backend === 'quota' ? preferences.reasoningLevel : external?.reasoningEffort ?? DEFAULT_REASONING_EFFORT, ...(backend === 'quota' && preferences.account ? { account: preferences.account, billing: preferences.billing, ...(preferences.group ? { group: preferences.group } : {}) } : {}) }
}

/** Per-run overrides never write the user's defaults. */
export function settingsForAiSelection(settings: AgentSettings, backend: CodingBackend, selection?: AiModelSelection): AgentSettings {
  if (!selection || backend === 'quota') return settings
  return { ...settings, externalAgents: { ...settings.externalAgents, [backend]: {
    ...settings.externalAgents?.[backend], model: selection.model,
    reasoningEffort: selection.reasoningLevel
  } } }
}
