import { deflateRaw, inflateRawSync } from 'node:zlib'
import { promisify } from 'node:util'
import type { ConversationEventRecord } from '../shared/types'

// Each block contains the readable paragraph once. The small index restores the exact
// stream boundaries, event IDs and both clocks needed for paging, replay and deduplication.
type Part = [id: string, length: number, recorded: string, emitted: string]
interface StreamBlock {
  stream: 'reasoning' | 'reply'
  text: string
  first: number
  context: Omit<ConversationEventRecord, 'eventId' | 'sequence' | 'time' | 'payload'>
  payload: Record<string, unknown>
  parts: Part[]
}

const deflate = promisify(deflateRaw)

// Only internal replicas use compressed blocks. Each block can be replayed independently.
export async function packReplayLines(lines: string[]): Promise<string> {
  const result: string[] = []
  let group: string[] = [], bytes = 0
  async function flush(): Promise<void> {
    if (!group.length) return
    const plain = group.join('\n')
    if (bytes < 512) result.push(plain)
    else {
      const encoded = JSON.stringify({ replay: (await deflate(plain, { level: 3 })).toString('base64') })
      result.push(Buffer.byteLength(encoded) < Buffer.byteLength(plain) ? encoded : plain)
    }
    group = []; bytes = 0
  }
  for (const line of lines) {
    const size = Buffer.byteLength(line) + 1
    if (size > 64 * 1024) { await flush(); result.push(line); continue }
    if (bytes + size > 64 * 1024 || group.length >= 32) await flush()
    group.push(line); bytes += size
    if (bytes >= 64 * 1024) await flush()
  }
  await flush()
  return result.join('\n') + '\n'
}

const repeatedFields = ['conversationId', 'turnId', 'runId', 'generation', 'time'] as const
const eventNames: Record<string, string> = {
  tool: '工具', user: '提问', progress: '进度', reasoning: '思考摘要', delta: '回复片段',
  answer: '回复', response: '回复', usage: '用量', error: '错误', warning: '提醒', start: '开始'
}

function clockOffset(time: string, base: number): number | string {
  const ms = Date.parse(time)
  return Number.isFinite(ms) && new Date(ms).toISOString() === time ? ms - base : time
}

/** The user-visible v3 copy leads with text. Internal recovery replicas retain their original encoding. */
export function formatConversationLines(lines: string[]): string[] {
  return lines.map(line => {
    let row
    try { row = JSON.parse(line) } catch { return line }
    if (['reply', 'reasoning'].includes(row?.stream) && !row.clock && Array.isArray(row.parts) && row.parts.length > 1
      && row.parts.every((part: unknown) => Array.isArray(part) && part.length === 4 && typeof part[2] === 'string' && typeof part[3] === 'string')) {
      const clock = row.parts[0][2], base = Date.parse(clock)
      if (!Number.isFinite(base)) return line
      const parts = row.parts.map(([id, length, time, emitted]: Part) => [id, length, clockOffset(time, base), clockOffset(emitted, base)])
      return JSON.stringify({ ...row, clock, parts })
    }
    const p = row?.payload
    if (typeof row?.eventId !== 'string' || !p || typeof p !== 'object' || Array.isArray(p)) return line
    const field = ['content', 'prompt', 'title'].find(key => typeof p[key] === 'string')
    const message = field ? p[field] : ''
    let shared = 0
    for (const [i, key] of repeatedFields.entries()) {
      if (p[key] !== undefined && p[key] === row[key]) { p[key] = null; shared |= 1 << i }
    }
    if (field) p[field] = null
    return JSON.stringify({ 事件: eventNames[row.kind === 'output' ? p.kind : row.kind] || row.kind,
      ...(field ? { 内容: message, field } : {}), ...(shared ? { shared } : {}), record: row })
  })
}

export function expandJournalLine(line: string): string[] {
  if (line.startsWith('{"事件":')) {
    try {
      const { record, field, shared = 0, 内容 } = JSON.parse(line)
      if (!record?.payload || typeof record.payload !== 'object' || typeof record.eventId !== 'string'
        || !Number.isInteger(shared) || shared < 0 || shared >= 1 << repeatedFields.length) return [line]
      if (field !== undefined) {
        if (!['content', 'prompt', 'title'].includes(field) || typeof 内容 !== 'string') return [line]
        record.payload[field] = 内容
      }
      for (const [i, key] of repeatedFields.entries()) if (shared & (1 << i)) record.payload[key] = record[key]
      return [JSON.stringify(record)]
    } catch { return [line] }
  }
  if (line.startsWith('{"replay":')) {
    try {
      const bytes = Buffer.from(JSON.parse(line).replay, 'base64')
      const plain = inflateRawSync(bytes, { maxOutputLength: 9 * 1024 * 1024 }).toString('utf8')
      const rows = plain.split('\n')
      if (rows.some(row => row.startsWith('{"replay":'))) return [line]
      return rows.flatMap(expandJournalLine)
    } catch { return [line] }
  }
  if (line === '{"journalFormat":2}') return []
  if (!line.startsWith('{"stream":')) return [line]
  let block: StreamBlock
  try { block = JSON.parse(line) } catch { return [line] }
  if (!['reasoning', 'reply'].includes(block.stream) || !Array.isArray(block.parts) || !block.parts.length ||
      block.parts.length > 128 || !Number.isSafeInteger(block.first) || typeof block.text !== 'string' || !block.context || !block.payload) return [line]
  const base = Date.parse((block as StreamBlock & { clock?: string }).clock ?? '')
  function clock(value: string | number): string | undefined {
    if (typeof value === 'string') return value
    const ms = base + value
    if (Number.isSafeInteger(value) && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15) return new Date(ms).toISOString()
  }
  let offset = 0
  const rows: string[] = []
  for (const part of block.parts) {
    if (!Array.isArray(part) || part.length !== 4) return [line]
    const [eventId, length, recorded, sent] = part
    const time = clock(recorded), emitted = clock(sent)
    if (typeof eventId !== 'string' || typeof time !== 'string' || typeof emitted !== 'string' ||
        !Number.isSafeInteger(length) || length < 0 || offset + length > block.text.length) return [line]
    const content = block.text.slice(offset, offset + length)
    offset += length
    rows.push(JSON.stringify({ ...block.context, eventId, sequence: block.first + rows.length, time, payload: { ...block.payload, time: emitted, content } }))
  }
  return offset === block.text.length ? rows : [line]
}

export function compactJournalLines(lines: string[]): string[] {
  const result: string[] = []
  let block: StreamBlock | undefined, previousKey = '', firstLine = ''
  function flush(): void {
    if (block) result.push(block.parts.length === 1 ? firstLine : JSON.stringify(block))
    block = undefined
  }
  for (const line of lines) {
    let event: ConversationEventRecord
    try { event = JSON.parse(line) } catch { flush(); result.push(line); continue }
    const payload = event?.payload as Record<string, unknown> | undefined
    const phase = (payload?.reasoning as { phase?: string } | undefined)?.phase
    if (event?.kind !== 'output' || !payload || !(payload.kind === 'delta' || payload.kind === 'reasoning' && phase === 'delta') ||
        typeof event.eventId !== 'string' || typeof event.time !== 'string' || typeof payload.content !== 'string' || typeof payload.time !== 'string' || !Number.isSafeInteger(event.sequence)) {
      flush(); result.push(line); continue
    }
    const { content, time: emitted, ...common } = payload
    const { eventId, sequence, time, payload: _payload, ...context } = event
    const key = JSON.stringify([context, common])
    if (!block || previousKey !== key || sequence !== block.first + block.parts.length || block.parts.length >= 128 || block.text.length + content.length > 32768) {
      flush()
      block = { stream: payload.kind === 'reasoning' ? 'reasoning' : 'reply', text: '', first: sequence, context, payload: common, parts: [] }
      firstLine = line; previousKey = key
    }
    block.text += content
    block.parts.push([eventId, content.length, time, emitted])
  }
  flush()
  return result
}
