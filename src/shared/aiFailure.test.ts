import { describe, expect, it } from 'vitest'
import { AGENT_TOOL_RECOVERY_GUIDANCE, classifyAiFailure, describeAiFailureForUser } from './aiFailure'

describe('describeAiFailureForUser', () => {
  it('keeps the subscription limit distinct from a temporarily busy route', () => {
    const message = "You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 9th, 2026 7:11 PM."
    const expected = '你的codex账户已达到限额，请等待限额重置'
    expect(describeAiFailureForUser(message)).toBe(expected)
    expect(describeAiFailureForUser(expected)).toBe(expected)
    expect(classifyAiFailure('HTTP 429: ' + message)).toMatchObject({ code: 'CODEX_USAGE_LIMIT', transient: false })
    expect(classifyAiFailure('HTTP 429 Too Many Requests')).toMatchObject({ code: 'RATE_LIMIT', transient: true })
  })
  it.each(['网络请求超时', '网络连接失败', '无法解析供应商地址', '供应商证书校验失败', '模型列表接口不存在或不支持访问', 'HTTP 401'])('preserves model discovery context and reason through IPC presentation: %s', reason => {
    const message = `无法读取供应商模型列表（${reason}），请检查网络后重试`
    expect(describeAiFailureForUser(new Error(`Error invoking remote method 'beginner-codex:prepare': Error: ${message}`))).toBe(message)
    expect(describeAiFailureForUser(`任务未能开始：${message}`)).toBe(`任务未能开始：${message}`)
  })
  it.each([
    '工具尚未准备好，本轮对话未开始。等待工具目录超时。',
    'ModMind 工具连接已中断，当前会话和已完成操作已保留。'
  ])('preserves tool recovery guidance across repeated presentation: %s', raw => {
    const message = describeAiFailureForUser(new Error(raw))
    expect(message).toBe(raw + AGENT_TOOL_RECOVERY_GUIDANCE)
    expect(describeAiFailureForUser(message)).toBe(message)
    expect(message).not.toContain('切换模型')
  })
  it('preserves model-side tool loss without implying the MCP service disconnected', () => {
    const message = '模型回复称本轮没有可用的项目工具，且没有发起工具调用；当前任务未完成。会话和项目改动已保留，再试一次通常就能继续。'
    expect(describeAiFailureForUser(new Error(message))).toBe(message)
    expect(describeAiFailureForUser(message)).toBe(message)
  })
  it('does not interpret numbers in request IDs or usage as HTTP statuses', () => {
    for (const message of ['request id: req-429-abc', 'input_tokens=500', 'received 404 tokens', 'request id: req-413-abc', 'input_tokens=413000']) {
      expect(describeAiFailureForUser(message)).not.toMatch(/线路繁忙|HTTP|模型不存在|请求内容过大/)
    }
  })
  it('explains an upstream no-output timeout instead of showing a blank inspiration reply', () => {
    const message = describeAiFailureForUser(new Error('Codex 连续 5 分钟没有任何操作。请稍后重试'))
    expect(message).toContain('AI')
    expect(message).toContain('没有返回任何内容')
    expect(message).not.toContain('参数')
    expect(describeAiFailureForUser('Codex 已结束，但上游模型没有返回可显示的回答'))
      .toContain('没有返回任何内容')
  })

  it('identifies rate limits as upstream congestion', () => {
    expect(describeAiFailureForUser('last status: 429 Too Many Requests')).toContain('线路繁忙')
    expect(describeAiFailureForUser('模型服务暂时不可用（503）')).toContain('HTTP 503')
    expect(describeAiFailureForUser('模型服务暂时不可用（503）')).not.toContain('429')
  })

  it.each([
    'unexpected status 413 Payload Too Large: <html><h1>413 Request Entity Too Large</h1><center>nginx</center></html>',
    'HTTP 413',
    'upstream returned 413 Payload Too Large',
    'upstream returned 413 Request Entity Too Large',
    'upstream returned 413 Content Too Large',
    'stream disconnected before completion: 413 Payload Too Large',
    '模型服务与当前 Agent 请求不兼容（413）',
    'AI 请求内容过大（413）'
  ])('explains request size limits with actionable guidance: %s', (raw) => {
    const message = describeAiFailureForUser(new Error(raw))
    expect(message).toBe('AI 请求内容过大（413），超过了服务或网关的大小限制。请新建会话并精简历史、附件或日志；如仍失败，请联系线路管理员调整请求大小限制。')
    expect(describeAiFailureForUser(message)).toBe(message)
  })

  it('does not blame the user for a generic invalid-request relay failure', () => {
    const message = describeAiFailureForUser('请求参数无效，请检查请求格式和参数')
    expect(message).toBe('AI 请求未被接受，请检查模型接口配置或切换模型后继续。')
    expect(message).not.toContain('HTTP')
    expect(message).not.toContain('请修改任务描述')
  })

  it('keeps authentication, quota, model, and connection causes distinct', () => {
    expect(describeAiFailureForUser(`{"error":{"message":"Invalid value: 'ultra'. Supported values are: 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', and 'max'.","type":"invalid_request_error"}}`))
      .toBe('模型线路不支持 ultra 思考强度。请选择线路支持的档位后重试。')
    expect(describeAiFailureForUser('401 Unauthorized: {"code":"API_KEY_DISABLED","message":"API key is disabled"}'))
      .toContain('API Key 已被禁用')
    expect(describeAiFailureForUser('401 Unauthorized')).toContain('凭证无效')
    expect(describeAiFailureForUser('402 Payment Required')).toContain('额度不足')
    expect(describeAiFailureForUser('404 Not Found')).toContain('模型接口或所选模型不存在')
    expect(describeAiFailureForUser('stream disconnected before completion')).toContain('连接中断')
    expect(describeAiFailureForUser('rollout not found')).toContain('会话已失效')
    expect(describeAiFailureForUser('no rollout found for thread id 01a08abe-5b20-7490-9a92-5ce3bacdd48f')).toContain('会话已失效')
    expect(describeAiFailureForUser('local file not found')).toContain('找不到文件')
    expect(describeAiFailureForUser('permission denied while reading project')).toContain('没有操作权限')
  })

  it('explains exhausted key quota before a generic 403 model-permission error', () => {
    const raw = 'unexpected status 403 Forbidden: 这把 Key 的额度用完了，账户充值不会提高它。请到网站的 API 密钥页调高额度，或换一把 Key。'
    const expected = '当前 API Key 的额度已用完，请到供应商的 API 密钥页调整额度或更换 Key。'
    expect(describeAiFailureForUser(raw)).toBe(expected)
    expect(describeAiFailureForUser(expected)).toBe(expected)
    expect(describeAiFailureForUser('403 Forbidden: quota exhausted')).toContain('额度不足')
    expect(describeAiFailureForUser('403 Forbidden: model permission denied')).toContain('模型的访问权限')
  })

  it('routes by stable code instead of reply wording', () => {
    // Callers can act on a family without parsing Chinese text.
    expect(classifyAiFailure('HTTP 401 Unauthorized')).toMatchObject({ code: 'AUTH', status: 401, transient: false })
    expect(classifyAiFailure('429 Too Many Requests')).toMatchObject({ code: 'RATE_LIMIT', status: 429, transient: true })
    expect(classifyAiFailure('503 Service Unavailable')).toMatchObject({ code: 'SERVER_ERROR', status: 503, transient: true })
    expect(classifyAiFailure('402 Payment Required')).toMatchObject({ code: 'QUOTA', status: 402 })
    expect(classifyAiFailure('413 Payload Too Large')).toMatchObject({ code: 'PAYLOAD_TOO_LARGE', status: 413 })
    expect(classifyAiFailure('Codex 连续 5 分钟没有任何操作')).toMatchObject({ code: 'EMPTY_RESPONSE', transient: true })
    expect(classifyAiFailure('stream disconnected before completion')).toMatchObject({ code: 'CONNECTION', transient: true })
    expect(classifyAiFailure('no rollout found for thread id abc')).toMatchObject({ code: 'SESSION_INVALID' })
    expect(classifyAiFailure('Provider returned error')).toMatchObject({ code: 'UNKNOWN' })
    const reply = describeAiFailureForUser('HTTP 401 Unauthorized')
    // A reply that carries its status stays recognizable; one that drops it
    // must present unchanged rather than be re-classified by a looser rule.
    const labelled = describeAiFailureForUser('模型服务暂时不可用（503）')
    expect(classifyAiFailure(labelled)).toMatchObject({ code: 'SERVER_ERROR', status: 503 })
    expect(describeAiFailureForUser(labelled)).toBe(labelled)
  })

  it('does not read numbers in request ids or counters as a status', () => {
    for (const message of ['request id: req-413-abc', 'input_tokens=413000', 'request id: req-429-abc']) {
      expect(classifyAiFailure(message).status).toBeUndefined()
    }
  })

  it('explains workflow issues but preserves unclassified upstream errors', () => {
    expect(describeAiFailureForUser('Review Agent rejected completion. Missing stages: validate, build'))
      .toContain('完成检查未通过')
    expect(describeAiFailureForUser('Provider returned error')).toBe('Provider returned error')
    expect(describeAiFailureForUser('server_error\nrequest_id=req-456')).toBe('server_error\nrequest_id=req-456')
    expect(describeAiFailureForUser({ message: 'Unknown provider response', code: 'unexpected' })).toBe('Unknown provider response')
  })

  it('keeps a model-switch conflict readable and retryable across IPC presentation', () => {
    const raw = "Error invoking remote method 'device:selectModel': Error: 另一个界面正在切换模型（已等待 3 秒），完成后会自动重试"
    const message = describeAiFailureForUser(new Error(raw))
    expect(message).toBe('另一个界面正在切换模型（已等待 3 秒），完成后会自动重试')
    expect(classifyAiFailure(new Error(raw)).code).toBe('MODEL_SWITCH_BUSY')
    expect(classifyAiFailure(new Error(raw)).transient).toBe(true)
    expect(describeAiFailureForUser(message)).toBe(message)
  })
})
