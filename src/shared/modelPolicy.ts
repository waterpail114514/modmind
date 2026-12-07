import bundled from './modelPolicy.json'
import type { WorkbenchTier } from './smartWorkflow'

export interface ManagedModelLevel {
  models: string[]
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'
  fallbackEffort?: ManagedModelLevel['effort']
  preferAdvertisedXhigh?: boolean
}
export interface RecommendedSlot { ids: string[]; billing?: 'quota' | 'free'; matchGeminiAliases?: boolean }
export interface ManagedRoutes {
  preferred: { account: string; group?: string }[]
  allowOtherRoutes: boolean
  preferCurrent: boolean
}
export type ModelPolicy = Omit<typeof bundled, 'levels' | 'managedRoutes' | 'recommendations' | 'geminiAliases' | 'geminiRoute'> & {
  levels: Record<WorkbenchTier, ManagedModelLevel[]>
  managedRoutes: Record<Exclude<WorkbenchTier, 'gemini'>, ManagedRoutes>
  recommendations: RecommendedSlot[]
  geminiAliases: Record<string, string>
  geminiRoute: { account: string; groupIds: string[]; familyLabels: string[]; relayLabels: string[] }
}

/**
 * 官网 modelPolicy.json 维护选模器的型号介绍与推荐、新手选模卡、托管候选与线路、默认与候补。
 * 这里的 JSON 随桌面版提供离线值。消费端读 modelPolicy() 或 policyModelMetadata()，以便官网更新后立即采用新值。
 * 额度账号实际可用的型号来自设备目录。字段和更新步骤见 docs/quota-model-switching.zh-CN.md 的「官网模型策略与上下文表」。
 */
export const bundledModelPolicy = bundled as ModelPolicy
let activePolicy = bundledModelPolicy
let metadata = indexModels(activePolicy)
function indexModels(policy: ModelPolicy) {
  return new Map(policy.models.map(model => [model.id, model]))
}

export const modelPolicy = () => activePolicy
export const policyModelMetadata = (id: string) => metadata.get(id)
export function setModelPolicy(policy: ModelPolicy): void {
  activePolicy = policy
  metadata = indexModels(policy)
}
