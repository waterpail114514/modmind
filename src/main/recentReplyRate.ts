import type { AiOutputEvent, ConversationEventRecord, RecentReplyRate } from '../shared/types'

/** Read newest first, retaining only timing and token counts for the last five finished replies. */
export async function recentReplyRate(lastSequence: number, read: (after: number, limit: number) => Promise<ConversationEventRecord[]>): Promise<RecentReplyRate> {
  type Reply = { runId?: string; streamId?: string; tokens?: number; end?: number; firstOutput?: number; hasText: boolean; done: boolean; rate?: number }
  const replies = new Map<string, Reply>()
  function finish(reply: Reply, start = reply.firstOutput): void {
    reply.done = true
    if (reply.hasText && reply.tokens && reply.end !== undefined && start !== undefined && reply.end > start) {
      reply.rate = reply.tokens * 1000 / (reply.end - start)
    }
  }
  let before = lastSequence
  while (before > 0) {
    const after = Math.max(0, before - 512)
    const events = await read(after, before - after)
    for (let index = events.length - 1; index >= 0; index--) {
      const record = events[index]
      if (record.sequence > before || !record.turnId) continue
      let reply = replies.get(record.turnId)
      if (record.kind === 'user') {
        if (reply && !reply.done) finish(reply)
        continue
      }
      if (record.kind !== 'output' || !record.payload || typeof record.payload !== 'object') continue
      const event = record.payload as AiOutputEvent
      const time = Date.parse(event.time || record.time)
      if (!Number.isFinite(time)) continue
      const tokens = event.usage?.outputTokens
      const validTokens = !event.usage?.cumulative && Number.isSafeInteger(tokens) && tokens! > 0 ? tokens : undefined
      if (event.kind === 'answer') {
        if (!reply && replies.size < 5) replies.set(record.turnId, { runId: record.runId, streamId: event.streamId, tokens: validTokens, hasText: false, done: false })
        continue
      }
      if (!reply || reply.done || (reply.runId && record.runId && reply.runId !== record.runId)) continue
      if (event.kind === 'usage' && (tokens !== undefined || event.usage?.cumulative)) {
        if (reply.firstOutput !== undefined) finish(reply)
        else if (reply.end === undefined) { reply.tokens = validTokens; reply.end = time }
      } else if (event.kind === 'tool' || event.kind === 'start' || event.kind === 'retry') {
        finish(reply)
      } else if (['delta', 'response'].includes(event.kind) && event.content) {
        if (event.streamId && reply.streamId && event.streamId !== reply.streamId) { finish(reply); continue }
        if ((event.kind === 'delta' || event.kind === 'response') && event.content) reply.hasText = true
        reply.firstOutput = time
        reply.end ??= time
      }
    }
    before = after
    if (replies.size === 5 && [...replies.values()].every(reply => reply.done)) break
  }
  const rates: number[] = []
  for (const reply of replies.values()) {
    if (!reply.done) finish(reply)
    if (reply.rate !== undefined) rates.push(reply.rate)
  }
  return { count: rates.length, tps: rates.length ? rates.reduce((sum, rate) => sum + rate, 0) / rates.length : null }
}

