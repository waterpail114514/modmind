import { describe, expect, it } from 'vitest'
import { AiRunClock, suspendRunClocks } from './aiRunClock'

describe('AI execution time', () => {
  it('counts silent execution, excludes queues, approval waits and sleep, and starts a new attempt at zero', () => {
    let now = 1000
    const first = new AiRunClock('first', 'session', () => now)
    const second = new AiRunClock('second', 'session', () => now)
    try {
      now += 60_000
      expect(first.elapsedMs()).toBe(0)
      first.setExecuting(true)
      now += 8000
      const resumeAfterRetry = first.pause()
      now += 120_000
      first.setExecuting(false)
      resumeAfterRetry()
      now += 3_600_000
      first.setExecuting(true)
      now += 500
      suspendRunClocks(true)
      now += 9_167_000
      suspendRunClocks(false)
      now += 500
      first.close()
      now += 90_000
      second.setExecuting(true)
      now += 2000
      expect(first.mark()).toEqual({ runId: 'first', startMs: 9000, endMs: 9000 })
      expect(second.elapsedMs()).toBe(2000)
    } finally {
      suspendRunClocks(false)
      first.close()
      second.close()
    }
  })

  it('preserves stream start offsets across deltas and freezes a measured duration on completion', () => {
    let now = 0
    const clock = new AiRunClock('run', undefined, () => now)
    try {
      clock.setExecuting(true)
      const event = { kind: 'delta' as const, streamId: 'text' }
      const start = clock.markOutput(event)
      now += 7000
      expect(clock.markOutput(event)).toEqual(start)
      expect(clock.markOutput({ ...event, kind: 'response' })).toEqual({ runId: 'run', startMs: 0, endMs: 7000 })
    } finally { clock.close() }
  })
})
