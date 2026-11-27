import { describe, expect, it } from 'vitest'
import { droppedTerminalNoticeIds, noticeHasDetails, noticeHeadline, noticeReportBody, splitSpecialistDetail } from './workbenchNotices'
import type { WorkbenchTimelineItem } from './workbenchTimeline'

const report = [
  '专项调查尚未完成。## 诊断结果：无法读取源文件，本轮不能给出文件与行号结论',
  '',
  '### 已确认的工具状态（证据）',
  '- `modmind_mcp_probe` 成功返回 `{"ok":true}`',
  '',
  '| # | 位置 | 三态 |',
  '|---|---|---|',
  '| A1 | `AeroCompat.java:3` | 无法确认 |'
].join('\n')

describe('failure notice presentation', () => {
  it('shows one readable line and never the Markdown control syntax', () => {
    expect(noticeHeadline(report)).toBe('专项调查尚未完成。')
    expect(noticeHeadline('### 构建失败\n详细原因')).toBe('构建失败')
    expect(noticeHeadline('- `Gradle` 连接超时')).toBe('Gradle 连接超时')
    expect(noticeHeadline('**任务已停止**')).toBe('任务已停止')
    expect(noticeHeadline('')).toBe('未提供错误详情。')
  })

  it('caps the headline and reports whether more text is stored', () => {
    const long = `错误：${'很长的说明'.repeat(80)}`
    expect(noticeHeadline(long).endsWith('…')).toBe(true)
    expect(noticeHeadline(long).length).toBe(180)
    expect(noticeHasDetails(long)).toBe(true)
    expect(noticeHasDetails(report)).toBe(true)
    expect(noticeHasDetails('操作已停止。')).toBe(false)
  })

  it('drops the headline from the expanded report without losing a glued heading', () => {
    expect(noticeReportBody(report)).toBe('## 诊断结果：无法读取源文件，本轮不能给出文件与行号结论\n\n### 已确认的工具状态（证据）\n- `modmind_mcp_probe` 成功返回 `{"ok":true}`\n\n| # | 位置 | 三态 |\n|---|---|---|\n| A1 | `AeroCompat.java:3` | 无法确认 |')
    expect(noticeReportBody('第一行\n第二行')).toBe('第二行')
    expect(noticeReportBody('只有一行')).toBe('')
    expect(noticeReportBody('')).toBe('')
  })

  it('keeps one terminal error per turn, preferring the copy that carries a notice', () => {
    const notice = { key: 'error', detail: '本次执行已结束。' }
    const items = [
      { id: 'a', kind: 'error', terminal: true, turnId: 'turn-1', runId: 'r', content: report, notice },
      { id: 'b', kind: 'error', terminal: true, turnId: 'turn-1', runId: 'r2', content: report },
      { id: 'c', kind: 'error', terminal: true, turnId: 'turn-2', runId: 'r', content: report },
      { id: 'd', kind: 'warning', terminal: true, turnId: 'turn-1', runId: 'r', content: report },
      { id: 'e', kind: 'error', terminal: false, turnId: 'turn-1', runId: 'r', content: report }
    ] as WorkbenchTimelineItem[]
    // Same failure reported twice in one turn: only the duplicate disappears, and the
    // copy kept is the one carrying the curated notice.
    expect([...droppedTerminalNoticeIds(items)]).toEqual(['b'])
    expect([...droppedTerminalNoticeIds([items[1], items[0]] as WorkbenchTimelineItem[])]).toEqual(['b'])
  })

  it('splits the specialist receipt line from its report', () => {
    const detail = 'diagx · diagnosis · codex / deepseek-v4.1-flash · 38 秒 · 输入 11123 token · 输出 792 token · ' + report
    const { meta, report: body } = splitSpecialistDetail(detail)
    expect(meta).toBe('diagx · diagnosis · codex / deepseek-v4.1-flash · 38 秒 · 输入 11123 token · 输出 792 token')
    expect(body).toBe(report)
  })

  it('leaves plain text and short rows alone', () => {
    expect(splitSpecialistDetail('')).toEqual({ meta: '', report: '' })
    expect(splitSpecialistDetail('model · 12 秒 · 已保存可编辑草稿。')).toEqual({
      meta: 'model · 12 秒',
      report: '已保存可编辑草稿。'
    })
  })

  it('keeps the receipt summary readable now that the whole report has its own page', () => {
    const detail = 'diagx · diagnosis · sol · 38 秒 · ## 结论\n\n缺少分发清单'
    const { meta, report: body } = splitSpecialistDetail(detail)
    expect(meta).toBe('diagx · diagnosis · sol · 38 秒')
    expect(body).toBe('## 结论\n\n缺少分发清单')
  })
})
