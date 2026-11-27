/**
 * Renderer-side guard for a workbench turn whose main-process call never returns.
 *
 * The renderer only leaves 正在处理 when the AI IPC call settles, so a stuck host
 * (a CLI that exited while a child kept its pipes open, a hung snapshot write)
 * would spin forever even though the answer already exists. The host now
 * publishes the answer before its bookkeeping and bounds every post-answer await;
 * this guard is the last resort for the remaining ways a call can hang.
 *
 * It deliberately does not invent a result: it only turns an indistinguishable
 * spinner into a state the user can act on.
 */

/** How long a running turn may stay completely silent before it is reported as stalled. */
export const WORKBENCH_SILENCE_LIMIT_MS = 90_000

export type WorkbenchLiveness = 'running' | 'quiet'

/**
 * @param startedAt When the current turn began (the value behind the elapsed timer).
 * @param lastActivityAt The last time any event for this turn arrived.
 * @param now Current time.
 * @param limitMs Overridable silence budget (tests).
 */
export function workbenchLiveness(
  startedAt: string | undefined,
  lastActivityAt: number,
  now: number,
  limitMs: number = WORKBENCH_SILENCE_LIMIT_MS
): WorkbenchLiveness {
  const started = startedAt ? Date.parse(startedAt) : Number.NaN
  const reference = Math.max(Number.isFinite(started) ? started : 0, lastActivityAt || 0)
  if (!reference) return 'running'
  return now - reference >= limitMs ? 'quiet' : 'running'
}

/** Seconds the current turn has been silent, for the replaced status line. */
export function workbenchSilentSeconds(startedAt: string | undefined, lastActivityAt: number, now: number): number {
  const started = startedAt ? Date.parse(startedAt) : Number.NaN
  const reference = Math.max(Number.isFinite(started) ? started : 0, lastActivityAt || 0)
  return reference ? Math.max(0, Math.floor((now - reference) / 1_000)) : 0
}
