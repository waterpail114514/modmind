import type { AiTokenUsage } from './types'

const validCount = (value: number | undefined): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/**
 * The prompt size of one measurement, excluding that measurement's output.
 *
 * A cumulative record describes billing across a whole run, so its prompt count
 * says nothing about how full the window is now; only an explicit context
 * measurement or a per-request input count may be read as pressure.
 */
export function contextTokens(usage: AiTokenUsage | undefined): number | undefined {
  if (!usage) return undefined
  if (validCount(usage.contextTokens)) return usage.contextTokens
  return !usage.cumulative && validCount(usage.inputTokens) ? usage.inputTokens : undefined
}

/**
 * Whether a measurement still describes the route currently selected.
 *
 * A model or backend change makes every earlier number describe a different
 * window, so callers must not carry it forward — but a value the user or the
 * provider only changed (a new contextWindow) must NOT discard the measurement.
 * Both `mergeContextUsage` and `latestContextUsage` route through this test so
 * the rule has one definition.
 */
export function sameContextRoute(
  previous: Pick<AiTokenUsage, 'model' | 'backend'> | undefined,
  incoming: Pick<AiTokenUsage, 'model' | 'backend'> | undefined
): boolean {
  if (!previous || !incoming) return true
  if (incoming.model && previous.model && incoming.model !== previous.model) return false
  if (incoming.backend && previous.backend && incoming.backend !== previous.backend) return false
  return true
}

export interface ContextPressure {
  /** Measured prompt size of the last observation, excluding that observation's output. */
  pressureTokens?: number
  /** Prompt size the next request carries: pressure plus the reply this turn produced. */
  projectedTokens?: number
  /** Capacity the pressure is measured against; absent until a window is known. */
  contextWindow?: number
  /** Occupancy of the last measured request, 0..1, present only with a usable window. */
  ratio?: number
  /** Occupancy the next request reaches if nothing is trimmed first, 0..1. */
  projectedRatio?: number
}

/**
 * The three numbers the workbench needs, derived in one place.
 *
 * Pressure and projection answer different questions: pressure is what the
 * provider actually charged the window last time, while the projection is what
 * the next request will carry — the same prompt plus the reply it produced. A
 * ring driven by pressure alone reads calm right up until the request fails, so
 * the warning level uses the projection while the label keeps reporting the
 * measured value.
 *
 * They are not an atomic observation of one request: each field follows the last
 * record that carried it, which is why the model/backend change rule above
 * matters more than exactness here.
 */
export function contextPressure(usage: AiTokenUsage | undefined): ContextPressure {
  if (!usage) return {}
  const measured = contextTokens(usage)
  // A cumulative record describes billing for a whole run; its input count would
  // dwarf the window, so it may only ever contribute an explicit context
  // measurement — never a prompt size derived from per-record counters.
  const pressure = usage.cumulative && !validCount(usage.contextTokens) ? undefined : measured
  // A reply is re-sent as part of the next prompt. Billing-only records report
  // cumulative counters, so adding their output would inflate the projection.
  const reply = !usage.cumulative && validCount(usage.outputTokens) ? usage.outputTokens : undefined
  const projected = pressure === undefined ? undefined : pressure + (reply ?? 0)
  const window = validCount(usage.contextWindow) && usage.contextWindow > 0 ? usage.contextWindow : undefined
  return {
    ...(pressure !== undefined ? { pressureTokens: pressure } : {}),
    ...(projected !== undefined ? { projectedTokens: projected } : {}),
    ...(window !== undefined ? { contextWindow: window } : {}),
    ...(pressure !== undefined && window !== undefined ? { ratio: pressure / window } : {}),
    ...(projected !== undefined && window !== undefined ? { projectedRatio: projected / window } : {})
  }
}

/** Configuration and billing events must not erase the last measured context. */
export function mergeContextUsage(previous: AiTokenUsage | undefined, incoming: AiTokenUsage | undefined): AiTokenUsage | undefined {
  if (!incoming) return previous
  if (!sameContextRoute(previous, incoming)) previous = undefined
  const next = { ...previous }
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue
    if (typeof value === 'number' && (!validCount(value) || key === 'contextWindow' && value === 0)) continue
    Object.assign(next, { [key]: value })
  }
  const used = contextTokens(incoming) ?? contextTokens(previous)
  if (used !== undefined) next.contextTokens = used
  if (previous && Object.keys(next).every(key => next[key as keyof AiTokenUsage] === previous[key as keyof AiTokenUsage])) return previous
  return next
}

/** Read the locally persisted projection, including older partial usage records. */
export function latestContextUsage(items: readonly { usage?: AiTokenUsage }[], selection?: Pick<AiTokenUsage, 'model' | 'backend'>): AiTokenUsage | undefined {
  let usage: AiTokenUsage | undefined
  for (const item of items) if (item.usage) usage = mergeContextUsage(usage, item.usage)
  return usage && sameContextRoute(usage, selection) ? usage : undefined
}
