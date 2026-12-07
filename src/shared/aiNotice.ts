import type { AiNotice } from './types'
import { rawErrorText } from './rawError'
import { CODEX_USAGE_LIMIT_MESSAGE, isCodexUsageLimit } from './aiFailure'

export const PROVIDER_RETRY_WARNING_KEY = 'provider-retry-warning'
export const CODEX_THREAD_BUSY_MESSAGE = '你在别的应用点开了这条对话，请完全退出那个应用后再试'
export const PAID_ROUTE_CONFLICT_MESSAGE = '其他任务正在使用另一条额度线路。可等任务完成后重试，也可切换到那条线路再试。'
const legacyPaidRouteConflicts = new Set([
  '其他付费任务正在使用当前线路，完成后可重试这条消息',
  '其他付费任务正在使用另一条线路。可等任务完成后重试，也可切换到那条线路再试。',
  '其他任务正在使用另一条额度线路。可等任务完成后重试，也可切换过去再试。'
])

/** Old UI fallback text has no reliable cause; don't invent one during replay. */
export function presentLegacyAiNotice(content: string, advisory = false): string {
  const text = content.trim()
  if (legacyPaidRouteConflicts.has(text)) return PAID_ROUTE_CONFLICT_MESSAGE
  if (isCodexUsageLimit(text)) return CODEX_USAGE_LIMIT_MESSAGE
  if (/^thread [\w-]+ already has an active writer$/.test(text)) return CODEX_THREAD_BUSY_MESSAGE
  if (!/^操作失败[，,]请重试[；;]仍失败可导出诊断包[。.]?$/.test(text)) return content
  return advisory ? '历史提示未保留原始详情。' : '历史记录未保留原始错误详情。'
}

/** Curated explanations only: never put provider payloads or credentials in the UI. */
export function aiNoticeDetails(kind: 'warning' | 'retry' | 'error', content: string): AiNotice {
  if (content === CODEX_USAGE_LIMIT_MESSAGE) return { key: 'codex-usage-limit', detail: '限额重置后，可以在原对话中继续。' }
  if (content === CODEX_THREAD_BUSY_MESSAGE) return {
    key: 'codex-thread-busy', detail: '任务已暂停。释放占用后，重试会继续原对话。'
  }
  if (content.includes('你在其他设备上进行了线路切换，本次任务已终止')) return {
    key: 'paid-route-changed', detail: '在这台设备再次发送消息时，会使用这台设备选中的模型。'
  }
  if (/检测到异常扣费/.test(content)) return {
    key: 'quota-charge-anomaly', detail: `${/十分钟内/.test(content) ? '十分钟内至少三次扣费各超过 ◈30，且占该时段扣费的 70% 以上' : '一分钟内出现两次各超过 ◈30 的 ModMind 额度扣费'}，已自动暂停。请停止此任务，或换个对话后再试。`
  }
  if (kind === 'retry') return {
    key: 'retry', detail: '正在尝试恢复本次任务，无需重复发送。可以等待，也可以停止后调整模型或线路。重试过程已记录在诊断日志中。'
  }
  if (/连续整理上下文/.test(content)) return {
    key: 'context-stall', detail: '一直在整理上下文、重复读同样的内容，没有新的进展，所以先停下。把任务范围缩小一点再发，或换个模型继续。'
  }
  if (/自制模组任务未完成或未读取结果/.test(content)) return {
    key: 'module-delegation-paused', detail: '委派记录和已完成的修改已保存。继续任务后，AI 会核对子任务状态和结果，再处理剩余工作。'
  }
  if (/多次整理上下文/.test(content)) return {
    key: 'compaction', detail: '引擎在整理长对话以腾出空间；整理太多次容易丢掉细节。'
  }
  if (/技能说明已精简/.test(content)) return {
    key: 'skills-budget', detail: '引擎缩短了技能列表中的介绍文字，技能仍可按需读取和使用。无需重新安装技能。'
  }
  if (/目录保护配置未被/.test(content)) return {
    key: 'config-path', detail: '已跳过引擎不支持的目录配置项，任务不受影响。'
  }
  if (/默认能力配置/.test(content)) return {
    key: 'model-metadata', detail: '未找到精确的模型能力信息，已使用默认配置；长对话时上下文容量可能偏小。'
  }
  // Fallback copy answers the user's two questions in order: did anything break,
  // and what do I do now. Failure disclaimers and log instructions belong in
  // diagnostics, not on the reading path.
  return {
    key: `${kind}:${content}`,
    detail: kind === 'warning' ? '引擎的常规提醒，任务未受影响。'
      : '本轮已结束，改动和记录都已保留。'
  }
}

/** Provider warnings are advisory. Empty text keeps an internal notice in diagnostics only. */
export function describeAiNotice(message: string): string {
  if (isCodexUsageLimit(message)) return CODEX_USAGE_LIMIT_MESSAGE
  if (/Long threads and multiple compactions can cause the model to be less accurate/i.test(message)) {
    return '对话较长，多次整理上下文可能影响回答准确度。'
  }
  if (/Skill descriptions were shortened to fit the skills context budget/i.test(message)) {
    return '技能说明已精简，技能仍可使用。'
  }
  if (/Configured filesystem path .*not recognized.*will be ignored/i.test(message)) {
    return ''
  }
  if (/Model metadata for .*not found.*fallback metadata/i.test(message)) {
    return '当前模型使用默认能力配置，可能影响上下文容量和工具使用。'
  }
  return rawErrorText(message)
}
