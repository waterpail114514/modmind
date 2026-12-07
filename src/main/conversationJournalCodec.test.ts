import { expect, it } from 'vitest'
import { compactJournalLines, expandJournalLine, formatConversationLines } from './conversationJournalCodec'

function record(i: number) {
  return { conversationId: 'idea', generation: 0, turnId: 'turn', eventId: 'id-' + (i % 20), sequence: i,
    kind: 'output', time: String(i), payload: { kind: 'delta', time: String(i + 1), content: i % 2 ? '西🌲' : 'a\n',
      context: 'common metadata '.repeat(70) } }
}

it('restores repeated IDs, UTF-16 boundaries, timestamps and ordinary events in order', () => {
  const rows = Array.from({ length: 290 }, (_, i) => JSON.stringify(record(i)))
  rows.splice(100, 0, '{"eventId":"ordinary","kind":"user"}')
  const packed = compactJournalLines(rows)
  expect(packed.length).toBeLessThan(7)
  expect(packed.flatMap(expandJournalLine).map(row => JSON.parse(row))).toEqual(rows.map(row => JSON.parse(row)))
  for (const torn of ['{"stream":', '{"stream":"reply","parts":[null]}']) expect(expandJournalLine(torn)).toEqual([torn])
})

it('keeps readable records and short clocks lossless alongside earlier formats', () => {
  const events = Array.from({length: 12}, (_, i) => {
    const item = record(i)
    const time = new Date(1_700_000_000_000 + i * 7).toISOString()
    return JSON.stringify({ ...item, time, payload: { ...item.payload, conversationId: item.conversationId,
      turnId: item.turnId, time, kind: i < 8 ? 'delta' : 'tool' } })
  })
  const lines = formatConversationLines(compactJournalLines(events))
  expect(lines[0]).toContain('"clock":')
  expect(lines.at(-1)).toContain('"事件":"工具"')
  expect(lines.flatMap(expandJournalLine).map(line => JSON.parse(line))).toEqual(events.map(line => JSON.parse(line)))
})
