import { WORKBENCH_TIERS, type WorkbenchTier } from '../../../shared/smartWorkflow'

export interface WorkbenchModelChoices {
  tier?: WorkbenchTier
  availableTiers?: readonly WorkbenchTier[]
  onTierChange: (tier: WorkbenchTier) => Promise<boolean>
  disabled?: boolean
}

export const workbenchTierDescriptions: Record<WorkbenchTier, string> = {
  quick: '轻量模型优先，适合简短问答和小改动。',
  balanced: '按任务难度选模，兼顾日常开发的速度和效果。',
  craft: '推理模型优先，适合复杂开发和精细建模。',
  gemini: '按需搭配不同模型，适合日常开发和多步骤任务。'
}

export function workbenchTierName(tier: WorkbenchTier) {
  return tier === 'gemini' ? WORKBENCH_TIERS.gemini : `ModMind-GPT-${WORKBENCH_TIERS[tier]}`
}

export function matchingWorkflowTiers(family: string, query: string, tiers: readonly WorkbenchTier[] = ['quick', 'balanced', 'craft']) {
  const terms = query.trim().normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
  return tiers.filter(tier => {
    if (!terms.length) return family === '推荐' || family === '全部' || (tier === 'gemini' ? family === 'Gemini' : family === 'GPT')
    const name = `${workbenchTierName(tier)} ${tier} 全托管 自动 模型调度 auto`.normalize('NFKC').toLowerCase()
    return terms.every(term => name.includes(term))
  })
}
