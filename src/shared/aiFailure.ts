import { describeClientFailure } from './clientFailure'
import { rawErrorText } from './rawError'

// One step at a time. Restarting and reinstalling belong to a second failure, not
// to the line that reports the first one.
export const AGENT_TOOL_RECOVERY_GUIDANCE = '重试一次即可；仍然失败时，退出 ModMind 后重新打开再试。'
export const CODEX_USAGE_LIMIT_MESSAGE = '你的codex账户已达到限额，请等待限额重置'

export function isCodexUsageLimit(message: string): boolean {
  return message.includes(CODEX_USAGE_LIMIT_MESSAGE) || /you(?:'|’)ve hit your usage limit\b/i.test(message) && /chatgpt\.com\/settings\/usage|try again at\b/i.test(message)
}

/**
 * Stable machine-routing codes for AI/provider failures.
 *
 * Recognition answers "which failure is this"; the reply table answers "what
 * should the user do". Keeping them apart means rewording a message can never
 * change which failure a caller routed on, so retry policy, diagnostics and
 * future UI can read the code instead of re-parsing Chinese text.
 */
export type AiFailureCode =
  | 'TOOL_NOT_READY'
  | 'UNSUPPORTED_REASONING_EFFORT'
  | 'CREDENTIAL_DISABLED'
  | 'PAYLOAD_TOO_LARGE'
  | 'EMPTY_RESPONSE'
  | 'SESSION_INVALID'
  | 'SERVER_ERROR'
  | 'RATE_LIMIT'
  | 'SERVICE_UNAVAILABLE'
  | 'AUTH'
  | 'KEY_QUOTA'
  | 'CODEX_USAGE_LIMIT'
  | 'QUOTA'
  | 'PERMISSION'
  | 'NOT_FOUND'
  | 'CONNECTION'
  | 'REVIEW_REJECTED'
  | 'INVALID_REQUEST'
  | 'AGENT_STOPPED'
  | 'MODEL_DISCOVERY'
  | 'MODEL_SWITCH_BUSY'
  | 'UNKNOWN'

export interface AiFailure {
  code: AiFailureCode
  /** HTTP status the message actually carries; request ids and counters never count. */
  status?: number
  /** Whether repeating the same request could plausibly succeed. */
  transient: boolean
  /** Recognized in its original form, without reply text folded back in. */
  message: string
}

function readMessage(error: unknown): string {
  return rawErrorText(error)
}

/** The status code a message actually carries, if any. */
export function aiFailureStatus(message: string): number | undefined {
  const explicit = /(?:^|[\s"{,])status(?:_code)?["'\s:=]+(\d{3})(?=[\s"',}]|$)/i.exec(message)
  if (explicit) return Number(explicit[1])
  // "503 Service Unavailable": a reason phrase makes a bare number a status.
  const reason = /(?:^|\D)(400|401|402|403|404|413|415|422|429|500|502|503|504)\s+(?:Too Many Requests|Unauthorized|Forbidden|Not Found|Bad Request|Payment Required|Payload Too Large|Request Entity Too Large|Content Too Large|Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)\b/i.exec(message)
  if (reason) return Number(reason[1])
  // A labelled status can stand anywhere: "HTTP 503", "（503）", "HTTP/1.1 502".
  const labelled = /(?:HTTP[/\s]?|[（(]\s*)(400|401|402|403|404|413|415|422|429|500|502|503|504)(?![\d])/.exec(message)
  if (labelled) return Number(labelled[1])
  // "upstream returned 502", "（415）": a standalone code still counts
  // when it ends the message or sits in brackets — but never mid-sentence after a
  // counter ("received 404 tokens") and never after '=' ("input_tokens=413000").
  const standalone = /(?:^|[\s"'(（[,])(400|401|402|403|404|413|415|422|429|500|502|503|504)(?=[\s"',.。;；）)\]]*$)/.exec(message)
  return standalone ? Number(standalone[1]) : undefined
}

const UNSUPPORTED_EFFORT = /Invalid value: ['"]?(none|minimal|low|medium|high|xhigh|max|ultra)['"]?\. Supported values are:/i
const TOOL_NOT_READY = /工具尚未准备好，本轮对话未开始|ModMind 工具连接已中断|模型回复称本轮没有可用的项目工具/
const EMPTY_RESPONSE = /no-output-timeout|没有任何操作|没有返回(?:任何内容|可显示的(?:回答|内容))|did not respond|no output|empty response|响应超时|响应.*超时/i
const SESSION_INVALID = /ResumedPromptRejection|会话.*(?:拒绝|失效|不存在)|session.*(?:reject|invalid|not found)|(?:rollout|thread|history).*(?:invalid|not found)|\bno\s+(?:rollout|thread|session|history)\s+found\b/i
const RATE_LIMIT = /rate.?limit|线路繁忙|模型线路仍在冷却/i
/** Another surface holds the model-switch mutex; waiting is the right response. */
const MODEL_SWITCH_BUSY = /另一个界面正在切换模型|正在切换模型|模型服务正在恢复/i
const SERVICE_UNAVAILABLE = /服务暂时不可用|temporarily unavailable|service unavailable/i
const AUTH = /凭证已失效|authentication fails|unauthorized|api key.*invalid/i
const KEY_QUOTA = /(?:key|密钥).{0,30}额度(?:已)?(?:用完|耗尽)/i
const QUOTA = /额度不足|余额不足|额度(?:已)?(?:用完|耗尽)|insufficient_quota|quota.{0,20}exhausted|payment required/i
const PERMISSION = /没有.*模型.*访问权限|forbidden|model.{0,30}permission/i
const NOT_FOUND = /模型接口或所选模型不存在|(?:model|endpoint|route|api).{0,40}not found|not found.{0,40}(?:model|endpoint|route|api)/i
const CONNECTION = /stream disconnected|connection (?:reset|closed|refused)|ECONNRESET|ETIMEDOUT|ENOTFOUND|network error|fetch failed|连接中断/i
const REVIEW_REJECTED = /Review Agent rejected completion|Mandatory workflow incomplete|工作流未完成|审查.*未通过/i
const INVALID_REQUEST = /invalid_request|invalid (?:api )?parameter|请求参数无效|参数错误|协议不兼容|bad request/i
const AGENT_STOPPED = /外部代理任务已停止|任务已停止/i

/**
 * Identify a provider/Agent failure without formatting it.
 *
 * Membership tests only: a failure that belongs to an earlier family is never
 * re-classified by a later, looser pattern, and recognition keeps working when
 * the same message already carries a rendered reply.
 */
export function classifyAiFailure(error: unknown): AiFailure {
  const message = readMessage(error)
  const status = aiFailureStatus(message)
  const decide = (code: AiFailureCode, transient = false): AiFailure =>
    ({ code, transient, message, ...(status !== undefined ? { status } : {}) })

  // Model discovery already reports the failed operation and a safe reason.
  // Generic timeout formatting would hide that the task has not started yet.
  if (/^(?:任务未能开始：)?无法读取供应商模型列表（/.test(message)) return decide('MODEL_DISCOVERY')
  // Tool preparation failures have their own recovery path.
  if (TOOL_NOT_READY.test(message)) return decide('TOOL_NOT_READY')
  if (UNSUPPORTED_EFFORT.test(message)) return decide('UNSUPPORTED_REASONING_EFFORT')
  if (/API_KEY_DISABLED/i.test(message)) return decide('CREDENTIAL_DISABLED')
  if (status === 413) return decide('PAYLOAD_TOO_LARGE')
  // A model-switch conflict is a wait, not a failure; recognize it before the
  // generic stream/timeout families that would otherwise mislabel it.
  if (MODEL_SWITCH_BUSY.test(message)) return decide('MODEL_SWITCH_BUSY', true)
  // Terminal failures that a retry can fix on its own come next, so a server
  // outage phrased with "no output" still reads as a retryable empty stream.
  if (EMPTY_RESPONSE.test(message)) return decide('EMPTY_RESPONSE', true)
  if (SESSION_INVALID.test(message)) return decide('SESSION_INVALID')
  if (status === 500 || status === 502 || status === 503 || status === 504) return decide('SERVER_ERROR', true)
  if (isCodexUsageLimit(message)) return decide('CODEX_USAGE_LIMIT')
  if (status === 429 || RATE_LIMIT.test(message)) return decide('RATE_LIMIT', true)
  if (SERVICE_UNAVAILABLE.test(message)) return decide('SERVICE_UNAVAILABLE', true)
  if (status === 401 || AUTH.test(message)) return decide('AUTH')
  if (KEY_QUOTA.test(message)) return decide('KEY_QUOTA')
  if (status === 402 || QUOTA.test(message)) return decide('QUOTA')
  if (status === 403 || PERMISSION.test(message)) return decide('PERMISSION')
  if (status === 404 || NOT_FOUND.test(message)) return decide('NOT_FOUND')
  if (CONNECTION.test(message)) return decide('CONNECTION', true)
  if (REVIEW_REJECTED.test(message)) return decide('REVIEW_REJECTED')
  if (status === 400 || status === 422 || INVALID_REQUEST.test(message)) return decide('INVALID_REQUEST')
  if (AGENT_STOPPED.test(message)) return decide('AGENT_STOPPED')
  return decide('UNKNOWN')
}

/** How a recognized failure family reads to the user; the only place reply wording lives. */
function aiFailureReply(code: AiFailureCode, message: string): string | undefined {
  switch (code) {
    case 'MODEL_DISCOVERY':
    case 'TOOL_NOT_READY':
    case 'UNKNOWN':
      return undefined
    case 'MODEL_SWITCH_BUSY':
      // Keep the concrete retry window from the original message, without the IPC
      // wrapper the transport adds around it.
      return message.replace(/^(?:Error:\s*)?Error invoking remote method '[^']+':\s*/i, '').replace(/^(?:\w*Error:\s*)+/, '').trim()
    case 'CREDENTIAL_DISABLED':
      return '当前模型服务的 API Key 已被禁用，请重新连接账号；仍失败请联系线路服务方。'
    case 'UNSUPPORTED_REASONING_EFFORT': {
      const effort = UNSUPPORTED_EFFORT.exec(message)?.[1]
      return effort
        ? `模型线路不支持 ${effort} 思考强度。请选择线路支持的档位后重试。`
        : '模型线路不支持当前思考强度。请选择线路支持的档位后重试。'
    }
    case 'PAYLOAD_TOO_LARGE':
      return 'AI 请求内容过大（413），超过了服务或网关的大小限制。请新建会话并精简历史、附件或日志；如仍失败，请联系线路管理员调整请求大小限制。'
    case 'EMPTY_RESPONSE': {
      const duration = message.match(/(?:连续|等待)\s*([0-9]+\s*(?:分钟|秒))/i)?.[1]
      return `AI${duration ? `在 ${duration} 内` : ''}没有返回任何内容，请重试或切换模型。`
    }
    case 'SESSION_INVALID':
      return '会话已失效，请重新发送任务。'
    case 'SERVER_ERROR': {
      const status = aiFailureStatus(message)
      return `AI 服务暂时异常（HTTP ${status !== undefined && status >= 500 && status <= 504 ? status : '5xx'}），请稍后重试。`
    }
    case 'RATE_LIMIT':
      return 'AI 线路繁忙，请稍后重试或切换模型。'
    case 'SERVICE_UNAVAILABLE':
      return 'AI 服务暂时不可用，请稍后重试。'
    case 'AUTH':
      return 'AI 凭证无效或已过期（401），请重新连接账号。'
    case 'KEY_QUOTA':
      return '当前 API Key 的额度已用完，请到供应商的 API 密钥页调整额度或更换 Key。'
    case 'CODEX_USAGE_LIMIT':
      return CODEX_USAGE_LIMIT_MESSAGE
    case 'QUOTA':
      return 'AI 余额或额度不足，请检查账号用量。'
    case 'PERMISSION':
      return '没有所选模型的访问权限，请切换模型。'
    case 'NOT_FOUND':
      return '模型接口或所选模型不存在，请检查线路配置。'
    case 'CONNECTION':
      return 'AI 连接中断，请检查网络或切换线路。'
    case 'REVIEW_REJECTED':
      return 'ModMind 完成检查未通过，请继续任务完成验证。'
    case 'INVALID_REQUEST':
      return 'AI 请求未被接受，请检查模型接口配置或切换模型后继续。'
    case 'AGENT_STOPPED':
      return '任务已停止。'
  }
}

/** Converts provider/Agent failures into a user-facing cause and next step. */
export function describeAiFailureForUser(error: unknown): string {
  const message = readMessage(error)
  if (/^(?:Error invoking remote method '[^']+': (?:Error: )?)?(?:WorkbenchTaskPausedError: )?任务已暂停：/.test(message)) return message.slice(message.indexOf('任务已暂停：'))

  // Model discovery already reports the failed operation and a safe reason.
  // Generic timeout formatting would hide that the task has not started yet.
  if (/^(?:任务未能开始：)?无法读取供应商模型列表（/.test(message)) return message.replace(/\s+/g, ' ').trim()

  // Tool preparation failures have their own recovery path. Preserve it through
  // repeated IPC/UI formatting instead of suggesting a model or network change.
  if (TOOL_NOT_READY.test(message)) {
    if (message.startsWith('模型回复称本轮没有可用的项目工具')) return message
    return message.includes(AGENT_TOOL_RECOVERY_GUIDANCE) ? message : `${message}${AGENT_TOOL_RECOVERY_GUIDANCE}`
  }

  const failure = classifyAiFailure(error)
  return aiFailureReply(failure.code, failure.message) ?? describeClientFailure(error)
}
