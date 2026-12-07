import { describe, expect, it } from 'vitest'
import { describeIdeaRow, describeWorkRow, presentChat } from './chatPresentation'
import type { WorkbenchTimelineItem } from './workbenchTimeline'
import type { InspirationTimelineRow } from './inspirationOutput'
import { reduceWorkbenchOutput, replayWorkbenchEvents } from './workbenchTimeline'
import { buildInspirationRows, replayInspirationEvents } from './inspirationOutput'
import type { AiOutputEvent, ConversationEventRecord } from '../../shared/types'

const time = '2026-12-02T00:00:00.000Z'

describe('presentChat', () => {
  it('isolates resumed attempts even when the same turn and reasoning stream are replayed hours later', () => {
    const events: AiOutputEvent[] = []
    for (const [index, runId] of ['before-pause', 'after-resume'].entries()) {
      for (const completed of [false, true]) {
        const ms = completed ? 7200 : 200
        const eventTime = new Date(Date.parse(time) + index * 9_167_000 + ms).toISOString()
        events.push({ kind: 'reasoning', reasoning: completed ? { phase: 'completed', summary: ['检查完成'], text: [] } : { phase: 'start' },
          content: '', runId, turnId: 'same-turn', streamId: 'thought', time: eventTime, timing: { runId, startMs: ms, endMs: ms } })
      }
    }
    const records: ConversationEventRecord[] = events.map((payload, sequence) => ({
      kind: 'output', payload, conversationId: 'chat', generation: 0, turnId: 'same-turn', runId: payload.runId,
      sequence: sequence + 1, eventId: String(sequence + 1), time: payload.time
    }))
    const live = events.reduce<WorkbenchTimelineItem[]>((items, event) => reduceWorkbenchOutput(items, event), [])
    const timings = (lines: { timing?: { startMs: number; endMs: number } }[]) => lines.map(line => line.timing && line.timing.endMs - line.timing.startMs)
    expect(timings(presentChat(live, describeWorkRow).lines)).toEqual([7000, 7000])
    expect(timings(presentChat(replayWorkbenchEvents([], records), describeWorkRow).lines)).toEqual([7000, 7000])
    expect(timings(presentChat(buildInspirationRows(replayInspirationEvents([], records)), describeIdeaRow).lines)).toEqual([7000, 7000])
  })
  it('keeps workbench process text visible directly instead of folding it into ChatProcess', () => {
    const toolGroup = {
      id: 'tools-1',
      kind: 'tool-group' as const,
      items: [{
        id: 't1',
        kind: 'tool' as const,
        content: '读取文件',
        time,
        status: 'done' as const,
        activity: { kind: 'file' as const, title: '读取文件', status: 'completed' as const, startedAt: time, completedAt: time }
      }]
    }
    const commentary: WorkbenchTimelineItem = { id: 'resp-1', kind: 'response', content: '正在核对回执。', time, status: 'done' }
    const thought: WorkbenchTimelineItem = { id: 'think-1', kind: 'thinking', content: '检查完成。', time, status: 'done' }
    const answer: WorkbenchTimelineItem = { id: 'ans-1', kind: 'answer', content: '核对完成。', time, status: 'done' }
    const user: WorkbenchTimelineItem = { id: 'user-1', kind: 'user', content: '帮我核对', time, status: 'done' }

    const { lines, turns } = presentChat([user, toolGroup, commentary, thought, answer], describeWorkRow)
    expect(lines.map(line => ({ id: line.id, folded: Boolean(line.steps), finished: line.finished }))).toEqual([
      { id: 'user-1', folded: false, finished: undefined },
      { id: 'tools-1', folded: true, finished: true },
      { id: 'resp-1', folded: false, finished: undefined },
      { id: 'think-1', folded: true, finished: true },
      { id: 'ans-1', folded: false, finished: undefined }
    ])
    expect(turns[0]?.excerpt).toBe('核对完成。')
  })

  it('keeps inspiration commentary messages visible directly instead of folding them into ChatProcess', () => {
    const toolGroup: InspirationTimelineRow = {
      id: 'idea-tools',
      kind: 'tool-group',
      items: [{
        id: 'm-tool',
        role: 'assistant',
        kind: 'tool',
        content: '读取项目文件',
        time,
        status: 'completed',
        activity: { kind: 'file', title: '读取文件', status: 'completed', startedAt: time, completedAt: time }
      }]
    }
    const commentary: InspirationTimelineRow = {
      id: 'idea-note',
      kind: 'message',
      index: 1,
      getAttachmentPaths: () => [],
      message: { id: 'm-note', role: 'assistant', phase: 'commentary', content: '先核对已有配方。', time, status: 'completed', isFinal: false }
    }
    const { lines } = presentChat([toolGroup, commentary], describeIdeaRow)
    expect(lines.map(line => ({ id: line.id, folded: Boolean(line.steps) }))).toEqual([
      { id: 'idea-tools', folded: true },
      { id: 'idea-note', folded: false }
    ])
  })
})
