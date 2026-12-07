import { DEFAULT_REASONING_EFFORT, isReasoningEffort } from './modelReasoning'
import type { BeginnerReasoningLevel, ReasoningEffort } from './types'

export function beginnerReasoningEffort(_model: string, level: unknown): ReasoningEffort {
  return isReasoningEffort(level) ? level : DEFAULT_REASONING_EFFORT
}

export function beginnerReasoningLevelFor(_model: string, effort: unknown): BeginnerReasoningLevel {
  return beginnerReasoningEffort(_model, effort)
}

/** Only used once when reading the old four-label preference format. */
export function migrateLegacyReasoningLevel(model: string, level: unknown): BeginnerReasoningLevel {
  const index = ['low', 'medium', 'high', 'extreme'].indexOf(String(level))
  if (index < 0) return DEFAULT_REASONING_EFFORT
  const efforts: ReasoningEffort[] = /gpt-5\.6-sol/i.test(model) ? ['medium', 'high', 'xhigh', 'max'] : ['high', 'xhigh', 'max', 'ultra']
  return efforts[index]
}
