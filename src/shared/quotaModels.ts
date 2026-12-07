import { policyModelMetadata } from './modelPolicy'
import type { AiModelInfo, BeginnerAiPreferences } from './types'
import { validProviderKind } from './providerAccounts'
import { geminiModelMetadata } from './geminiModels'
import { isKnownNonChatModel } from './modelCapabilities'

export interface QuotaRoute { account: string; group: string | null; label?: string }
export type ModelBilling = 'quota' | 'free'
export interface QuotaModelSelection { billing?: ModelBilling; account?: string; group?: string; scope?: 'settings' | 'workspace' | 'inspiration' }
export interface QuotaModelOption extends AiModelInfo {
  name: string; family: string; description: string; recommended: boolean
  available: boolean; unavailableReason?: string
  optionKey: string; billing: ModelBilling; account?: string
  /** Present only when the chosen upstream route explicitly advertises no cache. */
  noCache?: true
  providerLabel?: string
  group?: string | null
  groupLabel?: string
  routeCurrent?: boolean
  modelEvidence?: 'verified' | 'unknown'
}
export interface QuotaModelCatalog {
  models: QuotaModelOption[]; currentModel: string; currentRoute?: QuotaRoute
  connected: boolean; canSwitch: boolean; stale: boolean; checkedAt: number | null
  billing: 'quota' | 'free' | 'custom'; message?: string; recoveryRequired: boolean; pendingModel?: string
  currentOptionKey: string; pendingSelection?: QuotaModelSelection
  protocolVersion?: 2
  bindings?: Partial<Record<'workspace' | 'inspiration', import('./aiSelection').AiModelSelection>>
  routes?: Array<QuotaRoute & { current: boolean; available: boolean; providerLabel?: string; kind?: 'free' | 'paid'; models?: string[] }>
  selectionRequired?: boolean
  providers?: Array<{ account: string; label: string; kind: 'free' | 'paid' }>
}
export interface QuotaModelSwitchResult {
  status: 'ok' | 'error'; message: string; preferences?: BeginnerAiPreferences
  catalog: QuotaModelCatalog
  selection?: import('./aiSelection').AiModelSelection
  linkedSelections?: Partial<Record<'workspace' | 'inspiration', import('./aiSelection').AiModelSelection>>
  requiresProviderSync?: boolean
}
// Account-visible snapshot probed 2026-10-02. Hints are intersected with live groups;
// a selected route must still list the exact model before the preference is saved.
// Supplier 1 is retired. Never infer routing from manufacturer metadata alone.
export const QUOTA_ROUTE_HINTS = [
  {
    "group": "gpt-pro（混池）",
    "models": [
      "gpt-5.5",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-sol"
    ]
  },
  {
    "group": "GPT-MAX（纯血pro池）禁止逆向 触发多次cyber封号",
    "models": [
      "gpt-5.5",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-luna",
      "gpt-6-sol",
      "gpt-6.1-sol"
    ]
  },
  {
    "group": "GPT6 Astra不降智分组",
    "models": [
      "gpt-5.6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6.1-sol"
    ]
  },
  {
    "group": "GPT 企业专用",
    "models": [
      "gpt-5.6-luna",
      "gpt-5.6-sol",
      "gpt-5.6-terra",
      "gpt-6-astra",
      "gpt-6-sol",
      "gpt-6.1-sol"
    ]
  },
  {
    "group": "Kimi",
    "models": [
      "kimi-k3"
    ]
  },
  {
    "group": "GLM",
    "models": [
      "glm-5.3-flash"
    ]
  },
  {
    "group": "Gemini",
    "models": [
      "gemini-3.1-pro-preview",
      "gemini-3.6-flash",
      "gemini-3.7-flash",
      "gemini-3.8-flash"
    ]
  },
  {
    "group": "Grok",
    "models": [
      "grok-4.5",
      "grok-4.6",
      "grok-4.7"
    ]
  }
] as const

// Only the usable free provider from the same account-visible probe is included.
// The OpenRouter login-only provider has no allowance and is not a model option.
export const FREE_ROUTE_HINTS = [{ account: 'trial:free-mtjzrt3s-l9afs', models: [
  'deepseek-v4-pro-0813', 'deepseek-v4.1-flash', 'glm-5.3', 'qwen3.8-flash'
] }] as const
export function quotaModelOptionKey(model: string, billing: ModelBilling, account?: string, group?: string | null): string {
  if (billing === 'quota' && group != null) return `quota-route:${JSON.stringify([account ?? 'secondary', group, model])}`
  return billing === 'free' ? `free:${account ?? ''}:${model}` : account && account !== 'secondary' ? `quota:${account}:${model}` : `quota:${model}`
}
export function validateQuotaModelSelection(value: unknown): QuotaModelSelection {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('模型版本选项无效')
  const v = value as Record<string, unknown>
  if (Object.keys(v).some(k => !['billing', 'account', 'group', 'scope'].includes(k)) || (v.billing !== undefined && v.billing !== 'quota' && v.billing !== 'free') || (v.scope !== undefined && !['settings', 'workspace', 'inspiration'].includes(String(v.scope)))) throw new Error('模型版本选项无效')
  if (v.group !== undefined && (v.billing === 'free' || typeof v.group !== 'string' || !v.group.trim() || v.group.length > 512 || /[\x00-\x1f\x7f]/.test(v.group))) throw new Error('付费分组选项无效')
  if (v.account !== undefined && !validProviderKind(v.account, v.billing === 'free' ? 'free' : 'paid')) throw new Error('免费或付费供应商选项无效')
  return { ...(v.billing ? { billing: v.billing as ModelBilling } : {}), ...(v.account ? { account: v.account as string } : {}), ...(v.group !== undefined ? { group: v.group as string } : {}), ...(v.scope ? { scope: v.scope as QuotaModelSelection['scope'] } : {}) }
}

export function quotaModelMetadata(id: string): { id: string; name: string; family: string; description: string; recommended: boolean } {
  return policyModelMetadata(id) ?? geminiModelMetadata(id) ?? { id, name: id,
    family: /^gpt-/i.test(id) ? 'GPT' : /^gemini-/i.test(id) ? 'Gemini' : /(?:^|\/)claude/i.test(id) ? 'Claude' : /^grok-/i.test(id) ? 'Grok' : /^kimi-/i.test(id) ? 'Kimi' : /^glm-/i.test(id) ? 'GLM' : /^deepseek-/i.test(id) ? 'DeepSeek' : /^qwen/i.test(id) ? 'Qwen' : /(?:^|\/)minimax/i.test(id) ? 'MiniMax' : '其他',
    description: '', recommended: false }
}
export function isValidQuotaModelId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\u0000-\u001f]/.test(id)
}
export function isSelectableQuotaModel(id: string): boolean {
  return isValidQuotaModelId(id) && !/(?:^|\/)codex-auto-review/i.test(id) && !isKnownNonChatModel(id)
}

/** Keep live provider labels for newly released models; bundled labels are hints. */
export function quotaModelDisplayMetadata(model: AiModelInfo): ReturnType<typeof quotaModelMetadata> {
  const fallback = quotaModelMetadata(model.id)
  if (model.policyDisplay) return fallback
  const text = (value: unknown, defaultValue: string): string => typeof value === 'string' && value.trim() ? value.trim() : defaultValue
  const curated = fallback.family === 'Gemini' || (fallback.family === 'GPT' || fallback.family === 'Claude') && Boolean(fallback.description)
  return { id: model.id, name: text(curated && model.name === model.id ? undefined : model.name, fallback.name), family: text(model.family, fallback.family),
    description: curated ? text(model.description, fallback.description) : typeof model.description === 'string' ? model.description : fallback.description,
    recommended: typeof model.recommended === 'boolean' ? model.recommended : fallback.recommended }
}


export function quotaCatalogLabels(model: AiModelInfo) {
  const policyDisplay = model.policyDisplay || (model.name === undefined && model.family === undefined && model.description === undefined && model.recommended === undefined)
  return { ...quotaModelDisplayMetadata(model), ...(policyDisplay ? { policyDisplay: true } : {}) }
}
