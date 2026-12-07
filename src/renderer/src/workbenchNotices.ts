import type { WorkbenchTimelineItem } from './workbenchTimeline'

/** Presentation-only helpers for failure notices. They never rewrite stored timeline items. */

const HEADLINE_LIMIT = 180

/** The stored first line can be a sentence and a heading glued together, e.g. `结论。## 依据`. */
function firstLine(content: string): { raw: string; plain: string } {
  const raw = content.split('\n').map((line) => line.trim()).find(Boolean) ?? ''
  const plain = raw
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*+>]\s*/, '')
    .split(/\s*#{1,6}\s*/)
    .filter(Boolean)[0]
    ?.trim() ?? ''
  return { raw, plain }
}

/** First meaningful line of a failure report, without Markdown control syntax. */
export function noticeHeadline(content: string): string {
  const { plain } = firstLine(content)
  if (!plain) return '未提供错误详情。'
  return plain.length > HEADLINE_LIMIT ? `${plain.slice(0, HEADLINE_LIMIT - 1).trimEnd()}…` : plain
}

/** A report needs a disclosure when it has more than its headline, or the headline was shortened. */
export function noticeHasDetails(content: string): boolean {
  const lines = content.split('\n').filter((line) => line.trim())
  return lines.length > 1 || noticeHeadline(content).endsWith('…')
}

/**
 * The headline is already on screen, so it is removed from the expanded report.
 * Anything after it on the same line survives, including a heading it was glued to.
 */
export function noticeReportBody(content: string): string {
  const lines = content.split('\n')
  const index = lines.findIndex((line) => line.trim())
  if (index < 0) return content
  const { raw, plain } = firstLine(content)
  const cut = plain ? raw.indexOf(plain) : -1
  const rest = cut >= 0 ? raw.slice(cut + plain.length).trim() : raw
  const tail = lines.slice(index + 1).join('\n').trim()
  return [rest, tail].filter(Boolean).join('\n\n')
}

/**
 * One turn can report the same terminal failure through the output stream and, again,
 * through the rejected IPC call. Both rows carry the same text and turn.
 */
export function terminalNoticeKey(item: Pick<WorkbenchTimelineItem, 'kind' | 'terminal' | 'turnId' | 'runId' | 'content'>): string | undefined {
  if (item.kind !== 'error' || item.terminal !== true) return undefined
  return `${item.turnId ?? item.runId ?? ''}\u0000${item.content}`
}

// The composer already offers resume. A pause with a specific next action stays visible.
const automaticPause = /^任务已暂停：(自动续跑后没有新的进展|已自动续跑两次)，任务停在「[\s\S]*」。可从当前进度继续。$/

/** Omit internal automatic pauses and duplicate failures from the displayed conversation. */
export function droppedTerminalNoticeIds(items: readonly WorkbenchTimelineItem[]): Set<string> {
  const chosen = new Map<string, WorkbenchTimelineItem>()
  for (const item of items) {
    const key = terminalNoticeKey(item)
    if (!key) continue
    const previous = chosen.get(key)
    if (!previous || (!previous.notice && item.notice)) chosen.set(key, item)
  }
  const dropped = new Set<string>()
  for (const item of items) {
    if ((item.kind === 'warning' || item.kind === 'error') && automaticPause.test(item.content)) {
      dropped.add(item.id)
      continue
    }
    const key = terminalNoticeKey(item)
    if (key && chosen.get(key) !== item) dropped.add(item.id)
  }
  return dropped
}

const SPECIALIST_META = /^(?:已存草稿|\d+\s*秒|输入\s*\d+\s*token|输出\s*\d+\s*token|实扣以账户账单为准|等待两份调查结果)$/

/**
 * A specialist row joins its own summary onto a receipt line:
 * `key · skill · model · 38 秒 · 输入 … token · <report>`. Split the receipt line
 * from the report so the report can be rendered as Markdown on its own.
 */
export function splitSpecialistDetail(detail: string): { meta: string; report: string } {
  if (!detail) return { meta: '', report: '' }
  const parts = detail.split(' · ')
  let index = 0
  while (index < parts.length - 1) {
    if (index < 3 || SPECIALIST_META.test(parts[index].trim())) index += 1
    else break
  }
  return { meta: parts.slice(0, index).join(' · '), report: parts.slice(index).join(' · ') }
}
