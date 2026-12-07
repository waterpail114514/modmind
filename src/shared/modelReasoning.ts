import type { ModelReasoningCapabilities, ReasoningEffort } from './types'

export const REASONING_EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'] as const
export const DEFAULT_REASONING_EFFORT = 'medium' as const
export const DEFAULT_CODEX_REASONING_EFFORTS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max']
export const MAX_SELECTABLE_REASONING_EFFORTS = 5
export function isReasoningEffort(value: unknown): value is ReasoningEffort {
  return typeof value === 'string' && (REASONING_EFFORTS as readonly string[]).includes(value)
}

export function normalizeReasoningEffortOptions(value: unknown): Record<string, ReasoningEffort[]> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const entries = Object.entries(value).filter(([id, efforts]) => id.length > 0 && id.length <= 512 && !/[\x00-\x1f]/.test(id)
    && Array.isArray(efforts) && efforts.length > 0 && efforts.length <= MAX_SELECTABLE_REASONING_EFFORTS
    && efforts.every(isReasoningEffort) && new Set(efforts).size === efforts.length).slice(0, 500)
  return entries.length ? Object.fromEntries(entries.map(([id, efforts]) => [id, REASONING_EFFORTS.filter(effort => (efforts as ReasoningEffort[]).includes(effort))])) : undefined
}

export function selectedReasoningEfforts(model: string, configured?: Record<string, ReasoningEffort[]>): ReasoningEffort[] {
  return reasoningOptions(undefined, normalizeReasoningEffortOptions(configured)?.[model])
}

export function codexReasoningCapabilities(capabilities: ModelReasoningCapabilities | undefined, efforts: ReasoningEffort[]): ModelReasoningCapabilities {
  return { source: capabilities?.source ?? 'unknown', controls: ['effort'], efforts, defaultEffort: DEFAULT_REASONING_EFFORT }
}
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

/** Read explicit capability fields; a reasoning=true flag alone establishes no levels. */
export function parseReasoningCapabilities(value: unknown, source: ModelReasoningCapabilities['source'] = 'provider'): ModelReasoningCapabilities | undefined {
  const model = record(value)
  if (!model) return undefined
  if (model.reasoning === false) return { source, supported: false, efforts: [], controls: [] }
  const nested = record(model.reasoning)
  const options = Array.isArray(model.reasoning_options) ? model.reasoning_options : []
  const effortOption = options.map(record).find(option => option?.type === 'effort')
  const levels = model.supported_reasoning_efforts ?? model.supported_reasoning_levels ?? nested?.supported_efforts ?? effortOption?.values
  const controls: ModelReasoningCapabilities['controls'] = []
  if (Array.isArray(levels)) controls.push('effort')
  if (options.some(option => record(option)?.type === 'toggle')) controls.push('toggle')
  const budget = options.map(record).find(option => option?.type === 'budget_tokens')
  if (budget) controls.push('budget_tokens')
  if (!controls.length && model.reasoning !== false) return undefined
  const values = Array.isArray(levels) ? levels.map(level => record(level)?.effort ?? level) : []
  const defaultEffort = model.default_reasoning_level ?? nested?.default_effort
  const budgetTokens = budget && typeof budget.min === 'number' && typeof budget.max === 'number'
    && Number.isSafeInteger(budget.min) && Number.isSafeInteger(budget.max) && budget.min >= 0 && budget.max >= budget.min
    ? { min: budget.min, max: budget.max } : undefined
  return {
    efforts: REASONING_EFFORTS.filter(effort => values.includes(effort)), controls, source,
    ...(typeof model.reasoning === 'boolean' ? { supported: model.reasoning } : {}),
    ...(isReasoningEffort(defaultEffort) && values.includes(defaultEffort) ? { defaultEffort } : {}),
    ...(budgetTokens ? { budgetTokens } : {})
  }
}

export function reasoningOptions(capabilities?: ModelReasoningCapabilities, allowedEfforts?: ReasoningEffort[]): ReasoningEffort[] {
  const options = allowedEfforts ?? capabilities?.efforts ?? DEFAULT_CODEX_REASONING_EFFORTS
  // Older custom lists could omit medium. Keep all their explicit choices.
  return options.includes(DEFAULT_REASONING_EFFORT) ? options : REASONING_EFFORTS.filter(effort => effort === DEFAULT_REASONING_EFFORT || options.includes(effort))
}

export function reasoningSelectionEffort(level: unknown, capabilities?: ModelReasoningCapabilities, allowedEfforts?: ReasoningEffort[]): ReasoningEffort {
  const options = reasoningOptions(capabilities, allowedEfforts)
  return isReasoningEffort(level) && options.includes(level) ? level : DEFAULT_REASONING_EFFORT
}

export function reasoningCapabilityNote(capabilities?: ModelReasoningCapabilities): string {
  if (!capabilities || capabilities.source === 'unknown') return '未获取到上游思考档位'
  if (capabilities.supported === false) return '此模型不支持思考参数'
  const source = capabilities.source === 'provider' ? '上游返回' : '公开能力表'
  if (capabilities.efforts.length) return `${source} · 所选档位按原值发送`
  if (capabilities.budgetTokens) return `此模型按思考预算控制（${capabilities.budgetTokens.min.toLocaleString('zh-CN')}–${capabilities.budgetTokens.max.toLocaleString('zh-CN')} tokens）`
  if (capabilities.controls.includes('toggle')) return '此模型仅提供思考开关'
  return '上游未提供可选思考档位'
}
