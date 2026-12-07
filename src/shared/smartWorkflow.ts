import { modelPolicy } from './modelPolicy'
import type { QuotaModelCatalog, QuotaModelOption } from './quotaModels'

export type WorkbenchTier = 'quick' | 'balanced' | 'craft' | 'gemini'
export type WorkbenchModelMode = 'managed' | 'manual'
export const WORKBENCH_TIERS = { quick: '快速', balanced: '均衡', craft: '精工', gemini: 'ModMind-Gemini-CH₄' } as const
export const SPECIALIST_LEVELS = [1, 2, 3, 4, 5] as const
export type SpecialistLevel = typeof SPECIALIST_LEVELS[number]
export const DEFAULT_SPECIALIST_LEVEL: SpecialistLevel = 3
export const MAX_SPECIALIST_FILES = 128

export function isWorkbenchTier(value: unknown): value is WorkbenchTier {
  return typeof value === 'string' && Object.hasOwn(WORKBENCH_TIERS, value)
}

export function isSpecialistLevel(value: unknown): value is SpecialistLevel {
  return Number.isInteger(value) && SPECIALIST_LEVELS.includes(value as SpecialistLevel)
}

export function managedModelId(id: string): string {
  return id.toLowerCase().replace(/^(?:google|openai)\//, '')
}

export function isLsOfficialGeminiRoute(account?: string, group?: string | null, label?: string): boolean {
  const policy = modelPolicy().geminiRoute
  if (account !== policy.account || !group) return false
  if (policy.groupIds.includes(group)) return true
  const normalized = label?.toLowerCase().replace(/[\s-]+/g, '') ?? ''
  return policy.familyLabels.some(part => normalized.includes(part.toLowerCase())) &&
    policy.relayLabels.some(part => normalized.includes(part.toLowerCase()))
}

export function managedRouteRank(tier: Exclude<WorkbenchTier, 'gemini'>, route: { account?: string; group?: string | null }): number {
  const policy = modelPolicy().managedRoutes[tier]
  const rank = policy.preferred.findIndex(entry => entry.account === route.account && (entry.group === undefined || entry.group === route.group))
  if (rank >= 0) return rank
  return policy.allowOtherRoutes ? policy.preferred.length : Infinity
}

export function workbenchTierAllowsModel(tier: WorkbenchTier, model: QuotaModelOption, routes?: QuotaModelCatalog['routes']): boolean {
  if (tier !== 'gemini') return model.billing === 'quota' && Boolean(model.account) && Number.isFinite(managedRouteRank(tier, model))
  const route = routes?.find(route => route.account === model.account && route.group === model.group)
  return model.billing === 'quota' && (isLsOfficialGeminiRoute(model.account, model.group, model.groupLabel) ||
    isLsOfficialGeminiRoute(model.account, model.group, route?.label))
}

/** Display uses the complete provider directory, even during a failed check or a route switch. */
export function visibleWorkbenchTiers(catalog?: Pick<QuotaModelCatalog, 'providers' | 'routes' | 'models'>): WorkbenchTier[] {
  if (!catalog) return []
  const seen = (account: string | undefined) => Boolean(account && (!catalog.providers || catalog.providers.some(provider => provider.account === account && provider.kind === 'paid')))
  const routes = catalog.routes?.filter(route => route.kind !== 'free' && seen(route.account)) ?? []
  const models = catalog.models.filter(model => model.billing === 'quota' && seen(model.account))
  const candidates = new Set(['quick', 'balanced', 'craft'].flatMap(tier => modelPolicy().levels[tier as WorkbenchTier].flatMap(level => level.models)))
  const isGpt = (id: string) => managedModelId(id).startsWith('gpt-') || candidates.has(managedModelId(id))
  const gptTiers = (['quick', 'balanced', 'craft'] as const).filter(tier =>
    models.some(model => Number.isFinite(managedRouteRank(tier, model)) && isGpt(model.id)) ||
    routes.some(route => Number.isFinite(managedRouteRank(tier, route)) && (route.models?.some(isGpt) || /\bgpt\b/i.test(route.label ?? '') ||
      !route.models?.length && !isLsOfficialGeminiRoute(route.account, route.group, route.label))))
  const geminiExists = routes.some(route => isLsOfficialGeminiRoute(route.account, route.group, route.label)) ||
    models.some(model => isLsOfficialGeminiRoute(model.account, model.group, model.groupLabel))
  return [...gptTiers, ...(geminiExists ? ['gemini'] as const : [])]
}

export function workflowPreferences(value: { smartWorkflow?: unknown; workbenchModelMode?: unknown; workbenchTier?: unknown }, legacyManual = false) {
  const mode: WorkbenchModelMode = value.workbenchModelMode === 'manual' || value.workbenchModelMode !== 'managed' && legacyManual ? 'manual' : 'managed'
  const tier: WorkbenchTier = isWorkbenchTier(value.workbenchTier) ? value.workbenchTier : 'balanced'
  return { smartWorkflow: value.smartWorkflow !== false, workbenchModelMode: mode, workbenchTier: tier }
}
