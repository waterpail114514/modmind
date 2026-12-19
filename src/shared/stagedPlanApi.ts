import type { StagedPlan } from './stagedPlan'

export interface StagedPlanStageInput {
  title: string
  prompt: string
  acceptance?: string
  confirmBeforeStart?: boolean
  carrySummary?: boolean
}

export interface StagedPlanStagePatch {
  title?: string
  prompt?: string
  acceptance?: string
  confirmBeforeStart?: boolean
  carrySummary?: boolean
}

export interface StagedPlanCreateInput {
  title?: string
  autoAdvance?: boolean
  stages: StagedPlanStageInput[]
}

/** Renderer API for project-local staged plans ("待办工程"). `projectPath` is always project-relative-safe. */
export interface StagedPlanApi {
  list: (projectPath: string) => Promise<StagedPlan[]>
  create: (projectPath: string, input: StagedPlanCreateInput) => Promise<StagedPlan>
  updateStage: (projectPath: string, planId: string, stageId: string, patch: StagedPlanStagePatch) => Promise<StagedPlan>
  addStage: (projectPath: string, planId: string, input: StagedPlanStageInput, afterStageId?: string) => Promise<StagedPlan>
  removeStage: (projectPath: string, planId: string, stageId: string) => Promise<StagedPlan>
  moveStage: (projectPath: string, planId: string, stageId: string, toIndex: number) => Promise<StagedPlan>
  setAutoAdvance: (projectPath: string, planId: string, enabled: boolean) => Promise<StagedPlan>
  remove: (projectPath: string, planId: string) => Promise<void>
  /** Starts the next pending stage in a fresh conversation. */
  startStage: (projectPath: string, planId: string) => Promise<{ conversationId: string }>
  /** Clears a hold and starts the stage again in a fresh conversation. */
  retryStage: (projectPath: string, planId: string) => Promise<{ conversationId: string }>
  /** Skips the current stage so the plan can move past it. */
  skipStage: (projectPath: string, planId: string) => Promise<StagedPlan>
}
