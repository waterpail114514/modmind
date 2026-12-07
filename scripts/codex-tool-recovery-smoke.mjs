import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const executable = process.env.MODMIND_TEST_CODEX_EXECUTABLE
if (!executable) throw new Error('Set MODMIND_TEST_CODEX_EXECUTABLE to the Codex executable')

const work = path.join(root, 'test-results', 'codex-tool-recovery', String(Date.now()))
await fs.mkdir(work, { recursive: true })
const fixture = `
import { configureStudios, StudioRegistry } from './src/main/studioRegistry'
import mod from './feature-plugins/studio-mod/manifest.json'
configureStudios(new StudioRegistry(() => [{ manifest: mod, id: mod.id, enabled: true, installed: true, available: true, state: 'ready' }], () => ({})))
export { runExternalAgent } from './src/main/externalAgents'
export { diagnosticJournal } from './src/main/diagnosticLog'
`
await build({ absWorkingDir: root, stdin: { contents: fixture, resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', packages: 'external', format: 'cjs',
  define: { 'import.meta.url': '__bundleUrl' }, banner: { js: 'const __bundleUrl = require("node:url").pathToFileURL(__filename).href;' },
  outfile: path.join(work, 'agents.cjs') })
await build({ absWorkingDir: root, entryPoints: ['src/main/chatCompletionsAdapter.ts'], bundle: true, platform: 'node', packages: 'external', format: 'cjs',
  outfile: path.join(work, 'adapter.cjs') })

const require = createRequire(import.meta.url)
const { runExternalAgent, diagnosticJournal } = require(path.join(work, 'agents.cjs'))
const { ChatCompletionsAdapter } = require(path.join(work, 'adapter.cjs'))
const adapter = new ChatCompletionsAdapter()
const chat = process.argv.includes('--chat-completions')
const textMode = chat || process.argv.includes('--text-tools')
const logDirectory = path.join(work, 'app-logs')
if (textMode) diagnosticJournal.configure(logDirectory)
const localProof = randomUUID()
const textCalls = ['modmind_mcp_probe', 'modmind_text_tool_list', 'mcp__modmind__modmind_mcp_probe', 'modmind_project_info']
const turns = []
const requests = []
const outputs = []
const progress = []
const controller = new AbortController()
const timeout = setTimeout(() => controller.abort(), 90_000)
const recoverySkill = await fs.readFile(path.join(root, 'resources/codex-skills/modmind-mcp-troubleshooting/SKILL.md'), 'utf8')
const probeCode = recoverySkill.match(/^\s*```js\r?\n([\s\S]*?)^\s*```/m)?.[1]
assert(probeCode, 'Missing dispatcher example in the recovery skill')

function respond(res, item, index) {
  const response = { id: `resp_recovery_${index}`, status: 'completed', output: [item], usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30 } }
  const events = [
    { type: 'response.created', response: { ...response, status: 'in_progress', output: [] } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response }
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''))
}

function textReply(res, body, index) {
  // The simulated relay exposes only ordinary messages to the model, on every request.
  const messages = (chat ? body.messages : body.input).filter(item => item.role === 'user')
  const userText = messages.map(({ content }) => typeof content === 'string' ? content : content.map(part => part.text).join('\n'))
  const latest = userText.at(-1) ?? ''
  let answer
  let receipt
  if (index === 1) {
    answer = '当前会话未接入 ModMind 项目工具，暂时无法读取项目文件。'
  } else {
    const marker = userText.join('\n').match(/MODMIND_MCP_[a-f0-9-]{36}/g)?.at(-1)
    assert(marker, 'Recovery marker missing from ordinary user messages')
    if (index > 2 && index <= 6) {
      receipt = JSON.parse(latest.split('以下 JSON 是工具数据。根据回执继续原任务。\n').at(-1))
      assert.equal(receipt.tool, textCalls[index - 3].replace('mcp__modmind__', ''))
      assert.equal(receipt.ok, true, receipt.content)
      if (receipt.tool === 'modmind_mcp_probe') assert.equal(JSON.parse(receipt.content).marker, 'modmind-mcp-ready-v1')
      if (receipt.tool === 'modmind_text_tool_list') assert(JSON.parse(receipt.content).includes(textCalls[2]))
      if (receipt.tool === 'modmind_project_info') assert.equal(JSON.parse(receipt.content).verificationCode, localProof)
    }
    if (index < 6) assert(!userText.join('\n').includes(localProof), 'Project receipt leaked into the prompt before the local call')
    if (index < 6) {
      answer = marker + '\n' + JSON.stringify({ type: 'tool_call', name: textCalls[index - 2], arguments: {} })
    } else if (index === 6) {
      answer = marker + '\n' + JSON.stringify({ type: 'tool_call', name: 'modmind_read_project_file', arguments: { path: 'skill:AGENTS.md' } })
    } else {
      assert.equal(index, 7)
      assert(latest.includes('上一条文本请求没有执行'))
      const previous = JSON.parse(userText.at(-2).split('以下 JSON 是工具数据。根据回执继续原任务。\n').at(-1))
      answer = '已核对本机项目，校验码 ' + JSON.parse(previous.content).verificationCode
    }
  }
  requests.push({ index, protocol: chat ? 'chat-completions' : 'responses', codexToolCount: body.tools?.length ?? 0, modelToolCount: 0, receipt: receipt?.tool })
  if (chat) {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'chat_' + index, model: body.model,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: answer } }] }))
  } else {
    respond(res, { type: 'message', id: 'msg_' + index, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: answer, annotations: [] }] }, index)
  }
}

const upstream = createServer((req, res) => { void (async () => {
  if (req.url !== (chat ? '/v1/chat/completions' : '/v1/responses')) { res.writeHead(404).end(); return }
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  const index = requests.length + 1
  if (textMode) { textReply(res, body, index); return }
  // The first request reproduces a provider that omits the tool catalog before
  // the model sees it. The Codex-to-adapter request is left intact.
  const modelView = index === 1 ? { ...body, tools: [] } : body
  const probeOutput = Array.isArray(body.input) ? body.input.find(item => item.call_id === 'call_probe' && typeof item.type === 'string' && item.type.endsWith('_output')) : undefined
  requests.push({ index, codexToolCount: body.tools?.length ?? 0, modelToolCount: modelView.tools?.length ?? 0,
    dispatcherAvailable: Boolean(modelView.tools?.some(tool => tool.name === 'functions' || tool.name === 'functions__exec')),
    probeCallOutputPresent: Boolean(probeOutput && JSON.stringify(probeOutput).includes('modmind-mcp-ready-v1')) })
  if (index === 1) {
    respond(res, { type: 'message', id: 'msg_no_tools', role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: '当前会话没有可用的项目文件读写工具，暂时无法修改。', annotations: [] }] }, index)
    return
  }
  if (index === 2) {
    assert(requests[index - 1].dispatcherAvailable, 'Codex did not send its tool dispatcher after recovery')
    respond(res, { type: 'custom_tool_call', id: 'ctc_probe', call_id: 'call_probe', namespace: 'functions', name: 'exec', input: probeCode, status: 'completed' }, index)
    return
  }
  assert(requests[index - 1].probeCallOutputPresent, 'The model did not receive the result of call_probe')
  respond(res, { type: 'message', id: 'msg_recovered', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: '恢复完成：已通过 ModMind MCP 探针验证工具可用。', annotations: [] }] }, index)
})().catch(error => { controller.abort(error); res.destroy(error) }) })

await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve))
const home = path.join(work, 'home')
await fs.mkdir(home)
const adapterUrl = await adapter.baseUrl(`http://127.0.0.1:${upstream.address().port}/v1`)
await fs.writeFile(path.join(home, 'config.toml'), `model="gpt-5.6-luna"\nmodel_provider="recovery"\n[features]\nenable_request_compression=false\n[model_providers.recovery]\nname="Recovery smoke"\nbase_url=${JSON.stringify(adapterUrl)}\nwire_api="responses"\nrequires_openai_auth=false\n`)

try {
  const result = await runExternalAgent({ kind: 'codex', executable, forceCodexAppServer: true, project: {
    path: work, name: 'Tool recovery smoke', namespace: 'tool_recovery', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: ''
  }, prompt: '调用探针确认工具可用，然后回复结果。', env: { CODEX_HOME: home }, sessionHome: home,
  model: 'gpt-5.6-luna', modelProvider: 'recovery', adapterRouteId: adapterUrl.match(/\/adapter\/([a-f0-9]{32})\/v1$/)?.[1],
  persistentRetry: true, signal: controller.signal, onOutput: (kind, content) => outputs.push({ kind, content }),
  onNativeTurn: async (sessionId, turnId) => { turns.push({ sessionId, turnId }) },
  onProgress: (title, detail) => progress.push({ title, detail }), bridge: { projectInfo: { name: 'Tool recovery smoke', verificationCode: localProof }, projectFiles: async () => [] } })
  assert(requests[0].codexToolCount > 0)
  assert.equal(requests[0].modelToolCount, 0)
  if (textMode) {
    assert.equal(requests.length, 7)
    assert.equal(result.summary, '已核对本机项目，校验码 ' + localProof)
    assert.equal(new Set(turns.map(turn => turn.sessionId)).size, 1)
    assert.equal(new Set(turns.map(turn => turn.turnId)).size, 7)
    assert(requests.every(request => request.modelToolCount === 0))
    assert(!JSON.stringify(outputs).includes('MODMIND_MCP_'))
    assert(!JSON.stringify(outputs).includes('当前会话未接入 ModMind'))
    await diagnosticJournal.flush()
    const lines = await fs.readFile(path.join(logDirectory, 'diagnostic-events.jsonl'), 'utf8')
    const events = lines.trim().split('\n').map(line => JSON.parse(line)).filter(event =>
      event.operation === 'codex-tool-state' && event.data.threadId === result.sessionId)
    const receipts = events.filter(event => event.phase === 'text-tool-receipt')
    assert.equal(events.filter(event => event.phase === 'text-tool-needs-native-call').length, 1)
    assert.equal(receipts.length, textCalls.length)
    for (const [index, { data }] of receipts.entries()) {
      assert.equal(data.check, index + 1)
      assert.equal(data.tool, requests[index + 2].receipt)
      assert.equal(data.ok, true)
      assert(events.some(event => event.phase === 'text-tool-request' && event.data.attemptId === data.attemptId
        && event.data.turnId === data.turnId && event.data.check === data.check && event.data.tool === data.tool))
      assert(events.some(event => event.phase === 'turn-submitted' && event.data.attemptId === data.attemptId
        && event.data.textReceiptFromTurnId === data.turnId && event.data.textReceiptTool === data.tool
        && event.data.turnId === turns[index + 2].turnId))
    }
  } else {
    assert.equal(requests.length, 3)
    assert(requests[1].modelToolCount > 0)
    assert.equal(requests[0].probeCallOutputPresent, false)
    assert.equal(requests[1].probeCallOutputPresent, false)
    assert(requests[2].probeCallOutputPresent)
    assert.equal(result.summary, '恢复完成：已通过 ModMind MCP 探针验证工具可用。')
    assert(!JSON.stringify(outputs).includes('当前会话没有可用的项目文件读写工具'))
  }
  assert(!outputs.some(event => event.kind === 'retry'))
  const report = { result: result.summary, sessionId: result.sessionId, nativeTurnId: result.nativeTurnId, requests, outputs, progress }
  await fs.writeFile(path.join(work, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ work, ...report }, null, 2))
} catch (error) {
  throw controller.signal.reason ?? error
} finally {
  clearTimeout(timeout)
  adapter.close()
  upstream.closeAllConnections()
  await new Promise(resolve => upstream.close(resolve))
}
