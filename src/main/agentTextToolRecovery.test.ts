import { describe, expect, it, vi } from 'vitest'
import { parseTextRecoveryTool, textRecoveryReceipt } from './agentTextToolRecovery'
import { MCP_PROBE_MARKER, MCP_PROBE_TOOL } from './agentToolReadiness'

const marker = 'MODMIND_MCP_current'
const call = { type: 'tool_call', name: MCP_PROBE_TOOL, arguments: {} }
const envelope = (body: unknown) => marker + '\n' + JSON.stringify(body)

describe('text tool recovery', () => {
  it('accepts one marked diagnostic call, including the names returned by the directory', () => {
    expect(parseTextRecoveryTool(envelope(call), marker)).toBe(MCP_PROBE_TOOL)
    expect(parseTextRecoveryTool(envelope({ ...call, name: 'mcp__modmind__modmind_project_info' }).replace('\n', '\r\n'), marker)).toBe('modmind_project_info')
    expect(parseTextRecoveryTool(envelope({ ...call, name: 'modmind_text_tool_list' }), marker)).toBe('modmind_text_tool_list')
  })

  it('leaves examples, stale markers, other servers and invalid diagnostic arguments as ordinary text', () => {
    for (const message of [
      JSON.stringify(call), envelope(call).replace(marker, 'MODMIND_MCP_previous'), '示例\n' + envelope(call),
      '```json\n' + envelope(call) + '\n```', envelope(call) + '\n继续', envelope(call) + ' '.repeat(1024),
      envelope({ ...call, name: 'mcp__other__modmind_mcp_probe' }),
      envelope({ ...call, arguments: { path: '.' } }), envelope({ ...call, arguments: [] }), envelope({ ...call, id: 'extra' }),
      marker + '\n{', envelope(null)
    ]) expect(parseTextRecoveryTool(message, marker)).toBeUndefined()
    expect(parseTextRecoveryTool(envelope(call), '')).toBeUndefined()
  })

  it('redirects a marked workbench request to native tools without forwarding its arguments', () => {
    for (const name of ['modmind_read_project_file', 'mcp__modmind__modmind_specialist_file', 'modmind_write_project_file']) {
      expect(parseTextRecoveryTool(envelope({ ...call, name, arguments: { path: 'model.bbmodel', content: 'x'.repeat(2048) } }), marker)).toBe('requires-native-call')
    }
  })

  it('lists only diagnostic tools advertised by ModMind in the active thread', async () => {
    const rpc = vi.fn(async () => ({ result: { data: [
      { name: 'other', tools: ['modmind_project_info'] },
      { name: 'modmind', runtimeStatus: 'connected', tools: [MCP_PROBE_TOOL, 'modmind_read_project_file'] }
    ] } }))
    const receipt = await textRecoveryReceipt('modmind_text_tool_list', 'thread-1', rpc)
    expect(receipt.ok).toBe(true)
    expect(JSON.parse(receipt.content)).toEqual(['mcp__modmind__modmind_mcp_probe'])
    expect(rpc).toHaveBeenCalledWith('mcpServerStatus/list', expect.objectContaining({ threadId: 'thread-1', serverName: 'modmind' }))
  })

  it('requires a real probe receipt and propagates local failures', async () => {
    const content = JSON.stringify({ ok: true, marker: MCP_PROBE_MARKER })
    const rpc = vi.fn(async () => ({ result: { content: [{ type: 'text', text: content }] } }))
    expect(await textRecoveryReceipt(MCP_PROBE_TOOL, 'thread-2', rpc)).toEqual({ ok: true, content })
    expect(rpc).toHaveBeenCalledWith('mcpServer/tool/call', { threadId: 'thread-2', server: 'modmind', tool: MCP_PROBE_TOOL, arguments: {} })
    expect((await textRecoveryReceipt(MCP_PROBE_TOOL, 'thread-2', async () => ({ result: { content: [{ type: 'text', text: '{}' }] } }))).ok).toBe(false)
    expect(await textRecoveryReceipt('modmind_project_info', 'thread-2', async () => { throw new Error('offline') })).toEqual({ ok: false, content: 'offline' })
  })
})
