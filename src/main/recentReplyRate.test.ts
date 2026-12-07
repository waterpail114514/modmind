import { describe, expect, it } from 'vitest'
import type { AiOutputEvent, ConversationEventRecord } from '../shared/types'
import { recentReplyRate } from './recentReplyRate'

function fixture() {
  const records: ConversationEventRecord[] = []
  function output(turn: number, kind: AiOutputEvent['kind'], ms: number, values: Partial<AiOutputEvent> = {}) {
    const time = new Date(turn * 100_000 + ms).toISOString()
    records.push({ conversationId: 'workspace', generation: 0, turnId: String(turn), sequence: records.length + 1,
      eventId: String(records.length + 1), kind: 'output', time, payload: { kind, content: '', time, ...values } })
  }
  return { output, measure: () => recentReplyRate(records.length, async (after, limit) => records.slice(after, after + limit)) }
}

describe('recent reply TPS', () => {
  it('averages the last five completed replies across pages and excludes earlier tool waits', async () => {
    const { output, measure } = fixture()
    for (let turn = 1; turn <= 6; turn++) {
      output(turn, 'start', 0)
      output(turn, 'tool', 30_000)
      for (let i = 0; i < 110; i++) output(turn, 'delta', 30_500 + i, { content: 'x' })
      output(turn, 'usage', 31_000, { usage: { outputTokens: 10 * turn } })
      output(turn, 'answer', 40_000, { content: 'done' })
    }
    output(7, 'delta', 0, { content: 'pending' })
    expect(await measure()).toEqual({ count: 5, tps: 80 })
  })
  it('only counts measured samples within the five, including when answer records repeat', async () => {
    const { output, measure } = fixture()
    for (let turn = 1; turn <= 6; turn++) {
      output(turn, 'start', 0)
      output(turn, 'delta', 400, { content: 'x' })
      output(turn, 'usage', 2000, { usage: turn === 2 ? { outputTokens: 50 } : { outputTokens: 500, cumulative: true } })
      output(turn, 'answer', 2100)
      output(turn, 'answer', 2101)
    }
    expect(await measure()).toEqual({ count: 1, tps: 31.25 })
  })
  it('shows no rate for empty history or an answer without matching streamed output', async () => {
    const { output, measure } = fixture()
    expect(await measure()).toEqual({ count: 0, tps: null })
    output(1, 'start', 0)
    output(1, 'delta', 100, { content: 'old', streamId: 'old' })
    output(1, 'usage', 1000, { usage: { outputTokens: 200 } })
    output(1, 'answer', 1200, { streamId: 'new' })
    expect(await measure()).toEqual({ count: 0, tps: null })
  })
})

