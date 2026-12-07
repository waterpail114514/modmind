import type { AiRunTiming, LiveRunElapsed } from '../shared/aiRunTiming'
import type { AiOutputEvent } from '../shared/types'

const clocks = new Set<AiRunClock>()
let suspended = false
let publish: ((values: LiveRunElapsed[]) => void) | undefined
let timer: ReturnType<typeof setInterval> | undefined

function broadcast(): void {
  publish?.(Array.from(clocks, clock => ({ runId: clock.runId, sessionId: clock.sessionId, elapsedMs: clock.elapsedMs() })))
}

export function publishRunClocks(listener: (values: LiveRunElapsed[]) => void): void {
  publish = listener
}

export function suspendRunClocks(value: boolean): void {
  suspended = value
  for (const clock of clocks) clock.sync()
  broadcast()
}

export class AiRunClock {
  private accumulated = 0
  private since?: number
  private executing = false
  private waits = 0
  private streams = new Map<string, AiRunTiming>()

  constructor(readonly runId: string, readonly sessionId?: string, private now = () => performance.now()) {
    clocks.add(this)
    if (!timer && publish) {
      timer = setInterval(broadcast, 1_000)
      timer.unref()
    }
  }

  setExecuting(value: boolean): void {
    this.executing = value && clocks.has(this)
    this.sync()
  }

  pause(): () => void {
    this.waits++
    this.sync()
    return () => {
      this.waits--
      this.sync()
    }
  }

  sync(): void {
    if (this.executing && !this.waits && !suspended) this.since ??= this.now()
    else if (this.since !== undefined) {
      this.accumulated += this.now() - this.since
      this.since = undefined
    }
  }

  elapsedMs(): number {
    return Math.floor(this.accumulated + (this.since === undefined ? 0 : this.now() - this.since))
  }

  mark(): AiRunTiming {
    const elapsed = this.elapsedMs()
    return { runId: this.runId, startMs: elapsed, endMs: elapsed }
  }

  markOutput(event: Pick<AiOutputEvent, 'kind' | 'reasoning' | 'itemId' | 'streamId'>): AiRunTiming | undefined {
    if (event.kind === 'usage') return undefined
    const reasoning = event.kind === 'reasoning'
    const streaming = reasoning ? event.reasoning?.phase !== 'completed' : event.kind === 'stream-start' || event.kind === 'delta'
    if (!reasoning && !streaming && event.kind !== 'response' && event.kind !== 'answer') return this.mark()
    const key = (reasoning ? 'reasoning:' : 'text:') + (event.streamId ?? event.itemId ?? '')
    const start = this.streams.get(key)
    if (streaming && start) return start
    const timing = this.mark()
    if (streaming) {
      // Identical timing on consecutive deltas also preserves journal compression.
      if (this.streams.size >= 256) this.streams.delete(this.streams.keys().next().value!)
      this.streams.set(key, timing)
    } else {
      this.streams.delete(key)
      if (start) timing.startMs = start.startMs
    }
    return timing
  }

  close(): void {
    this.setExecuting(false)
    clocks.delete(this)
    this.streams.clear()
    if (!clocks.size) {
      clearInterval(timer)
      timer = undefined
    }
    broadcast()
  }
}
