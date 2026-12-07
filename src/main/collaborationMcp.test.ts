import { it, expect } from 'vitest'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createCollaborationFixture } from './__fixtures__/collaboration'
import { FeaturePluginService, prepareFeaturePlugin } from './featurePluginService'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { featureHostRuntime } from './featureHostRuntime'
import { configureStudios, StudioRegistry } from './studioRegistry'
import type { ProjectInfo } from '../shared/types'
import type { FeaturePluginInvocationContext, FeaturePluginSurface } from '../shared/featurePlugins'

it('discovers and invokes installed collaboration through real MCP with schema, surface, permission and project guards', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-mcp-')), fixture = await createCollaborationFixture(path.join(root, 'fixture')), projectRoot = path.join(root, 'project')
  await fs.mkdir(projectRoot); const project = { projectId: 'local-mcp', path: projectRoot, name: 'MCP 协作', namespace: 'mcp', kind: 'mod', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' } as ProjectInfo
  await fs.writeFile(path.join(projectRoot, 'modmind.project.json'), JSON.stringify(project))
  const owner = await fixture.client('owner', projectRoot)
  let allowed = true
  let authorizedSubmission: string | undefined
  const plugins = new FeaturePluginService(path.join(root, 'features'), { requireFrom: path.resolve('package.json'), capabilities: { runtime: featureHostRuntime, studioV1: true, collaborationV1: true, projectContributionsV1: true }, busy: () => false, changed: () => {}, projectRoot: () => projectRoot, project: () => project,
    options: () => ({ userDataDir: path.join(root, 'user'), host: { collaborationApi: () => owner.api, requireProject: () => project, assertCollaborationMutation: () => {}, collaborationLocalKnowledge: async () => [] } }) })
  const handlers = { projectInfo: project, featureCatalog: async () => plugins.catalog(), featureTools: async (surface: FeaturePluginSurface) => plugins.tools(surface),
    featureInvoke: (id: string, action: string, input: Record<string, unknown>, context: FeaturePluginInvocationContext) => plugins.invoke(id, action, input, {
      ...context, ...(authorizedSubmission ? { submissionAuthorization: { id: authorizedSubmission, accountId: 'owner' } } : {})
    }), reviewAction: async () => ({ approved: allowed, complete: true, risk: 'low', dangerousOperations: [], feedback: 'fixture decision' }) } as unknown as ExternalAgentBridgeHandlers
  const bridges: ModMindBridge[] = [], children: ChildProcessWithoutNullStreams[] = []
  const connect = async (readOnly = false) => {
    const bridge = new ModMindBridge(project, handlers, 'test', path.resolve('resources/codex-skills'), readOnly, readOnly ? 'read-only' : 'write'); bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind, child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); children.push(child)
    let sequence = 0, buffer = ''; const pending = new Map<number, (value: any) => void>()
    child.stdout.on('data', chunk => { buffer += chunk; let newline: number; while ((newline = buffer.indexOf('\n')) >= 0) { const value = JSON.parse(buffer.slice(0, newline)); buffer = buffer.slice(newline + 1); pending.get(value.id)?.(value); pending.delete(value.id) } })
    return (method: string, params?: object): Promise<any> => new Promise((resolve, reject) => { const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(Error('MCP timeout')) }, 10000); pending.set(id, value => { clearTimeout(timer); resolve(value) }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  }
  try {
    await plugins.initialize()
    await plugins.install(await prepareFeaturePlugin(path.resolve('feature-plugin-dist/studio-mod.mmstudio')))
    configureStudios(new StudioRegistry(() => plugins.catalog(), id => plugins.service(id), (id, group) => plugins.assetDirectory(id, group)))
    const beforeInstall = await connect()
    expect((await beforeInstall('tools/list')).result.tools.some((t: any) => t.name === 'modmind_collaboration_query')).toBe(false)
    await plugins.install(await prepareFeaturePlugin(path.resolve(process.env.MODMIND_COLLABORATION_QA_ARCHIVE || 'feature-plugin-dist/collaboration.mmfeature')))
    expect((await beforeInstall('tools/list')).result.tools.some((t: any) => t.name === 'modmind_collaboration_query')).toBe(true)
    const rpc = await connect()
    expect((await rpc('tools/list')).result.tools.some((t: any) => t.name === 'modmind_collaboration_query')).toBe(true)
    const call = (name: string, args: object) => rpc('tools/call', { name, arguments: args })
    const data = (result: any) => JSON.parse(result.result.content[0].text)
    const skill = 'collaboration-upload-scope'
    const readSkill = { path: 'skill:' + skill + '/SKILL.md' }
    expect(data(await call('modmind_read_project_file', { path: 'skill:AGENTS.md' })).content).toContain(skill)
    expect(data(await call('modmind_read_project_file', readSkill)).content).toBe(
      (await fs.readFile(path.resolve('feature-plugins/collaboration/skills', skill, 'SKILL.md'), 'utf8')).replaceAll('\r\n', '\n'))
    expect((await call('modmind_collaboration_query', { operation: 'overview' })).result.isError).toBeUndefined()
    expect((await call('modmind_collaboration_manage', { operation: 'create', name: 'MCP 协作', spaceId: 'private-owner' })).result.isError).toBeUndefined()
    const inspiration = await connect(true)
    const fromInspiration = (name: string, args: object) => inspiration('tools/call', { name, arguments: args })
    expect((await inspiration('tools/list')).result.tools.some((tool: any) => tool.name === 'modmind_collaboration_submit')).toBe(true)
    const plan = { kind: 'plan', title: '两台联动', tasks: [{ title: 'MCP 任务', goal: '目标', acceptance: '验收', assigneeId: 'owner' }, { title: '第二项任务', goal: '目标', acceptance: '验收' }] }
    expect(data(await fromInspiration('modmind_collaboration_submit', { ...plan, mode: 'draft' }))).toMatchObject({ status: 'draft', kind: 'plan' })
    expect(data(await fromInspiration('modmind_collaboration_query', { operation: 'submissionDraft' }))).toMatchObject({ title: plan.title })
    expect((await fromInspiration('modmind_collaboration_submit', { ...plan, mode: 'submit' })).result.isError).toBe(true)
    expect(data(await call('modmind_collaboration_query', { operation: 'overview' }))).toMatchObject({ tasks: [], submissions: [] })
    const desktop = await plugins.invoke('collaboration', 'query', { operation: 'overview' }, { projectPath: projectRoot })
    expect(desktop).toMatchObject({ drafts: { inspiration: { title: plan.title } } })
    expect(data(await call('modmind_collaboration_query', { operation: 'overview' }))).not.toHaveProperty('drafts')
    expect(data(await call('modmind_collaboration_query', { operation: 'uploadPreview', search: 'modmind.project.json' }))).toMatchObject({
      matching: 1, files: [{ path: 'modmind.project.json' }], ignoreFile: '.collabignore'
    })
    const descriptor = plugins.describeSubmission('collaboration', 'collaboration_submission', { ...plan, mode: 'submit' }, project).review
    expect(descriptor).toMatchObject({ userCommand: '/协作提交 计划', confirmLabel: '提交审查', subjectLabel: '任务计划', subject: plan.title })
    // Structured lists drive the host dialog; detail stays as the fallback text.
    expect(descriptor.items).toEqual(['MCP 任务', '第二项任务'])
    authorizedSubmission = 'inspiration-plan'
    const sent = data(await fromInspiration('modmind_collaboration_submit', { ...plan, mode: 'submit' }))
    expect(sent).toMatchObject({ state: { title: plan.title, submittedByAi: true, authorizedById: 'owner', sourceSurface: 'inspiration' } })
    expect(data(await fromInspiration('modmind_collaboration_submit', { ...plan, mode: 'submit' })).recordId).toBe(sent.recordId)
    const planReview = { operation: 'decision', id: sent.recordId, ownerId: 'owner', expectedVersion: sent.version, decision: 'accept' }
    expect((await call('modmind_collaboration_manage', planReview)).result.isError).toBe(true)
    await plugins.invoke('collaboration', 'manage', planReview, { projectPath: projectRoot })
    await plugins.invoke('collaboration', 'manage', planReview, { projectPath: projectRoot })
    expect(data(await call('modmind_collaboration_query', { operation: 'overview' })).tasks).toHaveLength(2)
    const readBack = await call('modmind_collaboration_query', { operation: 'overview' })
    expect(JSON.stringify(readBack.result)).toContain('MCP 任务')
    expect(JSON.stringify(readBack.result)).toContain('/avatars/owner.webp')
    const unassigned = data(readBack).tasks.find((task: any) => task.title === '第二项任务')
    const claim = { operation: 'claimTask', id: unassigned.recordId, expectedVersion: unassigned.version }
    expect((await fromInspiration('modmind_collaboration_manage', claim)).result.isError).toBe(true)
    expect(data(await call('modmind_collaboration_manage', claim))).toMatchObject({ taskId: unassigned.recordId, assigneeId: 'owner' })
    expect(data(await fromInspiration('modmind_collaboration_query', { operation: 'detail', id: unassigned.recordId }))).toMatchObject({ state: { assigneeId: 'owner' } })
    const progress = await call('modmind_collaboration_manage', { operation: 'progress', id: unassigned.recordId, status: 'doing', comment: '正在核对新增模组与整合包版本' })
    expect(progress.result.isError).toBeUndefined()
    expect(data(await call('modmind_collaboration_query', { operation: 'detail', id: unassigned.recordId })).content.progressNote).toBe('正在核对新增模组与整合包版本')
    const waitForTransfer = async () => {
      for (let i = 0; i < 100; i++) {
        const status = data(await call('modmind_collaboration_query', { operation: 'status' }))
        if (status.status !== 'running') return status
        await new Promise(resolve => setTimeout(resolve, 10))
      }
      throw Error('MCP collaboration transfer timeout')
    }
    await plugins.invoke('collaboration', 'manage', { operation: 'publishInitial' }, { projectPath: projectRoot })
    expect(await waitForTransfer()).toMatchObject({ status: 'succeeded' })
    const syncStatus = data(await call('modmind_collaboration_query', { operation: 'syncStatus' }))
    expect(syncStatus.currentVersionId).toBeTruthy()
    expect(data(await call('modmind_collaboration_query', {operation:'projectIdentity'}))).toMatchObject({name: project.name, namespace: project.namespace, versionId: syncStatus.currentVersionId})
    expect(syncStatus.baseVersionId).toBe(syncStatus.currentVersionId)
    const local = path.join(projectRoot, 'review.txt')
    await fs.writeFile(local, 'local review input')
    const sync = data(await call('modmind_collaboration_query', { operation: 'syncPreview' }))
    expect(sync).toMatchObject({ conflicts: 0, files: [{ path: 'review.txt', kind: 'local' }] })
    expect(data(await call('modmind_collaboration_query', { operation: 'syncFile', reviewId: sync.reviewId, path: 'review.txt' }))).toMatchObject({ local: { text: 'local review input' }, cloud: { kind: 'missing' } })
    expect((await call('modmind_collaboration_manage', { operation: 'applySyncReview', reviewId: sync.reviewId, choices: [{ path: 'review.txt', source: 'bad' }] })).result.isError).toBe(true)
    expect((await call('modmind_collaboration_manage', { operation: 'applySyncReview', reviewId: sync.reviewId, choices: [], conflictFallback: 'text' })).result.isError).toBe(true)
    expect((await call('modmind_collaboration_manage', { operation: 'applySyncReview', reviewId: sync.reviewId, choices: [{ path: 'review.txt', source: 'local' }], conflictFallback: 'cloud' })).result.isError).toBeUndefined()
    expect(await waitForTransfer()).toMatchObject({ status: 'succeeded', result: { localChanges: true } })
    expect(await fs.readFile(local, 'utf8')).toBe('local review input')
    authorizedSubmission = 'workbench-files'
    expect(data(await call('modmind_collaboration_submit', { kind: 'files', mode: 'submit', title: '文件审查', body: '新增文本', verification: '核对文件内容' }))).toMatchObject({ status: 'running' })
    const fileSubmission = (await waitForTransfer()).result
    expect(fileSubmission).toMatchObject({ state: { sourceSurface: 'workbench', submittedByAi: true } })
    expect(data(await fromInspiration('modmind_collaboration_query', { operation: 'detail', scope: 'submission', id: fileSubmission.recordId, ownerId: 'owner' }))).toMatchObject({ content: { body: '新增文本', verification: '核对文件内容' } })
    const review = { operation: 'review', ownerId: 'owner', id: fileSubmission.recordId }
    expect(data(await call('modmind_collaboration_query', { ...review, search: 'review.txt', filesOnly: true }))).toMatchObject({ matching: 1, excerpts: [] })
    expect(data(await call('modmind_collaboration_query', { ...review, path: 'review.txt' })).excerpts).toContainEqual(expect.objectContaining({ path: 'review.txt', after: 'local review input' }))
    expect(data(await call('modmind_collaboration_query', { ...review, path: 'review.txt', peers: true })).peers).toEqual([])
    authorizedSubmission = 'workbench-result'
    const task = data(readBack).tasks.find((task: any) => task.title === 'MCP 任务')
    const completed = data(await call('modmind_collaboration_submit', { kind: 'result', mode: 'submit', title: '完成验证', body: '验收通过', taskId: task.recordId }))
    expect(data(await fromInspiration('modmind_collaboration_query', { operation: 'overview' })).tasks.find((item: any) => item.recordId === task.recordId).status).toBe('review')
    await plugins.invoke('collaboration', 'manage', { operation: 'decision', id: completed.recordId, ownerId: 'owner', expectedVersion: completed.version, decision: 'accept' }, { projectPath: projectRoot })
    expect(data(await fromInspiration('modmind_collaboration_query', { operation: 'overview' })).tasks.find((item: any) => item.recordId === task.recordId).status).toBe('done')
    await plugins.invoke('collaboration', 'manage', { operation: 'knowledge', title: '测试知识', body: '团队资料' }, { projectPath: projectRoot })
    const source = plugins.manifest('collaboration')!.projectKnowledge!
    expect(await plugins.invoke('collaboration', source.read, { audience: 'ai' }, { projectPath: projectRoot, readOnly: true })).toMatchObject({
      entries: [{ title: '测试知识', content: '团队资料' }]
    })
    const count = fixture.records.size
    const overview = data(await call('modmind_collaboration_query', { operation: 'overview' }))
    const note = overview.knowledge[0]
    expect((await call('modmind_collaboration_manage', { operation: 'deleteKnowledge', id: note.recordId, expectedVersion: note.version, expectedScope: overview.project.projectId })).result.isError).toBe(true)
    expect((await call('modmind_collaboration_manage', { operation: 'task', title: 'bad', expectedVersion: -1 })).result.isError).toBe(true)
    allowed = false
    expect((await call('modmind_collaboration_manage', { operation: 'knowledge', title: 'denied', body: 'denied' })).result.isError).toBe(true)
    allowed = true
    const readOnly = await connect(true)
    expect((await readOnly('tools/call', { name: 'modmind_collaboration_manage', arguments: { operation: 'task', title: 'readonly' } })).result.isError).toBe(true)
    expect((await readOnly('tools/call', { name: 'modmind_collaboration_manage', arguments: { operation: 'applySyncReview', reviewId: sync.reviewId, choices: [] } })).result.isError).toBe(true)
    expect(fixture.records.size).toBe(count)
    expect(plugins.tools('inspiration').some(t => t.name === 'modmind_collaboration_manage')).toBe(false)
    await expect(plugins.invoke('collaboration', 'query', { operation: 'overview' }, { projectPath: path.join(root, 'other') })).rejects.toThrow('PROJECT_MISMATCH')
    await plugins.setEnabled('collaboration', false)
    expect((await call('modmind_read_project_file', readSkill)).result.isError).toBe(true)
    expect((await rpc('tools/list')).result.tools.some((t: any) => t.name === 'modmind_collaboration_query')).toBe(false)
  } finally { children.forEach(child => child.kill()); for (const bridge of bridges) await bridge.stop(); if (plugins.enabled('collaboration')) await plugins.setEnabled('collaboration', false); owner.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30000)
