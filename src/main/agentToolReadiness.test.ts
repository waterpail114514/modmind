import { afterEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CORE_AGENT_TOOLS, MCP_PROBE_MARKER, MCP_PROBE_TOOL, agentProbeResultReady, agentReportsMissingTools, agentToolInventoryReady, waitForAgentTools } from './agentToolReadiness'
import { runExternalAgent, type ExternalAgentBridgeHandlers } from './externalAgents'
import type { ProjectInfo } from '../shared/types'
import { diagnosticJournal } from './diagnosticLog'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

describe('agent tool readiness', () => {
  it('requires an exact successful MCP probe receipt', () => {
    expect(agentProbeResultReady({ content: [{ type: 'text', text: JSON.stringify({ ok: true, marker: MCP_PROBE_MARKER }) }] })).toBe(true)
    expect(agentProbeResultReady({ content: [{ type: 'text', text: '{}' }] })).toBe(false)
    expect(agentProbeResultReady({ content: [{ type: 'text', text: JSON.stringify({ ok: true, marker: MCP_PROBE_MARKER }) }], isError: true })).toBe(false)
  })
  it('recognizes explicit tool-loss answers without treating ordinary tool discussion as a failure', () => {
    expect(agentReportsMissingTools('当前会话未接入 ModMind 项目工具，暂时无法读取项目文件。')).toBe(true)
    expect(agentReportsMissingTools('项目工具仍未挂载，无法执行构建。')).toBe(true)
    expect(agentReportsMissingTools('之前项目工具未挂载，现在已经读取了文件。')).toBe(false)
    expect(agentReportsMissingTools('当前会话没有可用的项目文件读写、构建工具，暂时无法实际修改。')).toBe(true)
    expect(agentReportsMissingTools('本轮仍未提供文件操作、终端或 ModMind 工具接口，目前尚未修改文件。')).toBe(true)
    expect(agentReportsMissingTools('The tools are unavailable, so I cannot edit the project.')).toBe(true)
    expect(agentReportsMissingTools('构建工具配置已完成，文件已经修改。')).toBe(false)
  })
  it('requires the core catalog even when native builtins or unrelated servers are available', () => {
    expect(agentToolInventoryReady({ runtimeStatus: 'connected', tools: {} })).toBe(false)
    expect(agentToolInventoryReady({ runtimeStatus: 'failed', tools: Object.fromEntries(CORE_AGENT_TOOLS.map(name => [name, {}])) })).toBe(false)
    expect(agentToolInventoryReady({ runtimeStatus: 'connected', tools: Object.fromEntries(CORE_AGENT_TOOLS.map(name => [name, {}])) })).toBe(false)
  })

  it('waits through empty discovery and follows pagination to the actual server', async () => {
    const list = vi.fn().mockResolvedValueOnce({ data: [], nextCursor: null })
      .mockResolvedValueOnce({ data: [{ name: 'other', tools: {} }], nextCursor: 'next' })
      .mockResolvedValueOnce({ data: [{ name: 'modmind', runtimeStatus: 'connected', tools: Object.fromEntries([MCP_PROBE_TOOL, ...CORE_AGENT_TOOLS].map(name => [name, {}])) }] })
    await waitForAgentTools({ signal: new AbortController().signal, list, pollMs: 1 })
    expect(list.mock.calls.map(call => call[0])).toEqual([undefined, undefined, 'next'])
  })

  it('bounds empty catalogs and remains cancellable while discovery hangs', async () => {
    await expect(waitForAgentTools({ signal: new AbortController().signal, timeoutMs: 20, pollMs: 1, list: async () => ({ data: [] }) })).rejects.toMatchObject({ name: 'AgentToolsNotReadyError' })
    const controller = new AbortController()
    const pending = waitForAgentTools({ signal: controller.signal, list: () => new Promise(() => undefined) })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})

async function fixture(mode: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-tool-gate-'))
  roots.push(root)
  const log = path.join(root, 'requests.jsonl')
  const counter = path.join(root, 'attempts.txt')
  const runner = path.join(root, 'agent.mjs')
  await fs.writeFile(runner, `
import fs from 'node:fs';
import readline from 'node:readline';
const log=${JSON.stringify(log)},counter=${JSON.stringify(counter)},mode=${JSON.stringify(mode)};
const attempt=Number(fs.existsSync(counter)?fs.readFileSync(counter,'utf8'):0)+1;fs.writeFileSync(counter,String(attempt));
const tools=[${JSON.stringify(MCP_PROBE_TOOL)},...${JSON.stringify(CORE_AGENT_TOOLS)}].map(name=>({name}));
let checks=0, textTurn=0, textMarker='';
const send=v=>process.stdout.write(JSON.stringify(v)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{
 const r=JSON.parse(line);fs.appendFileSync(log,JSON.stringify({attempt,...r})+'\\n');
 const method=r.method;
 const fails=mode==='failed'||mode==='empty'||mode==='first-failed'&&attempt===1;
 const server={name:'modmind',runtimeStatus:fails&&mode!=='empty'?'failed':'connected',tools:fails?[]:tools};
 if(method==='initialize') send({id:r.id,result:{userAgent:'test'}});
 else if(['thread/start','thread/resume','thread/fork'].includes(method)) {
  textMarker = r.params.developerInstructions?.match(/MODMIND_MCP_[a-f0-9-]{36}/)?.[0];
  send({id:r.id,result:{thread:{id:'tool-thread'}}});
  if(mode==='notification') send({method:'mcpServer/startupStatus/updated',params:{threadId:'tool-thread',name:'modmind',status:'failed',error:'injected failure',failureReason:null}});
  if(mode==='child-failure') send({method:'mcpServer/startupStatus/updated',params:{threadId:'unrelated-thread',name:'modmind',status:'failed'}});
 }
 else if(method==='mcpServerStatus/list') {checks++;if(mode==='delayed'&&checks===1) server.tools=[];send({id:r.id,result:{data:[server],nextCursor:null}})}
 else if(method==='mcpServer/tool/call') send({id:r.id,result:{content:[{type:'text',text:mode==='probe-invalid'?'{}':JSON.stringify({ok:true,marker:${JSON.stringify(MCP_PROBE_MARKER)}})}],isError:mode==='probe-failed'}});
 else if(method==='turn/start') {
  if(mode.startsWith('text-')) {
   const turnId='text-turn-'+(++textTurn), threadId='tool-thread', itemId='reply-'+textTurn;
   const action=mode==='text-action' ? {name:'modmind_read_project_file',arguments:{path:'skill:AGENTS.md'}} : {name:'modmind_project_info',arguments:{}};
   const text=textMarker+'\\n'+JSON.stringify({type:'tool_call',...action});
   send({id:r.id,result:{turn:{id:turnId}}});
   for(const delta of [text.slice(0,3),text.slice(3)]) send({method:'item/agentMessage/delta',params:{turnId,threadId,itemId,delta}});
   send({method:'item/completed',params:{threadId,turnId,item:{id:itemId,type:'agentMessage',phase:'final_answer',text}}});
   const terminal={method:'turn/completed',params:{threadId,turn:{id:turnId,status:mode==='text-interrupted'?'interrupted':'completed'}}};
   send(terminal);send(terminal);return;
  }
  send({id:r.id,result:{turn:{id:'tool-turn'}}});
  if((mode==='runtime-loss'||mode==='unsafe-loss')&&attempt===1) {
   if(mode==='unsafe-loss') send({method:'item/started',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'pending-write',type:'mcpToolCall',server:'modmind',tool:'modmind_apply_edits'}}});
   send({method:'mcpServer/startupStatus/updated',params:{threadId:'tool-thread',name:'modmind',status:'failed'}});return;
  }
  if(mode==='model-recovers-tools') {
   send({method:'item/completed',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'diagnosis',type:'agentMessage',phase:'commentary',text:'当前会话没有可用的项目文件读写工具，暂时无法修改；正在重试探针。'}}});
   send({method:'item/started',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'probe',type:'mcpToolCall',server:'modmind',tool:'modmind_mcp_probe'}}});
   send({method:'item/completed',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'probe',type:'mcpToolCall',server:'modmind',tool:'modmind_mcp_probe',status:'completed'}}});
  }
  if(mode==='model-no-tools-with-call') send({method:'item/completed',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'read',type:'mcpToolCall',server:'modmind',tool:'modmind_project_info'}}});
  if(mode.startsWith('model-no-tools')&&mode!=='model-no-tools-with-call'&&(mode==='model-no-tools-always'||attempt===1)) send({method:'item/agentMessage/delta',params:{threadId:'tool-thread',turnId:'tool-turn',itemId:'answer',delta:'当前会话没有可用的项目文件读写工具，暂时无法修改。'}});
  send({method:'item/completed',params:{threadId:'tool-thread',turnId:'tool-turn',item:{id:'answer',type:'agentMessage',phase:'final_answer',text:mode.startsWith('model-no-tools')&&(mode==='model-no-tools-always'||attempt===1)?'当前会话没有可用的项目文件读写工具，暂时无法修改。':'done'}}});
  send({method:'turn/completed',params:{threadId:'tool-thread',turn:{id:'tool-turn',status:'completed'}}});
 } else if(method==='turn/interrupt') send({id:r.id,result:{}});
});
process.stdin.on('end',()=>process.exit(0));
`, 'utf8')
  const executable = process.platform === 'win32' ? path.join(root, 'agent.cmd') : runner
  if (process.platform === 'win32') await fs.writeFile(executable, '@echo off\r\nnode "%~dp0agent.mjs" %*\r\n')
  else { await fs.writeFile(runner, '#!/usr/bin/env node\n' + await fs.readFile(runner, 'utf8')); await fs.chmod(runner, 0o755) }
  const project = { path: root, name: 'Tool readiness', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'tools', createdAt: '' } as ProjectInfo
  return { project, executable, log, counter, bridge: { projectInfo: { name: project.name } } as unknown as ExternalAgentBridgeHandlers }
}

describe('native turn readiness gate', () => {
  it('redirects an unexecuted text action once, then stops without executing the text', async () => {
    const f = await fixture('text-action')
    const onOutput = vi.fn()
    await expect(runExternalAgent({ ...f, kind: 'codex', modelProvider: 'thirdparty', forceCodexAppServer: true,
      prompt: '读取建模技能', signal: AbortSignal.timeout(15000), onOutput, onProgress: vi.fn() })).rejects.toThrow('线路再次将项目工具调用写入正文')
    const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls.filter(r => r.method === 'turn/start')).toHaveLength(2)
    expect(calls.filter(r => r.method === 'mcpServer/tool/call').map(r => r.params.tool)).toEqual([MCP_PROBE_TOOL])
    expect(JSON.stringify(onOutput.mock.calls)).not.toContain('MODMIND_MCP_')
  }, 20000)

  it.each(['text-capped', 'text-interrupted', 'text-cancelled'])('bounds local text calls and waits for a completed response (%s)', async mode => {
    const f = await fixture(mode)
    const controller = new AbortController()
    const onOutput = vi.fn()
    const run = runExternalAgent({ ...f, kind: 'codex', modelProvider: 'thirdparty', forceCodexAppServer: true,
      runId: mode, prompt: '核对工具', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]), onOutput,
      onProgress: title => { if (mode === 'text-cancelled' && title === '正在核对本机项目工具') controller.abort() } })
    if (mode === 'text-capped') await expect(run).rejects.toThrow('四次只读检查')
    else await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls.filter(r => r.method === 'mcpServer/tool/call' && r.params.tool === 'modmind_project_info')).toHaveLength(mode === 'text-capped' ? 4 : 0)
    expect(calls.filter(r => r.method === 'turn/start')).toHaveLength(mode === 'text-capped' ? 5 : 1)
    const stops = diagnosticJournal.snapshot().filter(event => event.phase === 'text-tool-limit-reached' && (event.data as { runId?: string })?.runId === mode)
    expect(stops).toHaveLength(mode === 'text-capped' ? 1 : 0)
    if (mode === 'text-capped') expect(stops[0].data).toMatchObject({ completedChecks: 4, tool: 'modmind_project_info', turnId: 'text-turn-5' })
    expect(JSON.stringify(onOutput.mock.calls)).not.toContain('MODMIND_MCP_')
  })

  it('reconnects Codex before sending the original task once, in both surfaces and restored sessions', async () => {
    for (const readOnly of [false, true]) for (const resume of [false, true]) {
      const f = await fixture('first-failed')
      const onOutput = vi.fn()
      const result = await runExternalAgent({ ...f, kind: 'codex', readOnly, forceCodexAppServer: true, ...(resume ? { sessionId: 'tool-thread', resumeSession: true } : {}), prompt: 'Original task must survive preparation', persistentRetry: true, signal: AbortSignal.timeout(15000), onOutput, onProgress: vi.fn() })
      expect(result.summary).toBe('done')
      const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      const turns = calls.filter(call => call.method === 'turn/start')
      const prepared = calls.find(call => call.attempt === 2 && ['thread/start', 'thread/resume'].includes(call.method))
      expect(prepared?.params.developerInstructions).toContain(MCP_PROBE_TOOL)
      expect(turns).toHaveLength(1)
      expect(turns[0].attempt).toBe(2)
      expect(JSON.stringify(turns[0])).toContain('Original task must survive preparation')
      expect(onOutput.mock.calls.filter(([type]) => type === 'retry')).toHaveLength(0)
      expect(calls.findIndex(call => call.attempt === 2 && call.method === 'mcpServer/tool/call')).toBeLessThan(calls.indexOf(turns[0]))
      expect(calls.find(call => call.attempt === 2 && call.method === 'mcpServer/tool/call')?.params.tool).toBe(MCP_PROBE_TOOL)
    }
  }, 30000)

  it.each([
    'failed', 'empty', 'notification', 'probe-failed', 'probe-invalid'
  ] as const)('never submits a user turn after two failed preparations (%s)', async mode => {
    const f = await fixture(mode)
    const onStarted = vi.fn()
    await expect(runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'Do not submit me', persistentRetry: true, toolReadinessTimeoutMs: 700, signal: AbortSignal.timeout(10000), onStarted, onOutput: vi.fn(), onProgress: vi.fn() })).rejects.toMatchObject({ name: 'AgentToolsNotReadyError' })
    expect(await fs.readFile(f.counter, 'utf8')).toBe('2')
    const calls = await fs.readFile(f.log, 'utf8')
    expect(calls).not.toContain('turn/start')
    expect(calls).not.toContain('"type":"user"')
    expect(onStarted).not.toHaveBeenCalled()
    if (mode === 'probe-invalid') {
      const evidence = diagnosticJournal.snapshot().filter(event => event.operation === 'codex-tool-state'
        && (event.data as { bridgeId?: string })?.bridgeId)
      expect(evidence.some(event => event.phase === 'host-probe-failed')).toBe(true)
    }
  }, 15000)

  it.each(['delayed', 'child-failure'])('waits for discovery and isolates unrelated startup failures (%s)', async mode => {
    const f = await fixture(mode)
    await expect(runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'task', signal: AbortSignal.timeout(10000), onOutput: vi.fn(), onProgress: vi.fn() })).resolves.toMatchObject({ summary: 'done' })
    expect(await fs.readFile(f.counter, 'utf8')).toBe('1')
  })

  // The unsafe fixture leaves both read requests unanswered (2 × 3 s), in
  // addition to three Node starts and process cleanup under parallel test load.
  for (const [mode, abortMs] of [['runtime-loss', 10_000], ['unsafe-loss', 20_000]] as const) {
    it(`reconnects a dropped running session but never replays an unconfirmed write (${mode})`, async () => {
      const f = await fixture(mode)
      const run = runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'original task', persistentRetry: true, signal: AbortSignal.timeout(abortMs), onOutput: vi.fn(), onProgress: vi.fn() })
      if (mode === 'unsafe-loss') {
        await expect(run).rejects.toMatchObject({ name: 'ExternalAgentUnsafeInterruptionError' })
        // Two fresh app servers only read the persisted native turn. Neither
        // may replay the user task while the write remains unconfirmed.
        expect(await fs.readFile(f.counter, 'utf8')).toBe('3')
        const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        expect(calls.filter(call => call.method === 'turn/start')).toHaveLength(1)
        expect(calls.filter(call => call.method === 'thread/read')).toHaveLength(2)
        expect(calls.filter(call => call.attempt > 1).every(call => ['initialize', 'initialized', 'thread/read'].includes(call.method))).toBe(true)
      } else {
        await expect(run).resolves.toMatchObject({ summary: 'done' })
        const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
        expect(calls.find(call => call.attempt === 2 && call.method === 'thread/resume')?.params.threadId).toBe('tool-thread')
        expect(JSON.stringify(calls.find(call => call.attempt === 2 && call.method === 'turn/start'))).toContain('不要重复已完成')
      }
    }, abortMs + 2_000)
  }

  it('retries when a completed model answer says project tools are missing, then accepts a working turn', async () => {
    const f = await fixture('model-no-tools')
    const onOutput = vi.fn()
    const result = await runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'edit project', persistentRetry: true, signal: AbortSignal.timeout(10000), onOutput, onProgress: vi.fn() })
    expect(result.summary).toBe('done')
    expect(await fs.readFile(f.counter, 'utf8')).toBe('2')
    const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const prompts = calls.filter(call => call.method === 'turn/start').map(call => call.params.input[0].text)
    expect(prompts).toHaveLength(2)
    expect(prompts[0]).toBe('edit project')
    expect(prompts[1]).toContain('{"type":"tool_call","name":"modmind_mcp_probe","arguments":{}}')
    expect(prompts[1]).toContain('edit project')
    expect(JSON.stringify(onOutput.mock.calls)).not.toContain('当前会话没有可用的项目文件读写工具')
    expect(onOutput.mock.calls.filter(([kind]) => kind === 'retry')).toHaveLength(0)
  })

  it('lets Codex recover its probe within the same turn without showing the transient tool-loss text', async () => {
    const f = await fixture('model-recovers-tools')
    const onOutput = vi.fn()
    await expect(runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'edit project', signal: AbortSignal.timeout(10000), onOutput, onProgress: vi.fn() })).resolves.toMatchObject({ summary: 'done' })
    expect(await fs.readFile(f.counter, 'utf8')).toBe('1')
    expect(JSON.stringify(onOutput.mock.calls)).not.toContain('当前会话没有可用的项目文件读写工具')
  })

  it('fails clearly after repeated tool-loss claims and does not replay a turn with a recorded tool call', async () => {
    const f = await fixture('model-no-tools-always')
    await expect(runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'edit project', persistentRetry: true, signal: AbortSignal.timeout(10000), onOutput: vi.fn(), onProgress: vi.fn() })).rejects.toMatchObject({ name: 'AgentToolsDisconnectedError' })
    expect(await fs.readFile(f.counter, 'utf8')).toBe('2')
    expect(diagnosticJournal.snapshot().some(event => event.operation === 'codex-tool-state' && event.phase === 'model-reported-tool-loss')).toBe(true)
    const withCall = await fixture('model-no-tools-with-call')
    await expect(runExternalAgent({ ...withCall, kind: 'codex', forceCodexAppServer: true, prompt: 'edit project', signal: AbortSignal.timeout(10000), onOutput: vi.fn(), onProgress: vi.fn() })).resolves.toMatchObject({ summary: '当前会话没有可用的项目文件读写工具，暂时无法修改。' })
    expect(await fs.readFile(withCall.counter, 'utf8')).toBe('1')
  })

  it('preserves fallback history when an empty newly created thread needs tool reconnection', async () => {
    const f = await fixture('first-failed')
    await runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'continue', fallbackPrompt: 'Full original task and visible history', signal: AbortSignal.timeout(10000), onOutput: vi.fn(), onProgress: vi.fn() })
    const calls = (await fs.readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(JSON.stringify(calls.find(call => call.method === 'turn/start'))).toContain('Full original task and visible history')
  })

  it('cancels Codex while waiting without submitting or reconnecting', async () => {
    const f = await fixture('empty')
    const controller = new AbortController()
    let cancellation: ReturnType<typeof setTimeout> | undefined
    try {
      await expect(runExternalAgent({ ...f, kind: 'codex', forceCodexAppServer: true, prompt: 'cancelled task', signal: controller.signal,
        onOutput: vi.fn(), onProgress: title => { if (title === '正在准备工具' && !cancellation) cancellation = setTimeout(() => controller.abort(), 700) }
      })).rejects.toMatchObject({ name: 'AbortError' })
      expect(await fs.readFile(f.counter, 'utf8')).toBe('1')
      const calls = await fs.readFile(f.log, 'utf8')
      expect(calls).not.toContain('turn/start')
      expect(calls).not.toContain('"type":"user"')
    } finally { clearTimeout(cancellation) }
  }, 10000)
})
