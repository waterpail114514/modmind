/** Offsets on one execution attempt's active clock, in milliseconds. */
export interface AiRunTiming {
  runId: string
  startMs: number
  endMs: number
}

export interface LiveRunElapsed {
  runId: string
  sessionId?: string
  elapsedMs: number
}

/** A resumed attempt has its own zero, even if the conversation and tool IDs are reused. */
export function mergeRunTiming(previous?: AiRunTiming, next?: AiRunTiming): AiRunTiming | undefined {
  if (!next) return previous
  if (!previous || previous.runId !== next.runId) return next
  return { runId: next.runId, startMs: Math.min(previous.startMs, next.startMs), endMs: Math.max(previous.endMs, next.endMs) }
}
