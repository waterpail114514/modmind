import { agentProbeResultReady, agentToolInventorySummary, MCP_PROBE_TOOL } from './agentToolReadiness'

const PROJECT_INFO = 'modmind_project_info'
const DIRECTORY = 'modmind_text_tool_list'
const diagnosticTools = [MCP_PROBE_TOOL, PROJECT_INFO] as const
export type TextRecoveryTool = typeof diagnosticTools[number] | typeof DIRECTORY
export type TextRecoveryRequest = TextRecoveryTool | 'requires-native-call'

type Rpc = (method: string, params: Record<string, unknown>) => Promise<{ result?: Record<string, unknown> }>

/** The marker belongs to this running attempt. Bare JSON and examples remain ordinary replies. */
export function textRecoveryInstructions(marker: string): string {
  return `ModMind 本机文本排障入口。原生 A、B、C 都失败时，单独回复两行。第一行原样写 ${marker}，第二行写一个 tool_call JSON 对象，不加代码围栏。A 调 modmind_mcp_probe。A 失败再走 B，调 modmind_text_tool_list 后用目录中的全名重试探针。B 也失败再走 C，调 modmind_project_info。参数均为 {}。每次等待本机回执，成功就结束排障。原任务所需的读写或构建工具要分别核实。`
}

export function parseTextRecoveryTool(text: string, marker: string): TextRecoveryRequest | undefined {
  if (!marker || !text.trimStart().startsWith(marker)) return
  const lines = text.trim().split(/\r?\n/)
  if (lines.length !== 2 || lines[0] !== marker) return
  let payload: unknown
  try { payload = JSON.parse(lines[1]) } catch { return }
  if (!payload || typeof payload !== 'object') return
  const call = payload as Record<string, unknown>
  if (call.type !== 'tool_call' || typeof call.name !== 'string' || Object.keys(call).length !== 3 ||
      !call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) return
  // The marker can only authorize the empty diagnostic calls below. A normal
  // workbench call written here needs a real tool event, never text execution.
  const name = call.name.replace(/^mcp__modmind__/, '')
  if (!diagnosticTools.some(tool => tool === name) && name !== DIRECTORY && /^modmind_[a-z0-9_]+$/.test(name)) return 'requires-native-call'
  if (text.length > 1024 || Object.keys(call.arguments).length) return
  if (call.name === DIRECTORY) return DIRECTORY
  return diagnosticTools.find(name => call.name === name || call.name === `mcp__modmind__${name}`)
}

/** Read through the active thread's Codex MCP connection, just like host preflight. */
export async function textRecoveryReceipt(tool: TextRecoveryTool, threadId: string, rpc: Rpc): Promise<{ ok: boolean; content: string }> {
  try {
    if (tool === DIRECTORY) {
      const { result } = await rpc('mcpServerStatus/list', { threadId, serverName: 'modmind', detail: 'toolsAndAuthOnly', limit: 100 })
      const server = Array.isArray(result?.data) && result.data.find(item => item?.name === 'modmind')
      if (!server) throw new Error('当前线程没有返回 ModMind 工具目录')
      const { status, missing } = agentToolInventorySummary(server, diagnosticTools)
      if (status !== 'connected' && status !== 'unknown') throw new Error('ModMind 工具目录状态：' + status)
      return { ok: true, content: JSON.stringify(diagnosticTools.filter(name => !missing.includes(name)).map(name => `mcp__modmind__${name}`)) }
    }
    const { result } = await rpc('mcpServer/tool/call', { threadId, server: 'modmind', tool, arguments: {} })
    const content = Array.isArray(result?.content)
      ? result.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n')
      : ''
    if (!content) throw new Error('本机 MCP 未返回文本回执')
    if (result?.isError === true) throw new Error(content)
    if (tool === MCP_PROBE_TOOL && !agentProbeResultReady(result)) throw new Error('本机探针回执缺少有效标记')
    return { ok: true, content: content.length > 16000 ? content.slice(0, 16000) + '\n[回执已截断]' : content }
  } catch (error) {
    return { ok: false, content: String(error instanceof Error ? error.message : error).slice(0, 2000) }
  }
}
