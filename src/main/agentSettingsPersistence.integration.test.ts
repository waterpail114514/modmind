import { sameApiBaseUrl } from '../shared/apiConnection'
import { synchronizeCodexProfiles } from './codexProfiles'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { normalizeModelAutoCompactTokenLimits, normalizeModelContextWindows, normalizeDeclaredModelContextWindows } from '../shared/modelContext'
import { workflowPreferences } from '../shared/smartWorkflow'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort, normalizeReasoningEffortOptions, selectedReasoningEfforts } from '../shared/modelReasoning'
import { mergeAgentSettingsPatch } from '../shared/agentSettingsPatch'

function fixture() {
  const ast = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
  const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'saveAgentSettings')!
  let stored: any = { externalAgents: { codex: { mode: 'hosted', baseUrl: 'invalid-old-url', model: 'manual', modelAutoCompactTokenLimits: { manual: 99999999 } } }, encryptedAgentKeys: { codex: 'old-encrypted-key' } }
  const state: any = {
    workflowPreferences, DEFAULT_REASONING_EFFORT, Promise, JSON, Error, console, Buffer, sameApiBaseUrl, synchronizeCodexProfiles,
    activeAiRuns: new Map(), agentSettingsWriteTail: Promise.resolve(),
    fs: { readFile: async () => JSON.stringify(stored) }, settingsFile: () => 'settings.json',
    normalizeAgentApprovalMode: (value: any) => value, normalizeNetworkProxyUrl: (value: any) => value,
    normalizeJavaPreferences: (value: any) => value, normalizeAppearance: () => ({}),
    normalizeModelContextWindows, normalizeModelAutoCompactTokenLimits, normalizeDeclaredModelContextWindows, normalizeReasoningEffortOptions, isReasoningEffort, selectedReasoningEfforts,
    validateCodexAutoCompactTokenLimit: vi.fn(() => { throw new Error('invalid old model threshold') }),
    reasoningSelectionEffort: vi.fn(),
    safeStorage: { isEncryptionAvailable: () => true, encryptString: (key: string) => Buffer.from(key) },
    writeAgentSettingsAtomically: vi.fn(async (value: any) => { stored = value }),
    readSettings: async () => { const { encryptedAgentKeys: _keys, ...settings } = stored; return settings }, mergeAgentSettingsPatch,
    pruneSavedBackgroundMedia: vi.fn(() => new Promise(() => {})),
    app: { getPath: () => '/fixture' }, BrowserWindow: { getAllWindows: () => [] }
  }
  vm.runInNewContext(ts.transpileModule(fn.getText(ast), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, state)
  return { state, readStored: () => { const { encryptedAgentKeys: _keys, ...settings } = stored; return settings }, rawStored: () => stored }
}

it('allows unrelated preferences to save despite invalid historical model settings and pending media cleanup', async () => {
  const { state, readStored } = fixture()
  await state.saveAgentSettings({ ...readStored(), darkMode: true })
  expect(state.validateCodexAutoCompactTokenLimit).not.toHaveBeenCalled()
  expect(readStored().darkMode).toBe(true)
})

it('still validates explicitly edited model preferences', async () => {
  const { state, readStored } = fixture()
  const settings = readStored()
  settings.externalAgents.codex.model = 'edited'
  // Supply a separate persisted snapshot so this is an actual preference edit.
  state.fs.readFile = async () => JSON.stringify({ externalAgents: { codex: { model: 'previous' } } })
  await expect(state.saveAgentSettings(settings)).rejects.toThrow('invalid old model threshold')
  expect(state.writeAgentSettingsAtomically).not.toHaveBeenCalled()
})

it('checks every stored threshold against the window the runtime will actually resolve', async () => {
  const { state, readStored } = fixture()
  const calls: unknown[][] = []
  state.validateCodexAutoCompactTokenLimit.mockImplementation((...args: unknown[]) => { calls.push(args) })
  const settings = readStored()
  // The advertised window must reach the check: the runtime resolves it ahead of local tables,
  // so omitting it here would accept a limit that the next run rejects (or reject a valid one).
  await state.saveAgentSettings({
    ...settings,
    externalAgents: {
      codex: {
        ...settings.externalAgents.codex,
        model: 'declared-model',
        modelAutoCompactTokenLimits: { 'declared-model': 50000 },
        declaredModelContextWindows: { 'declared-model': 65536 }
      }
    }
  })
  // Both thresholds are checked, each against its own model's advertised window.
  expect(calls).toHaveLength(2)
  expect(calls).toContainEqual(['declared-model', expect.objectContaining({ declaredContextWindow: 65536 }), 50000])
  expect(calls).toContainEqual(['manual', expect.objectContaining({ declaredContextWindow: undefined }), 99999999])
})

it('does not let an old invalid context threshold block changes to reasoning or unrelated preferences', async () => {
  const { state, readStored } = fixture()
  const settings = readStored()
  state.fs.readFile = async () => JSON.stringify({ ...settings, externalAgents: { codex: { ...settings.externalAgents.codex, reasoningEffort: 'invalid-old-effort' } } })
  await state.saveAgentSettings({ ...settings, darkMode: true })
  await state.saveAgentSettings({ ...settings, externalAgents: { codex: { ...settings.externalAgents.codex, reasoningEffort: 'low' } } })
  expect(state.validateCodexAutoCompactTokenLimit).not.toHaveBeenCalled()
  expect(state.reasoningSelectionEffort).toHaveBeenCalledWith('low', undefined, expect.any(Array))
})

it('clears the encrypted old endpoint key and does not persist save-only flags or plaintext', async () => {
  const { state, readStored, rawStored } = fixture()
  const settings = readStored()
  await state.saveAgentSettings({ ...settings, externalAgents: { codex: { mode: 'hosted', baseUrl: 'https://new.example/v1', apiKey: '', clearApiKey: true } } }, false)
  expect(rawStored().encryptedAgentKeys).toBeUndefined()
  expect(JSON.stringify(readStored())).not.toContain('clearApiKey')
  expect(readStored().externalAgents.codex.apiKey).toBeUndefined()
})

it('recovers the write queue after a disk failure', async () => {
  const { state, readStored } = fixture()
  state.writeAgentSettingsAtomically.mockRejectedValueOnce(new Error('disk full'))
  await expect(state.saveAgentSettings(readStored(), false)).rejects.toThrow('disk full')
  await expect(state.saveAgentSettings({ ...readStored(), darkMode: true }, false)).resolves.toHaveProperty('darkMode', true)
})

it('keeps the running model override on catalog metadata refresh and applies an explicit default change', async () => {
  const { state, readStored } = fixture()
  const liveSelection = { update: vi.fn(), refresh: vi.fn() }
  state.activeAiRuns.set('running', { backend: 'codex', liveSelection })
  const settings = readStored()
  await state.saveAgentSettings({ ...settings, externalAgents: { codex: { ...settings.externalAgents.codex, declaredModelContextWindows: { manual: 131072 } } } }, false)
  expect(liveSelection.update).not.toHaveBeenCalled()
  expect(liveSelection.refresh).toHaveBeenCalledOnce()
  await state.saveAgentSettings({ ...readStored(), externalAgents: { codex: { ...readStored().externalAgents.codex, model: 'chosen-model' } } }, false)
  expect(liveSelection.update).toHaveBeenCalledWith({ model: 'chosen-model', reasoningLevel: 'medium' })
})
