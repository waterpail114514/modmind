import { mergeRunTiming, type AiRunTiming } from '../../shared/aiRunTiming'
import type { WorkbenchTimelineItem } from './workbenchTimeline'
import type { InspirationTimelineRow } from './inspirationOutput'
import { inspirationActivityRows } from './inspirationActivity'
import { INSPIRATION_REVIEW_ACTIVITY } from '../../shared/inspirationFeatures'

type WorkRow = WorkbenchTimelineItem | { id: string; kind: 'tool-group'; items: WorkbenchTimelineItem[]; preparation?: boolean }
export interface ChatDescription {
  kind: 'user' | 'reply' | 'note' | 'tools' | 'specialists' | 'thinking' | 'other'
  text?: string
  timing?: AiRunTiming
  running?: boolean
  items?: WorkbenchTimelineItem[]
}

function describeTools(items: WorkbenchTimelineItem[]): ChatDescription {
  const timing = items.reduce<AiRunTiming | undefined>((span, item) => mergeRunTiming(span, item.timing), undefined)
  if (items.length && items.every(item => item.activity?.tool === 'workbench_specialist')) {
    return { kind: 'specialists', timing,
      running: items.some(item => item.status === 'running' && item.activity?.status === 'running') }
  }
  // Mixed legacy groups, approval prompts and warnings keep their dedicated controls.
  if (items.some(item => item.notice || item.kind === 'error' || item.kind === 'warning' || item.activity?.kind === 'approval' ||
    ['failed', 'cancelled', 'interrupted'].includes(item.activity?.status ?? '') ||
    ['workbench_specialist', 'workbench_workflow'].includes(item.activity?.tool ?? ''))) return { kind: 'other', timing }
  return { kind: 'tools', items, timing, running: items.some(item => item.status === 'running') }
}
export function describeWorkRow(row: WorkRow): ChatDescription {
  if (row.kind === 'tool-group') return describeTools(row.items)
  const timing = row.timing, text = row.content
  if (row.kind === 'user') return { kind: 'user', timing, text }
  if (row.kind === 'answer') return { kind: 'reply', timing, text }
  if (row.kind === 'response') return { kind: 'note', timing, text }
  if (row.kind === 'reasoning' || row.kind === 'thinking') return { kind: 'thinking', timing, text: row.reasoning?.summary.join(' ') || (row.kind === 'thinking' ? text : ''), running: row.status === 'running' }
  return { kind: 'other', timing }
}
export function describeIdeaRow(row: InspirationTimelineRow): ChatDescription {
  if (row.kind === 'tool-group') {
    if (row.items.some(item => item.activity?.tool === INSPIRATION_REVIEW_ACTIVITY)) return { kind: 'other' }
    return describeTools(inspirationActivityRows(row.items))
  }
  const msg = row.message
  if (row.kind === 'reasoning') return { kind: 'thinking', timing: msg.timing, text: msg.reasoning?.summary.join(' '), running: msg.status === 'streaming' }
  if (msg.onboarding || msg.notice || msg.status === 'error') return { kind: 'other', timing: msg.timing }
  return { kind: msg.role === 'user' ? 'user' : msg.phase === 'commentary' ? 'note' : 'reply', timing: msg.timing, text: msg.content }
}

export interface ProcessStep<T> { row: T; info: ChatDescription }
export interface ChatLine<T> { id: string; row: T; steps?: ProcessStep<T>[]; finished?: boolean; timing?: AiRunTiming }
export interface TurnMark { id: string; index: number; title: string; excerpt: string; offset?: number }
export function presentChat<T extends { id: string }>(rows: T[], describe?: (row: T) => ChatDescription) {
  const lines: ChatLine<T>[] = [], turns: TurnMark[] = []
  let block: ChatLine<T> | undefined, turn: TurnMark | undefined
  let followsUser = false
  for (const row of rows) {
    const info = describe?.(row)
    if (info?.kind === 'user') {
      turn = { id: row.id, index: lines.length, title: (info.text || '提问').slice(0, 160), excerpt: '' }
      turns.push(turn)
    } else if (turn && (info?.kind === 'reply' || info?.kind === 'note') && info.text) {
      turn.excerpt = info.text.slice(0, 240)
    }
    if (info && (info.kind === 'tools' || info.kind === 'specialists' || info.kind === 'thinking')) {
      if (block && block.timing?.runId !== info.timing?.runId) {
        block.finished = true
        block = undefined
      }
      if (!block) {
        block = { id: row.id, row, steps: [], timing: followsUser && info.timing ? { ...info.timing, startMs: 0 } : undefined }
        lines.push(block)
      }
      block.steps!.push({ row, info })
      block.timing = mergeRunTiming(block.timing, info.timing)
    } else {
      if (block) {
        block.finished = true
        if (block.timing && info?.timing?.runId === block.timing.runId) {
          block.timing = { ...block.timing, endMs: Math.max(block.timing.endMs, info.timing.startMs) }
        }
      }
      block = undefined
      lines.push({ id: row.id, row })
    }
    followsUser = info?.kind === 'user'
  }
  return { lines, turns }
}
