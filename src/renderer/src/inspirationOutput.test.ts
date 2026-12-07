import { latestContextUsage } from '../../shared/contextUsage'
import { describeAiFailureForUser } from '../../shared/aiFailure'
import { CODEX_THREAD_BUSY_MESSAGE, presentLegacyAiNotice } from '../../shared/aiNotice'
import { INSPIRATION_REVIEW_ACTIVITY } from '../../shared/inspirationFeatures'
import { normalizeStoredInspirationMessages } from './inspirationStorage'
import { describeIdeaRow } from './chatPresentation'
import { describe, expect, it } from 'vitest'
import type { ConversationEventRecord, InspirationChatMessage } from '../../shared/types'
import { INSPIRATION_OPEN, INSPIRATION_CLOSE, inspirationPromptHandoff, type InspirationWorkflow } from '../../shared/inspirationWorkflow'
import { applyInspirationArtifact, buildInspirationRows, deleteInspirationTimelineItem, finalInspirationReply, inspirationConversationHandoff, inspirationNativeProposalContext, inspirationStepStatus, replayInspirationEvents, rewindInspirationTimelineTo, settleInspirationCancellation, settleInspirationFailure, shouldResumeInspirationSession } from './inspirationOutput'

describe('inspiration output settlement', () => {
  it('shows the original conversation lock guidance after an IPC failure or history replay', () => {
    const content = describeAiFailureForUser(new Error(`Error invoking remote method 'ai:createCode': Error: ${CODEX_THREAD_BUSY_MESSAGE}`))
    expect(content).toBe(CODEX_THREAD_BUSY_MESSAGE)
    expect(presentLegacyAiNotice('thread held-thread already has an active writer')).toBe(content)
    const result = settleInspirationFailure([
      { role: 'assistant', content: '', status: 'streaming', isFinal: false, sessionId: 'held-run' }
    ], 'held-run', content)
    expect(result).toContainEqual(expect.objectContaining({ content, status: 'warning', isFinal: true,
      notice: expect.objectContaining({ key: 'codex-thread-busy' }) }))
  })
  it('keeps a quota protection pause as an actionable warning through IPC rejection settlement', () => {
    const content = '检测到异常扣费：十分钟内至少三次扣费各超过 ◈30，且占该时段扣费的 70% 以上，当前任务已暂停。'
    const result = settleInspirationFailure([
      { role: 'assistant', content: '', status: 'streaming', isFinal: false, sessionId: 'quota-run' }
    ], 'quota-run', content)
    expect(result).toContainEqual(expect.objectContaining({ content, status: 'warning', isFinal: true,
      notice: expect.objectContaining({ key: 'quota-charge-anomaly', detail: expect.stringContaining('换个对话') }) }))
  })
  const journal = (sequence: number, turnId: string, kind: ConversationEventRecord['kind'], payload: unknown): ConversationEventRecord => ({
    eventId: `e${sequence}`, conversationId: 'remote-idea', generation: 0, sequence, turnId, kind,
    time: `2026-11-10T06:57:${String(sequence).padStart(2, '0')}Z`, payload
  })

  it('restores remote questions and ends an older interrupted analysis without ending the active turn', () => {
    const events = [
      journal(1, 'first', 'user', { prompt: '第一次提问' }),
      journal(2, 'first', 'progress', { title: 'Codex 正在分析项目', stage: 'writing', status: 'running', sessionId: 'inspiration-link-first', time: 'T1' }),
      journal(3, 'second', 'user', { prompt: '第二次提问' }),
      journal(4, 'second', 'progress', { title: 'Codex 正在分析项目', stage: 'writing', status: 'running', sessionId: 'inspiration-link-second', time: 'T2' })
    ]
    const running = replayInspirationEvents([], events)
    expect(running.filter(message => message.role === 'user').map(message => message.content)).toEqual(['第一次提问', '第二次提问'])
    expect(running.find(message => message.turnId === 'first' && message.activity)?.activity?.status).toBe('interrupted')
    expect(running.find(message => message.turnId === 'second' && message.activity)?.activity?.status).toBe('running')
    const finished = replayInspirationEvents(running, [journal(5, 'second', 'output', {
      kind: 'answer', content: '**复测通过**', sessionId: 'inspiration-link-second', time: 'T3'
    })])
    expect(finished.at(-1)).toMatchObject({ content: '**复测通过**', status: 'completed', isFinal: true })
    expect(finished.some(message => message.status === 'streaming' || message.activity?.status === 'running')).toBe(false)
    expect(replayInspirationEvents(finished, events)).toEqual(finished)
  })

  it('backfills questions into an answer-only projection while preserving saved edits', () => {
    const view: InspirationChatMessage[] = [{ role: 'assistant', turnId: 'second', sequence: 5,
      content: '已编辑的回答', promptEdit: '已编辑提示词', status: 'completed', isFinal: true }]
    const events = [journal(1, 'first', 'user', { prompt: '相同提问' }),
      journal(3, 'second', 'user', { prompt: '相同提问' }),
      journal(5, 'second', 'output', { kind: 'answer', content: '原回答', time: 'T' })]
    const restored = replayInspirationEvents(view, events)
    expect(restored.map(message => message.content)).toEqual(['相同提问', '相同提问', '已编辑的回答'])
    expect(restored.at(-1)?.promptEdit).toBe('已编辑提示词')
    expect(replayInspirationEvents(restored, events)).toEqual(restored)
  })

  it('restores role reports ahead of a saved host answer and keeps one row per role', () => {
    const turn = 'panel'
    const view: InspirationChatMessage[] = [{ role: 'assistant', turnId: turn, sequence: 6, content: '主持定稿', status: 'completed', isFinal: true }]
    const base = { kind: 'tool', content: '技术可行性', time: 'T', itemId: 'technical' }
    const activity = { kind: 'tool', tool: INSPIRATION_REVIEW_ACTIVITY, title: '技术可行性', startedAt: 'T' }
    const events = [
      journal(1, turn, 'user', { prompt: '评审钩爪' }),
      journal(2, turn, 'output', { ...base, activity: { ...activity, status: 'running' } }),
      journal(4, turn, 'output', { ...base, activity: { ...activity, status: 'completed', completedAt: 'T2', output: '联机状态需实测' } }),
      journal(6, turn, 'output', { kind: 'answer', content: '主持定稿', time: 'T3' })
    ]
    const restored = replayInspirationEvents(view, events)
    expect(restored.map(message => message.content)).toEqual(['评审钩爪', '技术可行性', '主持定稿'])
    expect(restored[1].activity).toMatchObject({ status: 'completed', output: '联机状态需实测' })
    expect(describeIdeaRow(buildInspirationRows(restored)[1])).toEqual({ kind: 'other' })
    expect(replayInspirationEvents(restored, events)).toEqual(restored)
  })

  it('does not duplicate or replace an optimistic local question with its context-wrapped journal prompt', () => {
    const original: InspirationChatMessage = { role: 'user', id: 'local-user', turnId: 'local', content: '我的问题', status: 'completed' }
    const restored = replayInspirationEvents([original], [journal(1, 'local', 'user', { prompt: '项目上下文\n用户问题：我的问题' })])
    expect(restored).toEqual([{ ...original, sequence: 1 }])
  })

  it('keeps the latest measured usage when cancelling and restoring a reply', () => {
    const usage = { model: 'gpt-6-sol', contextTokens: 21000, contextWindow: 1050000 }
    const stopped = settleInspirationCancellation([{ role: 'assistant', content: '', status: 'streaming', sessionId: 's', turnId: 't', usage }], 's')
    const restored = normalizeStoredInspirationMessages(JSON.parse(JSON.stringify(stopped)))
    expect(restored.at(-1)).toMatchObject({ turnId: 't', usage, status: 'cancelled' })
  })
  it('restores the previous measured usage while a new turn is waiting for tokens', () => {
    const restored = replayInspirationEvents([{ role: 'assistant', content: '完成', turnId: 't1', status: 'completed', usage: { model: 'gpt-6-sol', inputTokens: 105000, contextWindow: 1050000 } }], [
      { eventId: 'c', conversationId: 'c', generation: 0, turnId: 't2', sequence: 1, kind: 'output', time: 'T', payload: { kind: 'usage', content: '', time: 'T', usage: { model: 'gpt-6-sol', contextWindow: 1050000 } } }
    ])
    const saved = normalizeStoredInspirationMessages(JSON.parse(JSON.stringify(restored)))
    expect(latestContextUsage(saved)).toMatchObject({ contextTokens: 105000, contextWindow: 1050000 })
    expect(saved.at(-1)).toMatchObject({ turnId: 't2', usage: { contextTokens: 105000 } })
    const next = replayInspirationEvents(saved, [
      { eventId: 'm', conversationId: 'c', generation: 0, turnId: 't2', sequence: 2, kind: 'output', time: 'T', payload: { kind: 'usage', content: '', time: 'T', usage: { inputTokens: 21000 } } }
    ])
    expect(latestContextUsage(next)).toMatchObject({ contextTokens: 21000 })
  })

  it('restores runtime context usage without rendering a usage message', () => {
    const usage = { inputTokens: 100000, contextWindow: 1050000, model: 'gpt-6-sol' }
    const restored = replayInspirationEvents([{ role: 'assistant', content: '', turnId: 't', status: 'streaming' }], [
      { eventId: 'u', conversationId: 'c', generation: 0, turnId: 't', sequence: 1, kind: 'output', time: 'T', payload: { kind: 'usage', content: '', time: 'T', usage } },
      { eventId: 'a', conversationId: 'c', generation: 0, turnId: 't', sequence: 2, kind: 'output', time: 'T', payload: { kind: 'answer', content: '完成', time: 'T' } }
    ])
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({ usage, content: '完成' })
  })
  it('replays retries into one row without losing the provisional answer', () => {
    const restored = replayInspirationEvents([{ role: 'assistant', turnId: 't', sessionId: 'run', content: 'partial', status: 'streaming' }], [1,2,3].map(i => ({
      eventId: `e${i}`, conversationId: 'c', generation: 0, turnId: 't', sequence: i, kind: 'output' as const, time: 'T',
      payload: { kind: 'retry', content: `重试 ${i}`, time: 'T', sessionId: 'run', turnId: 't', notice: { key: 'retry', detail: '等待恢复', occurrences: i } }
    })))
    expect(restored).toHaveLength(2)
    expect(restored[0]).toMatchObject({ content: '重试 3', notice: { occurrences: 3 } })
    expect(restored[1]).toMatchObject({ content: 'partial', status: 'streaming' })
  })
  it('replays a durable cumulative delta and terminal answer after a crash', () => {
    const pending = [{ role: 'assistant' as const, turnId: 'turn-a', content: '', status: 'streaming' as const }]
    const restored = replayInspirationEvents(pending, [
      { eventId: 'e1', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 2, kind: 'output', time: 'T1', payload: { kind: 'delta', content: 'partial', time: 'T1', turnId: 'turn-a' } },
      { eventId: 'e2', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 3, kind: 'output', time: 'T2', payload: { kind: 'answer', content: 'complete', time: 'T2', turnId: 'turn-a' } }
    ])
    expect(restored).toEqual([expect.objectContaining({ turnId: 'turn-a', content: 'complete', status: 'completed', isFinal: true, sequence: 3 })])
  })

  it('settles a durable terminal failure after a crash instead of restoring an endless stream', () => {
    const pending = [{ role: 'assistant' as const, turnId: 'turn-a', content: '', status: 'streaming' as const, sessionId: 'run-a' }]
    const restored = replayInspirationEvents(pending, [
      { eventId: 'e1', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 2, kind: 'output', time: 'T1', payload: { kind: 'delta', content: 'partial', time: 'T1', turnId: 'turn-a', sessionId: 'run-a' } },
      { eventId: 'e2', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 3, kind: 'output', time: 'T2', payload: { kind: 'error', content: 'network unavailable', time: 'T2', turnId: 'turn-a', sessionId: 'run-a', terminal: true, recoverable: true } }
    ])
    expect(restored.at(-1)).toMatchObject({ turnId: 'turn-a', content: 'network unavailable', status: 'error', isFinal: true, sequence: 3 })
    expect(restored.some((message) => message.status === 'streaming')).toBe(false)
  })
  it.each(['warning', 'error'] as const)('keeps a nonterminal %s advisory during live rendering and replay', (kind) => {
    const event = { kind, content: '正在恢复', time: 'T2', turnId: 'turn-a', sessionId: 'run-a', terminal: false, recoverable: true }
    expect(inspirationStepStatus(event)).toBe('warning')
    const restored = replayInspirationEvents([{ role: 'assistant', turnId: 'turn-a', content: 'partial', status: 'streaming', sessionId: 'run-a' }], [
      { eventId: 'e1', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 1, kind: 'output', time: 'T2', payload: event }
    ])
    expect(restored.find(message => message.kind === 'tool')).toMatchObject({ status: 'warning', isFinal: false })
    expect(restored.at(-1)).toMatchObject({ content: 'partial', status: 'streaming' })
    expect(restored.some(message => message.isFinal)).toBe(false)
  })

  it('replays an explicit stop as cancellation, not failure', () => {
    const restored = replayInspirationEvents([], [
      { eventId: 'e1', conversationId: 'idea-a', generation: 0, turnId: 'turn-a', sequence: 1, kind: 'output', time: 'T1', payload: { kind: 'warning', content: '任务已停止', terminal: true, recoverable: true } }
    ])
    expect(restored[0]).toMatchObject({ status: 'cancelled', isFinal: true })
  })
  it('renders retry/tool steps in order between the question and provisional answer', () => {
    const rows = buildInspirationRows([
      { role: 'user', content: 'question', status: 'completed' },
      { role: 'assistant', kind: 'tool', id: 'retry-1', content: 'retrying', status: 'completed' },
      { role: 'assistant', content: '', status: 'streaming', sessionId: 'run-1' }
    ])
    expect(rows.map((row) => row.kind)).toEqual(['message', 'tool-group', 'message'])
  })

  it('hands off only attachments through the selected reply, in original order', () => {
    const replay = (...paths: string[]) => ({ prompt: '附件', attachments: paths.map(path => ({ id: path, name: path, path, size: 1, isImage: false })) })
    const messages: InspirationChatMessage[] = [
      { role: 'assistant', content: '开始' },
      { role: 'user', content: '第一问\n\n已附 1 个文件', replay: replay('a.jar') },
      { role: 'assistant', kind: 'tool', content: '读取文件', replay: replay('b.log') },
      { role: 'assistant', content: '请重试', status: 'error' },
      { role: 'user', content: '第二问', replay: replay('a.jar', 'c.txt') },
      { role: 'assistant', kind: 'reasoning', content: '思考', replay: replay('d.txt') },
      { role: 'assistant', content: '完成', replay: replay('e.txt') }
    ]
    const rows = buildInspirationRows(messages).filter(row => row.kind === 'message')
    for (const row of rows) {
      const previousPaths = messages.slice(0, row.index + 1).flatMap(m => m.replay?.attachments?.map(a => a.path) ?? [])
      expect(row.getAttachmentPaths()).toEqual(previousPaths)
      expect(inspirationPromptHandoff('交接', row.getAttachmentPaths())).toBe(inspirationPromptHandoff('交接', previousPaths))
    }
    expect(rows.find(row => row.message.status === 'error')?.retryPrompt).toBe('第一问')
  })

  it('deletes whole turns without leaving tool-step artifacts', () => {
    const messages = [
      { role: 'user' as const, content: 'first', status: 'completed' as const },
      { role: 'assistant' as const, kind: 'tool' as const, content: 'step', status: 'completed' as const },
      { role: 'assistant' as const, content: 'answer', status: 'completed' as const, isFinal: true },
      { role: 'user' as const, content: 'second', status: 'completed' as const }
    ]
    expect(deleteInspirationTimelineItem(messages, 0).map((message) => message.content)).toEqual(['second'])
    expect(deleteInspirationTimelineItem(messages, 1).map((message) => message.content)).toEqual(['second'])
    expect(deleteInspirationTimelineItem(messages, 2).map((message) => message.content)).toEqual(['second'])
    expect(deleteInspirationTimelineItem(messages, 99)).toBe(messages)
  })

  it('drops a selected user turn but retains a selected assistant boundary', () => {
    const messages = [
      { role: 'user' as const, content: 'first', status: 'completed' as const },
      { role: 'assistant' as const, content: 'answer', status: 'completed' as const, isFinal: true },
      { role: 'user' as const, content: 'second', status: 'completed' as const }
    ]
    expect(rewindInspirationTimelineTo(messages, 2).map((message) => message.content)).toEqual(['first', 'answer'])
    expect(rewindInspirationTimelineTo(messages, 1).map((message) => message.content)).toEqual(['first', 'answer'])
    expect(rewindInspirationTimelineTo(messages, 99)).toBe(messages)
  })

  it('uses the confirmed final response without promoting a provisional summary', () => {
    expect(finalInspirationReply({ summary: '模型服务暂时不可用，8 秒后自动重试（第 2 次，最多 4 次）' })).toBe('')
    expect(finalInspirationReply({ summary: 'fallback summary', finalResponse: '我会先检查项目——这是你要翻译的句子。' })).toBe('我会先检查项目——这是你要翻译的句子。')
    expect(finalInspirationReply({ summary: 'short', finalResponse: '这是完整且可展示的灵感回答。' })).toBe('这是完整且可展示的灵感回答。')
  })

  it('preserves provisional narration as a paragraph when a run fails', () => {
    const result = settleInspirationFailure([
      { role: 'assistant', content: '我正在读取项目', status: 'streaming', isFinal: false, sessionId: 'run-1' }
    ], 'run-1', '线路仍不可用', () => 'step-1')
    expect(result).toEqual([
      { role: 'assistant', phase: 'commentary', id: 'step-1', content: '我正在读取项目', status: 'completed', isFinal: false, sessionId: 'run-1' },
      expect.objectContaining({ role: 'assistant', content: '线路仍不可用', status: 'error', isFinal: true, sessionId: 'run-1' })
    ])
  })

  it('keeps provisional text as a paragraph when cancellation is confirmed', () => {
    const result = settleInspirationCancellation([
      { role: 'assistant', content: '正在检查 API', status: 'streaming', isFinal: false, sessionId: 'run-1' }
    ], 'run-1', () => 'step-1')
    expect(result[0]).toMatchObject({ phase: 'commentary', isFinal: false })
    expect(result[1]).toMatchObject({ content: '请求已暂停', status: 'cancelled', isFinal: true })
  })

  it('rotates long native sessions while carrying bounded recent context', () => {
    const messages = Array.from({ length: 8 }, (_value, index) => ([
      { role: 'user' as const, content: `question-${index}`, status: 'completed' as const },
      { role: 'assistant' as const, content: `answer-${index}`, status: 'completed' as const, isFinal: true }
    ])).flat()
    expect(shouldResumeInspirationSession(messages.slice(0, 2))).toBe(true)
    expect(shouldResumeInspirationSession(messages)).toBe(true)
    const handoff = inspirationConversationHandoff(messages, 120)
    expect(handoff.length).toBeLessThanOrEqual(120)
    expect(handoff).toContain('answer-7')
  })

  it('carries structured attachment paths and falls back to legacy visible text', () => {
    const handoff = inspirationConversationHandoff([
      {
        role: 'user', content: '分析附件\n\n已附 1 个文件', status: 'completed',
        replay: { prompt: '分析附件', attachments: [{ id: 'a1', name: 'api.txt', path: '.modmind/attachments/a1-api.txt', size: 10, isImage: false }] }
      },
      { role: 'assistant', content: '收到', status: 'completed', isFinal: true },
      { role: 'user', content: '旧记录', status: 'completed' }
    ])
    expect(handoff).toContain('.modmind/attachments/a1-api.txt')
    expect(handoff).toContain('User: 旧记录')
  })

  const proposals: InspirationWorkflow = {
    version: 1, reply: '', prompt: { state: 'draft', text: '原稿用白铃', blockingQuestionIds: [] },
    suggestions: [{ id: 'reef', text: '沿礁石辨潮痕', reason: '推理' }, { id: 'bell', text: '听铃声报方位', reason: '合作' }],
    questions: [{ id: 'end', text: '在哪里领回执？', blocking: false, options: [{ id: 'dock', label: '码头', reason: '返港时领取' }] }],
    knowledgeCandidates: [{ title: '待确认知识', content: '私有候选正文', sourceMessageIds: ['u'], sourceQuote: '原话', scope: 'task' }]
  }
  const card: InspirationChatMessage = { role: 'assistant', content: '', status: 'completed', isFinal: true,
    promptEdit: '我把白铃改成了铜铃', inspirationArtifact: { finalized: true, workflow: proposals } }

  it('preserves the order of card-only proposals and the saved edit through resume and history fallback', () => {
    for (const context of [inspirationConversationHandoff([card]), inspirationNativeProposalContext([card])]) {
      expect(context).toContain('1. 沿礁石辨潮痕（推理）\n2. 听铃声报方位（合作）')
      expect(context).toContain('在哪里领回执？\n1. 码头')
      expect(context).toContain('我把白铃改成了铜铃')
      expect(context).not.toContain('原稿用白铃')
      expect(context).not.toContain('私有候选正文')
    }
    expect(inspirationNativeProposalContext([{ ...card, promptEdit: undefined }])).toContain('原稿用白铃')
  })

  it('recovers readable legacy proposals, while keeping incomplete and out-of-branch cards out', () => {
    const legacy = { ...card, inspirationArtifact: undefined, content: INSPIRATION_OPEN + JSON.stringify({ ...proposals, reply: '旧正文' }) + INSPIRATION_CLOSE }
    const history = inspirationConversationHandoff([legacy])
    expect(history).toContain('旧正文')
    expect(history).toContain('2. 听铃声报方位')
    expect(history).not.toContain('knowledgeCandidates')
    expect(inspirationConversationHandoff([{ ...card, inspirationArtifact: { workflow: proposals, finalized: false } }])).toBe('')
    expect(inspirationNativeProposalContext([{ ...card, status: 'cancelled' }])).toBe('')
    const fork = [{ ...legacy, promptEdit: '此前保存的版本' }, { ...card, promptEdit: '另一条分支的版本' }].slice(0, 1)
    expect(inspirationNativeProposalContext(fork)).toContain('此前保存的版本')
    expect(inspirationConversationHandoff(fork)).not.toContain('另一条分支的版本')
    expect(inspirationNativeProposalContext([])).toBe('')
  })
})

it('attaches MCP artifacts to the answer while preserving an earlier reasoning row', () => {
  const reasoning = { role: 'assistant' as const, kind: 'reasoning' as const, content: '正在核对需求', status: 'streaming' as const, turnId: 'turn', sessionId: 'session' }
  const workflow = { version: 1 as const, reply: '', prompt: null, questions: [], suggestions: [], knowledgeCandidates: [] }
  const result = applyInspirationArtifact([reasoning, { role: 'assistant', content: '', status: 'streaming', turnId: 'turn', sessionId: 'session' }], {
    kind: 'tool', content: '', time: 'T', turnId: 'turn', sessionId: 'session', inspirationArtifact: { workflow, finalized: false }
  })
  expect(result[0]).toBe(reasoning)
  expect(result[1].inspirationArtifact?.workflow).toBe(workflow)
})

it('persists MCP artifacts through live completion, replay and interrupted drafts', () => {
  const workflow = { version: 1 as const, reply: '', prompt: { state: 'ready' as const, text: '制作雷鸣剑', blockingQuestionIds: [] }, questions: [], suggestions: [], knowledgeCandidates: [] }
  const event = { kind: 'tool' as const, content: '', time: 'T', turnId: 'turn', sessionId: 'session', generation: 2, sequence: 1,
    inspirationArtifact: { workflow, finalized: false } }
  const draft = applyInspirationArtifact([{ role: 'assistant', turnId: 'turn', sessionId: 'session', content: '已整理要求', status: 'streaming' }], event)
  expect(draft[0].isFinal).not.toBe(true)
  expect(normalizeStoredInspirationMessages(JSON.parse(JSON.stringify(draft)))[0]).toMatchObject({ content: '已整理要求', status: 'error', inspirationArtifact: { finalized: false } })
  const completedEvent = { ...event, sequence: 3, inspirationArtifact: { workflow, finalized: true } }
  const live = applyInspirationArtifact(draft, completedEvent)
  expect(live[0]).toMatchObject({ content: '已整理要求', status: 'completed', isFinal: true, inspirationArtifact: { finalized: true } })
  expect(applyInspirationArtifact(live, event)).toEqual(live)
  const replay = replayInspirationEvents([], [event, { kind: 'answer' as const, content: '已整理要求', time: 'T', turnId: 'turn', sessionId: 'session', sequence: 2 }, completedEvent].map((payload, i) => ({
    eventId: String(i), conversationId: 'idea', generation: 2, turnId: 'turn', sequence: i + 1, kind: 'output' as const, time: 'T', payload
  })))
  expect(replay).toHaveLength(1)
  expect(replay[0]).toMatchObject({ content: '已整理要求', status: 'completed', inspirationArtifact: { workflow, finalized: true } })
})


it('keeps host confirmation when the final text has a newer sequence or a draft arrives late', () => {
  const workflow = { version: 1 as const, reply: '', prompt: { state: 'ready' as const, text: '制作冒险整合包', blockingQuestionIds: [] }, questions: [], suggestions: [], knowledgeCandidates: [] }
  const draft = { role: 'assistant' as const, status: 'completed' as const, isFinal: true, phase: 'final_answer' as const,
    content: '已整理设计', turnId: 't', sessionId: 's', sequence: 266, inspirationArtifact: { workflow, finalized: false } }
  const event = { kind: 'tool' as const, sessionId: 's', turnId: 't', time: 'T', sequence: 265, content: '', inspirationArtifact: { workflow, finalized: true } }
  const confirmed = applyInspirationArtifact([draft], event)
  expect(confirmed[0]).toMatchObject({ sequence: 266, content: draft.content, inspirationArtifact: { finalized: true } })
  expect(applyInspirationArtifact(confirmed, { ...event, sequence: undefined, inspirationArtifact: draft.inspirationArtifact })).toEqual(confirmed)
})
