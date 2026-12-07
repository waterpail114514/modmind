import { describe, expect, it } from 'vitest'
import { aiNoticeDetails, describeAiNotice, presentLegacyAiNotice } from './aiNotice'

describe('AI advisory presentation', () => {
  it('explains the quota pause and gives an action without treating it as a provider retry', () => {
    expect(aiNoticeDetails('warning', '检测到异常扣费：一分钟内出现两次各超过 ◈30 的扣费')).toEqual({
      key: 'quota-charge-anomaly', detail: expect.stringMatching(/已自动暂停.*停止此任务，或换个对话/)
    })
    expect(aiNoticeDetails('warning', '检测到异常扣费：十分钟内至少三次扣费各超过 ◈30，且占该时段扣费的 70% 以上')).toMatchObject({
      key: 'quota-charge-anomaly', detail: expect.stringMatching(/十分钟内.*70%.*停止此任务，或换个对话/)
    })
  })
  it('explains recoverable module pauses and both context-stall detection paths', () => {
    expect(aiNoticeDetails('error', '还有自制模组任务未完成或未读取结果，本轮已暂停。')).toMatchObject({ key: 'module-delegation-paused', detail: expect.stringContaining('继续任务') })
    expect(aiNoticeDetails('warning', '连续整理上下文或重复读取后仍未取得新进展')).toMatchObject({ key: 'context-stall', detail: expect.stringContaining('重复读') })
  })
  it('presents actionable advisories and keeps filesystem configuration warnings internal', () => {
    expect(describeAiNotice('Heads up: Long threads and multiple compactions can cause the model to be less accurate. Start a new thread when possible to keep threads small and targeted.')).toContain('可能影响回答准确度')
    expect(describeAiNotice('Skill descriptions were shortened to fit the skills context budget. Codex can still see every skill, but some descriptions are shorter.')).toBe('技能说明已精简，技能仍可使用。')
    expect(describeAiNotice('Configured filesystem path `:project_roots/.modmind` is not recognized by this version of Codex and will be ignored. Upgrade Codex if this path is required.')).toBe('')
  })

  it('does not infer a failed task or leak private data from an unknown warning', () => {
    const message = describeAiNotice('Unknown warning: api_key=private https://private.test/token C:\\private\\config.json')
    expect(message).toBe('Unknown warning: api_key=[REDACTED] https://private.test/token C:\\private\\config.json')
    expect(message).not.toContain('api_key=private')
    expect(message).not.toContain('操作失败')
  })

  it('does not invent a cause for old records whose raw details were lost', () => {
    expect(presentLegacyAiNotice('操作失败，请重试；仍失败可导出诊断包。')).toBe('历史记录未保留原始错误详情。')
    expect(presentLegacyAiNotice('server_error')).toBe('server_error')
  })
  it.each([
    '其他付费任务正在使用当前线路，完成后可重试这条消息',
    '其他付费任务正在使用另一条线路。可等任务完成后重试，也可切换到那条线路再试。',
    '其他任务正在使用另一条额度线路。可等任务完成后重试，也可切换过去再试。'
  ])('updates the quota route guidance for a stored notice: %s', content => {
    expect(presentLegacyAiNotice(content)).toBe('其他任务正在使用另一条额度线路。可等任务完成后重试，也可切换到那条线路再试。')
  })
})
