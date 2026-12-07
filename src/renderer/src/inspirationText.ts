import type { AiOutputEvent, InspirationChatMessage } from '../../shared/types'
import { mergeStreamingText } from './workbenchTimeline'

const belongs = (message: InspirationChatMessage, event: AiOutputEvent): boolean => message.role === 'assistant' && !message.kind
  && (event.turnId ? message.turnId === event.turnId : message.sessionId === event.sessionId)

export function inspirationTextStream(value: Pick<AiOutputEvent, 'streamId' | 'itemId'>): string | undefined {
  return value.streamId ?? value.itemId
}

export function isInspirationAnswerSlot(message: InspirationChatMessage): boolean {
  return message.role === 'assistant' && !message.kind && message.phase !== 'commentary'
    && (Boolean(message.isFinal) || !inspirationTextStream(message))
}

export function inspirationResponseId(event: Pick<AiOutputEvent, 'turnId' | 'sessionId' | 'streamId' | 'itemId' | 'eventId' | 'sequence' | 'content'>): string {
  return `response:${JSON.stringify([event.turnId ?? event.sessionId, event.streamId ?? event.itemId ?? event.eventId ?? event.sequence ?? event.content])}`
}

export function inspirationProgressMessage(pending: InspirationChatMessage | undefined, event: AiOutputEvent): InspirationChatMessage {
  return { role: 'assistant', id: inspirationResponseId(event), phase: 'commentary', content: event.content, status: 'completed', isFinal: false,
    turnId: event.turnId ?? pending?.turnId, sessionId: event.sessionId ?? pending?.sessionId, timing: event.timing, time: event.time,
    generation: event.generation ?? pending?.generation, inspirationFeatures: event.inspirationFeatures ?? pending?.inspirationFeatures,
    itemId: event.itemId, streamId: event.streamId, sequence: event.sequence }
}

export function inspirationPendingMessage(pending: InspirationChatMessage | undefined, event: AiOutputEvent): InspirationChatMessage {
  return { ...pending, role: 'assistant', id: pending?.id ?? `${event.turnId ?? event.sessionId}:assistant`, phase: undefined,
    content: '', status: 'streaming', isFinal: false, turnId: event.turnId ?? pending?.turnId, sessionId: event.sessionId ?? pending?.sessionId,
    generation: event.generation ?? pending?.generation, inspirationFeatures: event.inspirationFeatures ?? pending?.inspirationFeatures,
    itemId: undefined, streamId: undefined, sequence: event.sequence }
}

export function inspirationFinalMessage(pending: InspirationChatMessage | undefined, progress: InspirationChatMessage | undefined, event: AiOutputEvent): InspirationChatMessage {
  return { ...pending, ...progress, role: 'assistant', id: progress?.id ?? pending?.id ?? inspirationResponseId(event), phase: 'final_answer',
    content: event.content, status: 'completed', isFinal: true, turnId: event.turnId ?? pending?.turnId, sessionId: event.sessionId ?? pending?.sessionId,
    timing: event.timing, time: event.time, generation: event.generation ?? pending?.generation,
    inspirationFeatures: event.inspirationFeatures ?? pending?.inspirationFeatures ?? progress?.inspirationFeatures,
    inspirationArtifact: pending?.inspirationArtifact ?? progress?.inspirationArtifact, promptEdit: pending?.promptEdit ?? progress?.promptEdit,
    usage: event.usage ?? pending?.usage ?? progress?.usage, itemId: event.itemId, streamId: event.streamId,
    sequence: event.sequence ?? progress?.sequence ?? pending?.sequence }
}

/** Model paragraphs stay model paragraphs; lifecycle/tool events use their own rows. */
export function reduceInspirationText(messages: InspirationChatMessage[], event: AiOutputEvent): InspirationChatMessage[] {
  const stream = inspirationTextStream(event)
  // The turn has one slot for the artifact and final answer. Native text can
  // have several in-flight items, each with its own row.
  const slotIndex = messages.findIndex(message => belongs(message, event) && isInspirationAnswerSlot(message))
  const slot = messages[slotIndex]
  const responseId = inspirationResponseId(event)
  const responseIndex = messages.findIndex(message => belongs(message, event)
    && (stream ? inspirationTextStream(message) === stream : message.id === responseId))
  const response = messages[responseIndex]
  const insertBeforeSlot = (message: InspirationChatMessage): InspirationChatMessage[] => slotIndex < 0
    ? [...messages, message] : [...messages.slice(0, slotIndex), message, ...messages.slice(slotIndex)]
  if (event.kind === 'delta') {
    if (response && response.status !== 'streaming' || slot?.isFinal && (!stream || slot.phase === 'final_answer')) return messages
    const pendingIndex = stream ? responseIndex : slotIndex
    const base = messages[pendingIndex] ?? {
      ...inspirationPendingMessage(undefined, event), ...(stream ? { id: responseId } : {})
    }
    const next = { ...base, timing: event.timing ?? base.timing, content: mergeStreamingText(base.content, event.content), itemId: event.itemId, streamId: event.streamId, sequence: event.sequence }
    return pendingIndex < 0 ? [...messages, next] : messages.map((message, index) => index === pendingIndex ? next : message)
  }
  if (event.kind === 'response') {
    if (!event.content.trim()) return messages
    if (slot?.phase === 'final_answer' && !response) return messages
    const progress = inspirationProgressMessage(response ?? slot, event)
    if (responseIndex >= 0) {
      if (response.isFinal || response.sequence !== undefined && event.sequence !== undefined && response.sequence >= event.sequence) return messages
      return messages.map((message, index) => index === responseIndex ? progress : message)
    }
    if (!slot) return [...messages, progress, inspirationPendingMessage(undefined, event)]
    if (!stream && slot.status === 'streaming') return [...messages.slice(0, slotIndex), progress, inspirationPendingMessage(slot, event), ...messages.slice(slotIndex + 1)]
    return insertBeforeSlot(progress)
  }
  if (event.kind === 'answer') {
    if ((response?.isFinal || slot?.phase === 'final_answer') && (response ?? slot)?.content.trim() === event.content.trim()) return messages
    // A legacy provider may have no item ID. Its last completed snapshot can
    // still be promoted in place when it is exactly this final answer.
    let finalIndex = responseIndex
    if (finalIndex < 0) for (let i = messages.length - 1; i >= 0; i--) {
      if (belongs(messages[i], event) && messages[i].phase === 'commentary'
        && (!stream || !inspirationTextStream(messages[i])) && messages[i].content.trim() === event.content.trim()) { finalIndex = i; break }
    }
    const final = inspirationFinalMessage(slot, messages[finalIndex], event)
    const target = finalIndex < 0 ? slotIndex : finalIndex
    const settled = messages.flatMap((message, index) => {
      if (index === target) return [final]
      if (index === slotIndex) return []
      return belongs(message, event) && message.status === 'streaming'
        ? (message.content.trim() ? [{ ...message, phase: 'commentary' as const, status: 'completed' as const }] : [])
        : [message]
    })
    return target < 0 ? [...settled, final] : settled
  }
  return messages
}
