export type WorkbenchTier = 'quick' | 'balanced' | 'craft'
export type WorkbenchModelMode = 'managed' | 'manual'
export const WORKBENCH_TIERS = { quick: '快速', balanced: '均衡', craft: '精工' } as const

export function workflowPreferences(value: { smartWorkflow?: unknown; workbenchModelMode?: unknown; workbenchTier?: unknown }, legacyManual = false) {
  const mode: WorkbenchModelMode = value.workbenchModelMode === 'manual' || value.workbenchModelMode !== 'managed' && legacyManual ? 'manual' : 'managed'
  const tier: WorkbenchTier = value.workbenchTier === 'quick' || value.workbenchTier === 'craft' ? value.workbenchTier : 'balanced'
  return { smartWorkflow: value.smartWorkflow !== false, workbenchModelMode: mode, workbenchTier: tier }
}
