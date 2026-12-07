import { readConversationHistory } from './conversationHistory'
import type { ConversationSummary, ProjectInfo } from '../../shared/types'
import { parseStoredWorkbenchTimeline, replayWorkbenchEventsAsync } from './workbenchTimeline'
import { normalizeStoredInspirationMessages } from './inspirationStorage'
import { replayInspirationEventsAsync } from './inspirationOutput'

export type ChatEntry = { project: ProjectInfo; row: ConversationSummary }
export async function threadSnapshot({ project, row }: ChatEntry) {
  const doc = await readConversationHistory(window.modmind.conversations, project.path, row.id, () => false)
  if (!doc) throw new Error('找不到这段对话，请刷新后重试')
  const view = doc.surface === 'workspace' ? { timeline: await replayWorkbenchEventsAsync(parseStoredWorkbenchTimeline(doc.view.timeline), doc.events) }
    : { messages: await replayInspirationEventsAsync(normalizeStoredInspirationMessages(doc.view.messages ?? []), doc.events, () => false) }
  const messages = view.timeline ? view.timeline.filter(i => ['user','answer','response'].includes(i.kind)).map(i => ({ role: i.kind === 'user' ? '你' : 'ModMind', text: i.content }))
    : (view.messages ?? []).filter(i => !i.kind).map(i => ({ role: i.role === 'user' ? '你' : 'ModMind', text: i.content }))
  const markdown = ['# ' + doc.title, ...messages.filter(m => m.text.trim()).map(m => '## ' + m.role + '\n\n' + m.text)].join('\n\n')
  return { doc, view, markdown }
}
export async function forkThread(entry: ChatEntry, title?: string) {
  const { doc, view } = await threadSnapshot(entry)
  const native = Object.entries(doc.native).filter(([, state]) => state?.sessionId)
  native.sort(([, left], [, right]) => right.updatedAt.localeCompare(left.updatedAt))
  const backend = native[0]?.[0]
  if (backend !== 'codex' && backend !== 'quota') throw new Error('这段对话缺少可用于创建原生分支的会话记录')
  return window.modmind.conversations.fork(entry.project.path, { backend, sourceConversationId: doc.id, title, throughSequence: doc.lastSequence, view })
}
