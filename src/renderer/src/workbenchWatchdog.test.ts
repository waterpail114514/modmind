import { describe, expect, it } from 'vitest'
import { WORKBENCH_SILENCE_LIMIT_MS, workbenchLiveness, workbenchSilentSeconds } from './workbenchWatchdog'

const now = Date.parse('2026-11-24T06:00:00.000Z')
const at = (secondsAgo: number): string => new Date(now - secondsAgo * 1_000).toISOString()

describe('workbench liveness watchdog', () => {
  it('keeps a turn running while events keep arriving', () => {
    expect(workbenchLiveness(at(200), now - 5_000, now)).toBe('running')
  })

  it('reports a turn whose only timestamp is its launch time as quiet', () => {
    // The failure this guards: planning restored from startedAt with no events.
    expect(workbenchLiveness(at(52), 0, now)).toBe('running')
    expect(workbenchLiveness(at(52), 0, now, 30_000)).toBe('quiet')
  })

  it('counts from the newest of launch time and last activity', () => {
    // A fresh launch is never quiet, even if the previous turn was long silent.
    expect(workbenchLiveness(at(10), now - 600_000, now)).toBe('running')
    expect(workbenchLiveness(at(600), now - 600_000, now)).toBe('quiet')
  })

  it('never reports quiet without any timestamp', () => {
    expect(workbenchLiveness(undefined, 0, now)).toBe('running')
    expect(workbenchLiveness('not-a-date', 0, now)).toBe('running')
  })

  it('uses a silence budget long enough for a real build', () => {
    expect(WORKBENCH_SILENCE_LIMIT_MS).toBeGreaterThanOrEqual(60_000)
  })

  it('reports the silent duration for the status line', () => {
    expect(workbenchSilentSeconds(at(120), 0, now)).toBe(120)
    expect(workbenchSilentSeconds(at(600), now - 30_000, now)).toBe(30)
    expect(workbenchSilentSeconds(undefined, 0, now)).toBe(0)
  })
})
