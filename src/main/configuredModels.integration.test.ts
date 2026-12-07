import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import type { AgentSettings, AiModelInfo, ExternalAgentConfiguration, LocalCodexScan } from '../shared/types'
import { sameApiBaseUrl } from '../shared/apiConnection'
import { LOCAL_CODEX_ACCOUNT } from '../shared/aiSelection'
import { validateCodexAutoCompactTokenLimit } from './codexModelCatalog'

// Run the same functions used by settings refresh and workbench model discovery.
function fixture(configuration: ExternalAgentConfiguration = {}, activeCodexProfileId?: string) {
  const source = readFileSync('src/main/index.ts', 'utf8')
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  const native = { home: '/native', model: 'gpt-native', models: ['gpt-native'], hasApiKey: false, baseUrl: undefined as string | undefined }
  const state = {
    Error, LOCAL_CODEX_ACCOUNT,
    sameApiBaseUrl,
    validateCodexAutoCompactTokenLimit,
    publicAgentSettings: (settings: AgentSettings) => ({ ...settings, externalAgents: { codex: { ...settings.externalAgents?.codex, apiKey: '' } } }),
    app: { getPath: () => '/modmind' },
    readSettings: vi.fn(async () => ({ codingBackend: 'quota', externalAgents: { codex: configuration }, activeCodexProfileId })),
    saveAgentSettings: vi.fn(async (settings: any): Promise<AgentSettings> => typeof settings === 'function' ? settings(await state.readSettings()) : settings),
    reasoningSelectionEffort: vi.fn(), modelReasoningFor: vi.fn(), selectedReasoningEfforts: vi.fn(),
    readLocalCodexConfig: vi.fn(async () => native),
    readLocalCodexApiKey: vi.fn(async () => 'native-key'),
    ensureAppCodex: vi.fn(async () => '/managed/codex'),
    configuredCodexServerConfig: vi.fn(async () => ({ apiKey: 'fixture-key', baseUrl: 'https://fixture.example/v1', model: 'm' })),
    prepareManagedCodex: vi.fn(async () => ({ executable: '/managed/codex' })),
    prepareConfiguredCodex: undefined as unknown as (project: { path: string }, scope: string, input: ExternalAgentConfiguration) => Promise<{ executable: string }>,
    getManagedCodexStatus: vi.fn(async () => ({ installed: true, kind: 'codex', executable: '/managed/codex' })),
    listLocalCodexModels: vi.fn(async () => ['gpt-default']),
    listCodexAccountModels: vi.fn(async () => ['gpt-6.2-sol', 'gpt-6.2-astra']),
    modelReasoningCatalog: { refresh: vi.fn(), enrich: (models: unknown) => models },
    normalizeApiBaseUrl: (url: string) => new URL(url).toString().replace(/\/$/, ''),
    fetchAvailableModels: vi.fn(async (_base?: string, _key?: string, _error?: string): Promise<AiModelInfo[]> => [{ id: 'deepseek-chat' }, { id: 'deepseek-reasoner' }]),
    discoverAvailableModels: vi.fn(async (baseUrl: string, apiKey: string, error: string) => ({ baseUrl, models: await state.fetchAvailableModels(baseUrl, apiKey, error) })),
    scanConfiguredCodex: undefined as unknown as (readOnly?: boolean) => Promise<LocalCodexScan>,
    listAvailableAgentModels: undefined as unknown as (kind: string, input: ExternalAgentConfiguration) => Promise<unknown>,
    configureExternalAgentConnection: undefined as unknown as (kind: string, input: ExternalAgentConfiguration) => Promise<{ settings: AgentSettings }>
  }
  const names = ['adoptDeclaredContextWindow', 'listAvailableAgentModels', 'scanConfiguredCodex', 'configureExternalAgentConnection', 'prepareConfiguredCodex']
  const functions = ast.statements.filter(node => ts.isFunctionDeclaration(node) && names.includes(node.name?.text ?? ''))
  vm.runInNewContext(ts.transpileModule(functions.map(node => node.getText(ast)).join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, state)
  return { state, native }
}

it('scans the subscription with its own runtime and only lists models it returns', async () => {
  const configuration = { mode: 'local', model: 'old-model', executable: '/old/global/codex' } as const
  const { state } = fixture(configuration, LOCAL_CODEX_ACCOUNT)
  const scan = await state.scanConfiguredCodex()
  expect(state.ensureAppCodex).toHaveBeenCalledOnce()
  expect(state.listCodexAccountModels).toHaveBeenCalledWith('/managed/codex')
  expect(scan).toMatchObject({ model: 'gpt-6.2-sol', models: ['gpt-6.2-sol', 'gpt-6.2-astra'] })
})

it('browses hosted model metadata without saving it or installing a missing local runtime', async () => {
  const hosted = fixture({ mode: 'hosted', model: 'm', apiKey: 'fixture-key', baseUrl: 'https://fixture.example/v1' }).state
  hosted.fetchAvailableModels.mockResolvedValueOnce([{ id: 'm', declaredContextWindow: 64_000 }])
  expect((await hosted.scanConfiguredCodex(true)).models).toEqual(['m'])
  expect(hosted.saveAgentSettings).not.toHaveBeenCalled()
  const local = fixture({ mode: 'local' }, LOCAL_CODEX_ACCOUNT).state
  local.getManagedCodexStatus.mockResolvedValueOnce({ installed: false, kind: 'codex', executable: '' })
  expect((await local.scanConfiguredCodex(true)).modelsError).toContain('运行时')
  expect(local.ensureAppCodex).not.toHaveBeenCalled()
})

it('prepares a custom connection with its service configuration and ignores a saved CLI path', async () => {
  const { state } = fixture()
  const project = { path: '/project' }
  const connection = { mode: 'hosted', executable: '/old/codex' } as const
  await expect(state.prepareConfiguredCodex(project, 'workspace', connection)).resolves.toMatchObject({ executable: '/managed/codex' })
  expect(state.configuredCodexServerConfig).toHaveBeenCalledWith(connection)
  expect(state.prepareManagedCodex).toHaveBeenCalledWith(project, 'workspace', { apiKey: 'fixture-key', baseUrl: 'https://fixture.example/v1', model: 'm' }, 'local-settings', undefined, undefined, 'workbench')
})

it('refreshes the saved DeepSeek connection without importing native GPT models or secrets', async () => {
  const configuration: ExternalAgentConfiguration = { mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'gpt-stale' }
  const { state } = fixture(configuration)
  const result = await state.scanConfiguredCodex()
  expect(result.models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  expect(result.baseUrl).toBe(configuration.baseUrl)
  expect(state.fetchAvailableModels).toHaveBeenCalledWith(configuration.baseUrl, 'saved-key', expect.any(String))
  expect(state.listLocalCodexModels).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toContain('saved-key')
  configuration.baseUrl = 'https://another.example/v1'
  configuration.apiKey = 'new-key'
  await state.scanConfiguredCodex()
  expect(state.fetchAvailableModels).toHaveBeenLastCalledWith(configuration.baseUrl, 'new-key', expect.any(String))
})

it('queries a custom native provider rather than the CLI built-in catalog', async () => {
  const { state, native } = fixture({ mode: 'local' })
  native.baseUrl = 'https://api.deepseek.com/v1'
  expect((await state.scanConfiguredCodex()).models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
  expect(state.fetchAvailableModels).toHaveBeenCalledWith(native.baseUrl, 'native-key', expect.any(String))
  expect(state.listLocalCodexModels).not.toHaveBeenCalled()
})

it('keeps CLI model discovery for native login without a custom endpoint', async () => {
  const { state } = fixture({ mode: 'local' })
  expect((await state.scanConfiguredCodex()).models).toEqual(['gpt-default', 'gpt-native'])
  expect(state.fetchAvailableModels).not.toHaveBeenCalled()
})

it('keeps settings editable after a failed lookup, clears stale models, and supports retry', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'key' })
  state.fetchAvailableModels.mockRejectedValueOnce(new Error('服务不可用'))
  const failed = await state.scanConfiguredCodex()
  expect(failed.status.installed).toBe(true)
  expect(failed.models).toEqual([])
  expect(failed.modelsError).toBe('服务不可用')
  expect(state.listLocalCodexModels).not.toHaveBeenCalled()
  expect((await state.scanConfiguredCodex()).models).toEqual(['deepseek-chat', 'deepseek-reasoner'])
})

it('does not reuse credentials after an endpoint changes', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://old.example/v1', apiKey: 'old-key' })
  await expect(state.listAvailableAgentModels('codex', { mode: 'hosted', baseUrl: 'https://new.example/v1' })).rejects.toThrow('API Key')
  expect(state.fetchAvailableModels).not.toHaveBeenCalled()
})

it('does not replace an empty provider catalog with built-in GPT models', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'key' })
  state.fetchAvailableModels.mockResolvedValue([])
  expect((await state.scanConfiguredCodex()).models).toEqual([])
  expect(state.listLocalCodexModels).not.toHaveBeenCalled()
})


it('saves a connection with no model without waiting for provider discovery or CLI detection', async () => {
  const { state } = fixture()
  state.discoverAvailableModels.mockResolvedValue({ baseUrl: 'https://api.example/v1', models: [{ id: 'first' }, { id: 'second' }] })
  const saved = await state.configureExternalAgentConnection('codex', { mode: 'hosted', baseUrl: 'https://api.example', apiKey: 'fixture-key', model: '' })
  expect(saved.settings).toMatchObject({ codingBackend: 'codex', externalAgents: { codex: { mode: 'hosted', baseUrl: 'https://api.example', model: '', apiKey: '' } } })
  expect(state.saveAgentSettings).toHaveBeenCalledOnce()
  expect(state.discoverAvailableModels).not.toHaveBeenCalled()
  expect(state.ensureAppCodex).not.toHaveBeenCalled()
  expect(state.readLocalCodexConfig).not.toHaveBeenCalled()
})

it('keeps a user-selected model on the same connection instead of resetting to first', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://api.example/v1', apiKey: 'fixture-key', model: 'deepseek-reasoner' })
  const saved = await state.configureExternalAgentConnection('codex', { mode: 'hosted', baseUrl: 'https://api.example/v1', model: 'deepseek-reasoner' })
  expect(saved.settings.externalAgents?.codex?.model).toBe('deepseek-reasoner')
  expect(state.saveAgentSettings.mock.calls[0][0].externalAgents?.codex?.apiKey).toBe('fixture-key')
})

it('overwrites malformed historical URLs and does not inspect native config when a new key is supplied', async () => {
  const { state, native } = fixture({ mode: 'hosted', baseUrl: 'invalid-old-url', apiKey: 'old-key', model: 'manual-id' })
  native.baseUrl = 'also-invalid'
  state.normalizeApiBaseUrl = (url: string) => new URL(url).toString().replace(/\/$/, '')
  state.discoverAvailableModels.mockImplementation(() => new Promise(() => {}))
  const saved = await state.configureExternalAgentConnection('codex', { mode: 'hosted', baseUrl: 'https://new.example/v1', apiKey: 'new-key', model: 'manual-id' })
  expect(saved.settings.externalAgents?.codex?.baseUrl).toBe('https://new.example/v1')
  expect(state.readLocalCodexConfig).not.toHaveBeenCalled()
  expect(state.discoverAvailableModels).not.toHaveBeenCalled()
  expect(state.saveAgentSettings).toHaveBeenCalledWith(expect.anything(), true)
})

it('saves an incomplete new connection while clearing credentials belonging to the old endpoint', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://old.example/v1', apiKey: 'old-key' })
  const saved = await state.configureExternalAgentConnection('codex', { mode: 'hosted', baseUrl: 'https://new.example/v1', model: '' })
  expect(saved.settings.externalAgents?.codex).toMatchObject({ baseUrl: 'https://new.example/v1', model: '', apiKey: '', clearApiKey: true })
  expect(state.saveAgentSettings.mock.calls[0][0].externalAgents?.codex?.apiKey).toBe('')
})

it('reports a local persistence failure and allows the next save to retry', async () => {
  const { state } = fixture()
  state.saveAgentSettings.mockRejectedValueOnce(new Error('disk write failed'))
  const connection = { mode: 'hosted' as const, baseUrl: 'https://new.example/v1', apiKey: 'key' }
  await expect(state.configureExternalAgentConnection('codex', connection)).rejects.toThrow('disk write failed')
  await expect(state.configureExternalAgentConnection('codex', connection)).resolves.toHaveProperty('settings')
})

it('never switches saved custom connections to native configuration when credentials are unavailable', async () => {
  const { state } = fixture({ mode: 'hosted', baseUrl: 'https://api.example/v1', model: 'saved-model' })
  const result = await state.scanConfiguredCodex()
  expect(result.model).toBe('saved-model')
  expect(result.modelsError).toContain('API Key')
  expect(state.readLocalCodexConfig).not.toHaveBeenCalled()
  expect(state.listLocalCodexModels).not.toHaveBeenCalled()
})

it('records an advertised window separately from a typed one', async () => {
  const configuration: ExternalAgentConfiguration = { mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'deepseek-chat' }
  const { state } = fixture(configuration)
  state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 131072 }])
  expect((await state.scanConfiguredCodex()).contextWindow).toBe(131072)
  expect(state.saveAgentSettings).toHaveBeenCalledOnce()
  const update = state.saveAgentSettings.mock.calls[0]![0] as unknown as (current: AgentSettings) => AgentSettings
  const applied = update(await state.readSettings() as AgentSettings)
  expect(applied.externalAgents?.codex?.declaredModelContextWindows).toEqual({ 'deepseek-chat': 131072 })
  expect(applied.externalAgents?.codex?.modelContextWindows).toBeUndefined()

  // A window the user typed stays authoritative; the advertised value is still recorded so
  // the budget resolver can reserve output space, but it never replaces the typed one.
  const typed = fixture({ ...configuration, modelContextWindows: { 'deepseek-chat': 65536 } })
  typed.state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 131072 }])
  expect((await typed.state.scanConfiguredCodex()).contextWindow).toBe(65536)
  const typedUpdate = typed.state.saveAgentSettings.mock.calls[0]![0] as unknown as (current: AgentSettings) => AgentSettings
  const typedApplied = typedUpdate(await typed.state.readSettings() as AgentSettings)
  expect(typedApplied.externalAgents?.codex?.modelContextWindows).toEqual({ 'deepseek-chat': 65536 })
  expect(typedApplied.externalAgents?.codex?.declaredModelContextWindows).toEqual({ 'deepseek-chat': 131072 })
})

it('refreshes an advertised window when the endpoint reports a new capacity', async () => {
  const configuration: ExternalAgentConfiguration = {
    mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'deepseek-chat',
    declaredModelContextWindows: { 'deepseek-chat': 65536 }
  }
  const { state } = fixture(configuration)
  state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 131072 }])
  expect((await state.scanConfiguredCodex()).contextWindow).toBe(131072)
  expect(state.saveAgentSettings).toHaveBeenCalledOnce()
  const update = state.saveAgentSettings.mock.calls[0]![0] as unknown as (current: AgentSettings) => AgentSettings
  const applied = update(await state.readSettings() as AgentSettings)
  expect(applied.externalAgents?.codex?.declaredModelContextWindows).toEqual({ 'deepseek-chat': 131072 })
})

it('keeps an unchanged advertised window without rewriting settings', async () => {
  const configuration: ExternalAgentConfiguration = {
    mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'deepseek-chat',
    declaredModelContextWindows: { 'deepseek-chat': 131072 }
  }
  const { state } = fixture(configuration)
  state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 131072 }])
  expect((await state.scanConfiguredCodex()).contextWindow).toBe(131072)
  expect(state.saveAgentSettings).not.toHaveBeenCalled()
})

it('adopts an advertised window that leaves a saved manual auto-compaction threshold valid', async () => {
  const configuration: ExternalAgentConfiguration = {
    mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'deepseek-chat',
    modelAutoCompactTokenLimits: { 'deepseek-chat': 50_000 }
  }
  const { state } = fixture(configuration)
  state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 65_536 }])
  expect((await state.scanConfiguredCodex()).contextWindow).toBe(65_536)
  expect(state.saveAgentSettings).toHaveBeenCalledOnce()
})

it('refuses an advertised window that cannot contain a saved manual auto-compaction threshold', async () => {
  // The runtime rejects a threshold above 90% of the window on every run, so writing this
  // pair would make the scan throw and leave the model list empty.
  const configuration: ExternalAgentConfiguration = {
    mode: 'hosted', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'saved-key', model: 'deepseek-chat',
    modelAutoCompactTokenLimits: { 'deepseek-chat': 200_000 }
  }
  const { state } = fixture(configuration)
  state.fetchAvailableModels.mockResolvedValueOnce([{ id: 'deepseek-chat', declaredContextWindow: 65_536 }])
  const result = await state.scanConfiguredCodex()
  expect(result.contextWindow).toBeUndefined()
  expect(result.modelsError).toContain('压缩阈值冲突')
  expect(configuration.declaredModelContextWindows).toBeUndefined()
})
