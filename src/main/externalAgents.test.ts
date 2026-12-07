import { MCP_TOOL_ROUTES, MCP_TOOL_HANDLERS } from './mcpToolRegistry'
import { InspirationWorkflowStore } from './inspirationWorkflowStore'
import { INSPIRATION_FEATURES, normalizeInspirationFeatures } from '../shared/inspirationFeatures'
import ffmpeg from 'ffmpeg-static'
import { configureNativeFeatureServices } from './nativeFeatureServices'
import { InspirationKnowledgeStore } from './inspirationKnowledgeStore'
import { diagnosticJournal } from './diagnosticLog'
import { readDiagnosticState } from './diagnosticState'
import { normalizeWorkbenchFeatures } from '../shared/workbenchFeatures'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { routingFixture } from './__fixtures__/quotaRouting'
import { providerFixture } from './__fixtures__/providerSync'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { auditExternalAgentCompletion, agentStreamFailureMessage, buildWindowsExternalAgentLaunch, classifyAgentStreamFailure, clearExternalAgentFailureCircuits, externalAgentAttemptPrompt, externalAgentContextText, externalAgentDocsUrl, externalAgentLabel, externalAgentRetryPrompt, isExternalAgentCompletionEvent, isForcefulProcessTerminationCommand, isNativeGradleBuildCommand, isReadOnlyActionDenied, isResumedPromptRejection, managedNativeDownloadAction, MCP_SERVER_SOURCE, ModMindBridge, nativePermissionArgs, parseExternalAgentOutputLine, readExternalAgentHistory, refreshExternalAgentContext, generateCodexAccountTitle, listCodexAccountModels, runExternalAgent, type ExternalAgentBridgeHandlers } from './externalAgents'
import type { ProjectInfo } from '../shared/types'
import { MODMIND_SOURCE_FINGERPRINT } from '../shared/sourceFingerprint'
import { accountQuotaBalance } from '../shared/quotaCredits'
import { LiveConfiguration } from './liveConfiguration'
import { WORKBENCH_REQUIRED_SKILL_RULES } from './workbenchSkillPolicy'
import { UserSkillStore } from './userSkillStore'
import { createDraftProject, initializeDraftProject } from './draftProjectService'
import * as webResearch from './webResearch'
import { SoundLibraryService } from '../../feature-plugins/sound-studio/src/main/soundLibraryService'
import { createSoundMcpHandlers } from '../../feature-plugins/sound-studio/src/main/soundMcpService'
import { newStudioDraft } from '../shared/soundStudio'
import * as processTree from './processTree'
import { setNetworkProxy, systemProxyTransport } from './networkRequest'
import { MCP_PROBE_MARKER, MCP_PROBE_TOOL } from './agentToolReadiness'
import { WorkbenchSpecialists, specialistFile } from './workbenchSpecialists'
import { ManagedBuildTasks } from './managedBuildTasks'
import { CreationFeedbackService } from './creationFeedbackService'
import { reviewAiAction } from './aiReviewer'
import { WorkbenchContextHistory } from './workbenchContextHistory'
import { WorkbenchRequirementRecall, type RequirementRecallCheckpoint } from './workbenchRequirementRecall'
import { WorkbenchCompletionGate } from './workbenchCompletion'


const temporaryRoots: string[] = []
const bridges: ModMindBridge[] = []
const children: ChildProcessWithoutNullStreams[] = []

describe('MCP session capability discovery', () => {
  it('accepts a cross-module Gradle input through target, edit review and delivery over stdio', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-delivery-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { path: root, name: 'Pack', namespace: 'pack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: '' }
    const service = new CreationFeedbackService(project)
    await service.begin('bridge', '验证跨模块依赖')
    const filename = 'bridge/build.gradle'
    const before = "compileOnly files('../libs/core.jar')"
    const after = "compileOnly files(fileTree('../libs') { include 'core*.jar' })"
    await fs.mkdir(path.join(root, 'bridge'))
    await fs.mkdir(path.join(root, 'libs'))
    await fs.writeFile(path.join(root, 'libs/core.jar'), 'core')
    await fs.writeFile(path.join(root, filename), before)
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project),
      reviewAction: (action, input) => reviewAiAction({ reviewMode: 'codex-auto' }, { project, request: '', action, input }),
      applyEdits: async edits => {
        expect(edits).toEqual([{ path: filename, oldText: before, newText: after }])
        return fs.writeFile(path.join(root, filename), after).then(() => ({ saved: 1 }))
      },
      creationContext: input => input.operation === 'target' ? service.target(String(input.taskId), String(input.path))
        : service.delivery(String(input.taskId), input.delivery as Parameters<typeof service.delivery>[1])
    }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    let id = 0
    const call = async (name: string, args: object) => {
      const response = await rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
      const result = response.result as { isError?: boolean; content: { text: string }[] }
      expect(result.isError, result.content[0].text).not.toBe(true)
      return JSON.parse(result.content[0].text)
    }
    const target = () => call('modmind_creation_context', { operation: 'target', taskId: 'bridge', path: 'bridge' })
    expect(await target()).toMatchObject({ missing: [] })
    await call('modmind_apply_edits', { edits: [{ path: filename, oldText: before, newText: after }] })
    expect(await fs.readFile(path.join(root, filename), 'utf8')).toBe(after)
    expect(await target()).toMatchObject({ missing: [], changedFiles: ['build.gradle'] })
    await call('modmind_creation_context', { operation: 'delivery', taskId: 'bridge', delivery: { status: 'complete', remaining: [], evidenceIds: [] } })
    expect((await service.state()).tasks[0].delivery?.status).toBe('complete')
  })

  it('holds a compacted task until the paged recall succeeds through the real stdio bridge', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-recall-')); temporaryRoots.push(root)
    const project = { name: 'Recall', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'recall', createdAt: '' } as ProjectInfo
    const service = new CreationFeedbackService(project)
    await service.begin('other', '另一条会话的私有要求', 'b')
    await service.begin('deleted', '已删除的要求', 'a', 0)
    await service.requirement(0, { id: 'deleted', text: '已删除的要求', sourceMessageId: 'deleted', author: 'user', status: 'active' })
    await service.begin('initial', '构建后启动游戏', 'a', 1)
    await service.requirement(1, { id: 'old', text: '启动游戏', status: 'active', author: 'user', sourceMessageId: 'initial' })
    await service.begin('now', '只出 JAR', 'a', 1)
    await service.requirement(2, { id: 'new', replaces: 'old', text: '只出 JAR', status: 'active', author: 'user', sourceMessageId: 'now' })
    const state: RequirementRecallCheckpoint = { seen: [] }
    const messages = Array.from({ length: 7 }, (_, i) => String(i) + '材料'.repeat(500)).concat('我自己测试')
    const load = vi.fn(() => service.recallRequirements('now', messages)).mockRejectedValueOnce(new Error('读取暂时失败'))
    const recall = new WorkbenchRequirementRecall(state, load, async () => {})
    recall.mark('thread', 'turn', 'compact')
    expect(recall.mark('thread', 'turn', 'compact')).toBe(false)
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), requirementRecall: recall, creationContext: () => service.view() })
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start()
    await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    let id = 0
    const call = async (name: string, args: object) => (await rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).result as { isError?: boolean; content: { type: string; text: string }[] }
    const read = (offset: number) => call('modmind_creation_context', { operation: 'recall', id: state.pending, offset })
    const acknowledge = (result: unknown) => recall.acknowledge({ type: 'mcpToolCall', status: 'completed', server: 'modmind', tool: 'modmind_creation_context', result })
    expect((await call('modmind_project_info', {})).isError).toBe(true)
    expect(acknowledge(await read(0))).toBe(false)
    const first = await read(0), page = JSON.parse(first.content[0].text)
    expect(page.nextOffset).toBe(6000)
    expect(acknowledge(first)).toBe(true)
    expect(acknowledge(first)).toBe(false)
    const last = await read(page.nextOffset), tail = JSON.parse(last.content[0].text)
    expect(tail.nextOffset).toBeNull()
    const data = JSON.parse(page.text + tail.text)
    expect(data.activeRequirements).toEqual([{ text: '只出 JAR', sourceTaskId: 'now' }])
    expect(data.recentUserMessages.at(-1).text).toBe('我自己测试')
    expect(page.text + tail.text).not.toContain('私有要求')
    expect(state.pending).toBeTruthy()
    expect(acknowledge(last)).toBe(true)
    expect(state.pending).toBeUndefined()
    expect((await call('modmind_project_info', {})).isError).not.toBe(true)
    expect(load).toHaveBeenCalledTimes(2)
  })
  it.each([false, true])('applies context decisions and reads archived lines through the stdio transport (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-context-mcp-'))
    temporaryRoots.push(root)
    const project = { path: root, name: 'Context', namespace: 'context', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' } satisfies ProjectInfo
    const receipts = new CreationFeedbackService(project)
    const history = new WorkbenchContextHistory(receipts, 'workspace/test')
    const input = ['older', 'recent', 'latest'].flatMap(call_id => [
      { type: 'function_call', name: 'exec_command', call_id }, { type: 'function_call_output', call_id, output: 'x'.repeat(30_000) + '\nORIGINAL-LINE' }
    ])
    history.observe(70_000)
    const notice = (await history.project(input)).at(-1) as { content: { text: string }[] }
    const { batch } = JSON.parse(notice.content[0].text.split('\n').at(-1)!)
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), reviewToolHistory: args => history.review(args), workflowReceipt: args => receipts.readToolReceipt(args) })
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start()
    await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    })
    children.push(child)
    expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toContain('modmind_review_tool_history')
    const call = (id: number, name: string, args: unknown) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    const reviewed = await call(2, 'modmind_review_tool_history', { batch, decisions: [{ index: 0, action: 'archive' }] })
    expect(JSON.stringify(reviewed)).toContain('archived')
    const entry = (await history.project(input))[1] as { output: string }
    expect(entry.output).not.toContain('ORIGINAL-LINE')
    expect(JSON.stringify(await call(3, 'modmind_workflow_receipt', { id: JSON.parse(entry.output).receiptId, startLine: 2, lineCount: 1 }))).toContain('ORIGINAL-LINE')
    expect(JSON.stringify(await call(4, 'modmind_review_tool_history', { batch: 'unrelated', decisions: [] }))).toContain('失效')
  })
  it('reads only the signed-in wallet through a read-only MCP session', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-wallet-mcp-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Wallet', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'wallet', createdAt: '' }
    let current = true
    const read = vi.fn(async () => accountQuotaBalance({ status: 'connected', configured: true, walletBalanceCents: '279709', username: 'private-name', siteUrl: 'https://example.invalid' }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), quotaBalanceRead: read,
      assertProjectScope: () => { if (!current) throw new Error('项目已切换') } }, 'test', undefined, true)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start()
    await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    const name = 'modmind_get_quota_balance'
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect((listed.result as { tools: unknown[] }).tools).toContainEqual(expect.objectContaining({ name, annotations: expect.objectContaining({ readOnlyHint: true, openWorldHint: false }) }))
    const call = (id: number, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    expect((await call(2, { account: 'another-user' })).result).toMatchObject({ isError: true })
    const result = (await call(3, {})).result as { content: { text: string }[] }
    expect(JSON.parse(result.content[0].text)).toEqual({ status: 'available', credits: '2797.09', checkedAt: null })
    current = false
    expect((await call(4, {})).result).toMatchObject({ isError: true })
    expect(read).toHaveBeenCalledOnce()
  })

  it.each([false, true])('records actionable blocked deliveries through writable MCP (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-delivery-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Delivery', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'delivery', createdAt: '' }
    const service = new CreationFeedbackService(project)
    await service.begin('turn-1', '交付整合包')
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project),
      creationContext: input => service.delivery(String(input.taskId), input.delivery as Parameters<typeof service.delivery>[1]) }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toContain('verification-failure')
    const blocker = { kind: 'authorization', attempt: '下载私有依赖返回 403', nextAction: '授予私有依赖的读取权限' }
    const call = (id: number, kind: string) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_creation_context', arguments: {
      operation: 'delivery', taskId: 'turn-1', delivery: { status: 'blocked', remaining: ['下载依赖'], evidenceIds: [], blocker: { ...blocker, kind } } } } })
    expect(JSON.stringify(await call(2, 'other'))).toContain('受阻记录')
    await call(3, 'authorization')
    expect((await service.state()).tasks[0].delivery?.blocker).toEqual(blocker)
  })

  it.each([false, true])('reads live workbench outcomes and evidence from inspiration through real MCP (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-workbench-sync-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Sync', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'sync', createdAt: '' }
    const service = new CreationFeedbackService(project)
    await service.begin('coding-turn', '制作左键技能，保留声音', 'workbench')
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), creationContext: input => input.operation === 'read'
      ? service.read(String(input.id), Number(input.start ?? 1), Number(input.count ?? 100)) : service.view() }, 'test', undefined, true)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(JSON.stringify(listed)).toContain('modmind_creation_context')
    const call = (id: number, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_creation_context', arguments: args } })
    const running = await call(2, { operation: 'state' })
    expect(JSON.stringify(running)).not.toContain('"status":"completed"')
    // The workbench completes after the inspiration bridge was already opened.
    await service.finish('coding-turn', { status: 'completed', changedFiles: ['src/Skill.java'], buildVerified: true, runtimeVerified: false, warnings: ['等待游戏内验收'] }, '已实现技能并构建')
    const result = await call(3, { operation: 'state' })
    const text = JSON.stringify(result)
    expect(text).toContain('已实现技能并构建')
    const stored = JSON.parse((result.result as { content: Array<{ text: string }> }).content[0].text)
    expect(stored.tasks[0].outcome).toMatchObject({ status: 'completed', buildVerified: true, runtimeVerified: false, changedFiles: ['src/Skill.java'] })
    const evidence = await call(4, { operation: 'read', id: stored.tasks[0].requestEvidence, start: 1, count: 5 })
    expect(JSON.stringify(evidence)).toContain('制作左键技能，保留声音')
    const before = await fs.readFile(path.join(service.root, 'state.json'), 'utf8')
    expect(JSON.stringify(await call(5, { operation: 'delivery', taskId: 'coding-turn', delivery: { status: 'complete', remaining: [], evidenceIds: [] } }))).toContain('只读')
    expect(await fs.readFile(path.join(service.root, 'state.json'), 'utf8')).toBe(before)
  })

  it.each([false, true])('queries bounded project diagnostics through real MCP (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Diagnostic', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'diagnostic', createdAt: '' }
    diagnosticJournal.record({ subsystem: 'files', operation: 'test-save', phase: 'error', level: 'error', message: 'MCP_DIAGNOSTIC_EACCES', data: { projectPath: root } })
    diagnosticJournal.record({ subsystem: 'files', operation: 'test-save', phase: 'error', level: 'error', message: 'OTHER_PROJECT_PRIVATE', data: { projectPath: root + '-other' } })
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), diagnosticsRead: async input => readDiagnosticState(root, input) }, 'test', undefined, true); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    const listing = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(JSON.stringify(listing)).toContain('modmind_diagnostics')
    const result = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_diagnostics', arguments: { limit: 5 } } })
    expect(JSON.stringify(result)).toContain('MCP_DIAGNOSTIC_EACCES')
    expect(JSON.stringify(result)).not.toContain('OTHER_PROJECT_PRIVATE')
    const invalid = await rpc(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'modmind_diagnostics', arguments: { limit: 1000 } } })
    expect(JSON.stringify(invalid)).toContain('limit')
    expect(JSON.stringify(invalid)).not.toContain('OTHER_PROJECT_PRIVATE')
  })
  it.each([false, true])('submits inspiration artifacts through the real stdio bridge (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Inspiration', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'idea', createdAt: '' }
    const knowledge = new InspirationKnowledgeStore(path.join(root, 'knowledge'))
    const workflows = new InspirationWorkflowStore(path.join(root, 'workflows'), knowledge)
    const identity = { conversationId: 'idea', turnId: 'current', generation: 3 }
    const features = normalizeInspirationFeatures({ suggestions: false })
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), projectKnowledgeRead: () => knowledge.read(root), inspirationSubmit: input =>
      workflows.submit(root, identity, input, features, '特殊赐福强于普通卦效', []) }, 'test', undefined, true, undefined, undefined, undefined, features)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    const listing = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (listing.result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    expect(names).toContain('modmind_inspiration_submit'); expect(names).not.toContain('modmind_project_knowledge_save')
    const call = (id: number, args: unknown) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_inspiration_submit', arguments: args } })
    expect(JSON.stringify(await call(2, { knowledge: [{ title: '赐福', content: '强于普通卦效', sourceQuote: '不在用户消息中' }] }))).toContain('sourceQuote')
    expect(JSON.stringify(await call(3, { suggestions: [{ text: '额外扩充' }] }))).toContain('USER_DISABLED_TOOL')
    const schema = (listing.result as { tools: Array<{ name: string; inputSchema: any }> }).tools.find(t => t.name === 'modmind_inspiration_submit')!.inputSchema
    expect(schema.properties.knowledge).not.toHaveProperty('maxItems')
    const args = { knowledge: Array.from({ length: 14 }, (_, index) => ({ title: `赐福 ${index + 1}`, content: '强于普通卦效', sourceQuote: '特殊赐福强于普通卦效' })) }
    expect((await call(4, args)).result).not.toHaveProperty('isError', true)
    expect((await workflows.read(root, identity))?.status).toBe('staged')
    expect(await knowledge.read(root)).toEqual([])
    expect((await call(5, args)).result).not.toHaveProperty('isError', true)
    expect((await workflows.finalize(root, identity))?.status).toBe('saved')
    expect(await knowledge.read(root)).toHaveLength(14)
    expect((await knowledge.read(root))[0].sourceMessageIds).toEqual(['current:user'])
    expect(await knowledge.read(root + '-other')).toEqual([])
    const read = (id: number, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call',
      params: { name: 'modmind_project_knowledge_read', arguments: args } })
    const found = (await read(6, { operation: 'search', query: '卦效', limit: 2 })).result as { content: Array<{ text: string }> }
    const page = JSON.parse(found.content[0].text)
    expect(page).toMatchObject({ total: 14, nextOffset: 2 })
    expect(page.items).toHaveLength(2)
    const full = (await read(7, { operation: 'get', id: page.items[0].id })).result as { content: Array<{ text: string }> }
    expect(JSON.parse(full.content[0].text)).toMatchObject({ content: '强于普通卦效', updatedAt: expect.any(String) })
    expect((await read(8, { operation: 'get', id: 'foreign' })).result).toHaveProperty('isError', true)
    expect((await read(9, { operation: 'list', projectPath: root + '-other' })).result).toHaveProperty('isError', true)
    await workflows.commit(root, identity, [], true)
    expect(await knowledge.read(root)).toEqual([])
  })
  it.each([false, true])('filters all missing handlers and retains implemented tools (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-actual-tools-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Tools', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'tools', createdAt: '' }
    const handlers = stubBridgeHandlers(project)
    const bridge = new ModMindBridge(project, handlers, 'test'); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, ...(standalone ? { MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') } : {}) }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (listed.result as { tools: Array<{ name: string }> }).tools.map(tool => tool.name)
    for (const [name, key] of Object.entries(MCP_TOOL_HANDLERS)) expect(names.includes(name), name).toBe(typeof handlers[key] === 'function')
    expect(names).toContain('modmind_web_read')
    expect(names).not.toContain('modmind_plugins_scaffold')
    const missing = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_research', arguments: {} } })
    expect(JSON.stringify(missing)).toContain('tools/list')
    expect((missing.result as { isError: boolean }).isError).toBe(true)
    const bridgeConfig = JSON.parse(await fs.readFile(path.join(path.dirname(mcpConfigPath), 'bridge.json'), 'utf8'))
    const direct = await fetch(`http://127.0.0.1:${bridgeConfig.port}/tool`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-modmind-token': bridgeConfig.token }, body: JSON.stringify({ action: 'research', input: {} })
    })
    expect(await direct.text()).toContain('应用内工作台')
  })

  it('discovers and calls optional capabilities when the host implements them', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-enabled-tools-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Tools', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'tools', createdAt: '' }
    const research = vi.fn(async () => ({ status: 'inspected' }))
    const projectSetup = vi.fn(async () => ({ status: 'created' }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), research, projectSetup }, 'test'); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(JSON.stringify(listed)).toContain('modmind_research')
    expect(JSON.stringify(listed)).toContain('modmind_project_setup')
    for (const [index, name] of ['modmind_research', 'modmind_project_setup'].entries()) {
      const response = await rpc(child, { jsonrpc: '2.0', id: index + 2, method: 'tools/call', params: { name, arguments: {} } })
      expect((response.result as { isError?: boolean }).isError).not.toBe(true)
    }
    expect(research).toHaveBeenCalledOnce(); expect(projectSetup).toHaveBeenCalledOnce()
  })

  it('keeps discovery requirements in sync with every handler route', async () => {
    const source = await fs.readFile(path.resolve('src/main/externalAgents.ts'), 'utf8')
    const dispatch = source.slice(source.indexOf('switch (body.action)'))
    for (const [name, action] of Object.entries(MCP_TOOL_ROUTES)) {
      const branch = new RegExp(`case '${action}':([\\s\\S]*?)(?=\\n        case |\\n        default:)`).exec(dispatch)?.[1] ?? ''
      const handler = /this\.handlers\.(\w+)(?:\?\.)?\(/.exec(branch)?.[1]
      if (handler && handler !== 'projectInfo') expect(MCP_TOOL_HANDLERS[name as keyof typeof MCP_TOOL_HANDLERS], name).toBe(handler)
    }
  })

  it('closes a detached bridge without changing any saved project bridge files', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-preserve-bridge-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Keep', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'keep', createdAt: '' }
    const bridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test'); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const directory = path.dirname(mcpConfigPath)
    const snapshot = async () => Object.fromEntries(await Promise.all((await fs.readdir(directory)).filter(file => file.endsWith('.json') || file.endsWith('.mjs') || file.endsWith('.md')).map(async file => [file, await fs.readFile(path.join(directory, file), 'utf8')])))
    const before = await snapshot()
    const config = JSON.parse(before['bridge.json'])
    await bridge.stop(true)
    expect(await snapshot()).toEqual(before)
    await expect(fetch(`http://127.0.0.1:${config.port}/tool`, { method: 'POST', headers: { 'x-modmind-token': config.token }, body: JSON.stringify({ action: 'project_info' }) })).rejects.toThrow()
  })
})

describe('MC百科 MCP boundary', () => {
  it.each([false, true])('submits inspiration artifacts through the real stdio bridge (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Inspiration', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'idea', createdAt: '' }
    const knowledge = new InspirationKnowledgeStore(path.join(root, 'knowledge'))
    const workflows = new InspirationWorkflowStore(path.join(root, 'workflows'), knowledge)
    const identity = { conversationId: 'idea', turnId: 'current', generation: 3 }
    const features = normalizeInspirationFeatures({ suggestions: false })
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), inspirationSubmit: input =>
      workflows.submit(root, identity, input, features, '特殊赐福强于普通卦效', []) }, 'test', undefined, true, undefined, undefined, undefined, features)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args, {
      env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe']
    }); children.push(child)
    const listing = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (listing.result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    expect(names).toContain('modmind_inspiration_submit'); expect(names).not.toContain('modmind_project_knowledge_save')
    const call = (id: number, args: unknown) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_inspiration_submit', arguments: args } })
    expect(JSON.stringify(await call(2, { knowledge: [{ title: '赐福', content: '强于普通卦效', sourceQuote: '不在用户消息中' }] }))).toContain('sourceQuote')
    expect(JSON.stringify(await call(3, { suggestions: [{ text: '额外扩充' }] }))).toContain('USER_DISABLED_TOOL')
    const schema = (listing.result as { tools: Array<{ name: string; inputSchema: any }> }).tools.find(t => t.name === 'modmind_inspiration_submit')!.inputSchema
    expect(schema.properties.knowledge).not.toHaveProperty('maxItems')
    const args = { knowledge: Array.from({ length: 14 }, (_, index) => ({ title: `赐福 ${index + 1}`, content: '强于普通卦效', sourceQuote: '特殊赐福强于普通卦效' })) }
    expect((await call(4, args)).result).not.toHaveProperty('isError', true)
    expect((await workflows.read(root, identity))?.status).toBe('staged')
    expect(await knowledge.read(root)).toEqual([])
    expect((await call(5, args)).result).not.toHaveProperty('isError', true)
    expect((await workflows.finalize(root, identity))?.status).toBe('saved')
    expect(await knowledge.read(root)).toHaveLength(14)
    expect((await knowledge.read(root))[0].sourceMessageIds).toEqual(['current:user'])
    expect(await knowledge.read(root + '-other')).toEqual([])
    await workflows.commit(root, identity, [], true)
    expect(await knowledge.read(root)).toEqual([])
  })
  it('records disconnected test calls and their eventual result with the same request id', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-test-call-receipt-')); temporaryRoots.push(root)
    const project = { name: 'Receipts', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'receipts', createdAt: '' } as ProjectInfo
    let release!: () => void, entered!: () => void
    const ready = new Promise<void>(resolve => { entered = resolve })
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), playerTest: async () => {
      entered(); await new Promise<void>(resolve => { release = resolve })
      return { sessionId: 'owned-session', status: 'ready' }
    } }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start()
    const config = JSON.parse(await fs.readFile(path.join(path.dirname(mcpConfigPath), 'bridge.json'), 'utf8'))
    const abort = new AbortController()
    const calling = fetch(`http://127.0.0.1:${config.port}/tool`, { method: 'POST', headers: { 'x-modmind-token': config.token },
      body: JSON.stringify({ action: 'test_session', input: { operation: 'start', mode: 'rendered', command: 'private unrecorded input' } }), signal: abort.signal }).catch(() => undefined)
    const events = () => diagnosticJournal.snapshot().filter(event => event.operation === 'managed-tool' && (event.data as { projectPath?: string })?.projectPath === root)
    try {
      await ready; abort.abort(); await calling
      await vi.waitFor(() => expect(events().some(event => event.phase === 'disconnected')).toBe(true))
      release()
      await vi.waitFor(() => expect(events().some(event => event.phase === 'finished')).toBe(true))
      const phases = events()
      expect(new Set(phases.map(event => (event.data as { requestId: string }).requestId)).size).toBe(1)
      expect(phases.find(event => event.phase === 'result')?.data).toMatchObject({ sessionId: 'owned-session', status: 'ready' })
      expect(phases.find(event => event.phase === 'finished')?.data).toMatchObject({ callerDisconnected: true, responseClosed: true })
      expect(JSON.stringify(phases)).not.toContain('private unrecorded input')
    } finally { release?.() }
  })

  it('starts, polls and cancels long builds through actual MCP with read-only and owner boundaries', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-build-task-mcp-')); temporaryRoots.push(root)
    const project = { name: 'Build tasks', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'build_tasks', createdAt: '' } as ProjectInfo
    const owner = new AbortController()
    const tasks = new ManagedBuildTasks(owner.signal, signal => new Promise<{ success: true }>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('owned build cancelled'), { name: 'AbortError' })), { once: true })
    }), () => ({ message: 'ForgeGradle download pending' }))
    const review = vi.fn(async () => ({ approved: true, complete: true, risk: 'low' as const, dangerousOperations: [], feedback: '' }))
    let sequence = 0
    const connect = async (readOnly: boolean) => {
      const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), build: input => tasks.invoke(input), reviewAction: review }, 'test', undefined, readOnly, readOnly ? 'readonly' : 'write')
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      return (args: Record<string, unknown>) => rpc(child, { jsonrpc: '2.0', id: ++sequence, method: 'tools/call', params: { name: 'modmind_build_project', arguments: args } })
    }
    const parse = (reply: any) => { expect(reply.result.isError).not.toBe(true); return JSON.parse(reply.result.content[0].text) }
    try {
      const writer = await connect(false), reader = await connect(true)
      const started = parse(await writer({ waitSeconds: 0 }))
      expect(started).toMatchObject({ status: 'running' })
      expect(review).toHaveBeenCalledOnce()
      expect(parse(await reader({ operation: 'state', taskId: started.taskId }))).toMatchObject({ status: 'running', state: { message: 'ForgeGradle download pending' } })
      expect(JSON.stringify(await reader({ operation: 'cancel', taskId: started.taskId }))).toContain('只读')
      expect(JSON.stringify(await reader({ operation: 'start', waitSeconds: 0 }))).toContain('只读')
      expect(JSON.stringify(await writer({ operation: 'state', taskId: 'foreign-owner' }))).toContain('当前项目')
      expect(JSON.stringify(await writer({ operation: 'state', waitSeconds: 21 }))).toContain('0–20')
      expect(parse(await writer({ operation: 'cancel', taskId: started.taskId, waitSeconds: 1 }))).toMatchObject({ status: 'cancelled', success: false })
      expect(review).toHaveBeenCalledOnce()
    } finally { await tasks.close() }
  }, 15000)
  it('allows studio recognition but rejects adoption in read-only inspiration through actual MCP', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-studio-readonly-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Studio', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'studio', createdAt: '' }
    const adopt = vi.fn(async () => ({ status: 'verified' }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), studioInspect: async () => ({ studio: { id: 'example', available: true } }), studioAdopt: adopt }, 'test', undefined, true)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const inspected = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'modmind_studio_inspect', arguments: { sourcePath: 'docs/example' } } })
    expect(JSON.stringify(inspected)).toContain('example')
    const denied = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_studio_adopt', arguments: { sourcePath: 'docs/example', name: 'Example', namespace: 'example', kind: 'mod', studioId: 'minecraft-mod', loader: 'fabric', minecraftVersion: '1.21.1' } } })
    expect(JSON.stringify(denied)).toContain('只读')
    expect(adopt).not.toHaveBeenCalled()
  })
  it('reads Patchouli revision baselines through the live MCP bridge in both task modes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-patchouli-read-mcp-')); temporaryRoots.push(root)
    const project = { name: 'Guide', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'guide', createdAt: '' } as ProjectInfo
    for (const readOnly of [false, true]) {
      const read = vi.fn(async () => [{ bookId: 'guide', name: 'Guide', landingText: '', categories: [], baseline: 'current-revision' }])
      const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), modpackReadPatchouliBooks: read }, 'test', undefined, readOnly)
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      expect(JSON.stringify(listed)).toContain('modmind_modpack_read_patchouli_books')
      const result = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_modpack_read_patchouli_books', arguments: {} } })
      expect(JSON.stringify(result)).toContain('current-revision')
      expect(read).toHaveBeenCalledOnce()
    }
  })
  it('updates and reads the long-context preference through the existing settings tools', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-context-setting-mcp-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Context', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'context', createdAt: '' }
    let allowLongerContext = false
    const handlers = {
      ...stubBridgeHandlers(project),
      appSettingsRead: async () => ({ allowLongerContext }),
      appSettingsWrite: async (input: Record<string, unknown>) => {
        if (input.key !== 'allowLongerContext' || typeof input.value !== 'boolean') throw new Error('Invalid context setting')
        allowLongerContext = input.value
        return { allowLongerContext }
      }
    }
    for (const readOnly of [false, true]) {
      const bridge = new ModMindBridge(project, handlers, 'test', undefined, readOnly)
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const settingTool = (listed.result as { tools: Array<{ name: string; inputSchema: { properties: { key: { enum: string[] } } } }> }).tools.find(tool => tool.name === 'modmind_set_app_setting')
      expect(settingTool?.inputSchema.properties.key.enum).toContain('allowLongerContext')
      const call = (id: number, name: string, args: Record<string, unknown>) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
      const result = await call(2, 'modmind_set_app_setting', { key: 'allowLongerContext', value: true })
      if (readOnly) {
        expect(JSON.stringify(result)).toContain('只读')
      } else {
        expect(JSON.stringify(result)).toContain('allowLongerContext')
        expect(allowLongerContext).toBe(true)
        const readBack = await call(3, 'modmind_get_app_settings', {})
        expect(JSON.parse((readBack.result as { content: Array<{ text: string }> }).content[0].text)).toEqual({ allowLongerContext: true })
        const invalid = await call(4, 'modmind_set_app_setting', { key: 'allowLongerContext', value: 'true' })
        expect((invalid.result as { isError: boolean }).isError).toBe(true)
      }
    }
  })

  it.each([false, true])('supports agent-chosen pack research and managed edits over MCP (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-pack-preparation-')); temporaryRoots.push(root)
    const project: ProjectInfo = { path: root, name: 'Pack', kind: 'modpack', namespace: 'pack', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
    const { createModpackTemplate } = await import('./modpackService')
    const { readModpackLock, writeModpackLock, auditModpackLock, MODPACK_LOCK_FILE } = await import('./modpackLockService')
    const { planModpack, applyModpackPlan } = await import('../../feature-plugins/modpack-mods/src/main/modpackPlanner')
    await createModpackTemplate(project)
    await writeModpackLock(project, await readModpackLock(project))
    const registry = {
      search: async () => [{ provider: 'modrinth', total: 1, hits: [{ provider: 'modrinth', projectId: 'example', slug: 'example', name: 'Example', downloads: 1 }] }],
      versions: async () => [{ provider: 'modrinth', projectId: 'example', versionId: 'v1', versionName: '1.0', filename: 'example.jar', primary: true, side: 'both', sources: [{ id: 'fixture', label: 'fixture', url: 'https://fixture.invalid/example.jar' }] }],
      install: async (_selected: unknown, target: string) => {
        const bytes = Buffer.alloc(2048, 9)
        await fs.writeFile(target, bytes)
        return { path: target, size: bytes.length, sha256: (await import('node:crypto')).createHash('sha256').update(bytes).digest('hex') }
      }
    } as unknown as import('./modProviderService').ModProviderRegistry
    const skills = ['minecraft-modpack-authoring']
    const connect = async (bridge: ModMindBridge) => {
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start()
      await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args,
        { env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe'] })
      children.push(child)
      let id = 0
      return {
        list: () => rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/list' }),
        call: (name: string, args: object) => rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
      }
    }
    const read = (reply: Record<string, unknown>) => JSON.parse((reply.result as { content: { text: string }[] }).content[0].text)
    const { discoverModpackMods } = await import('../../feature-plugins/modpack-mods/src/main/modDiscovery')
    const worker = vi.fn<ConstructorParameters<typeof WorkbenchSpecialists>[6]>(async (order, stage, signal) => {
      expect(order.outputs).toEqual([])
      const scoped = { ...project, path: stage }
      const child = await connect(new ModMindBridge(scoped, { ...stubBridgeHandlers(scoped), workspaceContext: '整合包只读调研',
        specialistFile: input => specialistFile(order, stage, input, signal),
        featureCatalog: async () => [],
        featureTools: async () => [{ pluginId: 'modpack-mods', name: 'modmind_modpack_discover', action: 'modpack_discover', description: 'Search mods', permission: 'read', projectRequired: true, inputSchema: { type: 'object' } }],
        featureInvoke: (_plugin, _action, input) => discoverModpackMods(registry, scoped, input, signal),
        projectKnowledgeRead: async () => [{ id: 'theme', title: '主题', content: '轻量探索', updatedAt: '2026-11-24' }]
      }, 'fixture', undefined, true, undefined, undefined, undefined, undefined, undefined, 'diagnosis'))
      const listed = await child.list()
      const names = (listed.result as { tools: { name: string }[] }).tools.map(tool => tool.name)
      expect(names).toEqual(expect.arrayContaining(['modmind_specialist_file', 'modmind_modpack_discover', 'modmind_project_knowledge_read']))
      for (const tool of ['modmind_modpack_apply_plan', 'modmind_project_knowledge_save']) expect(names).not.toContain(tool)
      expect(read(await child.call('modmind_specialist_file', { operation: 'read', path: 'modmind.pack.json' }))).toMatchObject({ path: 'modmind.pack.json', text: expect.stringContaining('1.21.1') })
      const lock = read(await child.call('modmind_specialist_file', { operation: 'read', path: MODPACK_LOCK_FILE }))
      expect(JSON.parse(lock.text)).toMatchObject({ loader: 'fabric', mods: [] })
      expect((await child.call('modmind_specialist_file', { operation: 'write', path: 'modmind.pack.json', content: '{}' })).result).toHaveProperty('isError', true)
      expect(read(await child.call('modmind_project_knowledge_read', { operation: 'get', id: 'theme' }))).toMatchObject({ content: '轻量探索' })
      expect(read(await child.call('modmind_modpack_discover', { operation: 'search', queries: ['exploration'] }))).toMatchObject({
        target: { loader: 'fabric', minecraftVersion: '1.21.1' }, candidates: [{ projectId: 'example' }] })
      return { summary: 'Example 支持双方，兼容 1.21.1 Fabric，建议安装 v1。' }
    })
    const owner = () => new WorkbenchSpecialists(root, 'chat', 'turn', 'fixture', skills, new AbortController().signal, worker, vi.fn())
    const specialists = owner()
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project),
      workflowDelegate: input => specialists.call(input),
      modpackApplyOptimizationProfile: async () => ({ success: true }),
      modpackPlan: input => planModpack(registry, project, { required: input.required as string[] }), modpackApplyPlan: input => applyModpackPlan(registry, project, input as unknown as Awaited<ReturnType<typeof planModpack>>) })
    const { call } = await connect(bridge)
    const plan = read(await call('modmind_modpack_plan', { required: ['Example'] }))
    expect(plan.success, JSON.stringify(plan)).toBe(true)
    expect(plan.required).toHaveLength(1)
    expect(worker).not.toHaveBeenCalled()
    const assignedResearch = read(await call('modmind_workflow_delegate', { operation: 'start', key: 'compatibility',
      skill: 'diagnosis', request: '核对 Fabric 兼容性', acceptance: '提供可安装版本', inputs: ['modmind.pack.json', MODPACK_LOCK_FILE] }))
    const taskId = assignedResearch.taskId
    expect(read(await call('modmind_modpack_apply_optimization_profile', { profileId: 'lightweight' }))).toEqual({ success: true })
    const receipt = read(await call('modmind_workflow_delegate', { operation: 'get', taskId }))
    expect(receipt, receipt.error).toMatchObject({ status: 'completed', summary: expect.stringContaining('v1') })
    const applied = await call('modmind_modpack_apply_plan', { plan })
    expect(applied.result, JSON.stringify(applied.result)).not.toMatchObject({ isError: true })
    expect((await readModpackLock(project)).mods).toHaveLength(1)
    expect((await auditModpackLock(project)).success).toBe(true)
    await specialists.close()
    const restored = owner()
    await restored.restoreTurn()
    expect(await restored.call({ operation: 'get', taskId })).toMatchObject({ status: 'completed', summary: expect.stringContaining('v1') })
    expect(worker).toHaveBeenCalledOnce()
    await restored.close()

    const recipe = 'overrides/kubejs/server_scripts/exploration.js'
    const received = vi.fn(async (_message: string) => {})
    let proceed!: () => void
    const instruction = new Promise<void>(resolve => { proceed = resolve })
    const author = new WorkbenchSpecialists(root, 'chat', 'edit', 'fixture', skills, new AbortController().signal, async (order, stage, signal) => {
      const release = order.bindInput!(received)
      try { await instruction } finally { release() }
      const scope = { ...project, path: stage }
      const child = await connect(new ModMindBridge(scope, { ...stubBridgeHandlers(scope), workspaceContext: '整合包脚本制作',
        specialistFile: input => specialistFile(order, stage, input, signal, undefined, project) }, 'fixture'))
      const script = 'ServerEvents.recipes(event => event.remove({ id: "pack:obsolete" }))'
      const saved = read(await child.call('modmind_specialist_file', { operation: 'write', path: recipe, content: script }))
      expect(saved).toMatchObject({ location: 'project', saved: true })
      expect(await fs.readFile(path.join(root, recipe), 'utf8')).toBe(script)
      expect(read(await child.call('modmind_specialist_file', { operation: 'read', path: recipe }))).toMatchObject({ text: script })
      expect((await child.call('modmind_specialist_file', { operation: 'write', path: 'modmind.pack.json', content: '{}' })).result).toHaveProperty('isError', true)
      return { summary: '脚本已写入真实项目并回读。' }
    }, vi.fn())
    const parent = await connect(new ModMindBridge(project, { ...stubBridgeHandlers(project), workflowDelegate: input => author.call(input) }))
    const assigned = read(await parent.call('modmind_workflow_delegate', { operation: 'batch', orders: [{ key: 'quest-script', skill: skills[0],
      request: '编写 KubeJS 脚本', acceptance: '保存并回读', inputs: ['modmind.pack.json'], outputs: [recipe] }] }))
    expect(assigned[0].fileMode).toBe('project')
    try {
      const note = read(await parent.call('modmind_workflow_delegate', { operation: 'message', taskId: assigned[0].taskId, message: '保留原配方编号' }))
      expect(['received', 'pending']).toContain(note.message.status)
      await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.stringContaining('保留原配方编号')))
    } finally { proceed() }
    const result = read(await parent.call('modmind_workflow_delegate', { operation: 'get', taskId: assigned[0].taskId }))
    expect(result, result.error).toMatchObject({ status: 'completed', files: [recipe], messages: [{ status: 'received' }] })
    await author.close()
  })

  it.each([false, true])('collects individual specialist receipts over stdio (standalone=%s)', async standalone => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-coordinator-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { path: root, name: 'Skills', kind: 'mod', namespace: 'skills', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
    await fs.mkdir(path.join(root, 'src'))
    await fs.writeFile(path.join(root, 'src', 'settings.txt'), 'cooldown=5')
    const skills = ['minecraft-mod-development', 'minecraft-content-assets']
    const worker = vi.fn<ConstructorParameters<typeof WorkbenchSpecialists>[6]>(async (order, stage, signal) => {
      const access = (operation: string, file: string, content?: string) => specialistFile(order, stage, { operation, path: file, content }, signal, undefined, project)
      expect(await access('list-source', 'src')).toMatchObject({ entries: [{ path: 'src/settings.txt' }] })
      expect(await access('read', 'src/settings.txt')).toMatchObject({ text: 'cooldown=5' })
      await expect(access('read', 'src/../outside.txt')).rejects.toThrow()
      await expect(access('write', 'src/settings.txt', 'bad')).rejects.toThrow()
      if (order.skill === 'diagnosis') return { summary: '待补分发清单', draftOnly: true }
      await access('write', order.outputs[0], JSON.stringify({ skill: order.skill }))
      return { summary: '已按约定交付' }
    })
    const specialists = new WorkbenchSpecialists(root, 'chat', 'turn', 'fixture', skills, new AbortController().signal, worker, vi.fn())
    const applyEdits = vi.fn(async () => ({ saved: 1 }))
    const handlers = { ...stubBridgeHandlers(project), applyEdits, workflowDelegate: (input: Record<string, unknown>) => specialists.call(input) }
    const bridge = new ModMindBridge(project, handlers)
    bridges.push(bridge)
    try {
      const { mcpConfigPath } = await bridge.start()
      await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const args = standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : config.args
      const child = spawn(config.command, args, { env: { ...process.env, ...config.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe'] })
      children.push(child)
      let id = 0
      const call = (name: string, args: Record<string, unknown>) => rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
      const assign = (skill: string, sourceDirectory = 'src') => call('modmind_workflow_delegate', { operation: 'start', key: skill, skill, request: '查阅冷却设置并制作', acceptance: '交回约定的 JSON', sourceDirectory, inputs: [], outputs: [skill + '.json'] })
      const direct = [{ path: 'direct.json', newText: '{}' }]
      expect((await call('modmind_apply_edits', { edits: direct })).result).not.toMatchObject({ isError: true })
      expect(applyEdits).toHaveBeenCalledWith(direct)
      expect((await assign(skills[0], '.')).result).toMatchObject({ isError: true })
      const read = (reply: Awaited<ReturnType<typeof call>>) => JSON.parse((reply.result as { content: { text: string }[] }).content[0].text)
      const investigation = read(await call('modmind_workflow_delegate', { operation: 'start', key: 'check', skill: 'diagnosis',
        request: '调查兼容性', acceptance: '返回当前证据和缺少的材料', sourceDirectory: 'src', inputs: [], outputs: [] }))
      const info = read(await call('modmind_workflow_delegate', { operation: 'get', taskId: investigation.taskId }))
      expect(info).toMatchObject({ status: 'completed', summary: '待补分发清单', files: [] })
      expect(specialists.delivery('继续安装')).toBe('继续安装')
      for (const skill of skills) {
        const assignment = read(await assign(skill))
        const receipt = read(await call('modmind_workflow_delegate', { operation: 'get', taskId: assignment.taskId }))
        expect(receipt).toMatchObject({ status: 'completed', files: [skill + '.json'] })
      }
      await assign(skills[0])
      expect(worker).toHaveBeenCalledTimes(3)
      for (const skill of skills) expect(JSON.parse(await fs.readFile(path.join(root, skill + '.json'), 'utf8'))).toEqual({ skill })
    } finally { await specialists.close() }
  })

  it('creates a draft and keeps research and engineering on the same live bridge', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-guided-bridge-')); temporaryRoots.push(root)
    const project = await createDraftProject(root, '按推荐的配置来')
    const projectSetup = vi.fn(async (input: Record<string, unknown>) => {
      const ready = await initializeDraftProject(project.path, {
        suggestNamespace: async () => '{"namespace":"recommended_project"}',
        resolve: async () => ({ loader: 'fabric', minecraftVersion: '1.21.1', loaderVersion: '0.16.14', javaVersion: 21, channel: 'release', supportTier: 'stable', notes: [] }),
        scaffold: async target => { await fs.writeFile(path.join(target.path, 'build.gradle'), '// scaffold') }
      }, input as { kind: 'mod'; loader: 'fabric'; minecraftVersion: string })
      Object.assign(project, ready); delete project.draft
      return { project }
    })
    const delegate = vi.fn(async () => ({ taskId: 'fixture-receipt' }))
    const handlers = { ...stubBridgeHandlers(project), projectSetup, workflowDelegate: delegate,
      research: async () => ({}), projectKnowledgeRead: async () => [], playerTest: async () => ({}), get projectInfo() { return { ...project } } }
    for (const readOnly of [true, false]) {
      const bridge = new ModMindBridge(project, handlers, 'test', path.resolve('resources/codex-skills'), readOnly, readOnly ? 'discussion' : 'beginner')
      bridges.push(bridge)
      const { mcpConfigPath, contextPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const names = (listed.result as { tools: { name: string }[] }).tools.map(tool => tool.name)
      expect(names).toContain(MCP_PROBE_TOOL)
      const probe = await rpc(child, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: MCP_PROBE_TOOL, arguments: {} } })
      expect(JSON.stringify(probe)).toContain(MCP_PROBE_MARKER)
      expect(diagnosticJournal.snapshot().some(event => event.operation === 'mcp-bridge' && event.phase === 'probe'
        && (event.data as { bridgeId?: string; callerPhase?: string })?.bridgeId === bridge.diagnosticId
        && (event.data as { callerPhase?: string })?.callerPhase === 'host-preflight')).toBe(true)
      bridge.markAgentTurnStarted()
      await rpc(child, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: MCP_PROBE_TOOL, arguments: {} } })
      expect(bridge.agentProbeCalls).toBe(1)
      expect(diagnosticJournal.snapshot().some(event => event.operation === 'mcp-bridge' && event.phase === 'probe'
        && (event.data as { bridgeId?: string; callerPhase?: string })?.bridgeId === bridge.diagnosticId
        && (event.data as { callerPhase?: string })?.callerPhase === 'agent-turn')).toBe(true)
      for (const name of ['modmind_project_setup', 'modmind_research', 'modmind_web_search', 'modmind_project_knowledge_read', 'modmind_build_project', 'modmind_test_session', 'modmind_blockbench_actions']) expect(names).toContain(name)
      const result = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_project_setup', arguments: { kind: 'mod', loader: 'fabric', minecraftVersion: '1.21.1' } } })
      if (readOnly) {
        expect(JSON.stringify(result)).toContain('只读')
        expect(projectSetup).not.toHaveBeenCalled()
        continue
      }
      expect(JSON.stringify(result)).toContain('1.21.1')
      expect(projectSetup).toHaveBeenCalledTimes(1)
      const setup = JSON.parse((result.result as {content:{text:string}[]}).content[0].text)
      expect(setup.skill).toBeUndefined()
      const skillRead = (id: number, path: string) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_read_project_file', arguments: { path } } })
      expect(JSON.stringify(await skillRead(80, 'skill:AGENTS.md'))).toContain('- minecraft-build-repair：')
      expect(JSON.stringify(await skillRead(81, 'skill:minecraft-build-repair/SKILL.md'))).toContain('name: minecraft-build-repair')
      expect(JSON.stringify(await skillRead(83, 'skill:modmind-mcp-troubleshooting/SKILL.md'))).toContain(MCP_PROBE_MARKER)
      expect((await skillRead(82, 'skill:modmind-inspiration/SKILL.md')).result).toHaveProperty('isError', true)
      const afterSetup = await rpc(child, { jsonrpc: '2.0', id: 8, method: 'tools/list' })
      const tools = (afterSetup.result as { tools: { name: string }[] }).tools.map(tool => tool.name)
      expect(tools).toContain('modmind_apply_edits')
      expect(tools).toContain('modmind_blockbench_actions')
      expect(tools).toContain('modmind_workflow_delegate')
      expect(tools).toContain('modmind_build_project')
      const write = await rpc(child, { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'modmind_apply_edits', arguments: { edits: [{ path: 'direct.json', newText: '{}' }] } } })
      expect(write.result).not.toMatchObject({ isError: true })
      const assigned = await rpc(child, { jsonrpc:'2.0', id:7, method:'tools/call', params:{name:'modmind_workflow_delegate', arguments:{operation:'start', skill:'modmind-blockbench-modeling'}} })
      expect(JSON.stringify(assigned)).toContain('fixture-receipt')
      expect(delegate).toHaveBeenCalledOnce()
      const info = await rpc(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'modmind_project_info', arguments: {} } })
      expect(JSON.stringify(info)).toContain('1.21.1')
      expect(JSON.stringify(info)).toContain('recommended_project')
      expect(JSON.stringify(info)).not.toContain('draft')
      expect(await fs.readFile(contextPath, 'utf8')).toContain('Target version: 1.21.1')
      expect(await fs.readFile(contextPath, 'utf8')).not.toContain('conversation-only draft')
    }
  }, 15000)

  it('exposes query-only tools and no captcha or download action', () => {
    expect(MCP_SERVER_SOURCE).toContain("'dev.modmind/source-fingerprint'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_mcmod_search'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_mcmod_files'")
    expect(MCP_SERVER_SOURCE).not.toMatch(/name:'modmind_mcmod_(?:download|captcha|submit)/)
    expect(MCP_SERVER_SOURCE).not.toMatch(/mcmod_(?:download|captcha|submit):/)
  })
})

describe('modpack migration MCP boundary', () => {
  it('exposes the same scan, apply, history, and undo commands used by the manual workspace', () => {
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_modpack_migration_targets'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_modpack_migration_preview'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_modpack_migration_apply'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_modpack_migration_history'")
    expect(MCP_SERVER_SOURCE).toContain("name:'modmind_modpack_migration_undo'")
    expect(isReadOnlyActionDenied('modpack_migration_apply')).toBe(true)
    expect(isReadOnlyActionDenied('modpack_migration_undo')).toBe(true)
    expect(isReadOnlyActionDenied('modpack_migration_preview')).toBe(false)
  })
})

describe('advanced Blockbench MCP boundary', () => {
  it('exposes editable mesh, reference, visual review, candidate, and history tools', () => {
    for (const name of [
      'modmind_asset_compile_advanced', 'modmind_asset_preview_advanced', 'modmind_asset_apply_advanced',
      'modmind_asset_compile_reference', 'modmind_asset_preview_reference', 'modmind_asset_apply_reference',
      'modmind_asset_visual_review', 'modmind_blockbench_history', 'modmind_blockbench_checkpoint',
      'modmind_blockbench_restore_history'
    ]) expect(MCP_SERVER_SOURCE).toContain(`name:'${name}'`)
    for (const action of ['add-mesh', 'update-mesh', 'paint-texture', 'auto-unwrap-mesh', 'add-armature', 'set-vertex-weights', 'add-ik-target']) {
      expect(MCP_SERVER_SOURCE).toContain(`const:'${action}'`)
    }
    expect(isReadOnlyActionDenied('asset_apply_advanced')).toBe(true)
    expect(isReadOnlyActionDenied('asset_apply_reference')).toBe(true)
    expect(isReadOnlyActionDenied('blockbench_restore_history')).toBe(true)
  })
})

describe('platform-specific Agent context', () => {
  it('keeps NetEase work on the local Python Mod SDK project structure', () => {
    const context = externalAgentContextText({
      name: 'NetEase UI', path: 'C:/projects/netease-ui', loader: 'netease-mobile',
      minecraftVersion: '3.8', namespace: 'netease_ui', createdAt: new Date().toISOString()
    })
    expect(context).toContain('behavior_pack/modMain.py')
    expect(context).toContain('clientSystem.py')
    expect(context).toContain('serverSystem.py')
    expect(context).toContain('Never run Gradle')
    expect(context).toContain('Do not spend the first turn scraping the web')
    expect(context).toContain('official NetEase developer workbench')
  })
})

afterEach(async () => {
  setNetworkProxy('')
  clearExternalAgentFailureCircuits()
  for (const child of children.splice(0)) child.kill()
  await Promise.all(bridges.splice(0).map((bridge) => bridge.stop()))
  await Promise.all(temporaryRoots.splice(0).map((root) => fs.rm(root, {recursive: true, force: true, maxRetries: 5, retryDelay: 150})))
})

async function rpc(child: ChildProcessWithoutNullStreams, request: Record<string, unknown>): Promise<Record<string, unknown>> {
  return await new Promise((resolve, reject) => {
    let stderr = ''
    // tools/list payloads exceed the 64 KiB pipe chunk size, so responses must
    // be reassembled across chunks before a full line can be parsed.
    let buffer = ''
    const cleanup = (): void => {
      child.stdout.off('data', onData)
      child.stderr.off('data', onError)
      child.off('close', onClose)
    }
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      const newline = buffer.indexOf('\n')
      if (newline === -1) return
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      if (!line) return
      cleanup()
      try { resolve(JSON.parse(line) as Record<string, unknown>) } catch (error) { reject(error) }
    }
    const onError = (chunk: Buffer): void => { stderr += chunk.toString('utf8') }
    const onClose = (code: number | null): void => {
      cleanup()
      reject(new Error(`MCP process exited with ${code}: ${stderr}`))
    }
    child.stdout.on('data', onData)
    child.stderr.on('data', onError)
    child.once('close', onClose)
    child.stdin.write(`${JSON.stringify(request)}\n`)
  })
}

function stubBridgeHandlers(project: ProjectInfo): ExternalAgentBridgeHandlers {
  return {
    projectInfo: {name: project.name},
    projectFiles: async () => ({files: [], truncated: false}),
    setIntent: async () => ({}),
    applyEdits: async () => ({}),
    updateTodo: async () => ({}),
    mappingsSearch: async () => ({}),
    mappingsClass: async () => ({}),
    dependencySearch: async () => ({}),
    dependencyInstall: async () => ({}),
    contentValidate: async () => ({}),
    testMatrix: async () => ({}),
    releasePreflight: async () => ({}),
    build: async () => ({}),
    testMinecraft: async () => ({}),
    blockbenchActions: async () => ({}),
    runtimeState: async () => ({})
  }
}

describe('user Skills MCP workflow', () => {
  it('discovers and reads turn snapshots through MCP, enforcing enabled skills, resource paths and read-only scope', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-user-skills-mcp-')); temporaryRoots.push(root)
    const store = new UserSkillStore(path.join(root, 'store'))
    const source = path.join(root, 'source')
    const content = '---\nname: custom-workflow\ndescription: Use for the custom task.\n---\n\nORIGINAL_SKILL_BODY\n'
    await fs.mkdir(path.join(source, 'references'), { recursive: true })
    await fs.writeFile(path.join(source, 'SKILL.md'), content)
    await fs.writeFile(path.join(source, 'references', 'guide.md'), 'REFERENCE_EVIDENCE')
    const saved = await store.import(source)
    await store.save({ content: content.replace('custom-workflow', 'disabled-workflow') })
    await store.setEnabled('disabled-workflow', false)
    let nextBody = 'ORIGINAL_SKILL_BODY'
    for (const [index, readOnly] of [false, false, true].entries()) {
      const project = { name: `Skills-${index}`, path: path.join(root, `project-${index}`), loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'skills', createdAt: '' } as ProjectInfo
      const bridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, readOnly, `turn-${index}`, undefined, undefined, undefined, store)
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const names = (listed.result as { tools: { name: string }[] }).tools.map(tool => tool.name)
      expect(names.includes('modmind_user_skills')).toBe(!readOnly)
      let id = 2
      const call = (input: Record<string, unknown>) => rpc(child, { jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name: 'modmind_user_skills', arguments: input } })
      const resultOf = (response: Record<string, unknown>): { isError?: boolean; content: { text: string }[] } => response.result as { isError?: boolean; content: { text: string }[] }
      const list = resultOf(await call({ operation: 'list' }))
      if (readOnly) { expect(list.isError).toBe(true); continue }
      const catalog = JSON.parse(list.content[0].text).skills
      expect(catalog.map((skill: { name: string }) => skill.name)).toEqual(['custom-workflow'])
      expect(catalog[0].path).toContain(`project-${index}`)
      expect(bridge.userSkillPrompt()).toContain('modmind_user_skills list')
      expect(bridge.userSkillPrompt()).not.toContain('custom-workflow')
      expect(bridge.userSkillPrompt()).not.toContain(nextBody)
      if (index === 0) await store.save({ name: saved.name, revision: saved.revision, content: content.replace('ORIGINAL_SKILL_BODY', 'UPDATED_SKILL_BODY') })
      const read = resultOf(await call({ operation: 'read', name: saved.name }))
      expect(JSON.parse(read.content[0].text).content).toContain(nextBody)
      const resource = resultOf(await call({ operation: 'read', name: saved.name, path: 'references/guide.md' }))
      expect(JSON.parse(resource.content[0].text).content).toBe('REFERENCE_EVIDENCE')
      for (const input of [{ operation: 'read', name: 'disabled-workflow' }, { operation: 'read', name: saved.name, path: '../../outside' }, { operation: 'remove', name: saved.name }, { operation: 'list', unexpected: true }]) {
        expect(resultOf(await call(input)).isError).toBe(true)
      }
      nextBody = 'UPDATED_SKILL_BODY'
    }
  }, 20_000)
})

describe('quota model MCP workflow', () => {
  it('refreshes website catalogs through stdio without switching routes and enforces review, input and project boundaries', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-route-discovery-mcp-')); temporaryRoots.push(root)
    const project = { name: 'Discovery', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'discovery', createdAt: '' } as ProjectInfo
    const f = providerFixture('secondary')
    const original = f.owner().sync.connections.find(c => c.kind === 'paid')!.group
    f.groups.push({ id: original }, { id: 'Kimi' })
    f.modelsByGroup.Kimi = [{ id: 'kimi-k3' }]
    f.providers.push({ account: 'ls', kind: 'paid', label: 'LS', groups: [{ id: '74' }] })
    f.modelsByGroup['74'] = [{ id: 'glm-5.3' }]
    const preferences = { ...f.preferences() }
    let approved = true, projectCurrent = true
    const scan = vi.fn(async () => {
      if (!projectCurrent) throw new Error('项目已切换')
      return f.service.discoverModels()
    })
    const start = async (readOnly: boolean) => {
      const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), quotaModelsDiscover: scan, quotaModelsRead: force => f.restart().catalog(force),
        reviewAction: async () => ({ approved, complete: true, dangerousOperations: [], risk: 'low', feedback: approved ? '' : 'user denied' })
      }, 'test', undefined, readOnly, `discovery-${readOnly}`)
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      return child
    }
    const child = await start(false)
    const call = (id: number, args: object = {}) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_discover_quota_models', arguments: args } })
    const inventory = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tool = (inventory.result as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> }).tools.find(t => t.name === 'modmind_discover_quota_models')!
    expect(tool.annotations.readOnlyHint).toBe(false)
    expect(JSON.stringify(await call(2, { account: 'ls' }))).toMatch(/error|参数/)
    expect(scan).not.toHaveBeenCalled()
    const discovered = await call(3)
    expect((discovered.result as { isError?: boolean }).isError).not.toBe(true)
    expect(JSON.stringify(discovered)).toContain('kimi-k3')
    const catalog = JSON.parse((discovered.result as { content: { text: string }[] }).content[0].text)
    expect(catalog.models).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'kimi-k3', account: 'secondary', group: 'Kimi', billing: 'quota' }),
      expect.objectContaining({ id: 'glm-5.3', account: 'ls', group: '74', billing: 'quota' }),
      expect.objectContaining({ id: 'qwen3.8-flash', account: 'trial:two', billing: 'free' })
    ]))
    expect(JSON.stringify(discovered)).not.toMatch(/paid-secret|free-secret|session-secret/)
    expect(f.owner().sync.connections.find(c => c.kind === 'paid')).toMatchObject({ account: 'secondary', group: original })
    expect(f.preferences()).toEqual(preferences)
    const posts = f.network.filter(r => r.url.endsWith('/group') && r.init?.method === 'POST')
    expect(posts).toHaveLength(0)
    const crossRead = f.network.find(r => r.url.includes('/api/device/models?account=ls'))!
    expect(new Headers(crossRead.init?.headers).get('Authorization')).toBe('Bearer session-secret')
    f.modelsByGroup[original!] = [{ id: 'gpt-6.1-sol' }, { id: 'key-supplement-model' }]
    const retained = await rpc(child, { jsonrpc: '2.0', id: 30, method: 'tools/call', params: { name: 'modmind_list_quota_models', arguments: { refresh: true } } })
    const retainedCatalog = JSON.parse((retained.result as { content: { text: string }[] }).content[0].text)
    expect(retainedCatalog.models.map((model: { id: string }) => model.id)).toEqual(expect.arrayContaining(['gpt-6.1-sol', 'kimi-k3', 'glm-5.3', 'key-supplement-model']))
    expect(f.network.filter(r => r.url.endsWith('/group') && r.init?.method === 'POST')).toHaveLength(posts.length)
    expect(JSON.stringify(retained)).not.toMatch(/paid-secret|free-secret|session-secret/)
    approved = false
    expect(JSON.stringify(await call(4))).toMatch(/error|denied|拒绝/)
    expect(scan).toHaveBeenCalledTimes(1)
    approved = true; projectCurrent = false
    expect(JSON.stringify(await call(5))).toContain('项目已切换')
    expect(f.network.filter(r => r.url.endsWith('/group') && r.init?.method === 'POST')).toHaveLength(posts.length)
    const readonly = await start(true)
    const denied = await rpc(readonly, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'modmind_discover_quota_models', arguments: {} } })
    expect(JSON.stringify(denied)).toMatch(/error|read.only|只读/i)
    expect(scan).toHaveBeenCalledTimes(2)
  }, 20_000)

  it.each(['secondary', 'ls'])('uses v2 scope and %s account through actual MCP stdio and reads exact bindings back without secrets',async(paidAccount)=>{
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-providers-mcp-'));temporaryRoots.push(root)
    const project={name:'Providers',path:root,loader:'fabric',minecraftVersion:'1.21.1',namespace:'providers',createdAt:''} as ProjectInfo
    const f=providerFixture(paidAccount)
    const bridge=new ModMindBridge(project,{...stubBridgeHandlers(project),reviewAction:async()=>({approved:true,complete:true,dangerousOperations:[],risk:'low',feedback:''}),quotaModelsRead:force=>f.service.catalog(force),quotaModelSelect:(model,selection)=>f.service.select(model,selection??{})},'test',undefined,false,'providers-v2')
    bridges.push(bridge);const {mcpConfigPath}=await bridge.start();await bridge.writeMcpConfig(mcpConfigPath)
    const config=JSON.parse(await fs.readFile(mcpConfigPath,'utf8')).mcpServers.modmind
    const child=spawn(config.command,config.args,{env:{...process.env,...config.env},stdio:['pipe','pipe','pipe']});children.push(child)
    const call=(id:number,name:string,args:object)=>rpc(child,{jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}})
    const changed=await call(1,'modmind_select_quota_model',{model:'qwen3.8-flash',billing:'free',account:'trial:two',scope:'inspiration'})
    expect(JSON.stringify(changed)).toContain('已选择')
    const after=await call(2,'modmind_list_quota_models',{})
    expect(JSON.stringify(after)).toContain('trial:two')
    expect(f.owner().sync.bindings?.inspiration).toMatchObject({model:'qwen3.8-flash',account:'trial:two'})
    expect(f.preferences().model).toBe('gpt-6-astra')
    expect(JSON.stringify(after)).not.toMatch(/paid-secret|free-secret|session-secret/)
    await call(3,'modmind_select_quota_model',{model:'gpt-6.1-sol',billing:'quota',account:paidAccount,scope:'settings'})
    expect(f.owner().sync.bindings).toEqual({});expect(f.preferences().model).toBe('gpt-6.1-sol')
    const selected=await call(4,'modmind_select_quota_model',{model:'gemini-3.8-flash',billing:'quota',account:paidAccount,group:'Gemini',scope:'workspace'})
    expect(JSON.stringify(selected)).toContain('已选择')
    const readBack=await call(5,'modmind_list_quota_models',{})
    expect(JSON.parse((readBack.result as {content:{text:string}[]}).content[0].text)).toMatchObject({bindings:{workspace:{model:'gemini-3.8-flash',group:'Gemini'}}})
    expect(f.owner().sync.bindings?.inspiration).toBeUndefined()
    expect(f.preferences().model).toBe('gpt-6.1-sol')
    const otherAccount = paidAccount === 'ls' ? 'secondary' : 'ls'
    f.providers.push({ account: otherAccount, kind: 'paid', label: '另一个供应商', groups: [{ id: '74', models: ['gemini-3.8-flash'] }] })
    f.modelsByGroup['74'] = [{ id: 'gemini-3.8-flash' }]
    const postsBefore = f.network.filter(r => r.init?.method === 'POST').length
    const switched = await call(6, 'modmind_select_quota_model', { model: 'gemini-3.8-flash', account: otherAccount, billing: 'quota', group: '74', scope: 'workspace' })
    expect(JSON.stringify(switched)).toContain('已选择')
    const crossPosts = f.network.filter(r => r.init?.method === 'POST').slice(postsBefore)
    expect(crossPosts).toHaveLength(1)
    expect(JSON.parse(String(crossPosts[0].init?.body))).toMatchObject({ account: otherAccount, group: '74', expectedAccount: paidAccount, expectedGroup: 'Gemini' })
    expect(new Headers(crossPosts[0].init?.headers).get('Authorization')).toBe('Bearer session-secret')
    expect(f.owner().sync.connections.find(c => c.kind === 'paid')).toMatchObject({ account: otherAccount, group: '74' })
    const crossRead = await call(7, 'modmind_list_quota_models', {})
    expect(JSON.parse((crossRead.result as {content:{text:string}[]}).content[0].text)).toMatchObject({bindings:{workspace:{model:'gemini-3.8-flash',account:otherAccount,group:'74',billing:'quota'}}})
    await expect(f.service.resolve({model:'gemini-3.8-flash',account:paidAccount,group:'Gemini',billing:'quota',reasoningLevel:'medium'})).rejects.toThrow('已移除')
    f.flags.busy = true
    const busyPosts = f.network.filter(r => r.init?.method === 'POST').length
    expect(JSON.stringify(await call(10, 'modmind_select_quota_model', { model: 'gemini-3.8-flash', account: paidAccount, billing: 'quota', group: 'Gemini', scope: 'workspace' }))).toContain('正在运行')
    const freeWhileBusy = await call(11, 'modmind_select_quota_model', { model: 'qwen3.8-flash', account: 'trial:two', billing: 'free', scope: 'inspiration' })
    expect(JSON.stringify(freeWhileBusy)).toContain('已选择')
    expect(f.owner().sync.bindings?.inspiration).toMatchObject({ model: 'qwen3.8-flash', account: 'trial:two', billing: 'free' })
    expect(f.owner().sync.connections.find(c => c.kind === 'paid')).toMatchObject({ account: otherAccount, group: '74' })
    expect(JSON.stringify(await call(12, 'modmind_select_quota_model', { model: 'qwen3.8-flash', account: 'trial:missing', billing: 'free', scope: 'inspiration' }))).toContain('尚未同步')
    expect(f.network.filter(r => r.init?.method === 'POST')).toHaveLength(busyPosts)
    expect(JSON.stringify(await call(8, 'modmind_list_quota_models', {}))).not.toMatch(/paid-secret|free-secret|session-secret|target-paid-secret/)
    const inventory = await rpc(child, { jsonrpc: '2.0', id: 9, method: 'tools/list' })
    const tool = (inventory.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, { pattern?: string }> } }> }).tools.find(tool => tool.name === 'modmind_select_quota_model')!
    expect(tool.inputSchema.properties.group).toBeDefined()
    expect(new RegExp(tool.inputSchema.properties.account.pattern!).test('ls')).toBe(true)
    const retained = structuredClone(f.owner().sync)
    f.flags.next = { ...retained, selectionRevision: retained.selectionRevision + 1,
      connections: retained.connections.filter(connection => connection.account !== 'trial:one') }
    const imports = f.network.filter(request => request.url.includes('credentials=1')).length
    f.tick(120_000)
    const localCatalog = await call(13, 'modmind_list_quota_models', {})
    expect(JSON.stringify(localCatalog)).toContain('trial:one')
    expect(f.owner().sync).toEqual(retained)
    expect(f.network.filter(request => request.url.includes('credentials=1'))).toHaveLength(imports)
    await call(14, 'modmind_list_quota_models', { refresh: true })
    expect(f.owner().sync.connections.some(connection => connection.account === 'trial:one')).toBe(false)
    expect(f.owner().sync.bindings).toEqual(retained.bindings)
  },20000)
  it('discovers, selects and reads back through stdio and the real routing service, respecting read-only and review', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-quota-mcp-')); temporaryRoots.push(root)
    const project = { name: 'Quota routing', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'quota_test', createdAt: '' } as ProjectInfo
    const fixture = routingFixture()
    let approved = true, projectCurrent = true
    const review = vi.fn(async () => ({ approved, complete: true, dangerousOperations: [], risk: 'low' as const, feedback: approved ? '' : 'user denied' }))
    const handlers: ExternalAgentBridgeHandlers = { ...stubBridgeHandlers(project), reviewAction: review,
      quotaModelsRead: force => fixture.router.catalog(force),
      quotaModelSelect: (model, selection) => { if (!projectCurrent) throw new Error('项目已切换'); return fixture.router.select(model, selection) } }
    const start = async (readOnly: boolean) => {
      const bridge = new ModMindBridge(project, handlers, 'test', undefined, readOnly, readOnly ? 'quota-readonly' : 'quota-write')
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      return child
    }
    const child = await start(false)
    const call = (id: number, name: string, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' }))).toContain('modmind_select_quota_model')
    const before = await call(2, 'modmind_list_quota_models', {})
    expect(JSON.stringify(before)).toContain('gpt-5.6-sol')
    expect(JSON.parse((before.result as { content: { text: string }[] }).content[0].text)).toMatchObject({ models: expect.arrayContaining([expect.objectContaining({ id: 'kimi-k3', noCache: true })]) })
    expect(JSON.stringify(before)).not.toContain('key-before')
    const changed = await call(3, 'modmind_select_quota_model', { model: 'kimi-k3' })
    expect(JSON.stringify(changed)).toContain('已切换到 Kimi K3')
    const after = await call(4, 'modmind_list_quota_models', { refresh: true })
    expect(JSON.parse((after.result as { content: { text: string }[] }).content[0].text)).toMatchObject({ currentModel: 'kimi-k3', currentRoute: { group: 'Kimi' } })
    expect(review).toHaveBeenCalledWith('select_quota_model', { model: 'kimi-k3' })
    expect(fixture.log.filter(s => s === 'route-post')).toHaveLength(1)
    expect(JSON.stringify(await call(5, 'modmind_select_quota_model', { model: 42 }))).toMatch(/error|有效|invalid/i)
    projectCurrent = false
    expect(JSON.stringify(await call(6, 'modmind_select_quota_model', { model: 'gpt-6-astra' }))).toContain('项目已切换')
    projectCurrent = true; approved = false
    expect(JSON.stringify(await call(7, 'modmind_select_quota_model', { model: 'gpt-6-astra' }))).toContain('denied')
    const readonly = await start(true)
    const denied = await rpc(readonly, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'modmind_select_quota_model', arguments: { model: 'gpt-6-astra' } } })
    expect(JSON.stringify(denied)).toContain('只读')
    expect(fixture.preferences().model).toBe('kimi-k3')
    approved = true
    const free = await call(9, 'modmind_select_quota_model', { model: 'deepseek-v4.1-flash', billing: 'free' })
    expect(JSON.parse((free.result as { content: { text: string }[] }).content[0].text)).toMatchObject({ status: 'error', message: expect.stringContaining('已同步') })
    expect(fixture.log.filter(s => s === 'route-post')).toHaveLength(1)
    const freeRead = await call(10, 'modmind_list_quota_models', { refresh: true })
    expect(JSON.parse((freeRead.result as { content: {text: string}[] }).content[0].text)).toMatchObject({currentModel:'kimi-k3',billing:'quota',currentRoute:{group:'Kimi'}})
    expect(fixture.preferences().model).toBe('kimi-k3')
    expect(JSON.stringify(await call(11,'modmind_select_quota_model',{model:'kimi-k3',billing:'free',account:'primary'}))).toMatch(/error|无效|invalid/i)
  }, 20000)
})

describe('agent stream failure extraction', () => {
  it.each(['httpConnectionFailed', 'responseStreamConnectionFailed', 'responseStreamDisconnected', 'responseTooManyFailedAttempts'])(
    'uses structured %s even when the message has no recognized wording', (type) => {
      expect(classifyAgentStreamFailure('请求未完成', { [type]: { httpStatusCode: null } }).transient).toBe(true)
      expect(classifyAgentStreamFailure('请求未完成', { [type]: { httpStatusCode: 503 } })).toMatchObject({ transient: true, status: 503 })
      expect(classifyAgentStreamFailure('stream disconnected', { [type]: { httpStatusCode: 401 } })).toMatchObject({ transient: false, kind: 'auth' })
      expect(classifyAgentStreamFailure('Reconnecting... 1/5', { [type]: { httpStatusCode: 413 } })).toMatchObject({
        status: 413, transient: false, kind: 'invalid-request', reason: expect.stringContaining('请求内容过大')
      })
    }
  )
  it.each(['serverOverloaded', 'internalServerError', 'rateLimitExceeded'])(
    'retries structured %s without an HTTP code in the message', (type) => {
      expect(classifyAgentStreamFailure('暂不可用', type).transient).toBe(true)
    }
  )
  it.each(['contextWindowExceeded', 'sessionBudgetExceeded', 'usageLimitExceeded', 'cyberPolicy', 'misalignmentPolicyViolation', 'threadRollbackFailed', 'sandboxError', 'activeTurnNotSteerable', 'unauthorized', 'badRequest'])(
    'does not turn structured %s into a network retry', (type) => {
      expect(classifyAgentStreamFailure('429 Too Many Requests; stream disconnected', type).transient).toBe(false)
    }
  )
  it('names an oversized prompt together with the capacity the provider stated', () => {
    expect(classifyAgentStreamFailure("this model's maximum context length is 65536 tokens", { contextWindowExceeded: {} }))
      .toMatchObject({ status: null, transient: false, kind: 'context-window' })
    expect(classifyAgentStreamFailure('maximum context length is 65536 tokens').reason).toContain('65,536')
    expect(classifyAgentStreamFailure('maximum context length is 65536 tokens').reason).toContain('上下文窗口')
    expect(classifyAgentStreamFailure('prompt is too long for this model').reason).toContain('上下文窗口')
    // Real managed Codex 0.154.0 wraps the provider body in a JSON string and
    // only labels it "other", so the wording fallback is what catches it in production.
    const forwarded = JSON.stringify({ error: { message: "this model's maximum context length is 65536 tokens", type: 'invalid_request_error', code: 'context_length_exceeded' } })
    expect(classifyAgentStreamFailure(forwarded, 'other')).toMatchObject({ status: null, transient: false, kind: 'context-window' })
    expect(classifyAgentStreamFailure(forwarded, 'other').reason).toContain('65,536')
  })
  it('keeps a plain rate limit away from the context-window path', () => {
    expect(classifyAgentStreamFailure('429 Too Many Requests').kind).toBe('rate-limit')
    expect(classifyAgentStreamFailure('too many tokens per minute', 'rateLimitExceeded').kind).toBe('rate-limit')
  })

  it('falls back to message classification for unknown structured errors', () => {
    expect(classifyAgentStreamFailure('socket hang up', 'other').transient).toBe(true)
    expect(classifyAgentStreamFailure('503 Service Unavailable', { futureError: {} }).transient).toBe(true)
  })
  it.each(['Reconnecting... 1/5', 'connection lost', 'socket hang up', 'ECONNREFUSED', 'EPIPE', 'EAI_AGAIN', 'Codex app-server turn/start 回执超时'])(
    'routes %s to connection recovery', (message) => {
      expect(classifyAgentStreamFailure(message)).toMatchObject({ transient: true, kind: 'connection' })
    }
  )

  it('reads the CLI-reported reason from both codex error event shapes', () => {
    expect(agentStreamFailureMessage({type: 'error', message: 'exceeded retry limit, last status: 429 Too Many Requests'}))
      .toBe('exceeded retry limit, last status: 429 Too Many Requests')
    expect(agentStreamFailureMessage({type: 'turn.failed', error: {message: 'exceeded retry limit, last status: 429 Too Many Requests'}}))
      .toBe('exceeded retry limit, last status: 429 Too Many Requests')
    expect(agentStreamFailureMessage({type: 'item.completed', item: {type: 'error'}})).toBe('')
    expect(agentStreamFailureMessage(null)).toBe('')
  })

  it('classifies transient provider failures for retry and request errors as permanent', () => {
    // 429/5xx are transient and retryable.
    for (const message of ['last status: 429 Too Many Requests', 'upstream returned 502', 'server error, status_code=500']) {
      const result = classifyAgentStreamFailure(message)
      expect(result.transient).toBe(true)
      expect(result.reason).toContain('暂时不可用')
    }
    // 400-class request failures fail fast with a short actionable reason.
    const invalid = classifyAgentStreamFailure('请求参数无效，请检查请求格式和参数(request id: 20260827014043304885208268d9d6yoZi5cow)')
    expect(invalid.transient).toBe(false)
    expect(invalid.reason).toContain('请求未被接受')
    expect(invalid.status).toBeNull()
    expect(invalid.reason).not.toContain('HTTP')
    const badRequest = classifyAgentStreamFailure('returned 400 Bad Request')
    expect(badRequest.transient).toBe(false)
    expect(badRequest.status).toBe(400)
    expect(classifyAgentStreamFailure('模型服务与当前 Agent 请求不兼容（415）').kind).toBe('invalid-request')
    expect(classifyAgentStreamFailure('401 Unauthorized').reason).toContain('更新 API Key')
    expect(classifyAgentStreamFailure(`{"error":{"message":"Invalid value: 'ultra'. Supported values are: 'none', 'minimal', 'low', 'medium', 'high', 'xhigh', and 'max'.","type":"invalid_request_error"}}`))
      .toMatchObject({ transient: false, kind: 'invalid-request', reason: '模型线路不支持 ultra 思考强度。请选择线路支持的档位后重试。' })
    expect(classifyAgentStreamFailure('401 Unauthorized: {"code":"API_KEY_DISABLED","message":"API key is disabled"}'))
      .toMatchObject({ status: 401, transient: false, kind: 'auth' })
    expect(classifyAgentStreamFailure('402 Payment Required').reason).toContain('额度不足')
    expect(classifyAgentStreamFailure('404 Not Found').reason).toContain('重新扫描模型')
    // Dropped connections retry; digits inside request ids never look like statuses.
    expect(classifyAgentStreamFailure('stream disconnected before completion').transient).toBe(true)
    const idNoise = classifyAgentStreamFailure('超时 (request id: 20260827014043304885208268d9d6yoZi5cow)')
    expect(idNoise.status).toBeNull()
    expect(idNoise.transient).toBe(false)
  })

  it.each([
    'unexpected status 413 Payload Too Large: <html><h1>413 Request Entity Too Large</h1><center>nginx</center></html>',
    '413 Payload Too Large',
    'upstream returned 413 Request Entity Too Large',
    '413 Content Too Large',
    'stream disconnected before completion: 413 Payload Too Large',
    '模型服务与当前 Agent 请求不兼容（413）',
    'AI 请求内容过大（413）'
  ])('explains oversized requests without retrying: %s', (message) => {
    const result = classifyAgentStreamFailure(message)
    expect(result).toMatchObject({ status: 413, transient: false, kind: 'invalid-request' })
    expect(result.reason).toContain('请求内容过大')
    expect(result.reason).toContain('新建会话')
    expect(result.reason).toContain('线路管理员')
    expect(result.reason).not.toContain('不兼容')
    expect(classifyAgentStreamFailure(result.reason)).toEqual(result)
  })

  it('does not mistake 413 in request IDs or usage for an oversized request', () => {
    for (const message of ['request id: req-413-abc', 'input_tokens=413000']) {
      expect(classifyAgentStreamFailure(message).status).toBeNull()
    }
  })

  it('retries transient provider failures with rendered progress and gives up after the cap', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-transient-retry-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Transient Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'transient_retry', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    await fs.writeFile(runner, [
      "console.log(JSON.stringify({type:'thread.started', thread_id:'transient-thread'}));",
      "console.log(JSON.stringify({type:'error', message:'exceeded retry limit, last status: 429 Too Many Requests'}));",
      "process.exit(1);"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const outputs: Array<{kind: string; content: string}> = []
    const progresses: Array<{title: string}> = []
    const audits: Array<{outcome: string}> = []
    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: '原始任务', maxAttempts: 2,
      signal: new AbortController().signal,
      onOutput: (kind, content) => outputs.push({kind, content}),
      onProgress: (title) => progresses.push({title}),
      onAttemptAudit: (audit) => audits.push({outcome: audit.outcome}),
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow('已停止重试')
    // Two stream-error events collapse into one short UI message per attempt.
    expect(outputs.filter((entry) => entry.kind === 'error')).toHaveLength(2)
    expect(outputs.every((entry) => entry.content.length < 120 && !entry.content.includes('request id'))).toBe(true)
    // The retry is rendered on screen, not silent.
    expect(progresses.some((entry) => entry.title.includes('自动重试'))).toBe(true)
    expect(outputs.some((entry) => entry.kind === 'retry' && entry.content.includes('重试'))).toBe(true)
    // Only attempts that will actually run again are recorded as retries.
    expect(audits.filter((audit) => audit.outcome === 'retry')).toHaveLength(1)
    expect(audits[audits.length - 1]?.outcome).toBe('failure')
  }, 30_000)

  it('opens a short circuit after a provider retry batch is exhausted', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-provider-circuit-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Circuit', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'circuit', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    await fs.writeFile(runner, "console.log(JSON.stringify({type:'error',message:'last status: 429 Too Many Requests'}));process.exit(1)", 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32' ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n` : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const options = {
      kind: 'codex' as const, executable, project, prompt: 'task', maxAttempts: 1, retryScope: 'provider:model',
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    }
    await expect(runExternalAgent(options)).rejects.toThrow('连续 1 次')
    await expect(runExternalAgent(options)).rejects.toThrow('线路仍在冷却')
  }, 30_000)

  it('fails fast on invalid-request (400-class) provider errors without retrying', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-invalid-request-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Invalid Request', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'invalid_request', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.jsonl')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "fs.appendFileSync(attempts, 'run\\n');",
      "console.log(JSON.stringify({type:'error', message:'请求参数无效，请检查请求格式和参数(request id: 20260827014043304885208268d9d6yoZi5cow)'}));",
      "console.log(JSON.stringify({type:'turn.failed', error:{message:'请求参数无效，请检查请求格式和参数(request id: 20260827014043304885208268d9d6yoZi5cow)'}}));",
      "process.exit(1);"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const outputs: Array<{kind: string; content: string}> = []
    const audits: Array<{outcome: string}> = []
    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: '原始任务',
      signal: new AbortController().signal,
      onOutput: (kind, content) => outputs.push({kind, content}),
      onProgress: () => undefined,
      onAttemptAudit: (audit) => audits.push({outcome: audit.outcome}),
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow('请求未被接受')
    // Exactly one CLI run — no retries — and raw JSON never reaches the UI.
    expect((await fs.readFile(attempts, 'utf8')).trim().split(/\r?\n/)).toHaveLength(1)
    const errorOutputs = outputs.filter((entry) => entry.kind === 'error')
    expect(errorOutputs).toHaveLength(1)
    expect(errorOutputs[0]?.content).toContain('请求未被接受')
    expect(outputs.some((entry) => entry.content.includes('invalid_request_error'))).toBe(false)
    expect(audits.some((audit) => audit.outcome === 'failure')).toBe(true)
    expect(audits.every((audit) => audit.outcome !== 'retry')).toBe(true)
  }, 30_000)

  it('keeps a persistent task alive and resumes the discovered session', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-persistent-retry-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Persistent Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'persistent_retry', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.jsonl')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "const args = process.argv.slice(2);",
      "const count = fs.existsSync(attempts) ? fs.readFileSync(attempts, 'utf8').trim().split(/\\r?\\n/).filter(Boolean).length + 1 : 1;",
      "fs.appendFileSync(attempts, JSON.stringify(args) + '\\n');",
      "console.log(JSON.stringify({type:'thread.started', thread_id:'persistent-thread'}));",
      "if (count <= 6) { console.log(JSON.stringify({type:'error', message:'last status: 429 Too Many Requests'})); process.exit(1); }",
      "console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'recovered'}}));",
      "console.log(JSON.stringify({type:'turn.completed'}));"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const audits: string[] = []
    const states: string[] = []
    const onOutput = vi.fn()

    const result = await runExternalAgent({
      kind: 'codex', executable, project, prompt: 'finish the task', maxAttempts: 2,
      persistentRetry: true, retryDelayMs: 1,
      signal: AbortSignal.timeout(25_000),
      onOutput,
      onProgress: () => undefined,
      onAttemptAudit: (audit) => audits.push(audit.outcome),
      onRetryState: (state) => { states.push(state.phase) },
      bridge: stubBridgeHandlers(project)
    })

    expect(result.summary).toBe('recovered')
    const calls = (await fs.readFile(attempts, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line) as string[])
    expect(calls).toHaveLength(7)
    expect(calls[0]).not.toContain('resume')
    expect(calls[1]).toContain('resume')
    expect(calls[1]).toContain('persistent-thread')
    expect(calls[2]).toContain('persistent-thread')
    expect(audits).toContain('waiting')
    expect(audits.at(-1)).toBe('complete')
    expect(audits).not.toContain('failure')
    expect(states).toContain('waiting')
    const retryOutput = onOutput.mock.calls.filter(([kind]) => kind === 'retry' || kind === 'warning')
    expect(retryOutput.map(([kind]) => kind)).toEqual(['retry', 'retry', 'retry', 'retry', 'warning', 'retry', 'retry'])
    expect(retryOutput[4]).toEqual(['warning', expect.stringContaining('建议更换线路或切换到较新的模型'),
      expect.objectContaining({ notice: expect.objectContaining({ key: 'provider-retry-warning', occurrences: 1 }) })])
  }, 30_000)

  it('does not retry or replace a session after a generic 400 compatibility failure', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-persistent-compat-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Persistent Compatibility', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'persistent_compatibility', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.txt')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "const count = fs.existsSync(attempts) ? Number(fs.readFileSync(attempts, 'utf8')) + 1 : 1;",
      "fs.writeFileSync(attempts, String(count));",
      "if (count === 1) { console.log(JSON.stringify({type:'turn.failed', error:{message:'returned 400 Bad Request'}})); process.exit(1); }",
      "console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'compatible again'}}));",
      "console.log(JSON.stringify({type:'turn.completed'}));"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const audits: string[] = []

    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: 'original task', maxAttempts: 1,
      persistentRetry: true, retryDelayMs: 1,
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      onAttemptAudit: (audit) => audits.push(audit.outcome),
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow('不兼容')

    expect(Number(await fs.readFile(attempts, 'utf8'))).toBe(1)
    expect(audits).toEqual(['failure'])
  }, 30_000)

  it('does not invent a successful answer when the provider completes without text', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-empty-response-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Empty Response', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'empty_response', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    await fs.writeFile(runner, "console.log(JSON.stringify({type:'turn.completed'}));process.exit(0)", 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: '请回答', maxAttempts: 1,
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({name: 'ExternalAgentEmptyResponseError', message: expect.stringContaining('没有返回可显示的回答')})
  }, 30_000)

  it('does not promote a native retry notice when the provider reports completion', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-retry-as-answer-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Retry Notice', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry_notice', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    await fs.writeFile(runner, [
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'模型服务暂时不可用（429），8 秒后自动重试（第 2 次，最多 4 次）'}}))",
      "console.log(JSON.stringify({type:'turn.completed'}))",
      'process.exit(0)'
    ].join(';'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)

    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: '请回答', maxAttempts: 1,
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({name: 'ExternalAgentEmptyResponseError'})
  }, 30_000)
})

describe('ModMind external agent MCP bridge', () => {
  async function fakeAppServer(root: string, waitForInterrupt = false): Promise<{ executable: string; log: string }> {
    const runner = path.join(root, 'fake-app-server.mjs')
    const log = path.join(root, 'app-server-requests.jsonl')
    await fs.writeFile(runner, [
      '#!/usr/bin/env node',
      "import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'",
      "import { spawn } from 'node:child_process'",
      "const log = process.env.FAKE_APP_SERVER_LOG",
      "if (log) appendFileSync(log + '.args.jsonl', JSON.stringify(process.argv.slice(2)) + '\\n')",
      "if (log && process.env.FAKE_ENV_LOG) appendFileSync(log + '.env.jsonl', JSON.stringify({HTTP_PROXY:process.env.HTTP_PROXY,HTTPS_PROXY:process.env.HTTPS_PROXY,http_proxy:process.env.http_proxy,https_proxy:process.env.https_proxy,NO_PROXY:process.env.NO_PROXY}) + '\\n')",
      "let buffer = ''",
      "let archived = process.env.FAKE_ARCHIVED_THREAD",
      "let writes = Promise.resolve(); const send = (value) => { const bytes = Buffer.from(JSON.stringify(value) + '\\n'); if (!process.env.FAKE_SPLIT_UTF8) return process.stdout.write(bytes); writes = writes.then(async () => { const offset = bytes.findIndex(byte => byte >= 128); if (offset < 0) { process.stdout.write(bytes); return } process.stdout.write(bytes.subarray(0,offset+1)); await new Promise(resolve=>setTimeout(resolve,15)); process.stdout.write(bytes.subarray(offset+1)); }); }",
      "process.stdin.on('data', (chunk) => {",
      "  buffer += chunk.toString('utf8')",
      "  const lines = buffer.split(/\\r?\\n/); buffer = lines.pop() || ''",
      "  for (const line of lines) {",
      "    if (!line.trim()) continue",
      "    const request = JSON.parse(line); if (log) appendFileSync(log, JSON.stringify({ ...request, ...(process.env.FAKE_HOME_LOG ? { home:process.env.CODEX_HOME } : {}), ...(request.method === 'account/login/start' ? {params:{type:request.params.type}} : {}) }) + '\\n')",
      "    if (!request.method) continue",
      "    if (request.method === 'thread/resume' && archived) { send({id:request.id,error:{code:-32600,message:'session '+archived+' is archived. Run codex unarchive '+archived+' to unarchive it first.'}}); continue }",
      "    if (request.method === 'thread/unarchive' && archived === request.params.threadId) { archived = undefined; send({id:request.id,result:{thread:{id:request.params.threadId,turns:[{text:'archived-history-fixture'}]}}}); continue }",
      "    if (request.method === 'turn/interrupt' && process.env.FAKE_IGNORE_SHUTDOWN) continue",
      "    if (request.method === 'turn/interrupt' && process.env.FAKE_REVIEW_HANG) { send({id:request.id,result:{}}); send({method:'turn/completed',params:{threadId:request.params.threadId,turn:{id:request.params.turnId,status:'interrupted'}}}); continue }",
      "    if (request.method === process.env.FAKE_REJECT_METHOD && request.params.threadId === (process.env.FAKE_REJECT_THREAD || 'broken-thread') && (!request.params.path || process.env.FAKE_REJECT_PATH)) { send({id:request.id,error:{code:-32600,message:process.env.FAKE_REJECT_MESSAGE}}); continue }",
      "    if (request.method === 'thread/start' && process.env.FAKE_START_ERROR) { send({id:request.id,error:{code:-32600,message:process.env.FAKE_START_ERROR}}); continue }",
      "    if (request.method === 'initialize') send({id:request.id,result:{userAgent:'fake'}})",
      "    else if (request.method === 'initialized') {}",
      "    else if (request.method === 'getAuthStatus') send({id:request.id,result:{authMethod:'chatgpt',authToken:'fixture.'+Buffer.from(JSON.stringify({'https://api.openai.com/auth':{chatgpt_account_id:'private-fixture'}})).toString('base64url')+'.signature'}})",
      "    else if (request.method === 'account/login/start') send({id:request.id,result:{type:'chatgptAuthTokens'}})",
      "    else if (request.method === 'account/read') send({id:request.id,result:{account:{type:process.env.FAKE_ACCOUNT_TYPE || 'chatgpt'}}})",
      "    else if (request.method === 'model/list') send({id:request.id,result:{data:[{id:'account-model'}],nextCursor:null}})",
      "    else if (request.method === 'turn/steer') send({id:request.id,result:{turnId:request.params.expectedTurnId}})",
      "    else if (request.method === 'mcpServerStatus/list') send({id:request.id,result:{data:[{name:'modmind',runtimeStatus:'connected',tools:Object.fromEntries(['modmind_mcp_probe','modmind_project_info','modmind_project_files','modmind_read_project_file',...(process.env.FAKE_WORKFLOW ? ['modmind_workflow_delegate'] : [])].map(name=>[name,{name}]))}],nextCursor:null}})",
      `    else if (request.method === 'mcpServer/tool/call') send({id:request.id,result:{content:[{type:'text',text:JSON.stringify({ok:true,marker:${JSON.stringify(MCP_PROBE_MARKER)}})}]}})`,
      "    else if (request.method === 'thread/start') send({id:request.id,result:{thread:{id:'thread-new'}}})",
      "    else if (request.method === 'thread/fork') send({id:request.id,result:{thread:{id:'thread-fork'}}})",
      "    else if (request.method === 'thread/resume') send({id:request.id,result:{thread:{id:request.params.threadId}}})",
      "    else if (request.method === 'thread/read') send({id:request.id,result:{thread:{id:request.params.threadId,status:{type:'notLoaded'},turns:process.env.FAKE_PERSISTED_TURN ? [JSON.parse(process.env.FAKE_PERSISTED_TURN)] : []}}})",
      "    else if (request.method === 'turn/start') {",
      "      if (process.env.FAKE_DELIVERY_ROOT) { const turns = readFileSync(log, 'utf8').trim().split('\\n').map(JSON.parse).filter(r => r.method === 'turn/start').length; writeFileSync(process.env.FAKE_DELIVERY_ROOT + (turns === 1 ? '/first.json' : '/second.json'), JSON.stringify({ turn: turns })) }",
      "      const batches = process.env.FAKE_TURN_EVENT_BATCHES ? JSON.parse(process.env.FAKE_TURN_EVENT_BATCHES) : null; const turnCount = batches ? readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse).filter(r=>r.method==='turn/start').length : 0; const events = batches ? batches[Math.min(turnCount-1,batches.length-1)] : process.env.FAKE_TURN_EVENTS ? JSON.parse(process.env.FAKE_TURN_EVENTS) : null",
      "      if (events) { const ack=()=>send({id:request.id,result:{turn:{id:'native-turn-new'}}}); if(process.env.FAKE_LATE_TURN_ACK) setTimeout(ack,40); else ack(); for(const {delayMs=0,...event} of events) setTimeout(()=>send(event),delayMs); continue }",
      "      send({id:request.id,result:{turn:{id:'native-turn-new'}}}); send({method:'turn/started',params:{threadId:request.params.threadId,turn:{id:'native-turn-new'}}})",
      "      if (process.env.FAKE_REVIEW_HANG && readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse).filter(r=>r.method==='turn/start').length === 1) { send({method:'item/autoApprovalReview/started',params:{threadId:request.params.threadId,turnId:'native-turn-new',reviewId:'hung-review'}}); continue }",
      "      if (process.env.FAKE_WARNINGS) for (const message of JSON.parse(process.env.FAKE_WARNINGS)) send({method:'warning',params:{threadId:request.params.threadId,message}})",
      "      if (process.env.FAKE_COMPACTIONS) { for (const item of JSON.parse(process.env.FAKE_COMPACTIONS)) { const event=item.method ? {method:item.method,params:{threadId:request.params.threadId,turnId:'native-turn-new',...item.params}} : {method:'item/completed',params:{threadId:request.params.threadId,turnId:'native-turn-new',item}}; if(item.delayMs) setTimeout(()=>send(event),item.delayMs); else send(event); } }",
      "      if (process.env.FAKE_STRUCTURED_ERROR && readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse).filter(r=>r.method==='turn/start').length === 1) { const error={message:process.env.FAKE_ERROR_MESSAGE || '请求未完成',codexErrorInfo:JSON.parse(process.env.FAKE_STRUCTURED_ERROR)}; if (process.env.FAKE_ERROR_COMPLETION) send({method:'turn/completed',params:{threadId:request.params.threadId,turn:{id:'native-turn-new',status:'failed',error}}}); else send({method:'error',params:{threadId:request.params.threadId,turnId:'native-turn-new',error,willRetry:false}}); continue }",
      "      if (process.env.FAKE_CONNECTION_ERROR && (process.env.FAKE_REPEAT_CONNECTION_ERROR || readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse).filter(r=>r.method==='turn/start').length === 1)) { send({method:'error',params:{threadId:request.params.threadId,turnId:'native-turn-new',error:{message:process.env.FAKE_CONNECTION_ERROR},willRetry:process.env.FAKE_NATIVE_RETRY === 'true'}}); if (process.env.FAKE_NATIVE_RETRY === 'true') setTimeout(() => { send({method:'item/completed',params:{threadId:request.params.threadId,turnId:'native-turn-new',item:{type:'agentMessage',id:'answer',text:'重连后完成'}}}); send({method:'turn/completed',params:{threadId:request.params.threadId,turn:{id:'native-turn-new',status:'completed'}}}) }, 150); continue }",
      "      if (Number(process.env.FAKE_APPROVAL_FAILURES) >= readFileSync(log,'utf8').trim().split('\\n').map(JSON.parse).filter(r=>r.method==='turn/start').length) send({method:'item/completed',params:{threadId:request.params.threadId,turnId:'native-turn-new',item:{type:'commandExecution',id:'failed-review',aggregatedOutput:'This action was rejected due to unacceptable risk.\\nReason: Automatic approval review failed: stream disconnected before completion'}}})",
      "      if (process.env.FAKE_TOOL_BRIDGE && request.params.model === 'A') { const cfg=JSON.parse(readFileSync(process.env.FAKE_TOOL_BRIDGE,'utf8')); void fetch('http://127.0.0.1:'+cfg.port+'/tool',{method:'POST',headers:{'x-modmind-token':cfg.token},body:JSON.stringify({action:'apply_edits',input:{edits:[]}})}).then(r=>r.text()).catch(()=>{}); }",
      "      if (process.env.FAKE_WAIT_MODEL && request.params.model === process.env.FAKE_WAIT_MODEL) continue",
      waitForInterrupt
        ? "    } else if (request.method === 'turn/interrupt') { send({id:request.id,result:{}}); send({method:'turn/completed',params:{threadId:request.params.threadId,turn:{id:request.params.turnId,status:'interrupted',error:null}}}) }"
        : "      send({method:'item/agentMessage/delta',params:{threadId:request.params.threadId,turnId:'native-turn-new',itemId:'answer',delta:'完成'}}); send({method:'item/completed',params:{threadId:request.params.threadId,turnId:'native-turn-new',item:{type:'agentMessage',id:'answer',text:'完成'}}}); send({method:'turn/completed',params:{threadId:request.params.threadId,turn:{id:'native-turn-new',status:'completed',error:null}}}) }",
      "  }",
      "})",
      "process.stdin.on('end', () => { if (process.env.FAKE_IGNORE_SHUTDOWN) { setTimeout(() => process.exit(0), 9000); return } if (process.env.FAKE_KEEP_STDIO) spawn(process.execPath,['-e','setTimeout(()=>{},4000)'],{stdio:'inherit'}).unref(); process.exit(0) })"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-app-server.cmd') : runner
    if (process.platform === 'win32') await fs.writeFile(executable, `@echo off\r\nnode "%~dp0fake-app-server.mjs" %*\r\n`, 'utf8')
    else await fs.chmod(executable, 0o755)
    return { executable, log }
  }

  it('publishes owned process snapshots with live output, file links, MCP progress and failed approval', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-activity-')); temporaryRoots.push(root)
    const project = { name: 'Activity', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'activity', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const command = { id: 'command', type: 'commandExecution', command: 'npm run check' }
    const build = { id: 'build', type: 'mcpToolCall', server: 'modmind', tool: 'modmind_build_project' }
    const events = [
      { method: 'item/started', params: { ...owner, item: command } },
      { method: 'item/commandExecution/outputDelta', params: { ...owner, itemId: command.id, delta: 'checking sources\n' } },
      { method: 'item/started', params: { ...owner, threadId: 'foreign', item: { ...command, id: 'foreign' } } },
      { method: 'item/completed', params: { ...owner, item: { ...command, status: 'completed', exitCode: 0 } } },
      { method: 'item/completed', params: { ...owner, item: { id: 'file', type: 'fileChange', status: 'completed', changes: [{ path: path.join(root, 'src', 'main.ts'), kind: { type: 'update' }, diff: '+new\n-old' }] } } },
      { method: 'item/started', params: { ...owner, item: build } },
      { method: 'item/mcpToolCall/progress', params: { ...owner, itemId: build.id, message: 'Compiling 5364 source files' } },
      { method: 'item/completed', params: { ...owner, item: { ...build, status: 'completed', result: { content: [{ type: 'text', text: JSON.stringify({ success: false, error: 'Dependency timeout' }) }] } } } },
      { method: 'item/autoApprovalReview/started', params: { ...owner, reviewId: 'review' } },
      { method: 'item/autoApprovalReview/completed', params: { ...owner, reviewId: 'review', review: { status: 'denied', rationale: 'Risk too high' } } },
      { method: 'item/completed', params: { ...owner, item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '验证结束' } } },
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const onActivity = vi.fn(), onOutput = vi.fn()
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, bridge: stubBridgeHandlers(project), prompt: 'check', approvalMode: 'auto-review', env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) }, signal: AbortSignal.timeout(10000), onActivity, onOutput, onProgress: vi.fn() })
    const snapshots = onActivity.mock.calls.map(([activity, identity]) => ({ activity, identity }))
    expect(snapshots.some(value => value.identity.itemId === 'foreign')).toBe(false)
    expect(snapshots.filter(value => value.identity.itemId === 'command').at(-1)?.activity).toMatchObject({ status: 'completed', output: 'checking sources\n' })
    expect(snapshots.find(value => value.identity.itemId === 'file')?.activity.files).toEqual([{ path: 'src/main.ts', operation: 'edit', added: 1, removed: 1 }])
    expect(snapshots.filter(value => value.identity.itemId === 'build').at(-1)).toMatchObject({ activity: { status: 'failed', detail: 'Dependency timeout', output: 'Compiling 5364 source files\n' }, identity: { streamId: 'thread-new:native-turn-new:build' } })
    expect(snapshots.filter(value => value.identity.itemId === 'approval:review').map(value => value.activity.status)).toEqual(['running', 'failed'])
    expect(onOutput.mock.calls.some(([kind]) => kind === 'tool')).toBe(false)
  })

  it.each([false, true])('keeps native questions pending, preserves late steering, and forwards reasoning (readOnly=%s)', async readOnly => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-questions-')); temporaryRoots.push(root)
    const project = { name: 'Questions', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'questions', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const thought = { id: 'thought', type: 'reasoning', summary: ['概要'], content: ['过程'] }
    const questions = [{ id: 'style', header: '风格', question: '哪种风格？', isSecret: false, isOther: true, options: [{ label: '简洁', description: '' }] }]
    const events = [
      { method: 'item/started', params: { ...owner, item: thought } },
      { method: 'item/reasoning/summaryTextDelta', params: { ...owner, itemId: 'thought', delta: '概要', summaryIndex: 0 } },
      { method: 'item/reasoning/textDelta', params: { ...owner, itemId: 'thought', delta: '过程', contentIndex: 0 } },
      { method: 'item/reasoning/textDelta', params: { ...owner, threadId: 'foreign', itemId: 'foreign', delta: 'foreign', contentIndex: 0 } },
      { method: 'item/completed', params: { ...owner, item: thought } },
      { id: 'question', method: 'item/tool/requestUserInput', params: { ...owner, itemId: 'question', questions, isBlocking: true } },
      { delayMs: 600, method: 'item/completed', params: { ...owner, item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '完成' } } },
      { delayMs: 650, method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const reasoning: unknown[] = []
    let steerActive!: (text: string) => Promise<void>
    const released = vi.fn()
    let interaction!: import('../shared/agentQuestion').AgentQuestionInteraction
    let signal!: AbortSignal
    let offered!: () => void
    const ready = new Promise<void>(resolve => { offered = resolve })
    const running = runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '测试',
      readOnly, ...(readOnly ? { inspirationFeatures: normalizeInspirationFeatures() } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) }, signal: new AbortController().signal,
      onActiveInput: send => { steerActive = send; return released },
      onUserInput: (_questions, lifetime, controls) => { interaction = controls; signal = lifetime; offered(); return true },
      onReasoning: (update, content, identity) => reasoning.push({ update, content, identity }),
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project) })
    await ready
    const readRequests = async () => (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect((await readRequests()).filter(request => request.id === 'question')).toEqual([])
    expect(interaction.reply!({ style: '简洁' })).toBe(true)
    expect(interaction.reply!({})).toBe(false)
    await steerActive('调整当前任务')
    await interaction.steer('稍后补充的信息')
    expect((await running).summary).toBe('完成')
    const requests = await readRequests()
    expect(requests.filter(request => request.id === 'question')).toEqual([{ id: 'question', result: { answers: { style: { answers: ['简洁'] } } } }])
    expect(requests.filter(request => request.method === 'turn/steer')).toMatchObject(['调整当前任务', '稍后补充的信息'].map(text => ({ params: { threadId: owner.threadId, expectedTurnId: owner.turnId, input: [{ type: 'text', text }] } })))
    expect(requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(0)
    expect(released).toHaveBeenCalledOnce()
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
    expect(reasoning).toHaveLength(4)
    expect(reasoning.at(-1)).toMatchObject({ update: { phase: 'completed', summary: ['概要'], text: ['过程'] } })
    expect(signal.aborted).toBe(true)
    await expect(interaction.steer('已结束')).rejects.toThrow('已结束')
  })

  it.each([true, false])('rejects foreign questions and disabled inspiration questions while forwarding owned reasoning (readOnly=%s)', async readOnly => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-question-isolation-')); temporaryRoots.push(root)
    const project = { name: 'Questions', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'questions', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: readOnly ? 'thread-new' : 'foreign', turnId: 'native-turn-new' }
    const events = [
      { id: 'question', method: 'item/tool/requestUserInput', params: { ...owner, itemId: 'question', questions: [{ id: 'q', question: 'Question?' }] } },
      { method: 'item/completed', params: { ...owner, item: { id: 'thought', type: 'reasoning', summary: ['概要'], content: ['过程'] } } },
      { method: 'item/completed', params: { threadId: 'thread-new', turnId: owner.turnId, item: { id: 'answer', type: 'agentMessage', text: '完成' } } },
      { delayMs: 60, method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const onUserInput = vi.fn(() => true)
    const onReasoning = vi.fn()
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '测试', readOnly,
      ...(readOnly ? { inspirationFeatures: normalizeInspirationFeatures({ autoQuestions: false }) } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) }, signal: new AbortController().signal,
      onUserInput, onReasoning, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project) })
    expect(onUserInput).not.toHaveBeenCalled()
    expect(onReasoning).toHaveBeenCalledTimes(readOnly ? 1 : 0)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.find(request => request.id === 'question')?.result).toEqual({ answers: { q: { answers: [] } } })
  })

  function cappedTurnEvents(explicit = false, suffix = '', pendingTool = false) {
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    return [
      ...(pendingTool ? [{ method: 'item/started', params: { ...owner, item: { id: 'pending-write', type: 'fileChange' } } }] : []),
      { method: 'thread/tokenUsage/updated', params: { ...owner, tokenUsage: { last: { outputTokens: 8192 } } } },
      { method: 'item/completed', params: { ...owner, item: { id: 'partial', type: 'agentMessage', phase: 'final_answer', text: '已检查当前代码。'.repeat(150) + suffix + '\n- 0' } } },
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: explicit ? 'failed' : 'completed',
        ...(explicit ? { error: { message: 'stream disconnected before completion: Incomplete response returned, reason: max_output_tokens', codexErrorInfo: 'other' } } : {}) } } }
    ]
  }

  it.each([false, true])('reconciles lost native receipts before retrying a transient turn (confirmed=%s)', async confirmed => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-receipt-')); temporaryRoots.push(root)
    const project = { name: 'Receipt', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'receipt', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const batches = [[
      { method: 'item/started', params: { ...owner, item: { id: 'write-1', type: 'fileChange' } } },
      { method: 'error', params: { ...owner, error: { message: 'socket hang up' }, willRetry: false } }
    ], [
      { method: 'item/completed', params: { ...owner, item: { id: 'answer', type: 'agentMessage', text: '已核对并继续' } } },
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]]
    const run = runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'write once', persistentRetry: true, retryDelayMs: 0,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENT_BATCHES: JSON.stringify(batches), ...(confirmed ? { FAKE_PERSISTED_TURN: JSON.stringify({ id: owner.turnId, items: [{ id: 'write-1', status: 'completed' }] }) } : {}) },
      signal: AbortSignal.timeout(12_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })
    if (confirmed) await expect(run).resolves.toMatchObject({ summary: '已核对并继续' })
    else await expect(run).rejects.toMatchObject({ name: 'ExternalAgentUnsafeInterruptionError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(item => item.method === 'turn/start')).toHaveLength(confirmed ? 2 : 1)
    expect(requests.some(item => item.method === 'thread/read')).toBe(true)
  }, 15_000)

  it.each([true, false])('accepts direct work when delegation is available (existing session: %s)', async resume => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-required-receipt-')); temporaryRoots.push(root)
    const project = { name: 'Workflow', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'workflow', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const delegate = vi.fn(async () => ({}))
    const run = runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '把配方产量改成 5，保留原料和做法',
      workflowGuidance: 'WORKFLOW_FIXTURE', maxAttempts: 1,
      ...(resume ? { sessionId: 'existing-workbench', resumeSession: true } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_WORKFLOW: '1' }, signal: AbortSignal.timeout(12_000),
      onOutput: vi.fn(), onProgress: vi.fn(), bridge: {...stubBridgeHandlers(project), workflowDelegate: delegate} })
    expect((await run).summary).toBe('完成')
    expect(delegate).not.toHaveBeenCalled()
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const turns = requests.filter(r => r.method === 'turn/start')
    expect(turns).toHaveLength(1)
    const launches = (await fs.readFile(fake.log + '.args.jsonl', 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    for (const args of launches) {
      expect(args).toEqual(expect.arrayContaining(['features.multi_agent=false', 'features.multi_agent_v2=false']))
      expect(args).not.toContain('features.shell_tool=false')
    }
    expect(requests.find(r => r.method === (resume ? 'thread/resume' : 'thread/start'))?.params).not.toMatchObject({ sandbox: 'read-only' })
    expect(turns[0].params.input[0].text).toBe('把配方产量改成 5，保留原料和做法')
    const instructions = requests.find(r => r.method === (resume ? 'thread/resume' : 'thread/start')).params.developerInstructions
    expect(instructions).toContain('WORKFLOW_FIXTURE')
    for (const name of [MCP_PROBE_TOOL, 'modmind_project_info', 'functions.exec', 'ALL_TOOLS']) expect(instructions).toContain(name)
    expect(instructions).toContain('{"type":"tool_call","name":"modmind_mcp_probe","arguments":{}}')
    expect(instructions).toContain('[文件名](项目相对路径)')
  }, 16_000)

  it('pauses an unattended workbench when a provider retry batch is exhausted', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-unattended-provider-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Outage', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'outage', createdAt: '' }
    const fake = await fakeAppServer(root)
    await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '无人值守制作整合包',
      pauseOnExhaustedRetryBatch: true, persistentRetry: true, maxAttempts: 2, retryDelayMs: 1, signal: AbortSignal.timeout(12_000),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_CONNECTION_ERROR: 'socket hang up', FAKE_REPEAT_CONNECTION_ERROR: 'true' },
      onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })).rejects.toMatchObject({ name: 'WorkbenchTaskPausedError', message: expect.stringContaining('2 次') })
    const calls = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls.filter(call => call.method === 'turn/start')).toHaveLength(2)
  }, 16_000)

  it('checks files on disk before accepting an apparently finished two-file delivery', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-file-delivery-')); temporaryRoots.push(root)
    const projectRoot = path.join(root, 'project')
    await fs.mkdir(projectRoot)
    const project: ProjectInfo = { name: 'Files', path: projectRoot, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'files', createdAt: '' }
    const fake = await fakeAppServer(root)
    const request = '创建 first.json 和 second.json'
    const gate = new WorkbenchCompletionGate(request)
    const service = new CreationFeedbackService(project)
    await service.begin('file-turn', request)
    const task = (await service.state()).tasks[0]
    const output = vi.fn()
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: request,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_DELIVERY_ROOT: projectRoot }, signal: AbortSignal.timeout(12_000), onOutput: output,
      onProgress: vi.fn(), bridge: stubBridgeHandlers(project), reviewWorkbenchTurn: async result => {
        const current = new Map<string, string>()
        for (const file of (await fs.readdir(projectRoot)).filter(name => name.endsWith('.json'))) current.set(file, await fs.readFile(path.join(projectRoot, file), 'utf8'))
        return gate.reviewProject({ root: projectRoot, task, targets: [], checks: [], before: new Map(), current,
          answer: result.summary, todo: [], engineering: true, buildCount: 0, buildVerified: false, runtimeVerified: false })
      } })
    expect(JSON.parse(await fs.readFile(path.join(projectRoot, 'first.json'), 'utf8'))).toEqual({ turn: 1 })
    expect(JSON.parse(await fs.readFile(path.join(projectRoot, 'second.json'), 'utf8'))).toEqual({ turn: 2 })
    expect(output.mock.calls.filter(([kind]) => kind === 'retry').map(([, content]) => content).join(' ')).toContain('second.json')
  }, 16_000)

  it.each(['finish', 'stalled', 'permission', 'cancel'] as const)('handles unattended %s at the native run boundary', async scenario => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-unattended-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Deliver', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'deliver', createdAt: '' }
    const fake = await fakeAppServer(root)
    const gate = new WorkbenchCompletionGate('修复两项并验证')
    const controller = new AbortController()
    const audit = vi.fn()
    let round = 0
    const run = runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '修复两项并验证',
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
      onOutput(kind) { if (kind === 'retry' && scenario === 'cancel') controller.abort() }, onProgress: vi.fn(), onAttemptAudit: audit,
      bridge: stubBridgeHandlers(project), reviewWorkbenchTurn: async result => {
        round++
        const second = scenario === 'finish' && round === 2
        return gate.evaluate({ answer: result.summary, engineering: true, hasResult: true, todo: [], missing: second ? [] : ['第二项'],
          evidenceFingerprint: second ? 'a+b' : 'a', ...(scenario === 'permission' ? { delivery: { status: 'blocked', remaining: ['授权'], evidenceIds: [],
            blocker: { kind: 'authorization', attempt: '私有资源返回 403', nextAction: '提供访问权限' } } } : {}) })
      } })
    if (scenario === 'finish') await expect(run).resolves.toMatchObject({ summary: '完成' })
    else if (scenario === 'cancel') await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    else await expect(run).rejects.toMatchObject({ name: 'WorkbenchTaskPausedError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const turns = requests.filter(item => item.method === 'turn/start')
    expect(turns).toHaveLength(scenario === 'finish' || scenario === 'stalled' ? 2 : 1)
    if (turns.length === 2) {
      expect(requests.filter(item => item.method === 'thread/resume')).toHaveLength(1)
      expect(turns[1].params.input[0].text).toContain('第二项')
    }
    expect(audit.mock.calls.filter(([item]) => item.outcome === 'complete')).toHaveLength(scenario === 'finish' ? 1 : 0)
  }, 16_000)


  it.each([false, true])('exposes inspiration skills on demand with a single set of instructions (resume=%s)', async resume => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-resume-')); temporaryRoots.push(root)
    const project = { name: 'Resume', path: root, loader: 'forge', minecraftVersion: '1.20.1', namespace: 'resume', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '继续讨论',
      ...(resume ? { sessionId: 'existing-inspiration', resumeSession: true } : {}), readOnly: true, inspirationFeatures: normalizeInspirationFeatures(),
      workflowSourceDirectory: path.resolve('resources/codex-skills'), systemPrompt: 'CURRENT_INSPIRATION_WORKFLOW_SENTINEL', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: AbortSignal.timeout(8000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const instructions = requests.find(r => r.method === (resume ? 'thread/resume' : 'thread/start')).params.developerInstructions
    const input = requests.find(r => r.method === 'turn/start').params.input[0].text
    expect(input).toContain('继续讨论')
    for (const marker of ['CURRENT_INSPIRATION_WORKFLOW_SENTINEL', 'skill:modmind-inspiration/SKILL.md', 'INSPIRATION READ-ONLY CAPABILITY BOUNDARY', 'MODMIND IDENTITY AND CURRENT CONNECTION']) {
      expect(instructions.split(marker)).toHaveLength(2)
      expect(input).not.toContain(marker)
    }
    expect(instructions + input).not.toContain('## Choosing review perspectives')
    expect(instructions + input).not.toContain(WORKBENCH_REQUIRED_SKILL_RULES)
  })

  it('preserves UTF-8 characters split between real app-server pipe chunks', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-utf8-')); temporaryRoots.push(root)
    const project = { name: 'Utf8', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'utf8', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const result = await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_SPLIT_UTF8: '1' }, signal: AbortSignal.timeout(8_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })
    expect(result.summary).toBe('完成')
  })

  it('passes the application proxy to a real CLI child while bypassing the local MCP adapter', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-proxy-')); temporaryRoots.push(root)
    const project = { name: 'Proxy', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'proxy', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    setNetworkProxy('http://proxy.example.test:8080')
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_ENV_LOG: '1' }, signal: AbortSignal.timeout(8_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })
    const env = JSON.parse((await fs.readFile(fake.log + '.env.jsonl', 'utf8')).trim().split('\n')[0])
    expect(env).toMatchObject({ HTTP_PROXY: 'http://proxy.example.test:8080', HTTPS_PROXY: 'http://proxy.example.test:8080' })
    expect(env.NO_PROXY.split(',')).toEqual(expect.arrayContaining(['localhost', '127.0.0.1', '::1']))
  })

  it('generates a title in an ephemeral thread on the chosen subscription model', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-account-title-'))
    temporaryRoots.push(root)
    const fake = await fakeAppServer(root)
    try {
      vi.stubEnv('FAKE_APP_SERVER_LOG', fake.log)
      await expect(generateCodexAccountTitle(fake.executable, '生成标题', 'account-model', 'low')).resolves.toBe('完成')
      const calls = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(calls.map(call => call.method)).toEqual(['initialize', 'initialized', 'account/read', 'thread/start', 'turn/start'])
      expect(calls[3].params).toMatchObject({ ephemeral: true, model: 'account-model', modelProvider: 'openai', environments: [] })
      expect(calls[4].params).toMatchObject({ threadId: 'thread-new', effort: 'low', input: [{ type: 'text', text: '生成标题' }] })
      vi.stubEnv('FAKE_ACCOUNT_TYPE', 'apiKey')
      await expect(generateCodexAccountTitle(fake.executable, '生成标题')).rejects.toThrow('登录')
      expect((await fs.readFile(fake.log, 'utf8')).match(/"method":"turn\/start"/g)).toHaveLength(1)
    } finally { vi.unstubAllEnvs() }
  })

  it('uses the ChatGPT system proxy for both the signed-in CLI catalog and the model turn', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-account-proxy-'))
    temporaryRoots.push(root)
    const fake = await fakeAppServer(root)
    const project = { name: 'Proxy', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'proxy', createdAt: '' } as ProjectInfo
    const resolver = vi.spyOn(systemProxyTransport, 'resolveProxy').mockImplementation(async url =>
      new URL(url).hostname === 'chatgpt.com' ? 'PROXY 127.0.0.1:18765' : 'DIRECT')
    try {
      for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy']) vi.stubEnv(key, undefined)
      vi.stubEnv('FAKE_APP_SERVER_LOG', fake.log)
      vi.stubEnv('FAKE_ENV_LOG', '1')
      expect(await listCodexAccountModels(fake.executable)).toEqual(['account-model'])
      await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
        modelProvider: 'openai', signal: AbortSignal.timeout(8_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })
      const environments = (await fs.readFile(fake.log + '.env.jsonl', 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(environments).toHaveLength(2)
      for (const env of environments) {
        expect(env).toMatchObject({ HTTPS_PROXY: 'http://127.0.0.1:18765', HTTP_PROXY: 'http://127.0.0.1:18765' })
        expect(env.NO_PROXY.split(',')).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost', '::1']))
      }
    } finally {
      resolver.mockRestore()
      vi.unstubAllEnvs()
    }
  })

  it('settles a pending app-server RPC immediately on an injected stdin EPIPE', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-epipe-')); temporaryRoots.push(root)
    const project = { name: 'Pipe', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'pipe', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const original = processTree.spawnManaged
    const injected = vi.spyOn(processTree, 'spawnManaged').mockImplementationOnce((...args) => {
      const child = original(...args)
      queueMicrotask(() => child.stdin?.emit('error', Object.assign(new Error('fixture EPIPE'), { code: 'EPIPE' })))
      return child
    })
    const started = Date.now()
    try {
      await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
        env: { FAKE_APP_SERVER_LOG: fake.log }, signal: AbortSignal.timeout(8_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project) })).rejects.toThrow('连接中断')
      expect(Date.now() - started).toBeLessThan(5_000)
    } finally { injected.mockRestore() }
  })

  it.each([false, true])('continues capped output in the same native session (explicit=%s)', async explicit => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-output-limit-'))
    temporaryRoots.push(root)
    const project = { name: 'Limit', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'limit', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const onOutput = vi.fn(), onProgress = vi.fn(), onAttemptAudit = vi.fn()
    const result = await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '修复代码并验证', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENT_BATCHES: JSON.stringify([cappedTurnEvents(explicit), null]) },
      signal: AbortSignal.timeout(10000), onOutput, onProgress, onAttemptAudit, bridge: stubBridgeHandlers(project) })
    expect(result.summary).toBe('完成')
    expect(onAttemptAudit.mock.calls.map(([audit]) => audit.outcome)).toEqual(['retry', 'complete'])
    expect(onOutput.mock.calls.some(([kind, text]) => kind === 'retry' && text.includes('输出上限'))).toBe(true)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1)
    expect(requests.find(request => request.method === 'thread/resume')?.params.threadId).toBe('thread-new')
    const turns = requests.filter(request => request.method === 'turn/start')
    expect(turns).toHaveLength(2)
    expect(turns[1].params.input[0].text).toContain('修复代码并验证')
    expect(turns[1].params.input[0].text).toContain('不要重新执行已完成')
  })

  it.each(['repeat', 'budget', 'pending', 'cancel'] as const)('stops capped-output recovery safely: %s', async mode => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-output-limit-stop-'))
    temporaryRoots.push(root)
    const project = { name: 'Limit', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'limit', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const controller = new AbortController()
    const batches = mode === 'budget' ? [0, 1, 2, 3].map(i => cappedTurnEvents(true, String(i))) : [cappedTurnEvents(false, '', mode === 'pending')]
    const onAttemptAudit = vi.fn()
    await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'task', persistentRetry: true,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENT_BATCHES: JSON.stringify(batches) },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]),
      onOutput: kind => { if (kind === 'retry' && mode === 'cancel') controller.abort() }, onProgress: vi.fn(), onAttemptAudit, bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: mode === 'cancel' ? 'AbortError' : mode === 'pending' ? 'ExternalAgentUnsafeInterruptionError' : 'ExternalAgentOutputLimitExhaustedError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(mode === 'budget' ? 4 : mode === 'repeat' ? 2 : 1)
    expect(onAttemptAudit.mock.calls.every(([audit]) => audit.outcome !== 'complete')).toBe(true)
  })

  it('does not rebuild a new thread when the output continuation loses its original history', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-output-limit-history-'))
    temporaryRoots.push(root)
    const project = { name: 'Limit', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'limit', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'task', persistentRetry: true,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENT_BATCHES: JSON.stringify([cappedTurnEvents(), null]),
        FAKE_REJECT_METHOD: 'thread/resume', FAKE_REJECT_THREAD: 'thread-new', FAKE_REJECT_MESSAGE: 'no rollout found for thread id thread-new', FAKE_REJECT_PATH: 'true' },
      signal: AbortSignal.timeout(10000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'ExternalAgentOutputRecoveryError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'thread/start')).toHaveLength(1)
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
  })

  it.each([
    { label: 'explicit final with later commentary', phase: 'final_answer', text: '我会先检查项目——这是你要求翻译的句子。', laterCommentary: true },
    { label: 'unknown phase question', text: 'PathfinderMob 是可以进行路径导航的生物基类。' },
    { label: 'null phase proposal', phase: null, text: '建议新增管理员指令，配置持久化到 YAML。' },
    { label: 'unknown phase quotation', text: '我会先检查项目——这是你要求翻译的句子。' },
    { label: 'plan mode', type: 'plan', text: '1. 分析命令入口\n2. 实现配置持久化' }
  ])('accepts a complete parent reply without requiring file changes: $label', async (example) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-parent-answer-'))
    temporaryRoots.push(root)
    const project = { name: 'Answer', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'answer', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const events = [
      { method: 'item/agentMessage/delta', params: { ...owner, itemId: 'answer', delta: '并非最终正文' } },
      { method: 'item/completed', params: { ...owner, item: { type: example.type ?? 'agentMessage', id: 'answer', phase: example.phase, text: example.text } } },
      ...(example.laterCommentary ? [{ method: 'item/completed', params: { ...owner, item: { type: 'agentMessage', id: 'commentary', phase: 'commentary', text: '后续过程提示' } } }] : []),
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '解释或提供方案', persistentRetry: true,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) },
      signal: AbortSignal.timeout(5000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })
    expect(result.finalAnswer).toMatchObject({ text: example.text, itemId: 'answer', streamId: 'thread-new:native-turn-new:answer' })
    expect(result.summary).toBe(example.text)
    expect(result.buildUsed).toBe(false)
    expect(result.runtimeUsed).toBe(false)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')).toHaveLength(1)
  })

  it.each(['commentary', 'delta-only', 'async', 'interrupted', 'failed'])('does not deliver or automatically continue an incomplete parent result: %s', async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-incomplete-answer-'))
    temporaryRoots.push(root)
    const project = { name: 'Incomplete', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'incomplete', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const events = [
      { method: 'item/agentMessage/delta', params: { ...owner, itemId: 'answer', delta: '完整的文字也不代表轮次已经完成。' } },
      ...(mode === 'delta-only' ? [] : [{ method: 'item/completed', params: { ...owner, item: { type: 'agentMessage', id: 'answer', phase: mode === 'commentary' ? 'commentary' : 'final_answer', delivery: mode === 'async' ? 'async' : null, text: '完整的文字也不代表轮次已经完成。' } } }]),
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: mode === 'interrupted' || mode === 'failed' ? mode : 'completed', ...(mode === 'failed' ? { error: { message: 'invalid task' } } : {}) } } }
    ]
    const onAttemptAudit = vi.fn()
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', persistentRetry: true,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) },
      signal: AbortSignal.timeout(5000), onOutput: vi.fn(), onProgress: vi.fn(), onAttemptAudit, bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: mode === 'interrupted' ? 'AbortError' : mode === 'failed' ? 'Error' : 'ExternalAgentOutputError' })
    expect(onAttemptAudit).toHaveBeenCalledTimes(1)
    expect(onAttemptAudit.mock.calls[0][0].outcome).toBe(mode === 'interrupted' ? 'cancelled' : 'failure')
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')).toHaveLength(1)
  })

  it('ignores terminal notifications with missing ownership or nonterminal status', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-terminal-identity-'))
    temporaryRoots.push(root)
    const project = { name: 'Identity', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'identity', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const events = [
      { method: 'turn/completed', params: { turn: { id: 'native-turn-new', status: 'completed' } } },
      { method: 'turn/completed', params: { threadId: 'thread-new', turn: { status: 'completed' } } },
      { method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: 'native-turn-new', status: 'inProgress' } } },
      { method: 'item/completed', params: { item: { type: 'agentMessage', id: 'unowned', text: '未标记归属的回复' } } },
      { delayMs: 200, method: 'item/completed', params: { threadId: 'thread-new', turnId: 'native-turn-new', item: { type: 'agentMessage', id: 'answer', text: '有效回复' } } },
      { delayMs: 250, method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: 'native-turn-new', status: 'completed' } } }
    ]
    const onOutput = vi.fn()
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) },
      signal: AbortSignal.timeout(5000), onOutput, onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })
    expect(result.summary).toBe('有效回复')
    expect(onOutput.mock.calls.filter(([kind]) => kind === 'response').map(([, text]) => text)).toEqual(['有效回复'])
  })

  it.each(['child-thread', 'stale-turn', 'before-ack'])('isolates foreign agent events from the active task: %s', async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-agent-routing-'))
    temporaryRoots.push(root)
    const project = { name: 'Routing', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'routing', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const foreign = { threadId: mode === 'stale-turn' ? owner.threadId : 'child-thread', turnId: 'foreign-turn' }
    const events = [
      { method: 'item/agentMessage/delta', params: { ...owner, itemId: 'parent-progress', delta: '正在实现' } },
      { method: 'thread/started', params: { thread: { id: 'child-thread' } } },
      { method: 'turn/started', params: { threadId: foreign.threadId, turn: { id: foreign.turnId } } },
      { method: 'item/agentMessage/delta', params: { ...foreign, itemId: 'child-answer', delta: 'child progress' } },
      { method: 'item/completed', params: { ...foreign, item: { type: 'agentMessage', id: 'child-answer', text: '核查完成，未修改文件' } } },
      { method: 'warning', params: { ...foreign, message: 'child warning' } },
      { method: 'error', params: { ...foreign, error: { message: 'child failure' }, willRetry: false } },
      { method: 'error', params: { ...foreign, error: { message: 'child retry' }, willRetry: true } },
      { id: 'child-approval', method: 'item/fileChange/requestApproval', params: foreign },
      { method: 'thread/tokenUsage/updated', params: { ...foreign, tokenUsage: { last: { inputTokens: 999 } } } },
      { method: 'item/started', params: { ...foreign, item: { id: 'child-tool', type: 'commandExecution', command: 'child command' } } },
      { method: 'item/completed', params: { ...foreign, item: { id: 'child-tool', type: 'commandExecution', aggregatedOutput: 'child output' } } },
      { method: 'turn/completed', params: { threadId: foreign.threadId, turn: { id: foreign.turnId, status: 'completed' } } },
      { delayMs: 150, method: 'item/completed', params: { ...owner, item: { type: 'agentMessage', id: 'parent-answer', text: '已实现管理指令并完成验证' } } },
      // A child finishing after the parent's answer must not replace it either.
      { delayMs: 175, method: 'item/completed', params: { ...foreign, item: { type: 'agentMessage', id: 'late-child-answer', text: '只读报告' } } },
      { delayMs: 200, method: 'thread/tokenUsage/updated', params: { ...owner, tokenUsage: { last: { inputTokens: 12 } } } },
      { delayMs: 250, method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const onOutput = vi.fn(), onUsage = vi.fn(), onSessionId = vi.fn(), onNativeTurn = vi.fn()
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: '实现管理指令', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events), ...(mode === 'before-ack' ? { FAKE_LATE_TURN_ACK: '1' } : {}) },
      signal: AbortSignal.timeout(10_000), onOutput, onUsage, onSessionId, onNativeTurn, onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })
    expect(result).toMatchObject({ summary: '已实现管理指令并完成验证', sessionId: owner.threadId, nativeTurnId: owner.turnId })
    expect(onNativeTurn.mock.calls).toEqual([[owner.threadId, owner.turnId]])
    expect(onSessionId.mock.calls.every(([id]) => id === owner.threadId)).toBe(true)
    expect(onOutput.mock.calls.filter(([kind]) => kind !== 'start')).toEqual([
      ['delta', '正在实现', { itemId: 'parent-progress', streamId: 'thread-new:native-turn-new:parent-progress' }],
      ['response', '已实现管理指令并完成验证', { itemId: 'parent-answer', streamId: 'thread-new:native-turn-new:parent-answer' }]
    ])
    expect(onUsage).toHaveBeenCalledTimes(1)
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ inputTokens: 12 }))
    expect(result.transcript).toContain('child failure')
    const saved = JSON.parse(await fs.readFile(path.join(root, '.modmind', 'external-agents', 'session-codex.json'), 'utf8'))
    expect(saved.sessionId).toBe(owner.threadId)
  })

  it('answers child requests without failing the parent and interrupts only the parent turn', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-child-request-'))
    temporaryRoots.push(root)
    const project = { name: 'Requests', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'requests', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root, true)
    const events = [
      { method: 'thread/started', params: { thread: { id: 'child-thread' } } },
      { method: 'turn/started', params: { threadId: 'child-thread', turn: { id: 'child-turn' } } },
      { id: 'child-approval', method: 'item/commandExecution/requestApproval', params: { threadId: 'child-thread', turnId: 'child-turn' } },
      { id: 'child-input', method: 'item/tool/requestUserInput', params: { threadId: 'child-thread', turnId: 'child-turn', questions: [{ id: 'q' }] } },
      { delayMs: 150, method: 'item/completed', params: { threadId: 'thread-new', turnId: 'native-turn-new', item: { type: 'agentMessage', id: 'progress', text: 'parent ready' } } }
    ]
    const controller = new AbortController()
    const onOutput = vi.fn((kind: string, content: string) => { if (content === 'parent ready') controller.abort() })
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) },
      signal: controller.signal, onOutput, onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'AbortError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.find(r => r.id === 'child-approval')).toEqual({ id: 'child-approval', result: { decision: 'decline' } })
    expect(requests.find(r => r.id === 'child-input')).toEqual({ id: 'child-input', result: { answers: { q: { answers: [] } } } })
    expect(requests.find(r => r.method === 'turn/interrupt')?.params).toEqual({ threadId: 'thread-new', turnId: 'native-turn-new' })
    expect(onOutput.mock.calls.some(([kind]) => kind === 'warning')).toBe(false)
  })

  it.each(['explicit', 'disk', 'fork', 'fresh'])('selects history only when needed: %s', async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-prompt-selection-'))
    temporaryRoots.push(root)
    const project = { name: 'History', path: root, loader: 'paper', minecraftVersion: '1.20.1', namespace: 'history', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root)
    if (mode === 'disk') {
      const pointer = path.join(root, '.modmind', 'external-agents', 'session-codex.json')
      await fs.mkdir(path.dirname(pointer), { recursive: true })
      await fs.writeFile(pointer, JSON.stringify({ kind: 'codex', sessionId: 'existing', projectPath: root }))
    }
    const turns: string[] = []
    await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project,
      prompt: 'CURRENT_ONLY', fallbackPrompt: 'HISTORY_FALLBACK', resumeSession: mode === 'disk',
      ...(mode === 'explicit' ? { sessionId: 'existing' } : {}),
      ...(mode === 'fork' ? { forkFrom: { sessionId: 'existing', nativeMode: 'native' as const } } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: AbortSignal.timeout(10_000),
      onNativeTurn: async (session, turn) => { turns.push(`${session}:${turn}`) },
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const text = requests.find(r => r.method === 'turn/start').params.input[0].text
    expect(text).toContain(mode === 'fresh' ? 'HISTORY_FALLBACK' : 'CURRENT_ONLY')
    expect(text).not.toContain(mode === 'fresh' ? 'CURRENT_ONLY' : 'HISTORY_FALLBACK')
    expect(turns).toHaveLength(1)
  })

  it('records a native turn before cancellation without a final answer', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-interrupted-turn-'))
    temporaryRoots.push(root)
    const project = { name: 'Interrupted', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'interrupted', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root, true)
    const controller = new AbortController()
    const saved: string[] = []
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: controller.signal,
      onNativeTurn: async (session, turn) => { saved.push(`${session}:${turn}`); controller.abort() },
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(saved).toEqual(['thread-new:native-turn-new'])
  })

  it('confirms a Codex stop while the native turn is queued for storage', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-stop-backlog-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Stop backlog', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'stop_backlog', createdAt: '' }
    const fake = await fakeAppServer(root, true)
    const controller = new AbortController()
    let releaseWrite!: () => void
    const pendingWrite = new Promise<void>(resolve => { releaseWrite = resolve })
    const saved = vi.fn()
    const stopped = vi.fn()
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'Stop this turn',
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: controller.signal,
      onNativeTurn: async (session, turn) => {
        controller.abort()
        await pendingWrite
        saved(session, turn)
      },
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    }).then(() => stopped('completed'), error => stopped(error.name))
    try {
      await vi.waitFor(() => expect(stopped).toHaveBeenCalledWith('AbortError'), { timeout: 3_000 })
      const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(requests.find(request => request.method === 'turn/interrupt')?.params).toEqual({ threadId: 'thread-new', turnId: 'native-turn-new' })
      expect(saved).not.toHaveBeenCalled()
    } finally {
      releaseWrite()
      await run
    }
    expect(saved).toHaveBeenCalledExactlyOnceWith('thread-new', 'native-turn-new')
  })

  it('retains the native turn when completion has no answer', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-empty-turn-'))
    temporaryRoots.push(root)
    const project = { name: 'Empty', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'empty', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const runner = path.join(root, 'fake-app-server.mjs')
    await fs.writeFile(runner, (await fs.readFile(runner, 'utf8')).replaceAll("text:'完成'", "text:''").replaceAll("delta:'完成'", "delta:''"))
    const saved: string[] = []
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: AbortSignal.timeout(10_000),
      onNativeTurn: async (session, turn) => { saved.push(`${session}:${turn}`) },
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'ExternalAgentOutputError' })
    expect(saved).toEqual(['thread-new:native-turn-new'])
  })

  it('isolates new subscription threads, resumes them privately, and unarchives only the selected legacy thread', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-account-history-'))
    temporaryRoots.push(root)
    const project = { name: 'History', path: root, loader: 'fabric', namespace: 'history' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const original = path.join(root, 'desktop'), isolated = path.join(root, 'modmind-account')
    await fs.mkdir(original)
    const run = (sessionId?: string, archived?: string) => runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, modelProvider: 'openai',
      subscriptionHome: isolated, sessionId, prompt: 'Continue', persistentRetry: true, fallbackPrompt: 'HISTORY',
      env: { CODEX_HOME: original, FAKE_APP_SERVER_LOG: fake.log, FAKE_HOME_LOG: '1', FAKE_ARCHIVED_THREAD: archived },
      signal: AbortSignal.timeout(12_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })
    expect((await run()).sessionId).toBe('thread-new')
    const resumed = await run('thread-new')
    expect(resumed.sessionId).toBe('thread-new')
    expect(resumed.transcript).not.toContain('.signature')
    const legacy = await run('old-thread', 'old-thread')
    expect(legacy.sessionId).toBe('old-thread')
    expect(legacy.transcript).not.toContain('archived-history-fixture')
    await expect(run('other-thread', 'unrelated-thread')).rejects.toThrow('unrelated-thread')
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'thread/unarchive').map(r => [r.home, r.params.threadId])).toEqual([[original, 'old-thread']])
    expect(requests.filter(r => r.method === 'thread/start').map(r => r.home)).toEqual([isolated])
    expect(requests.filter(r => r.method === 'turn/start').map(r => [r.home, r.params.threadId])).toEqual([
      [isolated, 'thread-new'], [isolated, 'thread-new'], [original, 'old-thread']
    ])
    expect(requests.filter(r => r.method === 'getAuthStatus').map(r => r.home)).toEqual([original, original])
    expect(requests.filter(r => r.method === 'account/login/start').map(r => r.home)).toEqual([isolated, isolated])
  }, 30_000)

  it.each(['error', 'turn/completed'])('pauses on a subscription usage limit without retrying (%s)', async (method) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-subscription-limit-'))
    temporaryRoots.push(root)
    const project = { name: 'Limit', path: root, loader: 'fabric', namespace: 'limit' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const error = { message: 'Usage exhausted', codexErrorInfo: 'usageLimitExceeded' }
    const event = { method, params: { threadId: 'thread-new', ...(method === 'error'
      ? { turnId: 'native-turn-new', willRetry: true, error }
      : { turn: { id: 'native-turn-new', status: 'failed', error } }) } }
    const onOutput = vi.fn()
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, modelProvider: 'openai', prompt: 'test',
      persistentRetry: true, env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify([event]) },
      signal: AbortSignal.timeout(10_000), onOutput, onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'WorkbenchTaskPausedError', needsUser: true, message: '你的codex账户已达到限额，请等待限额重置' })
    expect(onOutput.mock.calls.some(([kind]) => kind === 'retry')).toBe(false)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
  })

  it('pauses on a busy native writer and resumes the same thread on manual retry', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-busy-writer-'))
    temporaryRoots.push(root)
    const project = { name: 'Writer', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'writer', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const onSessionId = vi.fn()
    const onOutput = vi.fn()
    const run = (env: Record<string, string>) => runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, sessionId: 'held-thread',
      prompt: 'continue once', fallbackPrompt: 'SAVED HISTORY', persistentRetry: true, onSessionId,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_PERSISTED_TURN: JSON.stringify({ id: 'last-turn', status: 'completed' }), ...env },
      signal: AbortSignal.timeout(12_000), onOutput, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    const threadRequests = async () => (await fs.readFile(fake.log, 'utf8')).trim().split('\n')
      .map(line => JSON.parse(line)).filter(call => call.method.startsWith('thread/') || call.method === 'turn/start')
      .map(call => [call.method, call.params.threadId])

    await expect(run({
      FAKE_REJECT_METHOD: 'thread/resume', FAKE_REJECT_THREAD: 'held-thread', FAKE_REJECT_MESSAGE: 'thread held-thread already has an active writer'
    })).rejects.toMatchObject({ name: 'WorkbenchTaskPausedError', needsUser: true, message: '你在别的应用点开了这条对话，请完全退出那个应用后再试' })
    expect(await threadRequests()).toEqual([['thread/resume', 'held-thread']])
    expect(onSessionId).not.toHaveBeenCalled()
    expect(onOutput.mock.calls.some(([kind]) => kind === 'retry')).toBe(false)

    const result = await run({})
    expect(result.sessionId).toBe('held-thread')
    expect(onSessionId).toHaveBeenCalledWith('held-thread')
    expect(await threadRequests()).toEqual([['thread/resume', 'held-thread'], ['thread/resume', 'held-thread'], ['turn/start', 'held-thread']])
  })

  it('preserves a thread on a generic invalid API request', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-invalid-request-'))
    temporaryRoots.push(root)
    const project = { name: 'Request', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'request', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root)
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      sessionId: 'broken-thread', fallbackPrompt: 'HISTORY', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_REJECT_METHOD: 'thread/resume', FAKE_REJECT_MESSAGE: 'Invalid Responses API request' },
      signal: AbortSignal.timeout(10_000), onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })).rejects.toThrow()
    const requests = await fs.readFile(fake.log, 'utf8')
    expect(requests).toContain('thread/resume')
    expect(requests).not.toContain('thread/start')
  })

  it.each([false, true])('retains the original provider error before translation (completion=%s)', async (completion) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-raw-provider-error-'))
    temporaryRoots.push(root)
    const project = { name: 'Failure', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'failure', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root)
    const original = 'invalid_request_error: Unsupported parameter tools[0].strict (request id: req-original-456)'
    const info = { httpConnectionFailed: { httpStatusCode: 400 } }
    const output = vi.fn()
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', maxAttempts: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_STRUCTURED_ERROR: JSON.stringify(info), FAKE_ERROR_MESSAGE: original, ...(completion ? { FAKE_ERROR_COMPLETION: 'true' } : {}) },
      signal: AbortSignal.timeout(10_000), onOutput: output, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'ExternalAgentCompatibilityFailureError', cause: { message: original, codexErrorInfo: info } })
    const evidence = diagnosticJournal.snapshot().filter(event => event.operation === 'provider-error' && (event.data as { projectPath?: string })?.projectPath === root)
    expect(evidence.some(event => event.error?.message === original && JSON.stringify(event).includes('httpStatusCode'))).toBe(true)
    expect(JSON.stringify(output.mock.calls)).not.toContain('req-original-456')
  })

  it('keeps repeated provider warnings advisory with one display key and completes the same native turn', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-provider-warning-'))
    temporaryRoots.push(root)
    const project = { name: 'Notices', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'notices', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root)
    const warning = 'Heads up: Long threads and multiple compactions can cause the model to be less accurate.'
    const internalWarning = 'Configured filesystem path `:project_roots/.modmind` is not recognized by this version of Codex and will be ignored. Upgrade Codex if this path is required.'
    const onOutput = vi.fn()
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_WARNINGS: JSON.stringify([internalWarning, ...Array(55).fill(warning)]) },
      signal: AbortSignal.timeout(10_000), onOutput, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    expect(result.summary).toBe('完成')
    const warnings = onOutput.mock.calls.filter(([kind]) => kind === 'warning')
    expect(warnings).toHaveLength(55)
    expect(new Set(warnings.map(([, , identity]) => identity.notice.key)).size).toBe(1)
    expect(warnings.at(-1)?.[2].notice.occurrences).toBe(55)
    expect(JSON.stringify(onOutput.mock.calls)).not.toContain('操作失败')
    const evidence = diagnosticJournal.snapshot().filter(event => (event.data as { projectPath?: string })?.projectPath === root)
    expect(evidence.filter(event => event.operation === 'provider-warning')).toHaveLength(56)
    expect(evidence.some(event => event.operation === 'provider-warning' && event.message === internalWarning)).toBe(true)
    expect(evidence.some(event => event.level === 'error')).toBe(false)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
  })

  it('steers once for an owned compaction and retries an unconfirmed recall before accepting completion', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-recall-turn-')); temporaryRoots.push(root)
    const project = { name: 'Recall', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'recall', createdAt: '' } as ProjectInfo
    const fake = await fakeAppServer(root)
    const state: RequirementRecallCheckpoint = { seen: [] }
    const save = vi.fn(async () => {})
    const recall = new WorkbenchRequirementRecall(state, async () => '我自己测试', save)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const compact = { method: 'item/completed', params: { ...owner, item: { type: 'contextCompaction', id: 'compact-1' } } }
    const answer = { method: 'item/completed', params: { ...owner, item: { type: 'agentMessage', id: 'answer', text: '提前结束' } } }
    const done = { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    const batches = [[{ ...compact, params: { ...compact.params, threadId: 'foreign' } }, compact, compact, answer, done], [answer, done]]
    const output = vi.fn()
    await expect(runExternalAgent({ project, kind: 'codex', executable: fake.executable, forceCodexAppServer: true, prompt: '只出 JAR',
      bridge: { ...stubBridgeHandlers(project), requirementRecall: recall }, signal: AbortSignal.timeout(12_000), onProgress: vi.fn(), onOutput: output,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENT_BATCHES: JSON.stringify(batches) } })).rejects.toThrow('需求回读尚未成功')
    const calls = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(calls.filter(c => c.method === 'turn/steer')).toHaveLength(1)
    const starts = calls.filter(c => c.method === 'turn/start')
    expect(starts.map(c => c.params.input[0].text)).toEqual(['只出 JAR', expect.stringContaining(state.pending!)])
    expect(save).toHaveBeenCalledTimes(1)
    expect(state.seen).toHaveLength(1)
    expect(output.mock.calls.some(([kind, msg]) => kind === 'response' && msg === '提前结束')).toBe(false)
  }, 16_000)

  it('pauses a compaction loop without creating another attempt or deleting the native session', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-compaction-stall-'))
    temporaryRoots.push(root)
    const project = { name: 'Stall', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'stall', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root, true)
    const onNativeTurn = vi.fn(async () => undefined)
    const runOptions = {
      kind: 'codex' as const, executable: fake.executable, forceCodexAppServer: true, project, prompt: 'finish task',
      persistentRetry: true, retryDelayMs: 0, sessionId: 'original-thread',
      signal: AbortSignal.timeout(10_000), onNativeTurn, onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    }
    await expect(runExternalAgent({ ...runOptions, env: {
      FAKE_APP_SERVER_LOG: fake.log, FAKE_COMPACTIONS: JSON.stringify([1,2,3].map(id => ({ type: 'contextCompaction', id: String(id) })))
    } })).rejects.toMatchObject({ name: 'ExternalAgentContextStallError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
    expect(requests.find(request => request.method === 'turn/interrupt')?.params).toMatchObject({ threadId: 'original-thread', turnId: 'native-turn-new' })
    expect(onNativeTurn).toHaveBeenCalledWith('original-thread', 'native-turn-new')
    expect(requests.some(request => request.method === 'thread/start')).toBe(false)
    await fakeAppServer(root)
    await expect(runExternalAgent({ ...runOptions, env: { FAKE_APP_SERVER_LOG: fake.log } })).resolves.toMatchObject({ summary: '完成', sessionId: 'original-thread' })
  })

  it('waits for an active tool and cancels the proposed pause when it produces new evidence', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-stall-tool-boundary-'))
    temporaryRoots.push(root)
    const project = { name: 'Boundary', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'boundary', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root, true)
    const items = [
      { method: 'item/started', params: { item: { type: 'commandExecution', id: 'read', command: 'read source' } } },
      ...[1,2,3].map(id => ({ type: 'contextCompaction', id: String(id) })),
      { method: 'item/completed', delayMs: 100, params: { item: { type: 'commandExecution', id: 'read', command: 'read source', exitCode: 0, aggregatedOutput: 'new evidence' } } },
      { method: 'item/completed', delayMs: 150, params: { item: { type: 'agentMessage', id: 'answer', text: '有了新证据，完成' } } },
      { method: 'turn/completed', delayMs: 200, params: { turn: { id: 'native-turn-new', status: 'completed' } } }
    ]
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'investigate',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_COMPACTIONS: JSON.stringify(items) },
      signal: AbortSignal.timeout(10_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).resolves.toMatchObject({ summary: '有了新证据，完成' })
    expect(await fs.readFile(fake.log, 'utf8')).not.toContain('turn/interrupt')
  })

  it('does not pause a read-only investigation with new evidence between compactions', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-compaction-progress-'))
    temporaryRoots.push(root)
    const project = { name: 'Reads', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'reads', createdAt: new Date().toISOString() } as ProjectInfo
    const fake = await fakeAppServer(root)
    const items = Array.from({ length: 5 }, (_, i) => [
      { type: 'contextCompaction', id: `compact-${i}` },
      { type: 'commandExecution', id: `read-${i}`, command: `read file-${i}`, exitCode: 0, aggregatedOutput: `new source ${i}` }
    ]).flat()
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'investigate', readOnly: true,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_COMPACTIONS: JSON.stringify(items) },
      signal: AbortSignal.timeout(10_000), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).resolves.toMatchObject({ summary: '完成' })
  })

  it('uses app-server start, streams one answer, and records the native turn', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-app-server-start-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'App Server', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'app_server', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const onOutput = vi.fn()
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'diagnostic-secret-prompt', runId: 'diagnostic-probe-test', adapterRouteId: 'a'.repeat(32),
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: new AbortController().signal,
      onOutput, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    expect(result).toMatchObject({ summary: '完成', sessionId: 'thread-new', nativeTurnId: 'native-turn-new' })
    const identity = { itemId: 'answer', streamId: 'thread-new:native-turn-new:answer' }
    expect(onOutput).toHaveBeenCalledWith('delta', '完成', identity)
    expect(onOutput).toHaveBeenCalledWith('response', '完成', identity)
    const requests = await fs.readFile(fake.log, 'utf8')
    expect(requests).toContain('"method":"thread/start"')
    expect(requests).toContain('"approvalsReviewer":"user"')
    expect(requests).toContain('"sandbox":"danger-full-access"')
    expect(requests).toContain('"approvalPolicy":"never"')
    const turn = requests.trim().split('\n').map(line => JSON.parse(line)).find(request => request.method === 'turn/start')
    expect(turn.params.input[0].text).toContain('diagnostic-secret-prompt')
    expect(turn.params.input[0].text).not.toContain('MODMIND IDENTITY AND CURRENT CONNECTION')
    const inventory = requests.trim().split('\n').map(line => JSON.parse(line)).find(request => request.method === 'mcpServerStatus/list')
    expect(inventory?.params).toMatchObject({ threadId: 'thread-new', serverName: 'modmind', detail: 'toolsAndAuthOnly' })
    const toolEvidence = diagnosticJournal.snapshot().filter(event => event.operation === 'codex-tool-state'
      && (event.data as { runId?: string })?.runId === 'diagnostic-probe-test')
    expect(toolEvidence.map(event => event.phase)).toEqual(expect.arrayContaining(['catalog-ready', 'host-probe-ready', 'turn-submitted', 'turn-completed']))
    expect(toolEvidence.every(event => (event.data as { routeId?: string }).routeId === 'a'.repeat(32))).toBe(true)
    expect(JSON.stringify(toolEvidence)).not.toContain('diagnostic-secret-prompt')
  })

  it.each([false, true])('keeps native reconnects in the same turn (readOnly=%s)', async (readOnly) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-retry-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const onOutput = vi.fn()
    const audits: string[] = []
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', readOnly,
      persistentRetry: true, retryDelayMs: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_CONNECTION_ERROR: 'Reconnecting... 1/5', FAKE_NATIVE_RETRY: 'true' },
      signal: AbortSignal.timeout(10_000), onOutput, onProgress: () => undefined,
      onAttemptAudit: audit => { audits.push(audit.outcome) }, bridge: stubBridgeHandlers(project)
    })
    expect(result.summary).toBe('重连后完成')
    expect(onOutput).toHaveBeenCalledWith('retry', '正在自动重试连接，无需重复发送。', expect.objectContaining({ notice: expect.objectContaining({ key: 'retry' }) }))
    expect(onOutput).not.toHaveBeenCalledWith('retry', 'Reconnecting... 1/5')
    expect(audits).toEqual(['complete'])
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
  })

  it('warns only after consecutive native retries without a completed model message', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-retry-warning-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry', createdAt: '' }
    const fake = await fakeAppServer(root)
    const owner = { threadId: 'thread-new', turnId: 'native-turn-new' }
    const retry = { method: 'error', params: { ...owner, error: { message: 'socket hang up' }, willRetry: true } }
    const events = [retry, retry, retry,
      { method: 'item/completed', params: { ...owner, item: { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '已经整理好项目结构' } } },
      retry, retry, retry, retry, retry,
      { method: 'item/completed', params: { ...owner, item: { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '已恢复并完成任务' } } },
      { method: 'turn/completed', params: { threadId: owner.threadId, turn: { id: owner.turnId, status: 'completed' } } }
    ]
    const onOutput = vi.fn()
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', readOnly: true,
      persistentRetry: true, env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) },
      signal: AbortSignal.timeout(10_000), onOutput, onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).resolves.toMatchObject({ summary: '已恢复并完成任务' })
    const retryOutput = onOutput.mock.calls.filter(([kind]) => kind === 'retry' || kind === 'warning')
    expect(retryOutput.map(([kind]) => kind)).toEqual([...Array(7).fill('retry'), 'warning', 'retry'])
  })

  it.each(['Reconnecting... 5/5', 'socket hang up', 'Codex app-server turn/start 回执超时'])(
    'resumes the same session after terminal connection failure: %s', async (message) => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-terminal-retry-'))
      temporaryRoots.push(root)
      const project: ProjectInfo = { name: 'Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry', createdAt: new Date().toISOString() }
      const fake = await fakeAppServer(root)
      const audits: string[] = []
      const result = await runExternalAgent({
        kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
        persistentRetry: true, retryDelayMs: 1,
        env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_CONNECTION_ERROR: message },
        signal: AbortSignal.timeout(10_000), onOutput: () => undefined, onProgress: () => undefined,
        onAttemptAudit: audit => { audits.push(audit.outcome) }, bridge: stubBridgeHandlers(project)
      })
      expect(result.summary).toBe('完成')
      expect(audits).toEqual(['retry', 'complete'])
      const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(2)
      expect(requests.filter(request => request.method === 'turn/start')[1].params.input[0].text).not.toContain(WORKBENCH_REQUIRED_SKILL_RULES)
      expect(requests.find(request => request.method === 'thread/resume')?.params.threadId).toBe('thread-new')
    }
  )

  it.each([false, true])('recovers structured errors through the existing retry loop (completion=%s)', async (completion) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-structured-retry-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const audits: string[] = []
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      persistentRetry: true, retryDelayMs: 1,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_STRUCTURED_ERROR: JSON.stringify({ responseStreamDisconnected: { httpStatusCode: 503 } }), ...(completion ? { FAKE_ERROR_COMPLETION: 'true' } : {}) },
      signal: AbortSignal.timeout(10_000), onOutput: () => undefined, onProgress: () => undefined,
      onAttemptAudit: audit => { audits.push(audit.outcome) }, bridge: stubBridgeHandlers(project)
    })
    expect(result.summary).toBe('完成')
    expect(audits).toEqual(['retry', 'complete'])
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.find(request => request.method === 'thread/resume')?.params.threadId).toBe('thread-new')
  })

  it('overrides the model on a resumed native thread and on the actual turn', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-model-override-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Override', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'override', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'continue',
      sessionId: 'old-astra-thread', model: 'gpt-5.6-terra', modelProvider: 'thirdparty', reasoningEffort: 'high',
      providerConfig: { 'model_providers.thirdparty.base_url': 'http://127.0.0.1:1234/v1' },
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: new AbortController().signal,
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.find(r => r.method === 'thread/resume').params).toMatchObject({ threadId: 'old-astra-thread', model: 'gpt-5.6-terra', modelProvider: 'thirdparty' })
    expect(requests.find(r => r.method === 'thread/resume').params.developerInstructions).toContain('当前接入的模型是 gpt-5.6-terra。')
    expect(requests.find(r => r.method === 'turn/start').params).toMatchObject({ model: 'gpt-5.6-terra', effort: 'high' })
    expect(requests.find(r => r.method === 'turn/start').params.input[0].text).not.toContain('MODMIND IDENTITY AND CURRENT CONNECTION')
  })

  it.each([
    ['thread/resume', 'no rollout found for thread id broken-thread'],
    ['thread/resume', 'session not found'],
    ['thread/fork', 'no rollout found for thread id broken-thread'],
    ['turn/start', 'no rollout found for thread id broken-thread']
  ])('recovers a rejected native %s with the original task (%s)', async (method, message) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-missing-rollout-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Recovery', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'recovery', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const sessionFile = path.join(root, '.modmind', 'external-agents', 'session-codex.json')
    await fs.mkdir(path.dirname(sessionFile), { recursive: true })
    await fs.writeFile(sessionFile, JSON.stringify({ kind: 'codex', sessionId: 'broken-thread', projectPath: root }))
    const audits: string[] = []
    const sessions: string[] = []
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project,
      prompt: 'continue', fallbackPrompt: 'Original task: implement the new block; preserve completed changes.',
      resumeSession: true, retryDelayMs: 0, maxAttempts: 2,
      ...(method === 'thread/fork' ? { forkFrom: { sessionId: 'broken-thread', nativeMode: 'native' as const } } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_REJECT_METHOD: method, FAKE_REJECT_MESSAGE: message },
      signal: new AbortController().signal, onSessionId: id => sessions.push(id),
      onAttemptAudit: audit => audits.push(audit.outcome),
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    expect(result).toMatchObject({ summary: '完成', sessionId: 'thread-new' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === method && r.params.threadId === 'broken-thread')).toHaveLength(1)
    expect(requests.filter(r => r.method === 'thread/start')).toHaveLength(1)
    const turn = requests.find(r => r.method === 'turn/start' && r.params.threadId === 'thread-new')
    expect(turn.params.input[0].text).toContain('Original task: implement the new block')
    expect(sessions.at(-1)).toBe('thread-new')
    expect(audits).toEqual(['retry', 'complete'])
    expect(JSON.parse(await fs.readFile(sessionFile, 'utf8')).sessionId).toBe('thread-new')
  })

  it.each(['missing', 'unrelated'])('handles a %s native resume failure without reusing or deleting the wrong session', async (failure) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-native-recovery-failure-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Recovery Failure', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'recovery_failure', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const sessionFile = path.join(root, '.modmind', 'external-agents', 'session-codex.json')
    await fs.mkdir(path.dirname(sessionFile), { recursive: true })
    await fs.writeFile(sessionFile, JSON.stringify({ kind: 'codex', sessionId: 'broken-thread', projectPath: root }))
    const message = failure === 'missing' ? 'no rollout found for thread id broken-thread' : 'permission denied while reading project'
    await expect(runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'original task',
      resumeSession: true, retryDelayMs: 0, maxAttempts: 3,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_REJECT_METHOD: 'thread/resume', FAKE_REJECT_MESSAGE: message, FAKE_START_ERROR: 'permission denied while reading project' },
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })).rejects.toThrow('permission denied while reading project')
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'thread/resume')).toHaveLength(1)
    expect(requests.filter(r => r.method === 'thread/start')).toHaveLength(failure === 'missing' ? 1 : 0)
    if (failure === 'missing') await expect(fs.stat(sessionFile)).rejects.toMatchObject({ code: 'ENOENT' })
    else expect(JSON.parse(await fs.readFile(sessionFile, 'utf8')).sessionId).toBe('broken-thread')
  })

  it.each(['thread/resume', 'thread/fork'])('recovers original history by path after a missing %s index in a moved project', async (method) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-rollout-path-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Moved', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'moved', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const data = path.join(root, '.modmind', 'external-agents')
    const rollout = path.join(data, 'codex-homes', 'old-scope', 'old-provider', 'sessions', '2026', '09', '02', 'rollout-2026-09-02-broken-thread.jsonl')
    const history = `${JSON.stringify({ type: 'session_meta', payload: { id: 'broken-thread' } })}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'Original conversation' } })}\n`
    await fs.mkdir(path.dirname(rollout), { recursive: true })
    await fs.writeFile(rollout, history)
    const sessionFile = path.join(data, 'session-codex.json')
    await fs.writeFile(sessionFile, JSON.stringify({ kind: 'codex', sessionId: 'broken-thread', projectPath: path.join(root, 'old-project-location') }))
    const recoveryEvents: Array<{ phase: string }> = []
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'continue',
      resumeSession: true, maxAttempts: 1, sessionHome: path.join(data, 'codex-homes', 'new-scope', 'quota'),
      onContextRecovery: event => recoveryEvents.push(event),
      ...(method === 'thread/fork' ? { forkFrom: { sessionId: 'broken-thread', lastTurnId: 'boundary-turn', nativeMode: 'native' as const } } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_REJECT_METHOD: method, FAKE_REJECT_MESSAGE: 'failed to resolve rollout path: file does not exist (code -32600)' },
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    expect(result.sessionId).toBe(method === 'thread/fork' ? 'thread-fork' : 'broken-thread')
    expect(recoveryEvents.map(event => event.phase)).toEqual(['native-failure', 'rollout-success'])
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'thread/start')).toHaveLength(0)
    const restores = requests.filter(r => r.method === method)
    expect(restores).toHaveLength(2)
    expect(restores[1].params).toMatchObject({ threadId: 'broken-thread', path: rollout, cwd: root, ...(method === 'thread/fork' ? { lastTurnId: 'boundary-turn' } : {}) })
    expect(await fs.readFile(rollout, 'utf8')).toBe(history)
    expect(JSON.parse(await fs.readFile(sessionFile, 'utf8'))).toMatchObject({ sessionId: result.sessionId, projectPath: root })
  })

  it.each(['start', 'resume', 'fork', 'read-only'] as const)('applies the selected policy to app-server %s and its launch arguments', async (mode) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-approval-mode-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Approval', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'approval', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'continue', approvalMode: 'yolo',
      readOnly: mode === 'read-only',
      ...(mode === 'resume' ? { sessionId: 'existing-thread' } : {}),
      ...(mode === 'fork' ? { forkFrom: { sessionId: 'existing-thread', nativeMode: 'native' as const } } : {}),
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: new AbortController().signal,
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const method = mode === 'resume' ? 'thread/resume' : mode === 'fork' ? 'thread/fork' : 'thread/start'
    const policy = { sandbox: mode === 'read-only' ? 'read-only' : 'danger-full-access' }
    expect(requests.find(r => r.method === method).params).toMatchObject({ approvalPolicy: 'never', approvalsReviewer: 'user', ...policy })
    const identity = requests.find(r => r.method === method).params.developerInstructions
    expect(identity).toContain(`我是 ModMind ${mode === 'read-only' ? '灵感台' : '工作台'}，基于 Codex`)
    expect(identity).toContain('当前通过 Codex 使用默认模型，接入信息未提供具体模型名称。')
    const args = JSON.parse((await fs.readFile(fake.log + '.args.jsonl', 'utf8')).trim())
    expect(args).toEqual(expect.arrayContaining(nativePermissionArgs('codex', mode === 'read-only', 'yolo', root)))
    expect(args).toEqual(expect.arrayContaining(['mcp_servers.modmind.default_tools_approval_mode="approve"']))
    if (mode === 'read-only') expect(args).not.toContain('--dangerously-bypass-approvals-and-sandbox')
    else expect(args).toContain('--dangerously-bypass-approvals-and-sandbox')
  })

  it('hands ModMind MCP tool approval to the bridge instead of Codex policy', async () => {
    // Codex rejects non-read-only MCP tools with "MCP tool call requires
    // approval, but approval policy is never" whenever it runs with approval
    // policy never, which is every read-only and YOLO ModMind run.
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-mcp-approval-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'MCP Approval', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'mcp_approval', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const run = async (readOnly: boolean) => {
      await runExternalAgent({
        kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'continue', readOnly,
        approvalMode: 'yolo', env: { FAKE_APP_SERVER_LOG: fake.log }, signal: new AbortController().signal,
        onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
      })
      return (await fs.readFile(fake.log + '.args.jsonl', 'utf8')).trim().split('\n').map(line => JSON.parse(line)).at(-1) as string[]
    }
    expect(await run(false)).toEqual(expect.arrayContaining(['mcp_servers.modmind.default_tools_approval_mode="approve"']))
    expect(await run(true)).toEqual(expect.arrayContaining(['mcp_servers.modmind.default_tools_approval_mode="approve"']))

    // The managed `codex exec` fallback starts the same bridge and needs the same setting.
    const script = path.join(root, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh')
    const argsLog = path.join(root, 'exec-args.txt')
    const lines = ['{"type":"item.completed","item":{"type":"agent_message","text":"done"}}', '{"type":"turn.completed"}']
    await fs.writeFile(script, process.platform === 'win32'
      ? `@echo off\r\necho %* > "${argsLog}"\r\n${lines.map(line => `echo ${line}`).join('\r\n')}\r\n`
      : `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsLog}'\n${lines.map(line => `printf '%s\\n' '${line}'`).join('\n')}\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)
    await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'continue', readOnly: true, approvalMode: 'yolo',
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    // Wrapper shell quoting may escape the value, so match the config key only.
    expect(await fs.readFile(argsLog, 'utf8')).toContain('mcp_servers.modmind.default_tools_approval_mode')
  })

  it.each([1, 3])('falls back immediately to manual in the same session and never loops (%s service failures)', async (failures) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-approval-retry-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Approval Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'approval_retry', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const warnings: string[] = []
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'continue', persistentRetry: true, retryDelayMs: 0, approvalMode: 'auto-review',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_APPROVAL_FAILURES: String(failures) }, signal: new AbortController().signal,
      onApproval: async () => 'deny', onOutput: (_kind, content) => { warnings.push(content) }, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    if (failures === 1) await expect(run).resolves.toMatchObject({ summary: '完成' })
    else await expect(run).rejects.toMatchObject({ name: 'AutomaticApprovalUnavailableError' })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')).toHaveLength(2)
    expect(requests.find(r => r.method === 'thread/resume').params).toMatchObject({ approvalsReviewer: 'user', approvalPolicy: 'on-request', threadId: 'thread-new', permissions: 'modmind-protected' })
    expect(warnings.some(message => message.includes('已回退到手动审批'))).toBe(true)
  }, 15_000)

  it.each(['allow', 'allow-session', 'deny'] as const)('waits for manual Codex command approval and sends %s', async decision => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-manual-approval-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Manual', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'manual', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const events = [
      { id: 'approval-1', method: 'item/commandExecution/requestApproval', params: { threadId: 'thread-new', turnId: 'native-turn-new', itemId: 'command-1', command: 'npm test', cwd: root, reason: '验证修改' } },
      { delayMs: 250, method: 'item/completed', params: { threadId: 'thread-new', turnId: 'native-turn-new', item: { type: 'agentMessage', id: 'answer', text: '完成' } } },
      { delayMs: 300, method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: 'native-turn-new', status: 'completed' } } }
    ]
    const onApproval = vi.fn(async request => { expect(request.detail).toBe('npm test'); return decision })
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', approvalMode: 'manual',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events), FAKE_LATE_TURN_ACK: '1' }, signal: new AbortController().signal,
      onApproval, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project) })
    expect(onApproval).toHaveBeenCalledTimes(1)
    expect(onApproval.mock.calls[0][0].fallbackReason).toBeUndefined()
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.find(r => r.id === 'approval-1').result).toEqual({ decision: decision === 'allow' ? 'accept' : decision === 'allow-session' ? 'acceptForSession' : 'decline' })
  })

  it('interrupts a hung automatic review and resumes with manual approval without a retry delay', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-review-timeout-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Timeout', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'manual', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', approvalMode: 'auto-review', approvalReviewTimeoutMs: 30,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_REVIEW_HANG: '1' }, signal: AbortSignal.timeout(5_000), onApproval: async () => 'deny',
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project) })
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/interrupt')).toHaveLength(1)
    expect(requests.find(r => r.method === 'thread/resume').params.approvalsReviewer).toBe('user')
  })

  it.each(['resolved', 'read-only', 'foreign', 'denied-review'] as const)('does not leave stale manual requests or convert denials into failures: %s', async variant => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-approval-cancel-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Manual Cancel', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'manual', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    let aborted = false
    const approval = { id: 'approval-cancel', method: 'item/commandExecution/requestApproval', params: { threadId: variant === 'foreign' ? 'other-thread' : 'thread-new', turnId: 'native-turn-new', itemId: 'command', command: 'npm test' } }
    const events = [
      ...(variant === 'denied-review' ? [{ method: 'item/autoApprovalReview/completed', params: { threadId: 'thread-new', turnId: 'native-turn-new', reviewId: 'review', review: { status: 'denied', rationale: 'Risk too high' } } }] : [approval]),
      { delayMs: 80, method: 'serverRequest/resolved', params: { requestId: 'approval-cancel' } },
      { delayMs: 150, method: 'item/completed', params: { threadId: 'thread-new', turnId: 'native-turn-new', item: { type: 'agentMessage', id: 'answer', text: '完成' } } },
      { delayMs: 200, method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: 'native-turn-new', status: 'completed' } } }
    ]
    const onApproval = vi.fn((_request, signal: AbortSignal) => new Promise<'deny'>(resolve => signal.addEventListener('abort', () => { aborted = true; resolve('deny') }, { once: true })))
    await runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test', approvalMode: variant === 'denied-review' ? 'auto-review' : 'manual', readOnly: variant === 'read-only',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify(events) }, signal: new AbortController().signal,
      onApproval, onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project) })
    expect(onApproval).toHaveBeenCalledTimes(variant === 'resolved' ? 1 : 0)
    expect(aborted).toBe(variant === 'resolved')
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')).toHaveLength(1)
    if (variant === 'resolved') expect(requests.find(r => r.id === 'approval-cancel')).toBeUndefined()
    else if (variant !== 'denied-review') expect(requests.find(r => r.id === 'approval-cancel').result).toEqual({ decision: 'decline' })
  })

  it('finishes after CLI exit even when a descendant retains its output pipes', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-cli-pipes-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Pipes', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'pipes', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const started = Date.now()
    const result = await runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_KEEP_STDIO: '1' }, signal: new AbortController().signal,
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    expect(result.summary).toBe('完成')
    expect(Date.now() - started).toBeLessThan(3000)
  }, 6000)

  it('automatically resumes the same task using the latest model without a continue action', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-live-switch-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Switch', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'switch', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const live = new LiveConfiguration()
    let model = 'A'
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    const output: string[] = []
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'remember marker HS-47',
      liveConfiguration: live,
      refreshConfiguration: async () => ({ model, env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_WAIT_MODEL: 'A' } }),
      signal: new AbortController().signal, onStarted: started,
      onOutput: (kind, text) => output.push(`${kind}:${text}`), onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    await ready
    const b = live.begin()
    model = 'B'
    const c = live.begin()
    model = 'C'
    live.finish(b)
    live.finish(c)
    expect((await run).summary).toBe('完成')
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start').map(r => r.params.model)).toEqual(['A', 'C'])
    const currentIdentity = requests.find(r => r.method === 'thread/resume').params.developerInstructions
    expect(currentIdentity).toContain('当前接入的模型是 C。')
    expect(currentIdentity).not.toContain('当前接入的模型是 A。')
    expect(requests.find(r => r.method === 'thread/resume').params.threadId).toBe('thread-new')
    expect(requests.filter(r => r.method === 'turn/start')[1].params.input[0].text).toContain('HS-47')
    expect(output.some(line => line.startsWith('error:'))).toBe(false)
  }, 15_000)

  it.each(['changed', 'unchanged', 'generic-404', 'second-failure'])('bounds catalog refresh after a group change: %s', async (scenario) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-group-switch-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Group Switch', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'group_switch', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    let scans = 0
    const failure = scenario === 'generic-404' ? 'unexpected status 404 Not Found: endpoint missing'
      : 'unexpected status 404 Not Found: Model "A" is not supported by any configured account in this group'
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'finish marker GROUP-47',
      persistentRetry: true, retryDelayMs: 0, liveConfiguration: new LiveConfiguration(),
      refreshConfiguration: async () => ({
        model: ++scans === 1 || scenario === 'unchanged' ? 'A' : 'B',
        env: {
          FAKE_APP_SERVER_LOG: fake.log, FAKE_CONNECTION_ERROR: failure,
          ...(scenario === 'second-failure' ? { FAKE_REPEAT_CONNECTION_ERROR: 'true' } : {})
        }
      }),
      signal: new AbortController().signal,
      onSessionId: () => undefined, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })
    if (scenario === 'changed') await expect(run).resolves.toMatchObject({ summary: '完成' })
    else await expect(run).rejects.toThrow('404')
    expect(scans).toBe(scenario === 'generic-404' ? 1 : 2)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    const starts = requests.filter(r => r.method === 'turn/start')
    expect(starts.map(r => r.params.model)).toEqual(scenario === 'changed' || scenario === 'second-failure' ? ['A', 'B'] : ['A'])
    if (scenario === 'changed') {
      expect(requests.find(r => r.method === 'thread/resume').params.threadId).toBe('thread-new')
      expect(starts[1].params.input[0].text).toContain('GROUP-47')
    }
  }, 15_000)

  it('does not restart a live task after the user cancels during a configuration change', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-live-cancel-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Cancel', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'cancel', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root, true)
    const live = new LiveConfiguration()
    const controller = new AbortController()
    let started!: () => void
    const ready = new Promise<void>(resolve => { started = resolve })
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test',
      liveConfiguration: live, refreshConfiguration: async () => ({ model: 'A', env: { FAKE_APP_SERVER_LOG: fake.log } }),
      signal: controller.signal, onStarted: started,
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    const rejected = expect(run).rejects.toMatchObject({ name: 'AbortError' })
    await ready
    const next = live.begin()
    controller.abort()
    live.finish(next)
    await rejected
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')).toHaveLength(1)
  }, 15_000)

  it('waits for an in-flight tool and carries its receipt into the automatic continuation', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-live-tool-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Tool Switch', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'tool_switch', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root)
    const live = new LiveConfiguration()
    let model = 'A'
    let toolStarted!: () => void
    const started = new Promise<void>(resolve => { toolStarted = resolve })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let writes = 0
    let configurations = 0
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, runId: 'tool-test', prompt: 'Write once',
      liveConfiguration: live,
      refreshConfiguration: async () => {
        configurations++
        return { model, env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_WAIT_MODEL: 'A', FAKE_TOOL_BRIDGE: path.join(root, '.modmind', 'external-agents', 'runs', 'tool-test', 'bridge.json') } }
      },
      signal: new AbortController().signal,
      onOutput: () => undefined, onProgress: () => undefined,
      bridge: { ...stubBridgeHandlers(project), applyEdits: async () => { toolStarted(); await gate; writes++; return { receipt: 'written-once-47' } } }
    })
    await started
    const revision = live.begin()
    model = 'B'
    live.finish(revision)
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(configurations).toBe(1)
    expect(writes).toBe(0)
    release()
    await run
    expect(writes).toBe(1)
    const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
    expect(requests.filter(r => r.method === 'turn/start')[1].params.input[0].text).toContain('written-once-47')
  }, 15_000)

  it('forks before the mapped native turn and interrupts without waiting for process death', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-app-server-interrupt-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'App Server Interrupt', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'app_server_interrupt', createdAt: new Date().toISOString() }
    const fake = await fakeAppServer(root, true)
    const controller = new AbortController()
    let started!: () => void
    const ready = new Promise<void>((resolve) => { started = resolve })
    const run = runExternalAgent({
      kind: 'codex', executable: fake.executable, forceCodexAppServer: true, project, prompt: 'test fork',
      forkFrom: { sessionId: 'thread-source', beforeTurnId: 'native-turn-old', nativeMode: 'native' },
      env: { FAKE_APP_SERVER_LOG: fake.log }, signal: controller.signal, onStarted: started,
      onOutput: () => undefined, onProgress: () => undefined, bridge: stubBridgeHandlers(project)
    })
    await ready
    controller.abort()
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    const requests = await fs.readFile(fake.log, 'utf8')
    expect(requests).toContain('"method":"thread/fork"')
    expect(requests).toContain('"beforeTurnId":"native-turn-old"')
    expect(requests).toContain('"method":"turn/interrupt"')
  })

  it('stops an unresponsive Codex turn after the first process termination fails', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-stop-retry-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Stop', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'stop_retry', createdAt: '' }
    const fake = await fakeAppServer(root, true)
    const controller = new AbortController()
    const terminate = vi.spyOn(processTree, 'terminateProcessTree').mockRejectedValueOnce(new Error('fixture termination failure'))
    try {
      const started = Date.now()
      await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true,
        project, prompt: 'Stop this turn', signal: controller.signal, persistentRetry: true,
        env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: '[]', FAKE_IGNORE_SHUTDOWN: '1' },
        onStarted: () => controller.abort(), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
      })).rejects.toMatchObject({ name: 'AbortError' })
      expect(terminate).toHaveBeenCalledTimes(2)
      expect(Date.now() - started).toBeLessThan(8_000)
      const requests = (await fs.readFile(fake.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
      expect(requests.filter(request => request.method === 'turn/interrupt')).toHaveLength(1)
      expect(requests.filter(request => request.method === 'turn/start')).toHaveLength(1)
    } finally { terminate.mockRestore() }
  }, 15_000)

  it('interrupts Codex even if another abort listener stops event propagation', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-stop-listener-')); temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Stop', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'stop_listener', createdAt: '' }
    const fake = await fakeAppServer(root, true)
    const controller = new AbortController()
    controller.signal.addEventListener('abort', event => event.stopImmediatePropagation(), { once: true })
    await expect(runExternalAgent({ kind: 'codex', executable: fake.executable, forceCodexAppServer: true,
      project, prompt: 'Stop this turn', signal: controller.signal,
      env: { FAKE_APP_SERVER_LOG: fake.log, FAKE_TURN_EVENTS: JSON.stringify([
        { delayMs: 1_500, method: 'turn/completed', params: { threadId: 'thread-new', turn: { id: 'native-turn-new', status: 'interrupted' } } }
      ]) },
      onStarted: () => controller.abort(), onOutput: vi.fn(), onProgress: vi.fn(), bridge: stubBridgeHandlers(project)
    })).rejects.toMatchObject({ name: 'AbortError' })
    expect(await fs.readFile(fake.log, 'utf8')).toContain('"method":"turn/interrupt"')
  })

  it('passes a per-run Codex reasoning effort without changing global configuration', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-run-effort-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Run Effort', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'run_effort', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const argsFile = path.join(root, 'args.json')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));`,
      "process.stdin.resume(); process.stdin.on('end', () => {",
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'fast answer'}}));",
      "console.log(JSON.stringify({type:'turn.completed'}));",
      "});"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)

    await runExternalAgent({
      kind: 'codex', executable, project, prompt: 'quick idea', reasoningEffort: 'low',
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })

    const args = JSON.parse(await fs.readFile(argsFile, 'utf8')) as string[]
    expect(args).toContain('model_reasoning_effort="low"')
  }, 20_000)

  it.each([
    {kind: 'codex' as const, mode: 'new'},
    {kind: 'codex' as const, mode: 'resumed'},
    {kind: 'codex' as const, mode: 'read-only'}
  ])('delivers skill routing to $kind $mode workspace turns without embedding skill bodies', async ({kind, mode}) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-skill-routing-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Skill Routing', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'skill_routing', createdAt: new Date().toISOString()}
    const receivedFile = path.join(root, 'received.json')
    const skillsDirectory = path.join(root, '.modmind', 'external-agents', 'runs', 'routing-test', 'skills')
    const skillSource = path.join(root, 'bundled-skills')
    const selectedSkill = mode === 'read-only' ? 'minecraft-content-assets' : 'minecraft-build-repair'
    await fs.mkdir(path.join(skillSource, selectedSkill), {recursive: true})
    await fs.writeFile(path.join(skillSource, selectedSkill, 'SKILL.md'), 'SKILL_BODY_MUST_STAY_ON_DISK', 'utf8')
    const runner = path.join(root, 'fake-agent.mjs')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      "let input = ''; let done = false;",
      "function finish() { if (done) return; done = true;",
      "const prompt = input;",
      `const skillBody = fs.readFileSync(${JSON.stringify(path.join(skillsDirectory, selectedSkill, 'SKILL.md'))}, 'utf8');`,
      `const agents = fs.readFileSync(${JSON.stringify(path.join(path.dirname(skillsDirectory), 'AGENTS.md'))}, 'utf8');`,
      `fs.writeFileSync(${JSON.stringify(receivedFile)}, JSON.stringify({prompt, skillBody, agents, skillNames: fs.readdirSync(${JSON.stringify(skillsDirectory)}), args: process.argv.slice(2)}));`,
      "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'完成'}}));",
      "console.log(JSON.stringify({type:'turn.completed'}));",
      "process.exit(0); }",
      "process.stdin.setEncoding('utf8');",
      "process.stdin.on('data', chunk => { input += chunk; });",
      "process.stdin.on('end', finish);"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? '@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n'
      : '#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n', 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    await runExternalAgent({
      kind, executable, project, prompt: '谢谢', runId: 'routing-test', workflowSourceDirectory: skillSource,
      ...(mode === 'resumed' ? {sessionId: 'existing-native-thread'} : {}),
      readOnly: mode === 'read-only',
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })
    const received = JSON.parse(await fs.readFile(receivedFile, 'utf8')) as {prompt: string; skillBody: string; agents: string; skillNames: string[]; args: string[]}
    expect(received.prompt).toContain('谢谢')
    expect(received.prompt).not.toContain('SKILL_BODY_MUST_STAY_ON_DISK')
    expect(received.skillBody).toBe('SKILL_BODY_MUST_STAY_ON_DISK')
    expect(received.agents).toContain(WORKBENCH_REQUIRED_SKILL_RULES)
    expect(received.agents).toContain('- ' + selectedSkill + '：')
    expect(received.agents).not.toContain('SKILL_BODY_MUST_STAY_ON_DISK')
    const identity = JSON.parse(received.args.find(arg => arg.startsWith('developer_instructions='))!.slice('developer_instructions='.length))
    expect(identity).toContain(`我是 ModMind ${mode === 'read-only' ? '灵感台' : '工作台'}，基于 Codex`)
    expect(identity).toContain('Do not preface ordinary identity/model answers with internal attribution')
    expect(identity).toContain('skill:AGENTS.md')
    expect(identity + received.prompt).not.toContain(WORKBENCH_REQUIRED_SKILL_RULES)
    expect(identity + received.prompt).not.toContain('SKILL_BODY_MUST_STAY_ON_DISK')
    expect(received.prompt).not.toContain('MODMIND IDENTITY AND CURRENT CONNECTION')
    if (mode === 'read-only') {
      expect(identity).toContain('skill:modmind-inspiration/SKILL.md')
      expect(received.skillNames).not.toContain('minecraft-build-repair')
      expect(received.prompt).toContain('Internet research is available through modmind_web_search and modmind_web_read')
    }
    if (mode === 'resumed') expect(received.args).toContain('existing-native-thread')
    expect(identity).toContain('modmind_mcp_probe')
  }, 20_000)

  it('keeps retry prompts to the single continuation instruction', () => {
    expect(externalAgentRetryPrompt()).toBe('继续')
    expect(externalAgentAttemptPrompt({prompt: '原始任务', fallbackPrompt: '备用任务'}, 1)).toEqual({prompt: '继续', retryOnly: true})
    expect(externalAgentAttemptPrompt({prompt: '原始任务', fallbackPrompt: '备用任务'}, 1, false)).toEqual({prompt: '备用任务'})
    expect(externalAgentAttemptPrompt({prompt: '原始任务', fallbackPrompt: '备用任务'}, 0)).toEqual({prompt: '原始任务', fallbackPrompt: '备用任务'})
  })

  it('recognizes Codex terminal events without requiring a tool call', () => {
    expect(isExternalAgentCompletionEvent({ type: 'turn.completed' })).toBe(true)
    expect(isExternalAgentCompletionEvent({ type: 'event_msg', payload: { type: 'task_complete' } })).toBe(true)
    expect(isExternalAgentCompletionEvent({ type: 'item.completed' })).toBe(false)
  })

  it('detects backend rejections of a resumed conversation', () => {
    expect(isResumedPromptRejection({error: {code: 'invalid_prompt', message: 'Invalid Responses API request'}})).toBe(false)
    expect(isResumedPromptRejection({error: {message: 'Invalid Responses API request'}})).toBe(false)
    expect(isResumedPromptRejection({type: 'error', message: 'session not found'})).toBe(true)
    expect(isResumedPromptRejection({error: {message: 'no rollout found for thread id 01a08abe-5b20-7490-9a92-5ce3bacdd48f'}})).toBe(true)
    expect(isResumedPromptRejection({error: {message: 'local file not found'}})).toBe(false)
    expect(isResumedPromptRejection({type: 'error', message: '会话已过期'})).toBe(true)
    expect(isResumedPromptRejection({
      type: 'item.completed',
      item: {id: 'item_0', type: 'error', message: 'stream error: Invalid Responses API request; retries exhausted'}
    })).toBe(false)
    // A generic 400 is not enough evidence that the persisted session is bad.
    expect(isResumedPromptRejection({error: {code: 'invalid_request_error', message: '会话历史包含无法识别的条目'}})).toBe(true)
    expect(isResumedPromptRejection({type: 'error', message: '请求参数无效，请检查请求格式和参数'})).toBe(false)
    expect(isResumedPromptRejection({error: {code: 'rate_limited', message: 'slow down'}})).toBe(false)
    expect(isResumedPromptRejection({type: 'item.completed', item: {type: 'agent_message', text: 'hi'}})).toBe(false)
    expect(isResumedPromptRejection(null)).toBe(false)
  })

  it('audits terminal evidence before allowing a retry', () => {
    expect(auditExternalAgentCompletion({rawExitCode: 1, terminalEventSeen: true, noOutputTimedOut: true})).toMatchObject({complete: true, reason: 'terminal-event'})
    expect(auditExternalAgentCompletion({rawExitCode: 0, terminalEventSeen: false, noOutputTimedOut: false})).toMatchObject({complete: true, reason: 'clean-exit'})
    expect(auditExternalAgentCompletion({rawExitCode: 1, terminalEventSeen: false, noOutputTimedOut: true})).toMatchObject({complete: false, reason: 'no-output-timeout'})
    expect(auditExternalAgentCompletion({rawExitCode: 1, terminalEventSeen: false, noOutputTimedOut: false})).toMatchObject({complete: false, reason: 'process-error'})
  })

  it('uses Codex managed permission modes', () => {
    expect(nativePermissionArgs('codex')).toEqual(['--dangerously-bypass-approvals-and-sandbox'])
    expect(nativePermissionArgs('codex', false, 'auto-review')).toEqual(expect.arrayContaining(['approval_policy={granular={sandbox_approval=false,rules=true,skill_approval=true,request_permissions=false,mcp_elicitations=true}}', 'approvals_reviewer="auto_review"']))
    expect(nativePermissionArgs('codex', true)).toEqual(['-s', 'read-only', '-a', 'never', '-c', 'approvals_reviewer="user"'])
    expect(isReadOnlyActionDenied('apply_edits')).toBe(true)
    expect(isReadOnlyActionDenied('maven_dependency_install')).toBe(true)
    expect(isReadOnlyActionDenied('modpack_download_content')).toBe(true)
    expect(isReadOnlyActionDenied('asset_apply_refinement')).toBe(true)
    expect(isReadOnlyActionDenied('mapping_search')).toBe(false)
  })

  it('allows read-only network probes but identifies covered downloads', () => {
    const project: ProjectInfo = {name: 'Probe', path: 'C:\\Probe', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'probe', createdAt: new Date().toISOString()}
    const url = 'https://repo1.maven.org/maven2/example/library/1.0/library-1.0.jar'
    expect(managedNativeDownloadAction(project, `Invoke-WebRequest -Uri '${url}' -Method Head`)).toBeUndefined()
    expect(managedNativeDownloadAction(project, `Invoke-WebRequest -Uri '${url}' -OutFile library.jar`)).toBe('maven_dependency_install')
    expect(managedNativeDownloadAction(project, "Invoke-WebRequest -Uri 'http://127.0.0.1:42485/tool' -Body '{\"javaHome\":\"C:/Program Files/Eclipse Adoptium/jdk-17\"}'")).toBeUndefined()
  })

  it('identifies native Gradle builds while allowing file inspection and status commands', () => {
    expect(isNativeGradleBuildCommand('.\\gradlew.bat build --no-daemon')).toBe(true)
    expect(isNativeGradleBuildCommand('.\\gradlew runClient')).toBe(true)
    expect(isNativeGradleBuildCommand('Get-Content build.gradle')).toBe(false)
    expect(isNativeGradleBuildCommand('.\\gradlew.bat --status')).toBe(false)
  })

  it('blocks forceful process termination commands from managed agents', () => {
    expect(isForcefulProcessTerminationCommand('Get-Process java | Stop-Process -Force')).toBe(true)
    expect(isForcefulProcessTerminationCommand('taskkill.exe /pid 123 /t /f')).toBe(true)
    expect(isForcefulProcessTerminationCommand("Remove-Item 'C:\\Users\\me\\.gradle\\daemon\\9.5.1\\registry.bin' -Force")).toBe(true)
    expect(isForcefulProcessTerminationCommand('Get-Process java')).toBe(false)
  })

  it('creates a visible Windows terminal for manually launched agents', () => {
    const launch = buildWindowsExternalAgentLaunch('codex', 'C:\\Projects\\Demo', 'C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd', 'Read the context')
    expect(launch.args.slice(0, 4)).toEqual(['/d', '/c', 'start', '""'])
    expect(launch.args).toContain('powershell.exe')
    expect(launch.args).toContain('-NoExit')
    expect(launch.args).toContain('-EncodedCommand')
    const encoded = launch.args.at(-1) ?? ''
    expect(Buffer.from(encoded, 'base64').toString('utf16le')).toContain("Set-Location -LiteralPath 'C:\\Projects\\Demo'")
  })

  it('opens Bilibili installation tutorials', () => {
    expect(externalAgentDocsUrl('codex')).toMatch(/^https:\/\/search\.bilibili\.com\//)
  })

  it.each(['paper', 'spigot', 'folia', 'velocity'] as const)('describes %s as a server plugin', (loader) => {
    const context = externalAgentContextText({ name: 'Plugin', path: '/project', kind: 'server-plugin', loader, minecraftVersion: '1.20.1', namespace: 'test', createdAt: '' })
    expect(context).toContain('Java server plugin project')
    expect(context).not.toContain('Python Mod SDK')
  })

  it('gives modpacks a configuration workflow without replacing Java Mod or addon contexts', () => {
    const project = { name: 'Test', path: '/project', loader: 'fabric' as const, minecraftVersion: '1.20.1', namespace: 'test', createdAt: '' }
    expect(externalAgentContextText({ ...project, kind: 'modpack' })).toContain('Minecraft modpack project')
    expect(externalAgentContextText(project)).toContain('Java Edition project')
    expect(externalAgentContextText({ ...project, loader: 'bedrock' })).toContain('International Bedrock')
    expect(externalAgentContextText({ ...project, loader: 'netease-pc' })).toContain('Python Mod SDK')
  })

  it('refreshes a moved project context before manual agent launch', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-context-move-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Moved Project', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'moved_project', createdAt: new Date().toISOString()
    }
    const context = path.join(root, '.modmind', 'external-agents', 'agent-context.md')
    await fs.mkdir(path.dirname(context), {recursive: true})
    await fs.writeFile(context, 'Project path: E:\\AAAMOD\\villagerwheretogo\n', 'utf8')
    await refreshExternalAgentContext(project)
    const content = await fs.readFile(context, 'utf8')
    expect(content).toContain(`Project path: ${root}`)
    expect(content).not.toContain('E:\\AAAMOD\\villagerwheretogo')
  })

  it('does not resume legacy external sessions without a project path', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-session-move-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Moved Session', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'moved_session', createdAt: new Date().toISOString()
    }
    const sessions = path.join(root, '.modmind', 'external-agents')
    await fs.mkdir(sessions, {recursive: true})
    await fs.writeFile(path.join(sessions, 'session-codex.json'), JSON.stringify({kind: 'codex', sessionId: 'old-session', updatedAt: new Date().toISOString()}), 'utf8')
    await expect(readExternalAgentHistory(project, 'codex')).resolves.toBe('')
    await expect(fs.stat(path.join(sessions, 'session-codex.json'))).rejects.toThrow()
  })

  it('does not classify ordinary stderr output as an error', () => {
    expect(parseExternalAgentOutputLine('Loading project metadata', 'stderr')?.kind).toBe('tool')
    expect(parseExternalAgentOutputLine('warning: deprecated API', 'stderr')?.kind).toBe('warning')
    expect(parseExternalAgentOutputLine('{"type":"error","message":"403 Forbidden"}', 'stdout')?.kind).toBe('error')
    expect(parseExternalAgentOutputLine('{"type":"item.completed","item":{"type":"agent_message","text":"处理完成"}}', 'stdout')).toMatchObject({
      kind: 'response', content: '处理完成', agentMessage: true
    })
  })

  it('forwards Codex command execution events to the AI output timeline', () => {
    const started = parseExternalAgentOutputLine(JSON.stringify({
      type: 'item.started',
      item: {type: 'command_execution', command: 'Get-Content -Raw src/main.java', status: 'in_progress'}
    }), 'stdout')
    expect(started).toMatchObject({kind: 'tool', agentMessage: false})
    expect(started?.content).toContain('正在执行命令')
    expect(started?.content).toContain('Get-Content -Raw src/main.java')

    const completed = parseExternalAgentOutputLine(JSON.stringify({
      type: 'item.completed',
      item: {type: 'command_execution', command: 'Get-Content -Raw src/main.java', aggregated_output: 'class Example {}', exit_code: 0, status: 'completed'}
    }), 'stdout')
    expect(completed).toMatchObject({kind: 'tool', agentMessage: false})
    expect(completed?.content).toContain('命令已完成')
    expect(completed?.content).toContain('class Example {}')

    const failed = parseExternalAgentOutputLine(JSON.stringify({
      type: 'item.completed',
      item: {type: 'command_execution', command: 'gradlew.bat build', aggregated_output: 'BUILD FAILED', exit_code: 1, status: 'failed'}
    }), 'stdout')
    expect(failed).toMatchObject({kind: 'error', agentMessage: false})
  })

  it('recognizes the response_item events emitted by the hosted Codex CLI', () => {
    const commentary = parseExternalAgentOutputLine(JSON.stringify({
      type: 'response_item',
      payload: {type: 'message', role: 'assistant', content: [{type: 'output_text', text: '我会先核对现有修改。'}]}
    }), 'stdout')
    expect(commentary).toMatchObject({kind: 'response', content: '我会先核对现有修改。', agentMessage: true})

    const call = parseExternalAgentOutputLine(JSON.stringify({
      type: 'response_item',
      payload: {type: 'custom_tool_call', name: 'exec', input: 'Get-Content src/main/java/Example.java'}
    }), 'stdout')
    expect(call).toMatchObject({kind: 'tool', agentMessage: false})
    expect(call?.content).toContain('exec')

    const output = parseExternalAgentOutputLine(JSON.stringify({
      type: 'response_item',
      payload: {type: 'custom_tool_call_output', output: [{type: 'input_text', text: 'Exit code: 0'}]}
    }), 'stdout')
    expect(output).toMatchObject({kind: 'tool', agentMessage: false})
    expect(output?.content).toContain('Exit code: 0')
  })

  it('recognizes generic text events and nested Codex agent messages as final replies', () => {
    expect(parseExternalAgentOutputLine('{"type":"text","part":{"type":"text","text":"完整回答"}}', 'stdout')).toMatchObject({
      kind: 'response', content: '完整回答', agentMessage: true
    })
    expect(parseExternalAgentOutputLine('{"type":"event_msg","payload":{"type":"agent_message","message":"Codex 的完整回答"}}', 'stdout')).toMatchObject({
      kind: 'response', content: 'Codex 的完整回答', agentMessage: true
    })
  })

  it('reports backend readiness only after the Agent process really spawns', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-agent-started-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Agent Started', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'agent_started', createdAt: new Date().toISOString()
    }
    const script = path.join(root, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh')
    const lines = [
      '{"type":"item.completed","item":{"type":"agent_message","text":"ready"}}',
      '{"type":"turn.completed"}'
    ]
    await fs.writeFile(script, process.platform === 'win32'
      ? `@echo off\r\n${lines.map((line) => `echo ${line}`).join('\r\n')}\r\n`
      : `#!/bin/sh\n${lines.map((line) => `printf '%s\\n' '${line}'`).join('\n')}\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)

    let started = 0
    await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'start handshake',
      signal: new AbortController().signal,
      onStarted: () => { started += 1 },
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })
    expect(started).toBe(1)

    started = 0
    await expect(runExternalAgent({
      kind: 'codex', executable: path.join(root, 'missing-agent.exe'), project, prompt: 'must not start',
      signal: new AbortController().signal,
      onStarted: () => { started += 1 },
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow()
    expect(started).toBe(0)

    const controller = new AbortController()
    const cancelledDuringSetup = runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'cancel before spawn',
      signal: controller.signal,
      onStarted: () => { started += 1 },
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })
    controller.abort()
    await expect(cancelledDuringSetup).rejects.toMatchObject({ name: 'AbortError' })
    expect(started).toBe(0)
  })

  it('confirms cancellation after terminating a running Agent process', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-agent-cancel-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Agent Cancel', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'agent_cancel', createdAt: new Date().toISOString()
    }
    const runner = path.join(root, 'long-running-agent.mjs')
    await fs.writeFile(runner, "#!/usr/bin/env node\nconsole.log(JSON.stringify({type:'thread.started',thread_id:'cancel-thread'}));setInterval(() => undefined, 1000);", 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'long-running-agent.cmd') : runner
    if (process.platform === 'win32') await fs.writeFile(executable, `@echo off\r\nnode "%~dp0long-running-agent.mjs" %*\r\n`, 'utf8')
    else await fs.chmod(executable, 0o755)
    const controller = new AbortController()
    let notifyStarted!: () => void
    const started = new Promise<void>((resolve) => { notifyStarted = resolve })
    const run = runExternalAgent({
      kind: 'codex', executable, project, prompt: 'wait for cancellation', persistentRetry: true,
      signal: controller.signal,
      onStarted: notifyStarted,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })
    await started
    const cancelledAt = Date.now()
    controller.abort()
    await expect(run).rejects.toMatchObject({ name: 'AbortError' })
    expect(Date.now() - cancelledAt).toBeLessThan(5_000)
  }, 10_000)

  it('persists a Codex thread id even when thread.started has no text', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-session-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Codex Session', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'codex_session', createdAt: new Date().toISOString()
    }
    const script = path.join(root, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh')
    const lines = [
      '{"type":"thread.started","thread_id":"thread-test"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}'
    ]
    const content = process.platform === 'win32'
      ? `@echo off\r\n${lines.map((line) => `echo ${line}`).join('\r\n')}\r\n`
      : `#!/bin/sh\n${lines.map((line) => `printf '%s\\n' '${line}'`).join('\n')}\n`
    await fs.writeFile(script, content, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)

    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: {name: project.name},
      projectFiles: async () => ({files: ['README.md'], truncated: false}),
      projectSearch: async (query) => ({matches: [{path: 'README.md', line: 1, text: query}], truncated: false}),
      setIntent: async () => ({}),
      applyEdits: async () => ({}),
      updateTodo: async () => ({}),
      mappingsSearch: async () => ({}),
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      runtimeState: async () => ({})
    }

    const result = await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'session test',
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: handlers
    })

    expect(result.sessionId).toBe('thread-test')
    await expect(fs.readFile(path.join(root, '.modmind', 'external-agents', 'session-codex.json'), 'utf8'))
      .resolves.toContain('thread-test')
  })

  it('treats a Codex completion event as success even when wrapper exit is non-zero', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-terminal-exit-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Codex Terminal Exit', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'codex_terminal_exit', createdAt: new Date().toISOString()
    }
    const script = path.join(root, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh')
    const lines = [
      '{"type":"item.completed","item":{"type":"agent_message","text":"完成答复"}}',
      '{"type":"turn.completed"}'
    ]
    const content = process.platform === 'win32'
      ? `@echo off\r\n${lines.map((line) => `echo ${line}`).join('\r\n')}\r\nexit /b 1\r\n`
      : `#!/bin/sh\n${lines.map((line) => `printf '%s\\n' '${line}'`).join('\n')}\nexit 1\n`
    await fs.writeFile(script, content, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)
    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: {name: project.name},
      projectFiles: async () => ({files: [], truncated: false}),
      setIntent: async () => ({}),
      applyEdits: async () => ({}),
      updateTodo: async () => ({}),
      mappingsSearch: async () => ({}),
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      runtimeState: async () => ({})
    }

    const result = await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'terminal completion test',
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: handlers
    })

    expect(result.exitCode).toBe(0)
    expect(result.summary).toContain('完成答复')
  })

  it('never retries after a terminal completion event, even when the wrapper hangs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-terminal-cutoff-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Terminal Cutoff', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'terminal_cutoff', createdAt: new Date().toISOString()
    }
    const script = path.join(root, process.platform === 'win32' ? 'fake-codex.cmd' : 'fake-codex.sh')
    const lines = [
      '{"type":"thread.started","thread_id":"thread-terminal-cutoff"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"final response"}}',
      '{"type":"turn.completed"}'
    ]
    const content = process.platform === 'win32'
      ? `@echo off\r\n${lines.map((line) => `echo ${line}`).join('\r\n')}\r\nping 127.0.0.1 -n 6 >nul\r\n`
      : `#!/bin/sh\n${lines.map((line) => `printf '%s\\n' '${line}'`).join('\n')}\nsleep 5\n`
    await fs.writeFile(script, content, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)
    const outputs: Array<{kind: string; content: string}> = []
    const audits: Array<{outcome: string; reason?: string}> = []
    const started = Date.now()

    const result = await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'finish and stop',
      signal: new AbortController().signal, noOutputTimeoutMs: 10_000, maxAttempts: 3,
      onOutput: (kind, message) => outputs.push({kind, content: message}),
      onProgress: () => undefined,
      onAttemptAudit: (audit) => audits.push({outcome: audit.outcome, reason: audit.completion?.reason}),
      bridge: stubBridgeHandlers(project)
    })

    expect(Date.now() - started).toBeLessThan(4_000)
    expect(result.summary).toBe('final response')
    expect(result.sessionId).toBe('thread-terminal-cutoff')
    expect(result.completionAudit.reason).toBe('terminal-event')
    expect(outputs.filter((output) => output.kind === 'retry')).toHaveLength(0)
    expect(audits).toEqual([{outcome: 'complete', reason: 'terminal-event'}])
    await expect(fs.readFile(path.join(root, '.modmind', 'external-agents', 'session-codex.json'), 'utf8'))
      .resolves.toContain('thread-terminal-cutoff')
  }, 20_000)

  it('forwards a final agent message only once', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-final-output-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Final Output', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'final_output', createdAt: new Date().toISOString()
    }
    const script = path.join(root, process.platform === 'win32' ? 'fake-agent.cmd' : 'fake-agent.sh')
    const line = '{"type":"text","part":{"type":"text","text":"final response"}}'
    await fs.writeFile(script, process.platform === 'win32' ? `@echo off\r\necho ${line}\r\n` : `#!/bin/sh\nprintf '%s\\n' '${line}'\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(script, 0o755)
    const outputs: Array<{ kind: string; content: string }> = []
    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: { name: project.name },
      setIntent: async () => ({}),
      applyEdits: async () => ({}),
      updateTodo: async () => ({}),
      mappingsSearch: async () => ({}),
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      runtimeState: async () => ({})
    }

    const result = await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: '测试最终输出',
      signal: new AbortController().signal,
      onOutput: (kind, content) => outputs.push({ kind, content }),
      onProgress: () => undefined,
      bridge: handlers
    })

    expect(outputs.filter((output) => output.kind === 'delta' && output.content === 'final response')).toHaveLength(1)
    expect(result.summary).toBe('final response')
  })

  it('does not treat a silent but live Codex process as failed', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-agent-no-output-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'No Output Retry', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'no_output_retry', createdAt: new Date().toISOString()
    }
    const runner = path.join(root, 'silent-agent.mjs')
    await fs.writeFile(runner, [
      '#!/usr/bin/env node',
      "setTimeout(() => {",
      "  console.log(JSON.stringify({type:'thread.started', thread_id:'silent-thread'}));",
      "  console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'finished after silence'}}));",
      "  console.log(JSON.stringify({type:'turn.completed'}));",
      "}, 150);"
    ].join('\n'), 'utf8')
    const script = process.platform === 'win32' ? path.join(root, 'silent-agent.cmd') : runner
    if (process.platform === 'win32') await fs.writeFile(script, `@echo off\r\nnode "%~dp0silent-agent.mjs" %*\r\n`, 'utf8')
    else await fs.chmod(script, 0o755)
    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: {name: project.name},
      setIntent: async () => ({}),
      applyEdits: async () => ({}),
      updateTodo: async () => ({}),
      mappingsSearch: async () => ({}),
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      runtimeState: async () => ({})
    }

    const result = await runExternalAgent({
      kind: 'codex', executable: script, project, prompt: 'silent upstream test',
      signal: new AbortController().signal, noOutputTimeoutMs: 40, maxAttempts: 3,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: handlers
    })
    expect(result.summary).toBe('finished after silence')
    expect(result.sessionId).toBe('silent-thread')
  }, 20_000)

  it.each([
    {kind: 'codex' as const, sessionEvent: '{"type":"thread.started","thread_id":"native-session-test"}', successEvents: ['{"type":"item.completed","item":{"type":"agent_message","text":"resumed"}}', '{"type":"turn.completed"}']}
  ])('does not restart the discovered $kind session after process failure', async ({kind, sessionEvent, successEvents}) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), `modmind-${kind}-retry-session-`))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Retry Session', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'retry_session', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.jsonl')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "const previous = fs.existsSync(attempts) ? fs.readFileSync(attempts, 'utf8').trim().split(/\\r?\\n/).filter(Boolean).length : 0;",
      "fs.appendFileSync(attempts, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "function execute() {",
      `if (previous === 0) { console.log(${JSON.stringify(sessionEvent)}); process.exit(1); }`,
      "if (!process.argv.includes('native-session-test')) process.exit(2);",
      ...successEvents.map((event) => `console.log(${JSON.stringify(event)});`),
      "}",
      'execute();'
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    await expect(runExternalAgent({
      kind, executable, project, prompt: 'original request', maxAttempts: 2,
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow()
    const calls = (await fs.readFile(attempts, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line) as string[])
    expect(calls).toHaveLength(1)
  })

  it.each(['no rollout found for thread id broken-thread'])('drops a rejected resumed Codex thread and restarts fresh (%s)', async (message) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-invalid-resume-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Invalid Resume', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'invalid_resume', createdAt: new Date().toISOString()}
    // Seed the persisted session the way a previous run would have.
    const sessionFile = path.join(root, '.modmind', 'external-agents', 'session-codex.json')
    await fs.mkdir(path.dirname(sessionFile), {recursive: true})
    await fs.writeFile(sessionFile, JSON.stringify({kind: 'codex', sessionId: 'broken-thread', projectPath: root, updatedAt: new Date().toISOString(), fingerprint: 'old-api-key-fingerprint'}), 'utf8')
    // Keep a representative rollout file inside an isolated CLI home; the
    // CLI, rather than ModMind's preflight, decides whether the thread works.
    const sessionHome = path.join(root, 'codex-home')
    const rollout = path.join(sessionHome, 'sessions', '2026', '08', '26', 'rollout-2026-08-26T10-00-00-broken-thread.jsonl')
    await fs.mkdir(path.dirname(rollout), {recursive: true})
    await fs.writeFile(rollout, `${JSON.stringify({type: 'event_msg', payload: {type: 'user_message', message: '原始任务：实现新方块'}})}\n`, 'utf8')
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.jsonl')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "const args = process.argv.slice(2);",
      "let stdin = '';",
      "process.stdin.on('data', (chunk) => { stdin += chunk });",
      "process.stdin.on('end', () => {",
      "  fs.appendFileSync(attempts, JSON.stringify([...args, '--PROMPT--', stdin]) + '\\n');",
      "  if (args.includes('resume')) {",
      "    console.log(JSON.stringify({type:'thread.started', thread_id:'broken-thread'}));",
      `    console.log(JSON.stringify({type:'item.completed', item:{id:'item_0', type:'error', message:${JSON.stringify(message)}}}));`,
      "    process.exit(1);",
      "  }",
      "  console.log(JSON.stringify({type:'thread.started', thread_id:'fresh-thread'}));",
      "  console.log(JSON.stringify({type:'item.completed', item:{type:'agent_message', text:'restarted with original request'}}));",
      "  console.log(JSON.stringify({type:'turn.completed'}));",
      "});"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    const outputs: Array<{kind: string; content: string}> = []
    const audits: Array<{attempt: number; outcome: string}> = []

    const result = await runExternalAgent({
      kind: 'codex', executable, project,
      prompt: '继续', fallbackPrompt: '原始任务：实现新方块',
      resumeSession: true,
      sessionFingerprint: 'new-api-key-fingerprint',
      sessionHome,
      signal: new AbortController().signal,
      onOutput: (kind, content) => outputs.push({kind, content}),
      onProgress: () => undefined,
      onAttemptAudit: (audit) => audits.push({attempt: audit.attempt, outcome: audit.outcome}),
      bridge: stubBridgeHandlers(project)
    })

    expect(result.summary).toBe('restarted with original request')
    expect(result.sessionId).toBe('fresh-thread')
    const calls = (await fs.readFile(attempts, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line) as string[])
    expect(calls).toHaveLength(2)
    expect(calls[0]).toContain('resume')
    expect(calls[1]).not.toContain('resume')
    // The recovery turn carries the original request, not a bare "continue".
    expect(calls[1].at(-1)).toBe('原始任务：实现新方块')
    expect(calls[0].at(-1)).toBe('继续')
    // The broken session file was replaced by the recovered thread's.
    await expect(fs.readFile(sessionFile, 'utf8')).resolves.toContain('fresh-thread')
    expect(audits).toEqual([
      {attempt: 1, outcome: 'retry'},
      {attempt: 2, outcome: 'complete'}
    ])
  })

  it('does not mask unrelated resume failures as session rejections', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-resume-other-error-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Resume Other Error', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'resume_other_error', createdAt: new Date().toISOString()}
    const runner = path.join(root, 'fake-agent.mjs')
    const attempts = path.join(root, 'attempts.jsonl')
    await fs.writeFile(runner, [
      "import fs from 'node:fs';",
      `const attempts = ${JSON.stringify(attempts)};`,
      "fs.appendFileSync(attempts, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "console.log(JSON.stringify({type:'thread.started', thread_id:'some-thread'}));",
      "console.log(JSON.stringify({type:'item.completed', item:{id:'item_0', type:'error', message:'upstream 429 Too Many Requests'}}));",
      "process.exit(1);"
    ].join('\n'), 'utf8')
    const executable = process.platform === 'win32' ? path.join(root, 'fake-agent.cmd') : path.join(root, 'fake-agent.sh')
    await fs.writeFile(executable, process.platform === 'win32'
      ? `@echo off\r\nnode "%~dp0fake-agent.mjs" %*\r\n`
      : `#!/bin/sh\nnode "$(dirname "$0")/fake-agent.mjs" "$@"\n`, 'utf8')
    if (process.platform !== 'win32') await fs.chmod(executable, 0o755)
    await expect(runExternalAgent({
      kind: 'codex', executable, project, prompt: '原始任务', fallbackPrompt: '备用任务',
      resumeSession: true, sessionId: 'some-session',
      signal: new AbortController().signal, onOutput: () => undefined, onProgress: () => undefined,
      bridge: stubBridgeHandlers(project)
    })).rejects.toThrow('退出码 1')
    const calls = (await fs.readFile(attempts, 'utf8')).trim().split(/\r?\n/)
    expect(calls).toHaveLength(1)
  })

  it('exposes and forwards all Image Studio controls through the workbench MCP bridge', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-image-controls-')); temporaryRoots.push(root)
    const project = { name: 'Images', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'images', createdAt: '' } as ProjectInfo
    const imageGenerate = vi.fn(async () => ({ assets: [] }))
    const imageProcess = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AA==' }))
    const imageStudioInfo = vi.fn(async () => ({ settings: { model: 'saved-model' }, presets: [] }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), imageGenerate, imageProcess, imageStudioInfo }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (listed.result as { tools: Array<{ name: string; inputSchema: { properties: Record<string, unknown> } }> }).tools
    const input = { prompt: 'cat', model: 'selected', presetId: 'item-icon', presetPrompt: 'edited template', style: 'free', size: '2048x1152', quality: 'high', moderation: 'low', count: 2, background: 'auto', backgroundColor: '#123456', removeBackground: true, referenceImage: 'data:image/png;base64,AA==' }
    expect(Object.keys(tools.find(tool => tool.name === 'modmind_image_generate')!.inputSchema.properties).sort()).toEqual([...Object.keys(input), 'referenceImages'].sort())
    const perfectPixel = { sampleMethod: 'median', gridSize: [32, 16], minSize: 0.1, peakWidth: 9, refineIntensity: 0, fixSquare: false }
    expect(tools.find(tool => tool.name === 'modmind_image_perfect_pixel')!.inputSchema.properties).toHaveProperty('perfectPixel')
    await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_image_studio_info', arguments: { includeModels: true } } })
    await rpc(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'modmind_image_generate', arguments: input } })
    await rpc(child, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'modmind_image_perfect_pixel', arguments: { dataUrl: input.referenceImage, perfectPixel } } })
    expect(imageStudioInfo).toHaveBeenCalledWith(true)
    expect(imageGenerate).toHaveBeenCalledWith(input)
    const { referenceImage, ...multiInput } = input
    const multiRequest = { ...multiInput, referenceImages: [referenceImage, 'data:image/png;base64,AQ=='] }
    await rpc(child, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'modmind_image_generate', arguments: multiRequest } })
    expect(imageGenerate).toHaveBeenLastCalledWith(multiRequest)
    expect(imageProcess).toHaveBeenCalledWith('perfect-pixel', input.referenceImage, { perfectPixel })
  }, 30000)

  it('exports, reads back and previews a sound through the live workbench MCP bridge', async () => {
    configureNativeFeatureServices(id => {
      if (id !== 'media-runtime') throw new Error('Unexpected test feature: ' + id)
      return { executable: () => ffmpeg }
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-sound-bridge-')); temporaryRoots.push(root)
    const project = { name: 'Sounds', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'sounds', createdAt: '' } as ProjectInfo
    const service = new SoundLibraryService(project, path.join(root, 'minecraft'), path.join(root, 'cache'))
    const sound = createSoundMcpHandlers({ service, assertCurrent: () => undefined, renderMusic: async () => { throw new Error('not used') } })
    const review = vi.fn(async () => ({ approved: true, complete: true, dangerousOperations: [], risk: 'low' as const, feedback: '' }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), soundRead: sound.read, soundCreate: sound.create, reviewAction: review }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const call = (id: number, name: string, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (listed.result as { tools: Array<{ name: string }> }).tools.map(tool => tool.name)
    expect(tools).toContain('modmind_sound_library')
    expect(tools).toContain('modmind_sound_create')
    const initial = await call(2, 'modmind_sound_library', { operation: 'draft' })
    expect(JSON.parse((initial.result as { content: Array<{ text: string }> }).content[0].text)).toMatchObject({ revision: 'none' })
    const draft = newStudioDraft(); draft.eventId = 'ui/mcp'; draft.gain = 1
    const exported = await call(3, 'modmind_sound_create', { operation: 'export', draft })
    expect(JSON.stringify(exported)).toContain('sounds:ui/mcp')
    expect(review).toHaveBeenCalledWith('sound_create', expect.objectContaining({ operation: 'export' }))
    const event = await call(4, 'modmind_sound_library', { operation: 'event', key: 'sounds:ui/mcp' })
    expect(JSON.stringify(event)).toContain('ui/mcp')
    const listedTracks = await call(5, 'modmind_sound_library', { operation: 'list', view: 'tracks', source: 'project', query: 'ui/mcp' })
    const trackResult = JSON.parse((listedTracks.result as { content: Array<{ text: string }> }).content[0].text) as { items: Array<{ id: string }> }
    expect(trackResult.items).toHaveLength(1)
    const preview = await call(6, 'modmind_sound_library', { operation: 'preview', id: trackResult.items[0].id })
    expect((preview.result as { content: Array<{ type: string }> }).content.some(item => item.type === 'audio')).toBe(true)
    expect((await fs.readFile(path.join(root, 'src', 'main', 'resources', 'assets', 'sounds', 'sounds', 'ui', 'mcp.ogg'))).subarray(0, 4).toString()).toBe('OggS')
    const stale = await call(7, 'modmind_sound_create', { operation: 'save-draft', expectedRevision: 'none', draft })
    expect(JSON.stringify(stale)).toContain('制作工程已变化')
    const readOnly = new ModMindBridge(project, { ...stubBridgeHandlers(project), soundRead: sound.read, soundCreate: sound.create }, 'test', undefined, true, 'sound-readonly')
    bridges.push(readOnly)
    const readonlyPaths = await readOnly.start(); await readOnly.writeMcpConfig(readonlyPaths.mcpConfigPath)
    const readonlyConfig = JSON.parse(await fs.readFile(readonlyPaths.mcpConfigPath, 'utf8')).mcpServers.modmind
    const readonlyChild = spawn(readonlyConfig.command, readonlyConfig.args, { env: { ...process.env, ...readonlyConfig.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(readonlyChild)
    const denied = await rpc(readonlyChild, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'modmind_sound_create', arguments: { operation: 'undo' } } })
    expect(JSON.stringify(denied)).toContain('只读')
  }, 30000)

  it('isolates concurrent run bridges and only removes its own directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-run-bridge-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {name: 'Run Bridge', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'run_bridge', createdAt: new Date().toISOString()}
    const first = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, false, 'run-a')
    const second = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, true, 'run-b')
    bridges.push(first, second)
    const firstPaths = await first.start()
    const secondPaths = await second.start()
    await first.writeMcpConfig(firstPaths.mcpConfigPath)
    await second.writeMcpConfig(secondPaths.mcpConfigPath)
    expect(firstPaths.mcpConfigPath).not.toBe(secondPaths.mcpConfigPath)
    const firstBridgeConfig = JSON.parse(await fs.readFile(path.join(path.dirname(firstPaths.mcpConfigPath), 'bridge.json'), 'utf8')) as {sourceFingerprint?: string}
    expect(firstBridgeConfig.sourceFingerprint).toBe(MODMIND_SOURCE_FINGERPRINT)
    expect(await fs.readFile(path.join(path.dirname(firstPaths.mcpConfigPath), 'bridge.json'), 'utf8')).not.toBe(await fs.readFile(path.join(path.dirname(secondPaths.mcpConfigPath), 'bridge.json'), 'utf8'))
    await first.stop()
    await expect(fs.stat(path.join(path.dirname(firstPaths.mcpConfigPath), 'bridge.json'))).rejects.toThrow()
    await expect(fs.stat(path.join(path.dirname(secondPaths.mcpConfigPath), 'bridge.json'))).resolves.toBeTruthy()
  })

  it('lists a folder attachment and reads its nested source through the read-only MCP bridge', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-folder-bridge-')); temporaryRoots.push(root)
    const project = { name: 'Folder', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'folder', createdAt: '' } as ProjectInfo
    const folder = '.modmind/attachments/abcd-上传目录'
    await fs.mkdir(path.join(root, folder, 'src'), { recursive: true })
    await fs.writeFile(path.join(root, folder, 'src', 'WaxEvents.java'), '// 只读\nclass WaxEvents {}', 'utf8')
    await fs.copyFile(path.resolve('src/main/__fixtures__/documents/paragraphs-table.docx'), path.join(root, folder, 'src', '答案.docx'))
    await fs.copyFile(path.resolve('src/main/__fixtures__/documents/text-and-empty.pdf'), path.join(root, folder, 'src', '讲义.pdf'))
    const edits = vi.fn(async () => ({}))
    const build = vi.fn(async () => ({}))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), applyEdits: edits, build }, 'test', path.resolve('resources/codex-skills'), true)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (listed.result as { tools: Array<{ name: string; annotations: { readOnlyHint?: boolean } }> }).tools
    expect(tools.find(tool => tool.name === 'modmind_list_project_directory')?.annotations.readOnlyHint).toBe(true)
    expect(tools.find(tool => tool.name === 'modmind_read_document')?.annotations.readOnlyHint).toBe(true)
    let id = 1
    const call = (name: string, args: object) => rpc(child, { jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })
    const content = (reply: Record<string, unknown>) => JSON.parse((reply.result as { content: Array<{ text: string }> }).content[0].text)
    const guide = content(await call('modmind_read_project_file', { path: 'skill:AGENTS.md' }))
    expect(guide.path).toBe('skill:AGENTS.md')
    expect(guide.content).toContain('- modmind-inspiration：')
    expect(guide.content).toContain('- modmind-mcp-troubleshooting：')
    const diagnostics = content(await call('modmind_read_project_file', { path: 'skill:modmind-mcp-troubleshooting/references/diagnostics.md' }))
    expect(diagnostics.content).toContain('catalog-observed')
    const manual = content(await call('modmind_read_project_file', { path: 'skill:modmind-inspiration/SKILL.md', lineCount: 2 }))
    expect(manual).toMatchObject({ startLine: 1, endLine: 2, nextStartLine: 3 })
    const deniedSkill = await call('modmind_read_project_file', { path: 'skill:modmind-inspiration/../another/SKILL.md' })
    expect(deniedSkill.result).toHaveProperty('isError', true)
    const unlistedSkill = await call('modmind_read_project_file', { path: 'skill:not-advertised/SKILL.md' })
    expect(unlistedSkill.result).toHaveProperty('isError', true)
    const directory = content(await call('modmind_list_project_directory', { path: folder, limit: 1 }))
    expect(directory.entries).toEqual([{ name: 'src', path: `${folder}/src`, type: 'directory' }])
    const nested = content(await call('modmind_list_project_directory', { path: directory.entries[0].path }))
    const source = content(await call('modmind_read_project_file', { path: nested.entries[0].path }))
    expect(source.content).toBe('// 只读\nclass WaxEvents {}')
    const docx = content(await call('modmind_read_document', { path: `${folder}/src/答案.docx` }))
    expect(docx.content).toContain('问题\t答案')
    const pdf = content(await call('modmind_read_document', { path: `${folder}/src/讲义.pdf`, page: 1 }))
    expect(pdf.content).toContain('高三阅读专题指导讲义')
    expect(JSON.stringify(await call('modmind_apply_edits', { edits: [{ path: 'new.txt', newText: 'no' }] }))).toContain('只读')
    expect(JSON.stringify(await call('modmind_build_project', {}))).toContain('只读')
    expect(edits).not.toHaveBeenCalled(); expect(build).not.toHaveBeenCalled()
    expect(await fs.readFile(path.join(root, folder, 'src', 'WaxEvents.java'), 'utf8')).toBe(source.content)
  }, 15000)

  it.each([false, true])('exposes the review dispatcher only in opted-in inspiration turns (%s)', async enabled => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-review-gate-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = { name: 'Review', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'review', createdAt: '' }
    const review = vi.fn(async () => ({ status: 'completed', findings: [{ role: '技术可行性', report: '检查版本' }] }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), inspirationReview: review }, 'test',
      undefined, true, undefined, undefined, undefined, normalizeInspirationFeatures({ multiRoleReview: enabled }))
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    const listing = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (listing.result as { tools: Array<{ name: string }> }).tools.map(tool => tool.name)
    expect(names.includes('modmind_inspiration_review')).toBe(enabled)
    const roles = [{ id: 'tech', name: '技术', focus: '核对版本', level: 3 }, { id: 'intro', name: '上手', focus: '核对反馈', level: 1 }]
    const result = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_inspiration_review', arguments: { roles } } })
    if (enabled) {
      expect(JSON.stringify(result)).toContain('completed')
      expect(review).toHaveBeenCalledWith({ roles })
    } else {
      expect(result.result).toHaveProperty('isError', true)
      expect(review).not.toHaveBeenCalled()
    }
  }, 15000)

  it('enforces knowledge deselection and structured-save boundaries through MCP discovery and calls', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-knowledge-gates-')); temporaryRoots.push(root)
    const project = { name: 'Gates', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'gates', createdAt: '' } as ProjectInfo
    const read = vi.fn(async () => [{ id: 'private', title: '私有设定', content: '不得读取', updatedAt: '' }])
    const save = vi.fn(async () => ({ saved: true }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), projectKnowledgeRead: read, projectKnowledgeSave: save },
      'test', undefined, true, 'knowledge-gates', undefined, undefined, normalizeInspirationFeatures({ projectKnowledge: false, autoSaveKnowledge: false }))
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const configuration = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(configuration.command, configuration.args, { env: { ...process.env, ...configuration.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const result = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (result.result as { tools: Array<{ name: string }> }).tools.map(t => t.name)
    expect(names).not.toContain('modmind_project_knowledge_read')
    expect(names).not.toContain('modmind_project_knowledge_save')
    const config = JSON.parse(await fs.readFile(path.join(path.dirname(mcpConfigPath), 'bridge.json'), 'utf8'))
    for (const action of ['project_knowledge_read', 'project_knowledge_save']) {
      const response = await fetch(`http://127.0.0.1:${config.port}/tool`, { method: 'POST', headers: { 'x-modmind-token': config.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, input: { title: '绕过', content: '不得保存' } }) })
      expect(await response.text()).toContain('[USER_DISABLED_TOOL]')
    }
    expect(read).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
  }, 15000)

  it('enforces inspiration selections and per-turn read budgets through the actual bridge', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-selection-')); temporaryRoots.push(root)
    const project = { name: 'Research', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'research', createdAt: '' } as ProjectInfo
    const research = vi.fn(async () => ({ analyzed: true }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), research }, 'test', path.resolve('resources/codex-skills'), true, 'selection', undefined, undefined, normalizeInspirationFeatures({ ...Object.fromEntries(INSPIRATION_FEATURES.map(({ id }) => [id, false])), comparison: true }))
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start()
    const config = JSON.parse(await fs.readFile(path.join(path.dirname(mcpConfigPath), 'bridge.json'), 'utf8'))
    expect(config.hiddenToolPrefixes).toContain('modmind_web_')
    expect(config.hiddenToolPrefixes).not.toContain('modmind_research')
    const call = async (action: string, input = {}) => {
      const response = await fetch(`http://127.0.0.1:${config.port}/tool`, { method: 'POST', headers: { 'x-modmind-token': config.token, 'content-type': 'application/json' }, body: JSON.stringify({ action, input }) })
      return response.text()
    }
    expect(await call('research', { operation: 'compare', path: 'a.jar', otherPath: 'b.jar' })).toContain('analyzed')
    expect(await call('research', { operation: 'inspect', path: 'a.jar' })).toContain('analyzed')
    expect(await call('research', { operation: 'decompile', path: 'a.jar' })).toContain('[USER_DISABLED_TOOL] 用户主动禁止')
    expect(await call('web_search', { query: 'test' })).toContain('联网检索')
    expect(research).toHaveBeenCalledTimes(2)
    expect(await call('read_project_file', { path: 'skill:AGENTS.md' })).toContain('modmind-inspiration')
    for (let i = 0; i < 3; i++) expect(await call('project_files')).toContain('files')
    expect(await call('read_project_file', { path: 'skill:modmind-inspiration/SKILL.md' })).toContain('## Choosing review perspectives')
    expect(await call('project_files')).toContain('[USER_DISABLED_TOOL]')
    expect(await call('apply_edits', { edits: [] })).toContain('只读')
    const deepBridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, true, 'deep', undefined, undefined, normalizeInspirationFeatures({ ...Object.fromEntries(INSPIRATION_FEATURES.map(({ id }) => [id, false])), deepAnalysis: true }))
    bridges.push(deepBridge)
    const deepPaths = await deepBridge.start()
    const deepConfig = JSON.parse(await fs.readFile(path.join(path.dirname(deepPaths.mcpConfigPath), 'bridge.json'), 'utf8'))
    for (let i = 0; i < 5; i++) {
      const response = await fetch(`http://127.0.0.1:${deepConfig.port}/tool`, { method: 'POST', headers: { 'x-modmind-token': deepConfig.token, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'project_files' }) })
      expect(await response.text()).toContain('files')
    }
  })

  it('routes search and webpage reads through the read-only MCP bridge while denying edits', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-web-bridge-')); temporaryRoots.push(root)
    const project = { name: 'Web', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'web', createdAt: '' } as ProjectInfo
    const search = vi.spyOn(webResearch, 'searchWeb').mockResolvedValue({ query: 'Fabric', provider: 'Bing', fetchedAt: '', results: [{ title: 'Fabric', url: 'https://docs.fabricmc.net/', snippet: 'Docs' }], warning: '' })
    const read = vi.spyOn(webResearch, 'readWebPage').mockResolvedValue({ url: 'https://docs.fabricmc.net/', title: 'Fabric', fetchedAt: '', content: 'Live page', totalChars: 9, links: [], warning: '' })
    try {
      const bridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, true)
      bridges.push(bridge)
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
      const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
      const tools = (listed.result as { tools: Array<{ name: string; annotations: object }> }).tools
      for (const name of ['modmind_web_search', 'modmind_web_read']) {
        expect(tools.find(tool => tool.name === name)?.annotations).toMatchObject({ readOnlyHint: true, openWorldHint: true })
      }
      expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'modmind_web_search', arguments: { query: 'Fabric' } } }))).toContain('https://docs.fabricmc.net/')
      expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'modmind_web_read', arguments: { url: 'https://docs.fabricmc.net/' } } }))).toContain('Live page')
      expect(search).toHaveBeenCalledWith({ query: 'Fabric' }, expect.any(AbortSignal))
      expect(read).toHaveBeenCalledWith({ url: 'https://docs.fabricmc.net/' }, expect.any(AbortSignal))
      expect(JSON.stringify(await rpc(child, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'modmind_apply_edits', arguments: { edits: [] } } }))).toContain('只读')
      await bridge.stop()
      expect(read.mock.calls[0][1]?.aborted).toBe(true)
    } finally {
      search.mockRestore(); read.mockRestore()
    }
  })

  it.each([false, true])('enforces creation/player tool boundaries on the live MCP bridge (readOnly=%s)', async readOnly => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-player-bridge-')); temporaryRoots.push(root)
    const project = { name: 'Bridge', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'bridge', createdAt: '' } as ProjectInfo
    const player = vi.fn(async () => ({ sessionId: 'test', gameplayVerified: false }))
    const creation = vi.fn(async () => ({ revision: 1 }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), playerTest: player, creationContext: creation }, 'test', undefined, readOnly)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const call = (id: number, name: string, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    const state = await call(1, 'modmind_creation_context', { operation: 'state' })
    expect(JSON.stringify(state)).toContain('revision')
    const mutation = await call(2, 'modmind_creation_context', { operation: 'hypothesis', taskId: 'a', text: 'test' })
    const delivery = await call(4, 'modmind_creation_context', { operation: 'delivery', taskId: 'a', delivery: { status: 'partial', remaining: ['finish cards'], evidenceIds: [] } })
    const target = await call(5, 'modmind_creation_context', { operation: 'target', taskId: 'a', path: 'cards' })
    if (readOnly) {
      expect(JSON.stringify(delivery)).toContain('只读')
      expect(JSON.stringify(target)).toContain('只读')
    } else {
      expect(creation).toHaveBeenCalledWith(expect.objectContaining({ operation: 'delivery' }))
      expect(creation).toHaveBeenCalledWith(expect.objectContaining({ operation: 'target' }))
    }
    const action = await call(3, 'modmind_test_action', { operation: 'command', sessionId: 'test', command: 'help' })
    if (readOnly) {
      expect(JSON.stringify(mutation)).toContain('只读')
      expect(JSON.stringify(action)).toContain('只读')
      expect(player).not.toHaveBeenCalled(); expect(creation).toHaveBeenCalledTimes(1)
    } else {
      expect(player).toHaveBeenCalledWith('action', expect.objectContaining({ sessionId: 'test' }))
      expect(creation).toHaveBeenCalledTimes(4)
      expect(JSON.stringify(action)).toContain('gameplayVerified')
    }
  })

  it('retains explicit knowledge saves through legacy read-only MCP without structured inspiration selections', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-knowledge-')); temporaryRoots.push(root)
    const project = { name: 'Knowledge', path: path.join(root, 'project'), loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'knowledge', createdAt: '' } as ProjectInfo
    await fs.mkdir(project.path)
    await fs.writeFile(path.join(project.path, 'source.txt'), 'unchanged')
    const changed = vi.fn()
    const store = new InspirationKnowledgeStore(path.join(root, 'app-knowledge'), changed)
    const bridge = new ModMindBridge(project, {
      ...stubBridgeHandlers(project),
      projectKnowledgeRead: () => store.read(project.path),
      projectKnowledgeSave: input => store.save(project.path, input)
    }, 'test', undefined, true, undefined, undefined, undefined, undefined)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const list = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (list.result as { tools: Array<{ name: string; annotations: { readOnlyHint: boolean } }> }).tools
    expect(tools.find(tool => tool.name === 'modmind_project_knowledge_save')?.annotations.readOnlyHint).toBe(false)
    expect(tools.some(tool => tool.name === 'modmind_project_knowledge_read')).toBe(true)
    let id = 2
    const call = (name: string, args: object) => rpc(child, { jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } })
    const content = '已确认：雷电剑。待确认：伤害数值。'
    expect(JSON.stringify(await call('modmind_project_knowledge_save', { title: '玩法', content }))).toContain(content)
    expect(JSON.stringify(await call('modmind_project_knowledge_read', {}))).toContain(content)
    const saved = (await store.read(project.path))[0]
    expect(changed).toHaveBeenCalledWith(project.path, [saved])
    await call('modmind_project_knowledge_save', { id: saved.id, title: '玩法', content: '已确认：冷却 10 秒。' })
    expect(await new InspirationKnowledgeStore(path.join(root, 'app-knowledge')).read(project.path)).toEqual([expect.objectContaining({ id: saved.id, content: '已确认：冷却 10 秒。' })])
    expect(JSON.stringify(await call('modmind_project_knowledge_save', { title: 'bad', content: 'bad', projectPath: root }))).toContain('参数无效')
    expect(JSON.stringify(await call('modmind_project_knowledge_save', { id: saved.id, title: 'bad', content: 'bad', remove: true }))).toContain('参数无效')
    for (const name of ['modmind_apply_edits', 'modmind_build_project', 'modmind_test_minecraft']) expect(JSON.stringify(await call(name, {}))).toContain('只读')
    expect(await fs.readFile(path.join(project.path, 'source.txt'), 'utf8')).toBe('unchanged')
    expect(await store.read(root)).toEqual([])
    expect(changed).toHaveBeenCalledTimes(2)
  }, 15000)

  it.each([false, true])('permits only selected host-managed image operations in inspiration (%s)', async enabled => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-inspiration-images-')); temporaryRoots.push(root)
    const project = { name: 'Images', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'images', createdAt: '' } as ProjectInfo
    const imageGenerate = vi.fn(async () => ({ files: ['.modmind/image-studio/generated/concept.png'], assets: [{ path: '.modmind/image-studio/generated/concept.png', dataUrl: 'data:image/png;base64,AAAA' }] }))
    const imageProcess = vi.fn(async () => ({ dataUrl: 'data:image/png;base64,AAAA' }))
    const imageReadProjectAsset = vi.fn(async () => ({ path: 'screenshots/test.png', dataUrl: 'data:image/png;base64,AAAA' }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), imageGenerate, imageProcess, imageReadProjectAsset }, 'test', undefined, true, undefined, undefined, undefined, normalizeInspirationFeatures({ imageGeneration: enabled }))
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const list = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const names = (list.result as { tools: Array<{ name: string }> }).tools.map(tool => tool.name)
    expect(names.includes('modmind_image_generate')).toBe(enabled)
    let id = 2
    const call = (name: string, args: object) => rpc(child, { jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } })
    const generated = await call('modmind_image_generate', { prompt: '概念效果图' })
    await call('modmind_image_perfect_pixel', { dataUrl: 'data:image/png;base64,AAAA' })
    await call('modmind_image_remove_background', { dataUrl: 'data:image/png;base64,AAAA' })
    expect(imageGenerate).toHaveBeenCalledTimes(enabled ? 1 : 0)
    if (enabled) {
      const content = (generated.result as { content: Array<{ type: string; text?: string; mimeType?: string }> }).content
      expect(content).toContainEqual({ type: 'image', mimeType: 'image/png', data: 'AAAA' })
      expect(content[0].text).not.toContain('dataUrl')
    }
    expect(imageProcess).toHaveBeenCalledTimes(enabled ? 2 : 0)
    const preview = await call('modmind_image_read_project_asset', { path: 'screenshots/test.png' })
    expect(imageReadProjectAsset).toHaveBeenCalledTimes(1)
    expect((preview.result as { content: unknown[] }).content).toContainEqual({ type: 'image', mimeType: 'image/png', data: 'AAAA' })
    for (const name of ['modmind_apply_edits', 'modmind_build_project', 'modmind_test_minecraft']) {
      expect(JSON.stringify(await call(name, {}))).toContain('只读')
    }
  })

  it.each(['none', 'headless', 'rendered', 'all'])('filters tools and rejects unchecked calls, including stale player sessions (%s)', async mode => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-features-')); temporaryRoots.push(root)
    const project = { name: 'Features', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'features', createdAt: '' } as ProjectInfo
    const features = normalizeWorkbenchFeatures({ headlessTesting: mode === 'headless' || mode === 'all', renderedTesting: mode === 'rendered' || mode === 'all', imageGeneration: mode === 'all', modeling: mode === 'all' })
    const headless = vi.fn(async () => ({ success: true }))
    const rendered = vi.fn(async () => ({ success: true }))
    const image = vi.fn(async () => ({ success: true }))
    const model = vi.fn(async () => ({ success: true }))
    const matrix = vi.fn(async () => ({ success: true }))
    const player = vi.fn(async (category: string, input: Record<string, unknown>) => ({ mode: input.sessionId === 'old-rendered' ? 'rendered' : 'headless', modes: ['rendered'], category, success: true }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), testMinecraft: headless, testRendered: rendered, imageGenerate: image, blockbenchActions: model, testMatrix: matrix, playerTest: player }, 'test', undefined, false, undefined, undefined, features)
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const list = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    const tools = (list.result as { tools: Array<{ name: string; description: string }> }).tools
    const names = tools.map(tool => tool.name)
    const cases = [
      ['modmind_test_minecraft', {}, features.headlessTesting, headless],
      ['modmind_test_rendered', {}, features.renderedTesting, rendered],
      ['modmind_image_generate', { prompt: 'test' }, features.imageGeneration, image],
      ['modmind_blockbench_actions', { actions: [] }, features.modeling, model]
    ] as const
    let id = 2
    const call = (name: string, args: object) => rpc(child, { jsonrpc: '2.0', id: id++, method: 'tools/call', params: { name, arguments: args } })
    if (features.renderedTesting) {
      expect(tools.find(tool => tool.name === 'modmind_test_session')?.description).toContain('two visible Minecraft clients')
      for (const username of ['PlayerA', 'PlayerB']) {
        const input = { operation: 'start', mode: 'rendered', backend: 'background', username, serverSessionId: 'local-room' }
        const result = await call('modmind_test_session', input)
        expect(result.result).not.toMatchObject({ isError: true })
        expect(player.mock.calls.at(-1)).toEqual(['session', input])
      }
    }
    for (const [name, args, enabled, handler] of cases) {
      expect(names.includes(name)).toBe(enabled)
      const result = await call(name, args)
      expect(JSON.stringify(result).includes('[USER_DISABLED_TOOL]')).toBe(!enabled)
      expect(handler).toHaveBeenCalledTimes(enabled ? 1 : 0)
      if (enabled && ['modmind_test_minecraft', 'modmind_test_rendered'].includes(name)) {
        const task = JSON.parse((result.result as { content: Array<{ text: string }> }).content[0].text)
        await call(name, { operation: 'state', taskId: task.taskId, waitSeconds: 1 })
      }
    }
    if (features.headlessTesting || features.renderedTesting) {
      const capabilities = await call('modmind_test_session', { operation: 'capabilities' })
      const content = (capabilities.result as { content: Array<{ text: string }> }).content
      expect(JSON.parse(content[0].text).modes).toEqual(features.renderedTesting ? ['rendered'] : [])
    }
    const matrixStart = await call('modmind_test_matrix', { targets: ['build'] })
    const matrixTask = JSON.parse((matrixStart.result as { content: Array<{ text: string }> }).content[0].text)
    await call('modmind_test_matrix', { operation: 'state', taskId: matrixTask.taskId, waitSeconds: 1 })
    await call('modmind_test_matrix', { targets: ['client'] })
    expect(matrix).toHaveBeenCalledTimes(features.headlessTesting ? 2 : 1)
    for (const [sessionId, enabled] of [['old-rendered', features.renderedTesting], ['old-headless', features.headlessTesting]] as const) {
      player.mockClear()
      const result = await call('modmind_test_action', { operation: 'command', sessionId, command: 'help' })
      expect(JSON.stringify(result).includes('[USER_DISABLED_TOOL]')).toBe(!enabled)
      expect(player.mock.calls.some(([category]) => category === 'action')).toBe(enabled)
    }
    player.mockClear()
    await call('modmind_test_session', { operation: 'stop', sessionId: 'old-rendered' })
    expect(player).toHaveBeenCalledWith('session', expect.objectContaining({ operation: 'stop' }))
  })

  it.each(['allowed', 'read-only', 'review-denied'])('routes module delegation through the live MCP bridge (%s)', async mode => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-delegation-bridge-')); temporaryRoots.push(root)
    const project = { kind: 'modpack', name: 'Pack', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'pack', createdAt: '' } as ProjectInfo
    const delegate = vi.fn(async () => ({ taskId: 'module-task', status: 'running' }))
    const taskResult = vi.fn(async () => ({ taskId: 'module-task', status: 'completed', result: { summary: 'child result', conversationId: 'child-thread', packIntegrationVerified: false } }))
    const review = vi.fn(async () => ({ approved: mode !== 'review-denied', complete: true, dangerousOperations: [], risk: 'low' as const, feedback: 'review boundary' }))
    const bridge = new ModMindBridge(project, {
      ...stubBridgeHandlers(project), reviewAction: review,
      modpackModules: async () => ({ modules: [{ namespace: 'cards' }] }), modpackDelegateModule: delegate, modpackModuleTask: taskResult
    }, 'test', undefined, mode === 'read-only')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const call = (id: number, name: string, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    expect(JSON.stringify(await call(1, 'modmind_modpack_modules', { operation: 'list' }))).toContain('cards')
    const result = await call(2, 'modmind_modpack_delegate_module', { namespace: 'cards', request: '增加卡牌效果' })
    if (mode === 'allowed') {
      expect(delegate).toHaveBeenCalledWith({ namespace: 'cards', request: '增加卡牌效果' })
      expect(JSON.stringify(result)).toContain('module-task')
      expect(JSON.stringify(await call(3, 'modmind_modpack_module_task', { taskId: 'module-task', waitSeconds: 20 }))).toContain('child-thread')
      expect(taskResult).toHaveBeenCalledWith({ taskId: 'module-task', waitSeconds: 20 })
      expect(review).toHaveBeenCalledWith('modpack_delegate_module', { namespace: 'cards', request: '增加卡牌效果' })
    } else {
      expect(delegate).not.toHaveBeenCalled()
      expect(JSON.stringify(result)).toContain(mode === 'read-only' ? '只读' : 'AI Review denied')
      if (mode === 'review-denied') {
        await call(3, 'modmind_modpack_delegate_module', { namespace: 'cards', request: '缩小范围方案' })
        const stopped = await call(4, 'modmind_modpack_delegate_module', { namespace: 'cards', request: '第二种低风险方案' })
        expect(JSON.stringify(stopped)).toContain('Stop this blocked operation')
        expect(delegate).not.toHaveBeenCalled()
      }
    }
    const studioContext = await fs.readFile(path.join(root, '.modmind/external-agents/agent-context.md'), 'utf8')
    expect(studioContext).toContain(mode === 'read-only' ? 'MODPACK INSPIRATION' : 'modmind_modpack_delegate_module')
  })

  it('keeps dedicated plugin development tools available under infrastructure protection', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-plugin-protection-')); temporaryRoots.push(root)
    const project = { name: 'Bridge', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'bridge', createdAt: '' } as ProjectInfo
    const scaffold = vi.fn(async () => ({ directory: path.join(root, '.modmind', 'plugins', 'example') }))
    const readSource = vi.fn(async () => [{ path: 'panel/index.html', content: '<html></html>' }])
    const writeFiles = vi.fn(async () => ({ success: true }))
    const reload = vi.fn(async () => ({ success: true }))
    const bridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, false, undefined, {
      listTools: async () => [], callTool: async () => ({}), scaffold, readSource, writeFiles, reload
    })
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const call = (id: number, name: string, args: object) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })
    await call(1, 'modmind_plugins_scaffold', { id: 'example', name: 'Example', kind: 'panel-only' })
    await call(2, 'modmind_plugins_read_source', { pluginId: 'example' })
    await call(3, 'modmind_plugins_write_files', { pluginId: 'example', files: [{ path: 'panel/index.html', content: '<html>Updated</html>' }] })
    await call(4, 'modmind_plugins_reload', {})
    expect(scaffold).toHaveBeenCalledTimes(1)
    expect(readSource).toHaveBeenCalledWith('example')
    expect(writeFiles).toHaveBeenCalledWith(expect.objectContaining({ pluginId: 'example' }))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('retries plugin discovery and reports persistent failure without claiming plugins were disabled (readOnly=%s)', async readOnly => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-plugin-discovery-')); temporaryRoots.push(root)
    const project = { name: 'Plugins', path: root, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'plugins', createdAt: '' } as ProjectInfo
    const name = 'modmind_plugin_audit_probe'
    const descriptor = { name, description: 'Read-only probe', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyLocal: true } }
    let failures = 1
    const listTools = vi.fn(async () => {
      if (failures-- > 0) throw new Error('temporary discovery error')
      return { tools: [descriptor] }
    })
    const callTool = vi.fn(async () => ({ ok: true }))
    const bridge = new ModMindBridge(project, stubBridgeHandlers(project), 'test', undefined, readOnly, 'plugin-discovery', { listTools, callTool })
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const listed = await rpc(child, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
    expect(JSON.stringify(listed)).toContain(name)
    expect(listTools).toHaveBeenCalledTimes(2)
    failures = 100
    const unavailable = await rpc(child, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    expect(unavailable.result).toBeUndefined()
    expect(JSON.stringify(unavailable)).toContain('应用功能插件')
    const called = await rpc(child, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: {} } })
    expect(called.result).toMatchObject({ isError: true })
    expect(JSON.stringify(called)).not.toContain('Unknown ModMind tool')
    expect(callTool).not.toHaveBeenCalled()
    failures = 0
    const recovered = await rpc(child, { jsonrpc: '2.0', id: 4, method: 'tools/list' })
    expect(JSON.stringify(recovered)).toContain(name)
  })

  it('rejects protected MCP edits before invoking the write handler', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-protected-bridge-')); temporaryRoots.push(root)
    const project = { name: 'Bridge', path: root, loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'bridge', createdAt: '' } as ProjectInfo
    const applyEdits = vi.fn(async () => ({ success: true }))
    const bridge = new ModMindBridge(project, { ...stubBridgeHandlers(project), applyEdits }, 'test')
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] }); children.push(child)
    const call = (id: number, paths: string[]) => rpc(child, { jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'modmind_apply_edits', arguments: { edits: paths.map(path => ({ path, newText: 'broken' })) } } })
    for (const [index, protectedPath] of ['../ModMind/app.exe'].entries()) {
      const response = await call(index + 1, ['src/Main.java', protectedPath])
      expect(JSON.stringify(response)).toContain('protected or unsafe path')
    }
    expect(applyEdits).not.toHaveBeenCalled()
    await call(2, ['.modmind/settings.json'])
    expect(applyEdits).toHaveBeenCalledTimes(1)
  })

  it('syncs workflows and routes optional Todo, edit, and mappings tools', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-external-agent-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'MCP Smoke Test', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'mcp_smoke', createdAt: new Date().toISOString()
    }
    let mappingQuery = ''
    let todoCount = 0
    let classifiedIntent = ''
    let editPath = ''
    let imagePrompt = ''
    let renamedProject = ''
    let mavenCoordinate = ''
    let downloadedContentUrl = ''
    let addonTarget = ''
    let compiledIntentName = ''
    let previewedIntentRevision = ''
    let appliedIntentRevision = ''
    let compiledRefinementName = ''
    let previewedRefinementRevision = ''
    let appliedRefinementRevision = ''
    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: {name: project.name},
      renameProject: async (name, namespace) => { renamedProject = `${name}:${namespace}`; return {name, namespace} },
      projectFiles: async () => ({files: ['README.md'], truncated: false}),
      projectSearch: async (query) => ({matches: [{path: 'README.md', line: 1, text: query}], truncated: false}),
      setIntent: async (intent) => { classifiedIntent = intent; return {intent} },
      applyEdits: async (edits) => {
        editPath = String((edits[0] as {path?: unknown} | undefined)?.path ?? '')
        return {changedFiles: [editPath]}
      },
      updateTodo: async (tasks) => { todoCount = tasks.length; return {todoCount} },
      mappingsSearch: async (query) => { mappingQuery = query; return {query} },
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      mavenDependencyInstall: async (input) => { mavenCoordinate = String(input.coordinate ?? ''); return {coordinate: mavenCoordinate} },
      addonRelationships: async () => ({relationships: []}),
      addonPrepare: async (input) => { addonTarget = String(Array.isArray(input.required) ? input.required[0] ?? '' : ''); return {target: addonTarget} },
      addonImport: async () => ({}),
      addonLinkProject: async () => ({}),
      modpackDownloadContent: async (input) => { downloadedContentUrl = String(input.url ?? ''); return {url: downloadedContentUrl} },
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      blockbenchProjectState: async () => ({revision: `sha256:${'b'.repeat(64)}`, counts: {cubes: 1}}),
      blockbenchValidate: async () => ({valid: true, findings: []}),
      blockbenchCaptureViews: async () => ({
        revision: `sha256:${'b'.repeat(64)}`,
        captures: [{view: 'north', width: 128, height: 128, dataUrl: 'data:image/png;base64,AA=='}]
      }),
      assetCompileIntent: async (input) => {
        compiledIntentName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        return {intentHash: 'candidate', actions: []}
      },
      assetPreviewIntent: async (input, _capture, expectedRevision) => {
        compiledIntentName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        previewedIntentRevision = expectedRevision ?? ''
        return {
          intentHash: 'preview', revision: `sha256:${'d'.repeat(64)}`,
          captures: [{view: 'north', width: 128, height: 128, dataUrl: 'data:image/png;base64,AA=='}]
        }
      },
      assetApplyIntent: async (input, expectedRevision) => {
        compiledIntentName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        appliedIntentRevision = expectedRevision ?? ''
        return {intentHash: 'applied'}
      },
      assetCompileRefinement: async (input) => {
        compiledRefinementName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        return {intentHash: 'refinement-candidate', actions: []}
      },
      assetPreviewRefinement: async (input, _capture, expectedRevision) => {
        compiledRefinementName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        previewedRefinementRevision = expectedRevision ?? ''
        return {
          intentHash: 'refinement-preview', revision: `sha256:${'f'.repeat(64)}`,
          captures: [{view: 'north', width: 128, height: 128, dataUrl: 'data:image/png;base64,AA=='}]
        }
      },
      assetApplyRefinement: async (input, expectedRevision) => {
        compiledRefinementName = String((input as {metadata?: {name?: unknown}}).metadata?.name ?? '')
        appliedRefinementRevision = expectedRevision ?? ''
        return {intentHash: 'refinement-applied'}
      },
      runtimeState: async () => ({}),
      imageGenerate: async (input) => {
        imagePrompt = String(input.prompt ?? '')
        return { assets: [{ path: '.modmind/image-studio/generated/example.png', dataUrl: 'data:image/png;base64,AA==', handoffAvailable: true }] }
      }
    }
    const workflowSource = path.join(root, 'bundled-workflows')
    await fs.mkdir(path.join(workflowSource, 'sample-workflow'), {recursive: true})
    await fs.writeFile(path.join(workflowSource, 'sample-workflow', 'SKILL.md'), '# Sample workflow\n')
    const bridge = new ModMindBridge(project, handlers, 'test', workflowSource)
    bridges.push(bridge)
    const {mcpConfigPath} = await bridge.start()
    await expect(fs.readFile(path.join(root, '.modmind', 'external-agents', 'skills', 'sample-workflow', 'SKILL.md'), 'utf8')).resolves.toContain('Sample workflow')
    await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')) as {mcpServers: {modmind: {command: string; args: string[]; env?: Record<string, string>}}}
    const child = spawn(config.mcpServers.modmind.command, config.mcpServers.modmind.args, {
      env: {...process.env, ...config.mcpServers.modmind.env}, stdio: ['pipe', 'pipe', 'pipe']
    })
    children.push(child)

    const listed = await rpc(child, {jsonrpc: '2.0', id: 1, method: 'tools/list'})
    const tools = (listed.result as {tools: Array<{name: string; annotations?: Record<string, boolean>; inputSchema?: Record<string, unknown>}>}).tools
    const toolNames = tools.map((tool) => tool.name)
    expect(toolNames).toContain('modmind_update_todo')
    expect(toolNames).toContain('modmind_project_files')
    expect(toolNames).toContain('modmind_read_project_file')
    expect(toolNames).toContain('modmind_rename_project')
    expect(toolNames).toContain('modmind_set_intent')
    expect(toolNames).toContain('modmind_apply_edits')
    expect(toolNames).toContain('modmind_mapping_search')
    expect(toolNames).toContain('modmind_dependency_search')
    expect(toolNames).toContain('modmind_dependency_install')
    expect(toolNames).toContain('modmind_maven_dependency_install')
    expect(toolNames).toContain('modmind_addon_relationships')
    expect(toolNames).toContain('modmind_addon_prepare')
    expect(toolNames).toContain('modmind_addon_import')
    expect(toolNames).toContain('modmind_addon_link_project')
    expect(toolNames).toContain('modmind_modpack_download_content')
    expect(toolNames).toContain('modmind_validate_content')
    expect(toolNames).toContain('modmind_image_generate')
    expect(toolNames).toContain('modmind_blockbench_project_state')
    expect(toolNames).toContain('modmind_blockbench_validate')
    expect(toolNames).toContain('modmind_blockbench_capture_views')
    expect(toolNames).toContain('modmind_asset_compile_intent')
    expect(toolNames).toContain('modmind_asset_preview_intent')
    expect(toolNames).toContain('modmind_asset_apply_intent')
    expect(toolNames).toContain('modmind_asset_compile_refinement')
    expect(toolNames).toContain('modmind_asset_preview_refinement')
    expect(toolNames).toContain('modmind_asset_apply_refinement')
    expect(tools.find((tool) => tool.name === 'modmind_blockbench_actions')?.inputSchema).toMatchObject({
      additionalProperties: false,
      properties: {actions: {type: 'array', minItems: 1, maxItems: 500}}
    })
    const actionSchema = JSON.stringify(tools.find((tool) => tool.name === 'modmind_blockbench_actions')?.inputSchema)
    expect(actionSchema).toContain('update-cube')
    expect(actionSchema).toContain('update-group')
    expect(actionSchema).not.toContain('set-asset-metadata')
    expect(toolNames).toContain('modmind_test_matrix')
    expect(toolNames).toContain('modmind_release_preflight')
    expect(toolNames).not.toContain('modmind_publish_release')
    expect(tools.find((tool) => tool.name === 'modmind_project_info')?.annotations).toEqual({
      readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false
    })
    expect(tools.find((tool) => tool.name === 'modmind_set_intent')?.annotations).toEqual({
      readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false
    })
    expect(tools.find((tool) => tool.name === 'modmind_build_project')?.annotations).toEqual({
      readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true
    })

    await rpc(child, {jsonrpc: '2.0', id: 2, method: 'tools/call', params: {name: 'modmind_set_intent', arguments: {intent: 'informational', reason: 'Greeting'}}})
    const searched = await rpc(child, {jsonrpc: '2.0', id: 101, method: 'tools/call', params: {name: 'modmind_project_search', arguments: {query: 'needle'}}})
    expect(JSON.stringify(searched)).toContain('needle')
    const projectFiles = await rpc(child, {jsonrpc: '2.0', id: 10, method: 'tools/call', params: {name: 'modmind_project_files', arguments: {}}})
    await rpc(child, {jsonrpc: '2.0', id: 3, method: 'tools/call', params: {name: 'modmind_mapping_search', arguments: {query: 'LivingEntity'}}})
    await rpc(child, {jsonrpc: '2.0', id: 4, method: 'tools/call', params: {name: 'modmind_update_todo', arguments: {tasks: [{id: 'T1', title: 'Inspect', status: 'in_progress'}]}}})
    await rpc(child, {jsonrpc: '2.0', id: 5, method: 'tools/call', params: {name: 'modmind_apply_edits', arguments: {edits: [{path: 'src/main/java/Test.java', newText: 'class Test {}'}]}}})
    await rpc(child, {jsonrpc: '2.0', id: 6, method: 'tools/call', params: {name: 'modmind_image_generate', arguments: {prompt: 'crystal item texture'}}})
    await rpc(child, {jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: 'modmind_rename_project', arguments: {name: 'Renamed Project', namespace: 'renamed_project'}}})
    await rpc(child, {jsonrpc: '2.0', id: 8, method: 'tools/call', params: {name: 'modmind_maven_dependency_install', arguments: {coordinate: 'org.example:demo:1.0.0'}}})
    await rpc(child, {jsonrpc: '2.0', id: 9, method: 'tools/call', params: {name: 'modmind_modpack_download_content', arguments: {kind: 'config', url: 'https://example.test/config.zip'}}})
    await rpc(child, {jsonrpc: '2.0', id: 11, method: 'tools/call', params: {name: 'modmind_addon_prepare', arguments: {required: ['Create']}}})
    const blockbenchState = await rpc(child, {jsonrpc: '2.0', id: 12, method: 'tools/call', params: {name: 'modmind_blockbench_project_state', arguments: {}}})
    const blockbenchValidation = await rpc(child, {jsonrpc: '2.0', id: 13, method: 'tools/call', params: {name: 'modmind_blockbench_validate', arguments: {}}})
    const blockbenchCapture = await rpc(child, {jsonrpc: '2.0', id: 14, method: 'tools/call', params: {name: 'modmind_blockbench_capture_views', arguments: {views: ['north'], width: 128, height: 128}}})
    const sampleIntent = {version: 1, metadata: {name: 'Intent Test'}, model: {format: 'java_block', parts: [{id: 'body', kind: 'body', size: [8, 8, 8]}]}}
    await rpc(child, {jsonrpc: '2.0', id: 15, method: 'tools/call', params: {name: 'modmind_asset_compile_intent', arguments: sampleIntent}})
    const assetPreview = await rpc(child, {jsonrpc: '2.0', id: 17, method: 'tools/call', params: {name: 'modmind_asset_preview_intent', arguments: {intent: sampleIntent, capture: {views: ['north'], width: 128, height: 128}, expectedRevision: `sha256:${'e'.repeat(64)}`}}})
    await rpc(child, {jsonrpc: '2.0', id: 16, method: 'tools/call', params: {name: 'modmind_asset_apply_intent', arguments: {intent: sampleIntent, expectedRevision: `sha256:${'c'.repeat(64)}`}}})
    const sampleRefinement = {version: 1, metadata: {name: 'Refinement Test'}, parts: [{id: 'body', size: [7, 8, 8]}]}
    await rpc(child, {jsonrpc: '2.0', id: 18, method: 'tools/call', params: {name: 'modmind_asset_compile_refinement', arguments: sampleRefinement}})
    const refinementPreview = await rpc(child, {jsonrpc: '2.0', id: 19, method: 'tools/call', params: {name: 'modmind_asset_preview_refinement', arguments: {refinement: sampleRefinement, capture: {views: ['north'], width: 128, height: 128}, expectedRevision: `sha256:${'1'.repeat(64)}`}}})
    await rpc(child, {jsonrpc: '2.0', id: 20, method: 'tools/call', params: {name: 'modmind_asset_apply_refinement', arguments: {refinement: sampleRefinement, expectedRevision: `sha256:${'2'.repeat(64)}`}}})
    expect(classifiedIntent).toBe('informational')
    expect(projectFiles.result).toEqual({content: [{type: 'text', text: JSON.stringify({files: ['README.md'], truncated: false})}]})
    expect(mappingQuery).toBe('LivingEntity')
    expect(todoCount).toBe(1)
    expect(editPath).toBe('src/main/java/Test.java')
    expect(imagePrompt).toBe('crystal item texture')
    expect(renamedProject).toBe('Renamed Project:renamed_project')
    expect(mavenCoordinate).toBe('org.example:demo:1.0.0')
    expect(downloadedContentUrl).toBe('https://example.test/config.zip')
    expect(addonTarget).toBe('Create')
    expect(JSON.parse((blockbenchState.result as {content: Array<{text: string}>}).content[0].text)).toMatchObject({counts: {cubes: 1}})
    expect(JSON.parse((blockbenchValidation.result as {content: Array<{text: string}>}).content[0].text)).toMatchObject({valid: true})
    expect((blockbenchCapture.result as {content: Array<{type: string; data?: string}>}).content).toEqual([
      expect.objectContaining({type: 'text'}),
      expect.objectContaining({type: 'image', data: 'AA=='})
    ])
    expect(compiledIntentName).toBe('Intent Test')
    expect(previewedIntentRevision).toBe(`sha256:${'e'.repeat(64)}`)
    expect((assetPreview.result as {content: Array<{type: string; data?: string}>}).content).toEqual([
      expect.objectContaining({type: 'text'}),
      expect.objectContaining({type: 'image', data: 'AA=='})
    ])
    expect(appliedIntentRevision).toBe(`sha256:${'c'.repeat(64)}`)
    expect(compiledRefinementName).toBe('Refinement Test')
    expect(previewedRefinementRevision).toBe(`sha256:${'1'.repeat(64)}`)
    expect((refinementPreview.result as {content: Array<{type: string; data?: string}>}).content).toEqual([
      expect.objectContaining({type: 'text'}),
      expect.objectContaining({type: 'image', data: 'AA=='})
    ])
    expect(appliedRefinementRevision).toBe(`sha256:${'2'.repeat(64)}`)
  })

  it.runIf(process.env.MODMIND_LIVE_CODEX === '1')('lets Codex call ModMind tools without an approval prompt', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-live-codex-'))
    temporaryRoots.push(root)
    const project: ProjectInfo = {
      name: 'Live Codex MCP Smoke Test', path: root, loader: 'fabric', minecraftVersion: '1.21.1',
      namespace: 'live_codex_smoke', createdAt: new Date().toISOString()
    }
    let classifiedIntent = ''
    const handlers: ExternalAgentBridgeHandlers = {
      projectInfo: {name: project.name},
      setIntent: async (intent) => { classifiedIntent = intent; return {intent} },
      applyEdits: async () => ({}),
      updateTodo: async () => ({}),
      mappingsSearch: async () => ({}),
      mappingsClass: async () => ({}),
      dependencySearch: async () => ({}),
      dependencyInstall: async () => ({}),
      contentValidate: async () => ({}),
      testMatrix: async () => ({}),
      releasePreflight: async () => ({}),
      build: async () => ({}),
      testMinecraft: async () => ({}),
      blockbenchActions: async () => ({}),
      runtimeState: async () => ({})
    }
    const executable = process.env.MODMIND_CODEX_PATH
      ?? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'npm', 'codex.cmd')
    const result = await runExternalAgent({
      kind: 'codex', executable, project,
      prompt: '这是一个信息查询。请声明 informational 意图，然后只回复“审批回归成功”，不要读取文件',
      signal: new AbortController().signal,
      onOutput: () => undefined,
      onProgress: () => undefined,
      bridge: handlers
    })

    expect(classifiedIntent).toBe('informational')
    expect(result.transcript).not.toContain('user cancelled MCP tool call')
  }, 120_000)
})
