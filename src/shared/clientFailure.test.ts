import { describe, expect, it, vi } from 'vitest'
import { describeClientFailure } from './clientFailure'
import { presentClientResult } from './clientResult'
import { diagnosticErrorPayload } from './diagnostics'

describe('client failure presentation', () => {
  it('keeps the snapshot rollback outcome and safety backup visible alongside filesystem errors', () => {
    expect(describeClientFailure('快照恢复失败，已自动回滚到操作前状态：ENOENT')).toBe('已回滚到恢复前的状态。找不到文件，请确认文件仍然存在。')
    expect(describeClientFailure('快照恢复失败，自动回滚也失败。安全备份 backup-42 已保留。\n回滚错误：EPERM')).toContain('安全备份 backup-42 已保留')
  })
  it('removes IPC wrappers and keeps useful validation messages', () => {
    expect(describeClientFailure(new Error("Error invoking remote method 'project:rename': Error: 项目名称不能为空"))).toBe('项目名称不能为空')
    expect(describeClientFailure(new Error('ENOENT: no such file or directory C:\\private\\project.json'))).toBe('找不到文件，请确认文件仍然存在。')
    expect(describeClientFailure('unexpected provider payload\n' + 'x'.repeat(300))).toBe('unexpected provider payload\n' + 'x'.repeat(300))
    expect(describeClientFailure('HTTP 503: <html>upstream unavailable</html>')).toBe('服务暂时不可用，请稍后重试。')
    expect(describeClientFailure("Error invoking remote method 'ai:createCode': Error: EPERM: operation not permitted, rename 'state.tmp' -> 'state.json'")).toBe('文件替换失败，请检查文件是否被占用或只读，并确认目录可写后重试。')
    expect(describeClientFailure('EACCES: permission denied, rename')).toContain('文件替换失败')
    expect(describeClientFailure('EPERM: operation not permitted')).toBe('没有操作权限，请检查文件或目录权限。')
  })

  it('retains the unknown cause and request ID while redacting credentials, including after IPC presentation twice', () => {
    const raw = 'Unsupported tool schema\nrequest_id=req-123 api_key=private-value'
    const result = presentClientResult({ kind: 'error', content: raw }, 'ai:output', () => undefined)
    expect(result.content).toBe('Unsupported tool schema\nrequest_id=req-123 api_key=[REDACTED]')
    expect(describeClientFailure(result.content)).toBe(result.content)
    expect(describeClientFailure({ code: 'unsupported_model', message: 'This model cannot use tools' })).toBe('This model cannot use tools')
  })

  it('retains returned and streamed failure originals without changing state or logs', () => {
    const original = { activities: [{ id: 'one', status: 'failed', error: 'ECONNRESET: request-id=abc', detail: 'fetch failed for https://host.test/private' }], logs: [{ level: 'error', message: 'raw stack' }], successfulResult: { message: 'unmodified successful content' } }
    const records: unknown[] = []
    const result = presentClientResult(original, 'downloads:changed', (path, error) => records.push({ path, error }))
    expect(result.activities[0]).toEqual({ id: 'one', status: 'failed', error: '连接失败，请检查网络后重试。', detail: '连接失败，请检查网络后重试。' })
    expect(records).toContainEqual({ path: 'downloads:changed.activities[0].error', error: original.activities[0].error })
    expect(result.logs).toEqual(original.logs)
    expect(result.successfulResult).toEqual(original.successfulResult)
    expect(original.activities[0].error).toContain('request-id=abc')
    const action = { input: { error: 'user-authored data' }, settings: { error: 'user-authored setting' } }
    expect(presentClientResult(action, 'plugins:result', () => { throw new Error('Not a failure') })).toEqual(action)
  })

  it('presents past failures without reporting a new failure on each history read', () => {
    const record = vi.fn()
    const content = '构建尚未完成或结果未读取；请用 modmind_test_minecraft operation=state 查询，再结束任务'
    const error = { kind: 'error', content, terminal: true, recoverable: false, notice: { key: 'error:' + content, detail: '本次执行已结束。' } }
    const items = [
      { kind: 'tool', content: '启动游戏验证', status: 'error', activity: { status: 'failed', detail: 'TLS error' } },
      { kind: 'answer', content: '已经生成的回答' },
      error
    ]
    for (const id of ['workspace', 'ws-branch']) {
      const page = presentClientResult({ document: { id }, items }, 'conversations:historyPage', record)
      expect(page.items).toEqual([{ ...items[0], activity: { status: 'failed', detail: describeClientFailure('TLS error') } }, items[1], error])
    }
    const events = [{ kind: 'output', payload: error }]
    for (const channel of ['conversations:eventsSince', 'conversations:read']) {
      expect(presentClientResult({ events }, channel, record).events).toEqual(events)
    }
    expect(record).not.toHaveBeenCalled()
    presentClientResult({ success: false, error: 'EPERM' }, 'conversations:historyPage', record)
    expect(record).toHaveBeenCalledWith('conversations:historyPage.error', 'EPERM')
  })

  it('preserves error causes, response bodies and request IDs across structured clone', () => {
    const error = Object.assign(new Error('provider failed'), { cause: { code: 'invalid_request', param: 'tools[0]', request_id: 'req-123' }, status: 400, responseBody: '{"error":"unsupported tool"}' })
    const payload = structuredClone(diagnosticErrorPayload(error))
    expect(payload).toMatchObject({ message: 'provider failed', stack: expect.any(String), details: { status: 400, responseBody: '{"error":"unsupported tool"}', cause: { request_id: 'req-123', param: 'tools[0]' } } })
  })
})
