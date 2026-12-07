import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CODEX_RUNTIME_VERSION, clearPreparedCodexCredentials, getManagedCodexStatus, getPreparedCodexEnvironment, getPreparedCodexExecutable, managedCodexExecutablePath, managedCodexRuntimePath, prepareCodex, type CodexServerConfig } from './codexSetup'
import { probeCodexExecutable } from './codexExecutable'

vi.mock('./codexExecutable', async (importOriginal) => ({ ...await importOriginal<typeof import('./codexExecutable')>(), probeCodexExecutable: vi.fn(async () => '0.172.0') }))

const settings = {
  apiKey: 'test-key',
  baseUrl: 'https://provider.example/v1',
  model: 'test-model',
  reasoningEffort: 'high'
} satisfies CodexServerConfig

describe('Codex beginner preparation', () => {
  it('returns only the local adapter route id for diagnostic correlation', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-adapter-route-'))
    try {
      const routeId = 'a'.repeat(32)
      const result = await prepareCodex({ rootDir: root, existingExecutable: 'C:\\codex.exe',
        serverConfig: { ...settings, reasoningEffort: undefined, baseUrl: `http://127.0.0.1:12345/adapter/${routeId}/v1` } })
      expect(result.adapterRouteId).toBe(routeId)
      expect(parseToml(await fs.readFile(result.configPath, 'utf8')).model_reasoning_effort).toBe('medium')
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
  it('passes manual and computed compaction thresholds through the same TOML setting', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-compaction-config-'))
    const setup = (overrides: Partial<CodexServerConfig> = {}) => prepareCodex({ rootDir: root, existingExecutable: 'C:\\codex.exe', serverConfig: { ...settings, contextWindow: 512000, ...overrides } })
    try {
      const first = await setup({ autoCompactTokenLimit: 200000 })
      const read = async () => parseToml(await fs.readFile(first.configPath, 'utf8'))
      const config = await read()
      expect(config.model_auto_compact_token_limit).toBe(200000)
      expect(first.contextWindow).toBe(512000)
      expect((await setup({ contextWindow: undefined, declaredContextWindow: 320000 })).contextWindow).toBe(320000)
      await setup({ autoCompactTokenLimit: 200000 })
      const catalogPath = config.model_catalog_json
      expect((await setup({ autoCompactTokenLimit: 200000 })).configChanged).toBe(false)
      expect((await setup({ autoCompactTokenLimit: 450000 })).configChanged).toBe(true)
      expect((await read()).model_auto_compact_token_limit).toBe(450000)
      expect((await read()).model_catalog_json).toBe(catalogPath)
      await setup({ autoCompactTokenLimit: 460800 })
      for (const autoCompactTokenLimit of [460801, 0, -1, 1.5, NaN, Infinity, 100000001]) {
        await expect(setup({ autoCompactTokenLimit })).rejects.toThrow('自动压缩阈值')
      }
      expect((await read()).model_auto_compact_token_limit).toBe(460800)
      await setup()
      expect((await read()).model_auto_compact_token_limit).toBe(256000)
      expect((await read()).model_catalog_json).toBe(catalogPath)
      await setup({ allowLongerContext: true })
      expect((await read()).model_auto_compact_token_limit).toBe(437760)
      await setup({ allowLongerContext: true, autoCompactTokenLimit: 200000 })
      expect((await read()).model_auto_compact_token_limit).toBe(200000)
      await setup({ model: 'codex-auto-review', contextWindow: undefined })
      expect((await read()).model_auto_compact_token_limit).toBe(244800)
      expect((await read()).model_catalog_json).toBeUndefined()
      await setup({ model: 'codex-auto-review', contextWindow: undefined, autoCompactTokenLimit: 200000 })
      expect((await read()).model_auto_compact_token_limit).toBe(200000)
      expect((await read()).model_catalog_json).toBeUndefined()
      await expect(setup({ model: 'codex-auto-review', contextWindow: undefined, autoCompactTokenLimit: 250000 })).rejects.toThrow('244,800')
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
  it('writes actual runtime limits through the local adapter and isolates model-specific overrides', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-budget-'))
    try {
      const setup = (model: string, contextWindow?: number) => prepareCodex({ rootDir: root, existingExecutable: 'C:\\codex.exe', serverConfig: {
        ...settings, model, contextWindow, baseUrl: 'http://127.0.0.1:12345/v1', upstreamBaseUrl: 'https://api.deepseek.com'
      } })
      const result = await setup('deepseek-v4-flash')
      const config = parseToml(await fs.readFile(result.configPath, 'utf8'))
      const catalog = JSON.parse(await fs.readFile(String(config.model_catalog_json), 'utf8'))
      expect(catalog.models.at(-1).context_window).toBe(1_048_576)
      expect(catalog.models.at(-1).auto_compact_token_limit).toBe(256000)
      expect(config.model_auto_compact_token_limit).toBe(catalog.models.at(-1).auto_compact_token_limit)
      await setup('private', 524288)
      const overridden = parseToml(await fs.readFile(result.configPath, 'utf8'))
      expect(JSON.parse(await fs.readFile(String(overridden.model_catalog_json), 'utf8')).models.at(-1).context_window).toBe(524288)
      await setup('deepseek-v4-flash')
      expect(parseToml(await fs.readFile(result.configPath, 'utf8')).model_catalog_json).toBe(config.model_catalog_json)
    } finally { await fs.rm(root, { recursive: true, force: true }) }
  })
  afterEach(() => {
    delete process.env.MODMIND_CODEX_CONFIG_URL
    clearPreparedCodexCredentials()
  })

  it('only reports the pinned binary inside this runtime even with another Codex on PATH', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-runtime-status-'))
    const exe = managedCodexExecutablePath(root)
    try {
      vi.stubEnv('CODEX_APP_RUNTIME_CLI_PATH', process.execPath)
      vi.stubEnv('PATH', root)
      await fs.writeFile(path.join(root, path.basename(exe)), 'outside the managed directory')
      vi.mocked(probeCodexExecutable).mockClear()
      await expect(getManagedCodexStatus(root)).resolves.toMatchObject({ installed: false, executable: '' })
      expect(probeCodexExecutable).not.toHaveBeenCalled()
      await fs.mkdir(path.dirname(exe), { recursive: true })
      await fs.writeFile(exe, 'version probe fixture')
      vi.mocked(probeCodexExecutable).mockResolvedValueOnce('0.162.1')
      await expect(getManagedCodexStatus(root)).resolves.toMatchObject({ installed: false })
      await expect(getManagedCodexStatus(root)).resolves.toMatchObject({ installed: true, executable: exe, version: CODEX_RUNTIME_VERSION })
    } finally {
      vi.unstubAllEnvs()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('uses one deterministic runtime location for settings and quota workflows', () => {
    const root = path.join('C:', 'ModMindData')
    const runtime = managedCodexRuntimePath(root, 'win32', 'x64')
    expect(runtime).toBe(path.join(root, 'codex-runtime', `${CODEX_RUNTIME_VERSION}-win32-x64`))
    expect(managedCodexExecutablePath(root, 'win32', 'x64')).toBe(path.join(runtime, 'package', 'vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'))
  })

  it('writes an isolated config and skips the second identical write', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-'))
    try {
      const bundledSkillsDir = path.join(root, 'bundled-skills')
      await fs.mkdir(path.join(bundledSkillsDir, 'headless-minecraft-testing'), {recursive: true})
      await fs.writeFile(path.join(bundledSkillsDir, 'headless-minecraft-testing', 'SKILL.md'), '---\nname: headless-minecraft-testing\ndescription: Test\n---\n')
      const first = await prepareCodex({rootDir: root, serverConfig: settings, existingExecutable: 'C:\\codex.exe', bundledSkillsDir})
      expect(first.configChanged).toBe(true)
      expect(first.configSource).toBe('local-settings')
      expect(await fs.readFile(first.configPath, 'utf8')).toContain('model = "test-model"')
      expect(await fs.readFile(first.configPath, 'utf8')).toContain('model_reasoning_effort = "high"')
      expect(await fs.readFile(first.configPath, 'utf8')).toContain('enable_request_compression = false')
      expect(await fs.readFile(path.join(root, 'codex-home', 'skills', 'headless-minecraft-testing', 'SKILL.md'), 'utf8')).toContain('headless-minecraft-testing')
      const agents = await fs.readFile(path.join(first.environment.CODEX_HOME, 'AGENTS.md'), 'utf8')
      expect(agents).toContain('- headless-minecraft-testing：')
      expect(agents).toContain(JSON.stringify(path.join(first.home, 'skills').replaceAll('\\', '/')))

      const second = await prepareCodex({rootDir: root, serverConfig: settings, existingExecutable: 'C:\\codex.exe', bundledSkillsDir})
      expect(second.configChanged).toBe(false)
      expect(await fs.readFile(path.join(second.home, 'AGENTS.md'), 'utf8')).toBe(agents)
    } finally {
      await fs.rm(root, {recursive: true, force: true})
    }
  })

  it('clears device credentials after a quota task without touching the managed config', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-clear-'))
    try {
      const result = await prepareCodex({
        rootDir: root,
        serverConfig: settings,
        configSource: 'device',
        existingExecutable: 'C:\\codex.exe'
      })
      expect(getPreparedCodexEnvironment()).toMatchObject({ MODMIND_THIRD_PARTY_API_KEY: 'test-key' })
      expect(getPreparedCodexExecutable()).toBe('C:\\codex.exe')

      clearPreparedCodexCredentials()

      expect(getPreparedCodexEnvironment()).toEqual({})
      expect(getPreparedCodexExecutable()).toBeUndefined()
      await expect(fs.readFile(result.configPath, 'utf8')).resolves.not.toContain('test-key')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('continues when the optional bundled skills directory is missing', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-missing-skills-'))
    try {
      const result = await prepareCodex({
        rootDir: root,
        serverConfig: settings,
        existingExecutable: 'C:\\codex.exe',
        bundledSkillsDir: path.join(root, 'resources', 'codex-skills')
      })
      expect(result.configChanged).toBe(true)
      await expect(fs.readFile(result.configPath, 'utf8')).resolves.toContain('model = "test-model"')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('keeps an external provider setup isolated from a prepared quota Codex runtime', async () => {
    const quotaRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-quota-'))
    const externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-external-'))
    try {
      await prepareCodex({
        rootDir: quotaRoot,
        serverConfig: settings,
        existingExecutable: 'C:\\quota-codex.exe'
      })

      const external = await prepareCodex({
        rootDir: externalRoot,
        serverConfig: { ...settings, apiKey: 'external-key' },
        existingExecutable: 'C:\\external-codex.exe',
        rememberPrepared: false
      })

      expect(external.environment).toMatchObject({ CODEX_HOME: external.home, MODMIND_THIRD_PARTY_API_KEY: 'external-key' })
      expect(getPreparedCodexExecutable()).toBe('C:\\quota-codex.exe')
      expect(getPreparedCodexEnvironment()).toMatchObject({ MODMIND_THIRD_PARTY_API_KEY: 'test-key' })
    } finally {
      await fs.rm(quotaRoot, { recursive: true, force: true })
      await fs.rm(externalRoot, { recursive: true, force: true })
    }
  })

  it('keeps runtime cache and per-run Codex homes separate', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-homes-'))
    try {
      const firstHome = path.join(root, 'project-a-home')
      const secondHome = path.join(root, 'project-b-home')
      const first = await prepareCodex({rootDir: root, homeDir: firstHome, serverConfig: settings, existingExecutable: 'C:\\codex.exe', rememberPrepared: false})
      const second = await prepareCodex({rootDir: root, homeDir: secondHome, serverConfig: {...settings, model: 'other-model'}, existingExecutable: 'C:\\codex.exe', rememberPrepared: false})
      expect(first.home).toBe(firstHome)
      expect(second.home).toBe(secondHome)
      await expect(fs.readFile(first.configPath, 'utf8')).resolves.toContain('model = "test-model"')
      await expect(fs.readFile(second.configPath, 'utf8')).resolves.toContain('model = "other-model"')
    } finally {
      await fs.rm(root, {recursive: true, force: true})
    }
  })

  it('loads metadata before startup and keeps native model budgets current when switching models', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-codex-metadata-'))
    try {
      const prepare = (model: string) => prepareCodex({ rootDir: root, serverConfig: { ...settings, model }, existingExecutable: 'C:\\codex.exe' })
      const first = await prepare('google/gemini-2.5-pro')
      const config = parseToml(await fs.readFile(first.configPath, 'utf8'))
      const catalogPath = String(config.model_catalog_json)
      expect(path.isAbsolute(catalogPath)).toBe(true)
      expect(JSON.parse(await fs.readFile(catalogPath, 'utf8')).models.at(-1).slug).toBe('google/gemini-2.5-pro')
      expect((await prepare('google/gemini-2.5-pro')).configChanged).toBe(false)
      await fs.writeFile(catalogPath, '{broken')
      expect((await prepare('google/gemini-2.5-pro')).configChanged).toBe(true)
      const native = await prepare('gpt-5.4')
      expect(native.configChanged).toBe(true)
      const nativeCatalogPath = String(parseToml(await fs.readFile(native.configPath, 'utf8')).model_catalog_json)
      expect(nativeCatalogPath).not.toBe(catalogPath)
      expect(JSON.parse(await fs.readFile(nativeCatalogPath, 'utf8')).models.at(-1).slug).toBe('gpt-5.4')
      const unmodified = await prepare('codex-auto-review')
      expect(parseToml(await fs.readFile(unmodified.configPath, 'utf8')).model_catalog_json).toBeUndefined()
      // An already-running process may still be reading its previous catalog.
      expect(JSON.parse(await fs.readFile(catalogPath, 'utf8')).models.at(-1).slug).toBe('google/gemini-2.5-pro')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
