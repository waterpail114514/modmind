import { normalizeAiModelSelection } from '../shared/aiSelection'
import { resolveRecoveryAiSelection } from '../shared/aiRecoverySelection'
import { isWorkbenchTier } from '../shared/smartWorkflow'
import { sameApiBaseUrl } from '../shared/apiConnection'
import { synchronizeCodexProfiles } from './codexProfiles'
import { readFileSync, promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import vm from 'node:vm'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { awaitWithAbort } from './asyncControl'
import { BackendSwitchCoordinator } from './backendSwitchCoordinator'
import { restoreManagedPathsFromSnapshot } from './agentCore'
import { scopedFilePath } from './scopedFilePath'
import { saveGeneratedImages } from './saveGeneratedImages'
import { TaskRouteChangedError } from './providerSync'
import { WorkbenchTaskPausedError } from './workbenchCompletion'
import { QuotaChargeAnomalyError } from './quotaChargeGuard'

// Extract the actual declaration/callback without importing Electron's startup
// module. Only its external collaborators are replaced; its control flow stays
// exactly as shipped. Running this file in the baseline copy tests old code.
function original(name: string, dependencies: Record<string, unknown>, channel: boolean | 'property' = false): { call: (...args: any[]) => any; state: Record<string, any> } {
  const file = name.startsWith('decompile:') ? 'feature-plugins/decompile/main.ts'
    : name === 'applyModpackMigrationInPlace' ? 'feature-plugins/modpack-migration/main.ts'
    : name === 'imageGenerate' ? 'feature-plugins/image-studio/main.ts' : 'src/main/index.ts'
  const source = ts.createSourceFile(file, readFileSync(path.resolve(file), 'utf8'), ts.ScriptTarget.Latest, true)
  const selectedName = name === 'imageGenerate' ? 'generate' : name
  let selected: ts.Node | undefined
  const visit = (node: ts.Node): void => {
    if (!channel && ts.isFunctionDeclaration(node) && node.name?.text === name) selected = node
    if (!channel && ts.isVariableDeclaration(node) && node.name.getText(source) === name && node.initializer && ts.isArrowFunction(node.initializer)) selected = node.initializer
    if (channel && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'diagnosticHandle'
      && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === name) selected = node.arguments[1]
    if (channel === 'property' && ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === selectedName) selected = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(source)
  if (!selected) throw new Error(`Missing production entry: ${name}`)
  const state = vm.createContext({ Buffer, AbortController, AbortSignal, Error, AggregateError, URL, setTimeout, clearTimeout, process: { platform: process.platform }, path, os, createHash, randomUUID, awaitWithAbort, ...dependencies })
  state.host = state
  if (name === 'imageGenerate') {
    state.host = { requireProject: () => dependencies.project }
    state.service = { generate: dependencies.generateStudioImage }
    // Persisting generated images moved into its own module; the entry still calls it.
    state.saveGeneratedImages = saveGeneratedImages
    state.options = { userDataDir: dependencies.userDataDir }
    for (const helper of ['decode', 'safeName']) {
      let initializer: ts.Expression | undefined
      const find = (node: ts.Node): void => { if (ts.isVariableDeclaration(node) && node.name.getText(source) === helper) initializer = node.initializer; ts.forEachChild(node, find) }
      find(source)
      state[helper] = vm.runInContext(ts.transpileModule(`(${initializer!.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, state)
    }
  }
  const code = ts.transpileModule(`(${selected.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const call = vm.runInContext(code, state, { filename: `production-${name}.js` })
  return { call: name === 'imageGenerate' ? (input) => call(input, { signal: dependencies.signal, projectPath: (dependencies.project as { path: string }).path }) : call, state }
}
describe('workbench checkpoint dispatch', () => {
  const paid = { backend: 'quota', model: 'test-model', reasoningLevel: 'high', billing: 'quota', account: 'ls', group: '25' } as const
  const local = { backend: 'codex', codexProfileId: '@local', model: 'test-model', reasoningLevel: 'low' } as const
  const custom = { ...local, codexProfileId: 'custom-2' } as const
  const managed = { backend: 'quota', model: 'craft', managedTier: 'craft', reasoningLevel: 'medium' } as const
  it.each([
    [paid, local, false], [local, paid, false], [local, custom, false], [custom, managed, false],
    [paid, local, true], [local, managed, true]
  ] as const)('passes the selected route and original progress to the runner', async (saved, clicked, automatic) => {
    const checkpoint = { taskId: 'task', conversationId: 'chat', snapshotId: 'snapshot', contextRevision: 3,
      prompt: 'finish building', backend: saved.backend, modelSelection: normalizeAiModelSelection(saved),
      executionProfile: 'beginner-unlimited', changedFiles: ['finished.json'], state: { todo: ['check output'] } }
    const execute = vi.fn().mockResolvedValue('done')
    const withAiRun = vi.fn((_run, _controller, operation) => operation())
    const { call } = original('resumeRecovery', { preparingAiRequests: [], resolveRecoveryAiSelection,
      requireProject: () => ({ path: '/fixture' }), readActiveAiTask: async () => checkpoint, aiConversationIdForSession: () => 'chat',
      runsForProject: () => [], canAutomaticallyRecover: () => true, conversationStore: { readContext: async () => ({ generation: 2 }) },
      withAiRun, aiRunId: () => 'run', runExternalCodingAgent: execute })
    const event = { sender: { id: 1 } }, controller = new AbortController()
    const request = { requestId: 'attempt', snapshotId: 'snapshot', contextRevision: 3, automatic }
    await expect(call(event, controller, undefined, 'chat', undefined, clicked, request)).resolves.toBe('done')
    const backend = automatic ? saved.backend : clicked.backend
    const tier = !automatic && 'managedTier' in clicked ? clicked.managedTier : undefined
    expect(withAiRun.mock.calls[0][0]).toMatchObject({ backend, conversationId: 'chat', snapshotTaskId: 'task' })
    expect(execute).toHaveBeenCalledExactlyOnceWith(event, checkpoint.prompt, 'attempt', backend,
      backend === 'quota' ? 'beginner-unlimited' : 'standard', checkpoint, expect.objectContaining({
        conversationId: 'chat', generation: 2, turnId: 'turn-task', managedTier: tier,
        modelSelection: automatic || tier ? undefined : normalizeAiModelSelection(clicked)
      }), controller.signal)
    await expect(call(event, controller, undefined, 'chat', undefined, clicked, { ...request, contextRevision: 2 })).rejects.toThrow('恢复状态已变更')
    expect(execute).toHaveBeenCalledTimes(1)
  })
})

function deferred<T = void>() {
  let resolve!: (value: T) => void; let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const roots: string[] = []
async function temporary() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-ipc-audit-')); roots.push(root); return root }
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))); vi.restoreAllMocks() })

describe('production IPC audit regressions', () => {
  function legacyUpgrade(read: () => Promise<any>, fetcher: typeof fetch, write: (...args: any[]) => Promise<unknown>) {
    return original('upgradeQuotaConnections', {
      readDeviceCredentials: read, networkFetch: fetcher, PROVIDER_SYNC_CAPABILITY_HEADERS: { 'X-ModMind-Sync-Capabilities': 'provider-ls' },
      parseProviderSnapshot: (data: unknown) => data, readBeginnerAiPreferences: async () => ({ model: 'selected-model', reasoningLevel: 'high' }),
      writeDeviceCredentialsUnlocked: write, providerSyncService: undefined, quotaModelAvailabilityCache: new Map(), scannedModelCapabilities: new Map(), emitProviderConnectionsChanged: vi.fn()
    }).call
  }
  const legacyCredentials = { siteUrl: 'https://fixture.invalid', username: 'owner', apiKey: 'isolated-key', baseUrl: 'https://ls.invalid/v1', account: 'ls', group: 'group-a' }
  const upgradedSnapshot = { protocolVersion: 2, selectionRevision: 7, defaultAccount: 'ls', connections: [{ account: 'ls', kind: 'paid', apiKey: 'new-isolated-key', inferenceBaseUrl: 'https://ls.invalid/v1', group: 'group-b', models: ['different-model'], model: 'different-model' }] }

  it('refuses a queued legacy migration after another operation has already synchronized the account', async () => {
    const fetcher = vi.fn(), write = vi.fn()
    const call = legacyUpgrade(async () => ({ ...legacyCredentials, sync: upgradedSnapshot }), fetcher, write)
    await expect(call(legacyCredentials, 'isolated-session')).rejects.toThrow('连接已更新')
    expect(fetcher).not.toHaveBeenCalled(); expect(write).not.toHaveBeenCalled()
  })

  it('refuses a late legacy migration response after the same account changes credentials', async () => {
    const response = deferred<Response>(), write = vi.fn()
    let current = { ...legacyCredentials }
    const fetcher = vi.fn(() => response.promise)
    const call = legacyUpgrade(async () => current, fetcher, write)
    const pending = call(legacyCredentials, 'isolated-session')
    const observed = pending.catch((error: Error) => error)
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce())
    current = { ...current, apiKey: 'rotated-isolated-key' }
    response.resolve(Response.json({ success: true, data: upgradedSnapshot }))
    expect((await observed).message).toContain('连接已更新')
    expect(write).not.toHaveBeenCalled()
  })

  it('migrates storage without silently replacing an unavailable selected model', async () => {
    const write = vi.fn(async () => {})
    const call = legacyUpgrade(async () => ({ ...legacyCredentials }), vi.fn(async () => Response.json({ success: true, data: upgradedSnapshot })), write)
    await expect(call(legacyCredentials, 'isolated-session')).resolves.toBe(true)
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ sync: expect.objectContaining({ defaults: { model: 'selected-model', account: 'ls', billing: 'quota', group: 'group-a', reasoningLevel: 'high' } }) }))
  })

  it('refreshes renderer state when a live route check rejects inference after upstream drift', async () => {
    const updateDeviceState = vi.fn(async () => {})
    const call = original('readBeginnerAgentServerConfig', {
      ensureQuotaRoutingReady: async () => {}, readDeviceCredentials: async () => ({ sync: upgradedSnapshot }), readSettings: async () => ({}),
      providerSync: () => ({ resolve: async () => { throw new Error('上游付费线路已变化') } }), updateDeviceState
    }).call
    await expect(call()).rejects.toThrow('上游付费线路已变化')
    expect(updateDeviceState).toHaveBeenCalledWith(null)
  })

  function preparation(prepareCodex: (...args: any[]) => Promise<unknown>) {
    return original('prepareManagedCodex', {
      managedCodexHome: () => 'isolated-codex-home', migrateLegacyManagedCodexSessions: async () => {}, quotaConfiguration: { current: () => ({ sequence: 1 }) },
      managedCodexPreparations: new Map(), managedCodexPreparationUsers: new Map(), managedCodexPreparationListeners: new Map(), managedCodexPreparationTail: Promise.resolve(),
      resolveModelContextBudget: () => ({ source: 'known' }), diagnosticJournal: { record: vi.fn() }, prepareCodex,
      app: { getPath: () => 'isolated-user-data' }, chatCompletionsAdapter: { baseUrl: async () => 'http://127.0.0.1/adapter' },
      codexProviderIdentity: () => 'fixture', bundledCodexSkillsDirectory: () => undefined, workbenchSkillNames: () => [],
      readDeviceCredentials: async () => null, featurePluginService: { enabled: () => false }, studios: () => ({ skillDirectories: () => [] })
    })
  }
  const config = { baseUrl: 'https://fixture.invalid/v1', apiKey: 'fixture', model: 'fixture' }

  it('AUD005 stops the underlying preparation only after the last shared caller cancels', async () => {
    const started = deferred<any>(), finished = deferred<any>()
    const prepare = vi.fn(async options => { started.resolve(options); return finished.promise })
    const { call, state } = preparation(prepare)
    const first = new AbortController(), second = new AbortController()
    const a = call({}, 'scope', config, 'device', undefined, undefined, first.signal)
    const b = call({}, 'scope', config, 'device', undefined, undefined, second.signal)
    const aFailure = expect(a).rejects.toMatchObject({ name: 'AbortError' })
    const bFailure = expect(b).rejects.toMatchObject({ name: 'AbortError' })
    const options = await started.promise
    try {
      first.abort(); await aFailure
      const afterFirst = options.signal?.aborted
      second.abort(); await bFailure
      expect(afterFirst).toBe(false)
      expect(options.signal?.aborted).toBe(true)
      expect(prepare).toHaveBeenCalledOnce()
    } finally { finished.resolve({ executable: 'fixture' }); await finished.promise }
    await vi.waitFor(() => expect(state.managedCodexPreparations.size).toBe(0))
  })

  it('AUD005 keeps another subscriber alive when one caller stops', async () => {
    const started = deferred<any>(), finished = deferred<any>()
    const prepare = vi.fn(async options => { started.resolve(options); return finished.promise })
    const { call } = preparation(prepare)
    const controller = new AbortController()
    const a = call({}, 'scope', config, 'device', undefined, undefined, controller.signal)
    const aFailure = expect(a).rejects.toMatchObject({ name: 'AbortError' })
    const b = call({}, 'scope', config, 'device')
    const options = await started.promise; controller.abort(); await aFailure
    try { expect(options.signal?.aborted).toBe(false) }
    finally { finished.resolve({ executable: 'fixture' }) }
    await expect(b).resolves.toMatchObject({ executable: 'fixture' }); expect(prepare).toHaveBeenCalledOnce()
  })

  function switchBackend(recovery: boolean) {
    const ready = deferred(), entered = deferred()
    let settings: any = { codingBackend: 'quota', notificationsEnabled: false, marker: 'before' }
    const deps = {
      requireProject: () => ({ path: '/isolated/project' }), activeWorkspaceRun: () => null, aiProjectKey: (value: string) => value,
      aiBackendSwitchCoordinator: new BackendSwitchCoordinator(), activeAiBackendSwitches: new Map(), AI_BACKEND_START_TIMEOUT_MS: 60_000,
      readSettings: async () => structuredClone(settings), assertBackendSwitchTargetReady: async () => { entered.resolve(); await ready.promise },
      normalizeAiModelSelection, runsForProject: () => [], abortWorkspaceRuns: vi.fn(), waitForWorkspaceRunsToStop: async () => {},
      readActiveAiTask: async () => recovery ? { taskId: 'task', sessionScope: 'scope', prompt: 'continue', startedAt: 'now' } : null,
      saveAgentSettings: vi.fn(async (input: any) => { settings = typeof input === 'function' ? input(settings) : input; return settings }),
      aiRunId: () => 'run', withAiRun: async (_run: unknown, _controller: unknown, run: () => Promise<unknown>) => run(),
      runExternalCodingAgent: async () => { settings = { ...settings, notificationsEnabled: true, marker: 'concurrent' }; throw new Error('fixture startup failure') },
      writeActiveAiTask: vi.fn(), describeAgentRunError: (error: Error) => error.message, isRecoverableAgentRunError: () => true, sendAiOutput: vi.fn(),
      QuotaChargeAnomalyError, TaskRouteChangedError, WorkbenchTaskPausedError
    }
    const { call } = original('ai:switchBackend', deps, true)
    return { call, ready, entered, settings: () => settings, edit: () => { settings = { ...settings, notificationsEnabled: true, marker: 'concurrent' } } }
  }

  it('AUD034 preserves a concurrent setting while an idle backend switch waits for readiness', async () => {
    const fixture = switchBackend(false)
    const result = fixture.call({ sender: { id: 1 } }, 'codex')
    await fixture.entered.promise; fixture.edit(); fixture.ready.resolve()
    await expect(result).resolves.toMatchObject({ status: 'idle' })
    expect(fixture.settings()).toMatchObject({ codingBackend: 'codex', notificationsEnabled: true, marker: 'concurrent' })
  })

  it('AUD034 rolls back only the backend if startup fails after another setting changes', async () => {
    const fixture = switchBackend(true)
    const result = fixture.call({ sender: { id: 1 } }, 'codex')
    const failure = expect(result).rejects.toThrow('fixture startup failure')
    await fixture.entered.promise; fixture.ready.resolve(); await failure
    expect(fixture.settings()).toMatchObject({ codingBackend: 'quota', notificationsEnabled: true, marker: 'concurrent' })
  })

  it.each(['app-setting', 'workbench-model-mode', 'workbench-tier', 'inspiration-managed-tier'])('AUD034 preserves queued concurrent changes at the %s entry', async entry => {
    let settings: any = { codingBackend: 'codex', notificationsEnabled: false, darkMode: false, marker: 'old', externalAgents: { codex: { model: 'old', apiKey: 'old' } } }
    const deps = {
      activeAiRuns: new Map(), readSettings: async () => structuredClone(settings), isWorkbenchTier, APP_SETTING_KEYS: ['darkMode', 'notificationsEnabled', 'workbenchModelMode', 'workbenchTier', 'inspirationManagedTier'],
      saveAgentSettings: async (input: any) => {
        // Another accepted write finishes while this operation is queued.
        settings = { ...settings, marker: 'new', externalAgents: { codex: { model: 'old', apiKey: 'new' } } }
        settings = typeof input === 'function' ? input(settings) : input
        return settings
      }
    }
    const input = entry === 'app-setting' ? { key: 'darkMode', value: true }
      : entry === 'workbench-model-mode' ? { key: 'workbenchModelMode', value: 'manual' }
        : entry === 'workbench-tier' ? { key: 'workbenchTier', value: 'craft' } : { key: 'inspirationManagedTier', value: 'gemini' }
    await original('applyAppSettingWrite', deps).call(input)
    expect(settings.marker).toBe('new')
    expect(settings.externalAgents.codex.apiKey).toBe('new')
    if (entry === 'workbench-model-mode') expect(settings.workbenchModelMode).toBe('manual')
    if (entry === 'workbench-tier') expect(settings.workbenchTier).toBe('craft')
    if (entry === 'inspiration-managed-tier') expect(settings.inspirationManagedTier).toBe('gemini')
  })

  it('keeps direct-remote control wiring out of the app-setting test surface', () => {
    // The remote app-action host was removed with the phone control link; the
    // setting entries it used to share now run through applyAppSettingWrite only.
    expect(() => original('executeRemoteAppAction', {})).toThrow('Missing production entry: executeRemoteAppAction')
  })

  it.each(['missing', 'hash'] as const)('AUD017 leaves current files and the AI checkpoint intact when backup validation fails: %s', async fault => {
    const root = await temporary(), snapshotRoot = path.join(root, '.modmind/snapshots/checkpoint/files')
    await fs.mkdir(snapshotRoot, { recursive: true }); await fs.writeFile(path.join(root, 'keep.txt'), 'current user data')
    if (fault === 'hash') await fs.writeFile(path.join(snapshotRoot, 'keep.txt'), 'damaged backup')
    const project = { path: root }, active = { taskId: 'task', snapshotId: 'checkpoint', changedFiles: ['keep.txt'] }
    const clear = vi.fn()
    const { call } = original('restoreAiRecovery', {
      requireProject: () => project, readActiveAiTask: async () => active, getAiRecoveryInfo: async () => ({ snapshot: { id: 'checkpoint' } }),
      readSnapshotManifest: async () => ({ manifest: { files: ['keep.txt'], hashes: { 'keep.txt': createHash('sha256').update('good backup').digest('hex') } } }),
      createProjectSnapshot: async () => ({ id: 'automatic-backup' }), projectDataDirectory: () => '.modmind', restoreManagedPathsFromSnapshot,
      clearActiveAiTask: clear, diagnosticJournal: { record: vi.fn() }
    })
    await expect(call()).rejects.toThrow()
    expect(await fs.readFile(path.join(root, 'keep.txt'), 'utf8')).toBe('current user data')
    expect(clear).not.toHaveBeenCalled()
  })

  it('retires interrupted snapshot checkpoints together after validation and leaves them resumable on rollback', async () => {
    const root = await temporary(), project = { path: root }
    const checkpoints = path.join(root, 'active-ai-tasks'), backup = path.join(root, 'backup')
    await fs.mkdir(checkpoints)
    await Promise.all(['a.json', 'b.json'].map(name => fs.writeFile(path.join(checkpoints, name), name)))
    await fs.mkdir(path.join(backup, 'files'), { recursive: true })
    const restoreTree = vi.fn(async () => {})
    const readProjectInfo = vi.fn().mockResolvedValueOnce(null).mockResolvedValue(project)
    const { call } = original('applyProjectSnapshot', {
      fs, currentProject: project, requireMinecraftRuntime: () => ({ refresh: async () => ({ stage: 'idle' }) }),
      readSnapshotManifest: async (_project: unknown, id: string) => ({ root: path.join(root, id, 'files'), manifest: { id, label: id } }),
      createProjectSnapshot: async () => ({ id: 'backup' }), restoreSnapshotTree: restoreTree, readProjectInfo,
      readActiveAiTasks: async () => [{ taskId: 'a' }, { taskId: 'b' }],
      checkpointDirectory: () => checkpoints, rememberRecentProject: async () => {}
    })
    await expect(call(project, 'selected', true)).rejects.toThrow('已自动回滚')
    expect(restoreTree.mock.calls).toHaveLength(2)
    expect((await fs.readdir(checkpoints)).sort()).toEqual(['a.json', 'b.json'])
    await call(project, 'selected', true)
    expect(await fs.stat(checkpoints).catch(() => null)).toBeNull()
    expect((await fs.readdir(path.join(backup, 'ended-ai-tasks'))).sort()).toEqual(['a.json', 'b.json'])
  })

  it('clears stale paused checkpoints for the same conversation without removing other conversations', async () => {
    const root = await temporary(), dir = path.join(root, '.modmind/active-ai-tasks')
    await fs.mkdir(dir, { recursive: true })
    const fileFor = (taskId: string) => path.join(dir, createHash('sha256').update(taskId).digest('hex') + '.json')
    await Promise.all(['stale-task', 'current-task', 'other-conv-task'].map(id => fs.writeFile(fileFor(id), '{}', 'utf8')))
    const tasks = [
      { taskId: 'stale-task', conversationId: 'conv-a' },
      { taskId: 'current-task', conversationId: 'conv-a' },
      { taskId: 'other-conv-task', conversationId: 'conv-b' }
    ]
    const { call } = original('clearActiveAiTask', {
      fs, checkpointPath: (_project: unknown, taskId: string) => fileFor(taskId),
      readActiveAiTasks: async () => tasks,
      aiConversationIdForSession: (task: { conversationId: string }) => task.conversationId,
      withCheckpointLock: async (_file: string, action: () => Promise<void>) => action(),
      migrateLegacyCheckpoint: async () => {}
    })
    await call({ path: root }, 'current-task', 'conv-a')
    expect(await fs.readdir(dir)).toEqual([path.basename(fileFor('other-conv-task'))])
  })

  it('AUD017 retains direct-migration rollback files after both commit and rollback fail', async () => {
    const root = await temporary(), target = path.join(root, 'project'), staging = path.join(root, 'staging')
    await fs.mkdir(target); await fs.mkdir(staging); await fs.writeFile(path.join(target, 'keep.txt'), 'before')
    const project = { path: target, kind: 'modpack', loader: 'fabric', minecraftVersion: '1.20.1' }
    const rollbackRoot = path.join(staging, 'rollback')
    const { call } = original('applyModpackMigrationInPlace', {
      assertProjectSwitchAllowed: () => {}, assertProjectMutationAllowed: () => {}, currentProjectManifest: 'modmind.project.json', currentProject: project,
      fs: { ...fs, mkdtemp: async () => staging }, ignoreSnapshotDirectory: () => false,
      copySnapshotFiles: async (_from: string, to: string) => { await fs.mkdir(to); await fs.copyFile(path.join(target, 'keep.txt'), path.join(to, 'keep.txt')) },
      listSnapshotManagedFiles: async (directory: string) => directory === rollbackRoot ? ['keep.txt'] : ['modmind.project.json', 'modmind.pack.json'],
      preserveDirectMigrationSources: async () => {}, requireModProviderRegistry: () => ({}), copyBundledGradleWrapper: () => {}, mcmodService: {},
      createModpackMigration: async (_registry: unknown, _project: unknown, _target: unknown, _input: unknown, destination: string) => { await fs.mkdir(destination); return { project, reportPath: path.join(destination, 'report.md') } },
      restoreSnapshotFilesExact: vi.fn(async () => { throw new Error('fixture disk failure') }), modpackMigrationDirectory: () => path.join(root, 'migration-record'), emitProjectChanged: () => {}
    })
    const failure = await call(project, { loader: 'fabric', minecraftVersion: '1.21.1' }, { mode: 'direct' }).catch((error: Error) => error)
    expect(await fs.readFile(path.join(rollbackRoot, 'keep.txt'), 'utf8').catch(() => null)).toBe('before')
    expect(failure.message).toContain('恢复文件已保留')
  })

  it('keeps existing cleanup behavior when decompiled project seeding fails', async () => {
    const destination = await temporary(), projectPath = path.join(destination, 'created-project')
    const { call, state } = original('decompile:createProjectFromJar', {
      runDiagnosticOperation: (_subsystem: unknown, _operation: unknown, _label: unknown, work: () => unknown) => work(), assertProjectSwitchAllowed: () => {},
      DECOMPILE_TERMS_VERSION: 'fixture', isJavaLoader: () => true, isServerPluginPlatform: () => false,
      readDecompileProvenanceForExport: async () => ({ sourceFileName: 'fixture.jar', sourceSha256: 'a'.repeat(64) }), decompileCacheRoot: () => path.join(destination, 'cache'),
      validateDecompiledProjectTarget: () => {}, validateProjectNameInput: (name: string) => name, requireLoaderCatalog: () => ({ resolve: async () => ({ javaVersion: 21 }) }),
      slugify: () => 'created-project', allocateProjectDirectory: async () => { await fs.mkdir(projectPath); return projectPath },
      CURRENT_PROJECT_VERSION: '1.4.19', fs, currentProject: { path: 'previous-project' }, writeProjectTemplate: async () => { await fs.mkdir(projectPath, { recursive: true }); await fs.writeFile(path.join(projectPath, 'partial.txt'), 'partial') },
      seedProjectFromDecompiledSources: async () => { throw new Error('fixture seed failure') }, rememberRecentProject: vi.fn(), refreshExternalAgentContext: async () => {}, emitProjectChanged: vi.fn()
    }, true)
    await expect(call({}, { sourceSha256: 'a'.repeat(64), termsAcknowledgement: { termsVersion: 'fixture', acknowledged: true }, loader: 'fabric', name: 'Created', minecraftVersion: '1.21.1' })).rejects.toThrow('fixture seed failure')
    expect(await fs.stat(projectPath).catch(() => null)).toBeNull()
    expect(state.currentProject.path).toBe('previous-project')
  })

  it('AUD066 rejects duplicate JAR starts while cancellation still reaches the active controller', async () => {
    const root = await temporary(), jar = path.join(root, 'fixture.jar'), calls: Array<{ signal: AbortSignal; done: ReturnType<typeof deferred<void>> }> = []
    const activeDecompileRuns = new Map()
    const deps = {
      activeDecompileRuns, runDiagnosticOperation: (_domain: string, _operation: string, _label: string, work: () => unknown) => work(),
      requireMinecraftRuntime: () => ({ ensureJavaRuntimeForTools: async () => 'fixture-java' }), DECOMPILE_MIN_JAVA: 21,
      decompileCacheRoot: () => path.join(root, 'cache'), sendDecompileEvent: vi.fn(), diagnosticJournal: { record: vi.fn() }, redactDiagnosticText: (text: string) => text,
      runDecompilation: async (_request: unknown, options: { signal: AbortSignal }) => { const done = deferred(); calls.push({ signal: options.signal, done }); return done.promise }
    }
    const start = original('decompile:start', deps, true).call, cancel = original('decompile:cancel', deps, true).call
    const first = start({}, { jarPath: jar })
    await vi.waitFor(() => expect(calls).toHaveLength(1))
    const duplicate = start({}, { jarPath: path.join(root, '.', 'fixture.jar') })
    const observedDuplicate = duplicate.then(() => 'completed', (error: Error) => error.message)
    try {
      const result = await Promise.race([observedDuplicate, new Promise<string>(resolve => setTimeout(() => resolve('still-running'), 50))])
      expect(cancel({}, jar)).toBe(true)
      expect(calls[0].signal.aborted).toBe(true)
      expect(result).toContain('正在反编译')
      expect(calls).toHaveLength(1)
    } finally { for (const item of calls) item.done.resolve(); await first; await observedDuplicate }
    expect(activeDecompileRuns.size).toBe(0)
    expect(cancel({}, jar)).toBe(false)
  })

  it('AUD033 forwards image cancellation into the generation service and hosted lease request', async () => {
    const controller = new AbortController(), started = deferred<AbortSignal>()
    const generate = vi.fn(async (_input, _source, signal) => { expect(signal).toBe(controller.signal); return { assets: [] } })
    const { call } = original('generateStudioImage', { requireImageStudio: () => ({ generate }), runDiagnosticOperation: (_domain: string, _op: string, _label: string, work: () => unknown) => work() })
    await call({ prompt: 'fixture' }, 'agent', controller.signal)
    const lease = original('createHostedImageLease', {
      hostedImageAuthorization: async () => ({ credentials: { fixture: true }, routingToken: 'isolated-session' }),
      readDeviceCredentials: async () => ({ provider: 'hosted', fixture: true }), sameDeviceCredentials: () => true,
      requestDeviceImageLease: async (_credentials: unknown, signal: AbortSignal) => { started.resolve(signal); await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); return {} }
    })
    const pending = lease.call({ count: 2 }, controller.signal), failure = expect(pending).rejects.toThrow()
    const actualSignal = await started.promise; controller.abort(); await failure; expect(actualSignal.aborted).toBe(true)
  })

  it('AUD033/041 saves already paid images when a later batch is cancelled', async () => {
    const root = await temporary(), controller = new AbortController()
    const data = Buffer.from('completed paid image bytes')
    const generateStudioImage = vi.fn(async (_input, _source, signal) => {
      expect(signal).toBe(controller.signal); controller.abort()
      return { jobId: 'paid-job', assets: [{ dataUrl: `data:image/png;base64,${data.toString('base64')}` }], credits: 1, error: 'second image cancelled' }
    })
    const { call } = original('imageGenerate', { project: { path: root }, signal: controller.signal, generateStudioImage, fs, scopedFilePath }, 'property')
    const result = await call({ count: 2 })
    // The provider's own failure stays first; the host appends why the batch ended.
    expect(result).toMatchObject({ success: false, cancelled: true, credits: 1, files: ['.modmind/image-studio/generated/paid-job-1.png'] })
    expect(result.error).toContain('second image cancelled')
    expect(result.error).toContain('生成已停止')
    expect(await fs.readFile(path.join(root, result.files[0]))).toEqual(data)
    expect(generateStudioImage).toHaveBeenCalledTimes(1)
  })

  it('AUD033 rejects pre-cancelled image work before any remote generation', async () => {
    const root = await temporary(), controller = new AbortController(); controller.abort()
    const generateStudioImage = vi.fn(async () => ({ jobId: 'unused', assets: [] }))
    const { call } = original('imageGenerate', { project: { path: root }, signal: controller.signal, generateStudioImage, fs, scopedFilePath }, 'property')
    await expect(call({})).rejects.toThrow()
    expect(generateStudioImage).not.toHaveBeenCalled()
  })

  it('image result rejects escaped project metadata before paid generation', async () => {
    const root = await temporary(), projectRoot = path.join(root, 'project'), generateStudioImage = vi.fn(async () => ({ jobId: 'unused', assets: [] }))
    await fs.mkdir(projectRoot)
    const { call } = original('imageGenerate', { project: { path: projectRoot, toolDataDirectory: '../outside' }, signal: undefined, generateStudioImage, fs, scopedFilePath }, 'property')
    await expect(call({})).rejects.toThrow('Unsafe scoped path')
    expect(generateStudioImage).not.toHaveBeenCalled()
  })

  it('image result preserves a linked output leaf without writing its outside target', async () => {
    const root = await temporary(), projectRoot = path.join(root, 'project'), outside = path.join(root, 'outside.png')
    const recoveryRoot = path.join(root, 'userdata'), directory = path.join(projectRoot, '.modmind/image-studio/generated')
    await fs.mkdir(directory, { recursive: true }); await fs.writeFile(outside, 'retained outside')
    await fs.link(outside, path.join(directory, 'paid-job-1.png'))
    const generateStudioImage = async () => ({ jobId: 'paid-job', assets: [{ dataUrl: 'data:image/png;base64,bmV3' }] })
    const { call } = original('imageGenerate', { project: { path: projectRoot }, userDataDir: recoveryRoot, signal: undefined, generateStudioImage, fs, scopedFilePath }, 'property')
    // A refused destination no longer discards the whole paid batch: the link is
    // reported, the outside target is untouched, and the bytes go to recovery.
    const result = await call({})
    expect(result).toMatchObject({ success: false, cancelled: false, files: [] })
    expect(result.error).toContain('写入项目失败')
    const recovery = result.assets[0].recoveryPath as string
    expect(recovery.startsWith(path.join(recoveryRoot, 'image-studio-recovery'))).toBe(true)
    expect(await fs.readFile(recovery)).toEqual(Buffer.from('new'))
    expect(await fs.readFile(outside, 'utf8')).toBe('retained outside')
  })
})
