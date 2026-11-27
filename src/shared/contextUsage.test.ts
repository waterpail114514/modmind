import { describe, expect, it } from 'vitest'
import { contextPressure, contextTokens, latestContextUsage, mergeContextUsage, sameContextRoute } from './contextUsage'

describe('persisted context usage', () => {
  const measured = { model: 'gpt-6-sol', backend: 'quota' as const, inputTokens: 105000, contextWindow: 1050000 }

  it('retains measured usage when the next turn only reports its configuration', () => {
    const saved = JSON.parse(JSON.stringify([{ usage: measured }]))
    saved.push({ usage: { model: 'gpt-6-sol', backend: 'quota', contextWindow: 1050000 } })
    expect(latestContextUsage(saved)).toMatchObject({ contextTokens: 105000, contextWindow: 1050000 })
  })

  it('updates a changed window without discarding usage, and accepts compaction and zero', () => {
    const changedWindow = mergeContextUsage(measured, { contextWindow: 512000 })
    expect(changedWindow).toMatchObject({ contextTokens: 105000, contextWindow: 512000 })
    const compacted = mergeContextUsage(changedWindow, { inputTokens: 20000 })
    expect(contextTokens(compacted)).toBe(20000)
    expect(contextTokens(mergeContextUsage(compacted, { contextTokens: 0 }))).toBe(0)
  })

  it('preserves context when a terminal event reports cumulative billing', () => {
    const measuredUsage = { model: 'gpt-6-sol', backend: 'codex' as const, contextTokens: 100000, contextWindow: 1000000 }
    const terminal = mergeContextUsage(measuredUsage, { cumulative: true, inputTokens: 5000000, contextTokens: undefined })
    expect(contextTokens(terminal)).toBe(100000)
    expect(contextTokens(mergeContextUsage(terminal, { cumulative: true, contextTokens: 30000 }))).toBe(30000)
    expect(contextTokens({ cumulative: true, inputTokens: 5000000 })).toBeUndefined()
  })

  it('isolates model and backend changes, empty conversations and selected models', () => {
    expect(mergeContextUsage(measured, { model: 'gpt-6-luna', contextWindow: 512000 })).toEqual({ model: 'gpt-6-luna', contextWindow: 512000 })
    expect(mergeContextUsage(measured, { model: measured.model, backend: 'codex' })).toEqual({ model: measured.model, backend: 'codex' })
    expect(latestContextUsage([])).toBeUndefined()
    expect(latestContextUsage([{ usage: measured }], { model: 'gpt-6-luna' })).toBeUndefined()
    expect(latestContextUsage([{ usage: measured }], { backend: 'codex' })).toBeUndefined()
  })

  it('separates the measured prompt from the next request projection', () => {
    expect(contextPressure(undefined)).toEqual({})
    // The reply is re-sent with the next prompt, so it counts toward occupancy.
    expect(contextPressure({ contextTokens: 900000, outputTokens: 100000, contextWindow: 1000000 }))
      .toEqual({ pressureTokens: 900000, projectedTokens: 1000000, contextWindow: 1000000, ratio: .9, projectedRatio: 1 })
    // Without a window the sizes still report; ratios stay absent.
    expect(contextPressure({ contextTokens: 12000 })).toEqual({ pressureTokens: 12000, projectedTokens: 12000 })
  })

  it('never derives pressure from cumulative billing counters', () => {
    expect(contextPressure({ cumulative: true, inputTokens: 5000000, outputTokens: 800, contextWindow: 1000000 }))
      .toEqual({ contextWindow: 1000000 })
    // An explicit context measurement in the same record stays authoritative.
    expect(contextPressure({ cumulative: true, inputTokens: 5000000, contextTokens: 100000, contextWindow: 1000000 }))
      .toMatchObject({ pressureTokens: 100000, projectedTokens: 100000, ratio: .1 })
  })

  it('defines the route-change rule once for both merge and selection', () => {
    expect(sameContextRoute(undefined, measured)).toBe(true)
    expect(sameContextRoute(measured, { model: measured.model })).toBe(true)
    // A capacity refreshed without a new measurement still describes this route.
    const refreshedWindow = { ...measured, contextWindow: 512000 }
    expect(sameContextRoute(measured, refreshedWindow)).toBe(true)
    expect(sameContextRoute(measured, { model: 'gpt-6-luna' })).toBe(false)
    expect(sameContextRoute(measured, { backend: 'codex' })).toBe(false)
  })

  it('ignores invalid measurements and reuses an unchanged snapshot', () => {
    const previous = mergeContextUsage(undefined, measured)!
    expect(mergeContextUsage(previous, { contextWindow: 1050000 })).toBe(previous)
    expect(mergeContextUsage(previous, { contextTokens: NaN, inputTokens: -1, contextWindow: 0 })).toBe(previous)
  })
})
