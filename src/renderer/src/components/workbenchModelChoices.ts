import { WORKBENCH_TIERS, type WorkbenchTier } from '../../../shared/smartWorkflow'

export interface WorkbenchModelChoices {
  tier?: WorkbenchTier
  onTierChange: (tier: WorkbenchTier) => Promise<boolean>
  disabled?: boolean
}

export const workbenchTierDescriptions: Record<WorkbenchTier, string> = {
  quick: '轻量模型优先，适合简短问答和小改动。',
  balanced: '按任务难度选模，兼顾日常开发的速度和效果。',
  craft: '推理模型优先，适合复杂开发和精细建模。'
}

export function workbenchTierName(tier: WorkbenchTier) {
  return `ModMind-GPT-${WORKBENCH_TIERS[tier]}`
}

export function matchingWorkflowTiers(family: string, query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return (Object.keys(WORKBENCH_TIERS) as WorkbenchTier[]).filter(tier => {
    if (!terms.length) return family === '推荐' || family === '全部'
    const name = `${workbenchTierName(tier)} ${tier} 全托管 自动 模型调度 auto`.toLowerCase()
    return terms.every(term => name.includes(term))
  })
}
