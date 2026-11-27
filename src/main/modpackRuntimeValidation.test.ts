import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { BackgroundMinecraftTestService } from '../../feature-plugins/testing/src/main/backgroundMinecraftTestService'
import { MinecraftRuntimeManager } from '../../feature-plugins/testing/src/main/minecraftRuntime'
import { adoptExternalModpack, auditImportedPackArtifacts, createModpackTemplate, readModpackImportStatus } from './modpackService'
import { createStoredZip } from './bedrockAddon'
import { gameControlMcpFixture } from './__fixtures__/gameControlMcp'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))
const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

async function fixture(loader: 'forge' | 'neoforge' = 'forge') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-pack-runtime-validation-'))
  roots.push(root)
  const project: ProjectInfo = { kind: 'modpack', path: root, name: 'Pack', namespace: 'pack', loader, minecraftVersion: loader === 'neoforge' ? '1.21.1' : '1.20.1', createdAt: '' }
  await createModpackTemplate(project)
  const events: string[] = []
  const runtime = new MinecraftRuntimeManager({ getProject: () => project, onState: () => {}, onEvent: event => { events.push(event.message) } })
  // Stop at provisioning: these tests exercise the real prelaunch checks without downloads or a JVM.
  const prepare = vi.spyOn(runtime, 'prepare').mockRejectedValue(new Error('prelaunch checks passed'))
  const instance = path.join(root, '.modmind', 'minecraft')
  const launch = () => runtime.launch({ username: 'Player', maxMemoryMb: 2048 })
  return { root, project, runtime, prepare, instance, launch, events }
}

function jar(files: Record<string, string>): Buffer {
  return createStoredZip([
    ...Object.entries(files).map(([name, value]) => ({ name, data: Buffer.from(value) })),
    { name: 'example/Mod.class', data: Buffer.alloc(2048) }
  ])
}

describe('modpack import and prelaunch validation', () => {
  it('publishes config phase and error state after a failed sync, and returns to idle after retry', async () => {
    const f = await fixture()
    const relative = 'config/euphoria_patcher/.data.json'
    const source = path.join(f.root, 'overrides', relative)
    const destination = path.join(f.instance, relative)
    await fs.mkdir(path.dirname(source), { recursive: true })
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(source, '{"version":"project"}')
    await fs.writeFile(destination, '{"version":"runtime"}')
    vi.spyOn(Date, 'now').mockReturnValue(1_000)
    const failure = Object.assign(new Error('EPERM: copyfile config/euphoria_patcher/.data.json'), { code: 'EPERM' })
    const copy = vi.spyOn(fs, 'cp').mockRejectedValueOnce(failure)
    await expect(f.runtime.syncModpack()).rejects.toBe(failure)
    expect(f.events).toContain('正在同步整合包配置与资源')
    expect(f.runtime.getState()).toMatchObject({ stage: 'error', running: false, message: expect.stringContaining('.data.json') })
    expect(f.events.at(-1)).toMatch(/整合包同步失败.*EPERM/)
    expect(await fs.readFile(destination, 'utf8')).toBe('{"version":"runtime"}')
    await expect(fs.stat(path.join(f.instance, 'modmind-pack-sync.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    copy.mockRestore()
    await expect(f.runtime.syncModpack()).resolves.toMatchObject({ stage: 'idle' })
    expect(await fs.readFile(destination, 'utf8')).toBe('{"version":"project"}')
    expect(JSON.parse(await fs.readFile(path.join(f.instance, 'modmind-pack-sync.json'), 'utf8')).overrides).toContain(relative)
    expect(f.prepare).not.toHaveBeenCalled()
  })

  it.each(['forge', 'neoforge'] as const)('refreshes stale %s game library warnings and deploys the original wrapper', async loader => {
    const f = await fixture(loader)
    const descriptor = loader === 'forge' ? 'META-INF/mods.toml' : 'META-INF/neoforge.mods.toml'
    const contents = jar({ [descriptor]: 'modLoader="javafml"\n[[mods]]\nmodId="mezz_config"\nversion="0.7.1"' })
    const wrapper = createStoredZip([
      { name: 'META-INF/MANIFEST.MF', data: Buffer.from('Manifest-Version: 1.0\r\nFMLModType: GAMELIBRARY\r\n') },
      { name: 'META-INF/jarjar/mezz_config.jar', data: contents }
    ])
    const name = 'mezz_config-standalone.jar'
    await fs.writeFile(path.join(f.root, 'mods', name), wrapper)
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    expect(await auditImportedPackArtifacts(f.project)).toEqual([])
    const reportPath = path.join(f.root, '.modmind', 'import', 'artifact-report.json')
    await fs.writeFile(reportPath, JSON.stringify({ version: 1, checked: 1, warnings: [name + ' 缺少模组描述文件'] }))
    expect((await readModpackImportStatus(f.project))?.compatibilityWarnings).toEqual([])
    expect(JSON.parse(await fs.readFile(reportPath, 'utf8'))).toMatchObject({ version: 2, warnings: [] })
    await f.runtime.syncModpack()
    expect(await fs.readFile(path.join(f.instance, 'mods', name))).toEqual(wrapper)
    await expect(f.launch()).rejects.toThrow('prelaunch checks passed')
  })

  it('imports an unrecognized mod unchanged and refuses to deploy it for execution', async () => {
    const f = await fixture()
    const bytes = jar({})
    await fs.writeFile(path.join(f.root, 'mods', 'custom.jar'), bytes)
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    expect(await auditImportedPackArtifacts(f.project)).toEqual([expect.stringContaining('已按原包保留')])
    await expect(f.runtime.syncModpack()).rejects.toThrow('forge descriptor')
    expect(await fs.readFile(path.join(f.root, 'mods', 'custom.jar'))).toEqual(bytes)
    expect(f.prepare).not.toHaveBeenCalled()
  })

  it('revalidates cached instance JARs before preparing or starting Minecraft', async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.root, 'mods', 'valid.jar'), jar({ 'META-INF/mods.toml': 'modLoader="javafml"' }))
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    await f.runtime.syncModpack()
    await expect(f.launch()).rejects.toThrow('prelaunch checks passed')
    f.prepare.mockClear()
    await fs.writeFile(path.join(f.instance, 'mods', 'valid.jar'), jar({}))
    await expect(f.launch()).rejects.toThrow('forge descriptor')
    expect(f.prepare).not.toHaveBeenCalled()
  })

  it('reports uncertainty for preserved foreign-loader mods at launch', async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.root, 'mods', 'fabric.jar'), jar({ 'fabric.mod.json': '{}' }))
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    expect((await auditImportedPackArtifacts(f.project)).join('')).toContain('尚未检测到 Connector')
    await f.runtime.syncModpack()
    await expect(f.launch()).rejects.toThrow('prelaunch checks passed')
    expect(f.events.join('\n')).toContain('尚未检测到 Connector')
  })

  it('recognizes the installed Connector when checking Fabric companions before launch', async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.root, 'mods', 'fabric.jar'), jar({ 'fabric.mod.json': '{}' }))
    await fs.writeFile(path.join(f.root, 'mods', 'connector.jar'), jar({ 'META-INF/mods.toml': 'modLoader="javafml"\n[[mods]]\nmodId="connectormod"' }))
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    await f.runtime.syncModpack()
    await expect(f.launch()).rejects.toThrow('prelaunch checks passed')
    expect(f.events.join('\n')).not.toContain('尚未检测到 Connector')
  })

  it('imports, syncs and passes NeoForge prelaunch checks for a universal transformation service', async () => {
    const f = await fixture('neoforge')
    const bytes = jar({
      'fabric.mod.json': '{"id":"example"}',
      'META-INF/services/cpw.mods.modlauncher.api.ITransformationService': 'example.Mod'
    })
    await fs.writeFile(path.join(f.root, 'mods', 'universal.jar'), bytes)
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    expect(await auditImportedPackArtifacts(f.project)).toEqual([])
    const reportPath = path.join(f.root, '.modmind', 'import', 'artifact-report.json')
    await fs.writeFile(reportPath, JSON.stringify({ checked: 1, connectorBridge: false, warnings: ['universal.jar 仅声明 Fabric，尚未检测到 Connector'] }))
    expect((await readModpackImportStatus(f.project))?.compatibilityWarnings).toEqual([])
    expect(JSON.parse(await fs.readFile(reportPath, 'utf8'))).toMatchObject({ warnings: [], connectorBridge: false })
    await f.runtime.syncModpack()
    expect(await fs.readFile(path.join(f.instance, 'mods', 'universal.jar'))).toEqual(bytes)
    await expect(f.launch()).rejects.toThrow('prelaunch checks passed')
    expect(f.events.join('\n')).not.toContain('尚未检测到 Connector')
  })

  it('rejects missing deployed files even when the sync receipt exists', async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.root, 'mods', 'valid.jar'), jar({ 'META-INF/mods.toml': 'modLoader="javafml"' }))
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    await f.runtime.syncModpack()
    await fs.unlink(path.join(f.instance, 'mods', 'valid.jar'))
    await expect(f.launch()).rejects.toThrow('缺少已同步')
    expect(f.prepare).not.toHaveBeenCalled()
  })

  it('stages a rendered pack from the sync receipt through workbench MCP and identifies a missing JAR', async () => {
    const f = await fixture()
    const sourceDirectory = f.runtime.instanceRoot(f.project)
    const mod = jar({ 'META-INF/mods.toml': 'modLoader="javafml"' })
    await fs.writeFile(path.join(f.root, 'mods', 'valid.jar'), mod)
    await fs.mkdir(path.join(f.root, 'client-overrides', 'custom-data'), { recursive: true })
    await fs.writeFile(path.join(f.root, 'client-overrides', 'custom-data', 'rule.json'), '{}')
    await fs.writeFile(path.join(f.root, 'client-overrides', 'options.txt'), 'user-options')
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    let omitJar = false
    const prepare = vi.fn().mockRejectedValue(new Error('prelaunch checks passed'))
    const service = new BackgroundMinecraftTestService({
      currentProject: () => f.project,
      build: async (_project, signal) => {
        const artifact = await f.runtime.buildProject(signal)
        expect(artifact.path).toBe(path.join(f.root, '.modmind', 'builds', 'pack.mrpack'))
        if (omitJar) await fs.unlink(path.join(sourceDirectory, 'mods', 'valid.jar'))
        return artifact
      },
      modpackInstanceDirectory: project => f.runtime.instanceRoot(project),
      createRuntime: (project, directory) => Object.assign(
        new MinecraftRuntimeManager({ getProject: () => project, instanceDirectory: directory, onState: () => {}, onEvent: () => {} }),
        { prepare }
      )
    })
    const mcp = await gameControlMcpFixture(() => f.project, service)
    const call = async (input: Record<string, unknown>) => {
      const response = await mcp.call('session', input)
      return JSON.parse(response.result.content[0].text)
    }
    const startAndWait = async () => {
      const start = await call({ operation: 'start', mode: 'rendered' })
      const state = await call({ operation: 'state', sessionId: start.sessionId, waitSeconds: 10 })
      return { state, directory: path.join(f.root, '.modmind', 'player-tests', start.sessionId, 'game') }
    }
    try {
      const { state, directory } = await startAndWait()
      expect(state).toMatchObject({ status: 'failed', error: expect.stringContaining('prelaunch checks passed') })
      expect(prepare).toHaveBeenCalledOnce()
      expect(await fs.readFile(path.join(directory, 'mods', 'valid.jar'))).toEqual(mod)
      expect(await fs.readFile(path.join(directory, 'custom-data', 'rule.json'), 'utf8')).toBe('{}')
      expect(await fs.readFile(path.join(directory, 'options.txt'), 'utf8')).toContain('pauseOnLostFocus:false')
      expect(await fs.readFile(path.join(directory, 'modmind-pack-sync.json'), 'utf8'))
        .toBe(await fs.readFile(path.join(sourceDirectory, 'modmind-pack-sync.json'), 'utf8'))

      await call({ operation: 'stop', sessionId: state.sessionId })
      prepare.mockClear()
      omitJar = true
      const failed = await startAndWait()
      expect(failed.state).toMatchObject({ status: 'failed', error: expect.stringContaining('mods/valid.jar') })
      expect(prepare).not.toHaveBeenCalled()
      await expect(fs.stat(path.join(failed.directory, 'modmind-pack-sync.json'))).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await mcp.close()
    }
  }, 30_000)

  it('keeps source hash verification mandatory when syncing imported files', async () => {
    const f = await fixture()
    const target = path.join(f.root, 'mods', 'changed.jar')
    await fs.writeFile(target, jar({ 'META-INF/mods.toml': 'modLoader="javafml"' }))
    await adoptExternalModpack(f.project, { format: 'instance', layout: 'instance', importedAt: '' })
    await fs.writeFile(target, jar({ 'META-INF/mods.toml': 'modLoader="lowcodefml"' }))
    await expect(f.runtime.syncModpack()).rejects.toThrow('已被修改')
    expect(f.prepare).not.toHaveBeenCalled()
  })
})
