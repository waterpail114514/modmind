import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getVersionList } from '@xmcl/installer'
import { MinecraftRuntimeManager } from '../../feature-plugins/testing/src/main/minecraftRuntime'
import { findLocalLoaderProfiles, rememberLocalMinecraftSource, verifyLocalFmlLibraries } from './localMinecraftRuntime'
import { Version } from '@xmcl/core'
import { createStoredZip } from './bedrockAddon'
import { configuredMinecraftLoader } from './minecraftLoaderVersion'
import type { ProjectInfo } from '../shared/types'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { normalizeWorkbenchFeatures } from '../shared/workbenchFeatures'

const environment = vi.hoisted(() => ({ root: '' }))
vi.mock('electron', () => ({ app: { getPath: () => environment.root }, net: { fetch: vi.fn(() => { throw new Error('Unexpected network request') }) } }))
vi.mock('./diagnosticLog', () => ({ diagnosticJournal: { record: vi.fn() } }))
vi.mock('@xmcl/installer', async importOriginal => ({
  ...await importOriginal<typeof import('@xmcl/installer')>(),
  getVersionList: vi.fn(async () => { throw new Error('Offline test: installation required') })
}))

const installedRuntimeCandidates = (...args: Parameters<typeof findLocalLoaderProfiles>) =>
  findLocalLoaderProfiles(...args).then(profiles => profiles.map(profile => profile.id))

const sha1 = (value: string): string => createHash('sha1').update(value).digest('hex')
let resourceRoot: string
let project: ProjectInfo
const loaderId = '1.20.1-forge-47.4.23'
const asset = 'verified language resource fixture'
const index = JSON.stringify({ objects: { 'minecraft/lang/en_us.json': { hash: sha1(asset), size: asset.length } } })
const client = 'verified Minecraft client fixture'
const library = 'verified Forge library fixture'
const libraryPath = 'net/minecraftforge/forge/1.20.1-47.4.23/forge-1.20.1-47.4.23-universal.jar'

async function write(relative: string, content: string | Buffer): Promise<void> {
  const destination = path.join(resourceRoot, relative)
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.writeFile(destination, content)
}

function runtime(instanceName: string): MinecraftRuntimeManager {
  const manager = new MinecraftRuntimeManager({
    getProject: () => project,
    instanceDirectory: path.join(project.path, '.modmind', 'player-tests', instanceName, 'game'),
    onState: () => undefined, onEvent: () => undefined
  })
  // Exercise real version parsing, checksums, filesystem caches and prepare().
  // Java provisioning is orthogonal and must never launch an actual game here.
  vi.spyOn(manager as unknown as { ensureJava: () => Promise<unknown> }, 'ensureJava').mockResolvedValue({
    target: 'java-runtime-gamma', javaPath: path.join(environment.root, 'java', 'bin', 'java.exe'), source: 'custom'
  })
  return manager
}

beforeEach(async () => {
  environment.root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-runtime-reuse-'))
  resourceRoot = path.join(environment.root, 'minecraft-runtime', 'game')
  project = { name: 'Test', path: path.join(environment.root, 'project'), loader: 'forge', loaderVersion: '1.20.1-47.4.23', minecraftVersion: '1.20.1', namespace: 'test', createdAt: '' }
  await write('versions/1.20.1/1.20.1.json', JSON.stringify({
    id: '1.20.1', mainClass: 'net.minecraft.client.main.Main', assets: '5',
    assetIndex: { id: '5', sha1: sha1(index) }, libraries: [],
    downloads: { client: { sha1: sha1(client), size: client.length } }
  }))
  await write('versions/1.20.1/1.20.1.jar', client)
  await write(`versions/${loaderId}/${loaderId}.json`, JSON.stringify({
    id: loaderId, inheritsFrom: '1.20.1', mainClass: 'cpw.mods.modlauncher.Launcher',
    libraries: [{ name: 'net.minecraftforge:forge:1.20.1-47.4.23:universal', downloads: { artifact: { path: libraryPath, sha1: sha1(library), size: library.length } } }]
  }))
  await write(`libraries/${libraryPath}`, library)
  await write('assets/indexes/5.json', index)
  await write(`assets/objects/${sha1(asset).slice(0, 2)}/${sha1(asset)}`, asset)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(getVersionList).mockClear()
  const root = environment.root
  if (root) await fs.rm(root, { recursive: true, force: true })
})

describe('shared Minecraft runtime reuse', () => {
  it('keeps aggregate download failure reasons in the runtime error state', async () => {
    const manager = runtime('failed-download')
    const failure = new AggregateError([new Error('read ECONNRESET'), Object.assign(new Error('invalid archive'), { name: 'InvalidZipError' })])
    vi.spyOn(manager as unknown as { prepareInternal: () => Promise<unknown> }, 'prepareInternal').mockRejectedValue(failure)
    await expect(manager.prepare()).rejects.toBe(failure)
    expect(manager.getState()).toMatchObject({ stage: 'error', message: expect.stringContaining('ECONNRESET') })
    expect(manager.getState().message).toContain('InvalidZipError')
  })
  it('prepares successive isolated player tests from the existing install without contacting a download source', async () => {
    const first = await runtime('first-session').prepare()
    const second = await runtime('second-session').prepare()
    expect(first.installed).toBe(true)
    expect(second).toMatchObject({ installed: true, loaderVersionId: loaderId, loaderVersion: project.loaderVersion })
    expect(second.instancePath).not.toBe(first.instancePath)
    for (const state of [first, second]) {
      const metadata = JSON.parse(await fs.readFile(path.join(state.instancePath!, 'runtime.json'), 'utf8'))
      expect(metadata.loaderVersionId).toBe(loaderId)
    }
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it('recovers missing metadata after restart and keeps existing instance files', async () => {
    const state = await runtime('same-session').prepare()
    await fs.writeFile(path.join(state.instancePath!, 'options.txt'), 'renderDistance:8')
    await fs.rm(path.join(state.instancePath!, 'runtime.json'))
    const restored = await runtime('same-session').prepare()
    expect(restored.installed).toBe(true)
    expect(await fs.readFile(path.join(restored.instancePath!, 'options.txt'), 'utf8')).toBe('renderDistance:8')
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it('adopts an exact external profile offline without changing or copying instance data', async () => {
    project = { ...project, kind: 'modpack' }
    const source = path.join(environment.root, 'selected-launcher')
    await fs.rename(resourceRoot, source)
    await fs.mkdir(path.join(source, 'mods'))
    await fs.mkdir(path.join(source, 'saves'))
    await fs.writeFile(path.join(source, 'mods', 'outside.jar'), 'external mods')
    await fs.writeFile(path.join(source, 'saves', 'outside-world'), 'external save')
    await rememberLocalMinecraftSource(environment.root, project.path, path.join(source, 'versions', loaderId))
    const first = runtime('external')
    const prepared = await first.prepare()
    expect(prepared).toMatchObject({ installed: true, loaderVersionId: loaderId, loaderVersion: project.loaderVersion })
    expect(prepared.mods).toEqual([])
    const adopted = first.managedMinecraftDirectory()
    expect(adopted).not.toBe(source)
    expect(await fs.readdir(adopted)).toEqual(expect.arrayContaining(['assets', 'libraries', 'versions']))
    expect(await fs.readdir(adopted)).not.toEqual(expect.arrayContaining(['mods']))
    expect(await fs.readdir(adopted)).not.toEqual(expect.arrayContaining(['saves']))
    expect(await fs.readFile(path.join(source, 'saves', 'outside-world'), 'utf8')).toBe('external save')
    expect(await fs.readdir(path.join(source, 'assets', 'indexes'))).toEqual(['5.json'])
    expect((await runtime('second-external').prepare()).installed).toBe(true)
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it('ignores an unrelated build property in a locked pack and infers a single unpinned runtime', async () => {
    project = { ...project, kind: 'modpack' }
    await fs.mkdir(project.path, { recursive: true })
    await fs.writeFile(path.join(project.path, 'gradle.properties'), 'neo_version=21.1.209\nloader_version=0.19.0\nforge_version=47.4.23 # correct build field\n')
    expect(await configuredMinecraftLoader({ ...project, kind: 'mod' })).toBe('47.4.23')
    expect((await runtime('pinned').prepare()).loaderVersionId).toBe(loaderId)
    project.loaderVersion = undefined
    expect((await runtime('unpinned').prepare()).loaderVersionId).toBe(loaderId)
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it('rejects a corrupt external runtime and never publishes its profile', async () => {
    project = { ...project, kind: 'modpack' }
    const source = path.join(environment.root, 'damaged-launcher')
    await write(`assets/objects/${sha1(asset).slice(0, 2)}/${sha1(asset)}`, 'broken')
    await fs.rename(resourceRoot, source)
    await rememberLocalMinecraftSource(environment.root, project.path, source)
    const manager = runtime('damaged-external')
    await expect(manager.prepare()).rejects.toThrow()
    expect(getVersionList).toHaveBeenCalled()
    await expect(fs.stat(path.join(project.path, '.modmind/player-tests/damaged-external/game/runtime.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('repairs a stale named asset index from the verified hash cache while offline', async () => {
    await write(`assets/indexes/${sha1(index)}.json`, index)
    await write('assets/indexes/5.json', '{"stale":true}')
    expect((await runtime('hash-index').prepare()).installed).toBe(true)
    expect(await fs.readFile(path.join(resourceRoot, 'assets/indexes/5.json'), 'utf8')).toBe(index)
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it.each(['client', 'library', 'asset-index', 'asset'])('does not reuse a corrupt %s or write a ready marker', async broken => {
    if (broken === 'client') await write('versions/1.20.1/1.20.1.jar', 'corrupt')
    if (broken === 'library') await write(`libraries/${libraryPath}`, 'corrupt')
    if (broken === 'asset-index') await write('assets/indexes/5.json', 'corrupt')
    if (broken === 'asset') await write(`assets/objects/${sha1(asset).slice(0, 2)}/${sha1(asset)}`, 'x'.repeat(asset.length))
    await expect(runtime('broken').prepare()).rejects.toThrow()
    expect(getVersionList).toHaveBeenCalled()
    await expect(fs.stat(path.join(project.path, '.modmind/player-tests/broken/game/runtime.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('does not substitute another Minecraft or loader version', async () => {
    expect(await installedRuntimeCandidates(resourceRoot, '1.21.1', 'forge', project.loaderVersion, false)).toEqual([])
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'forge', '47.4.24', false)).toEqual([])
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'fabric', '47.4.23', false)).toEqual([])
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'forge', undefined, false)).toEqual([loaderId])
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'forge', '47.4.23', false)).toEqual([loaderId])
  })

  it.each([
    ['fabric', 'net.fabricmc:fabric-loader:0.16.0', '0.16.0'],
    ['quilt', 'org.quiltmc:quilt-loader:0.26.0', '0.26.0'],
    ['neoforge', 'net.neoforged:forge:1.20.1-47.1.106', '1.20.1-47.1.106']
  ] as const)('matches %s profiles using library metadata even with a custom profile name', async (loader, libraryName, version) => {
    await write('versions/custom-profile/custom-profile.json', JSON.stringify({ id: 'custom-profile', inheritsFrom: '1.20.1', libraries: [{ name: libraryName }] }))
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', loader, version, false)).toEqual(['custom-profile'])
  })

  it('selects only the base version for a vanilla client', async () => {
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'paper', 'vanilla', true)).toEqual(['1.20.1'])
  })

  it('recognizes the short NeoForge 1.20.1 version as the same installed coordinate', async () => {
    await write('versions/neoforge-transition/neoforge-transition.json', JSON.stringify({
      id: 'neoforge-transition', inheritsFrom: '1.20.1', libraries: [{ name: 'net.neoforged:forge:1.20.1-47.1.106' }]
    }))
    expect(await installedRuntimeCandidates(resourceRoot, '1.20.1', 'neoforge', '47.1.106', false)).toEqual(['neoforge-transition'])
  })

  it('matches NeoForge startup arguments and requires processor-generated jars outside the launch classpath', async () => {
    const id = 'neo-client'
    await write('versions/26.3/26.3.json', JSON.stringify({ id: '26.3', mainClass: 'net.minecraft.client.main.Main' }))
    await write(`versions/${id}/${id}.json`, JSON.stringify({
      id, inheritsFrom: '26.3', mainClass: 'net.neoforged.fml.startup.Client',
      arguments: { game: ['--fml.neoForgeVersion', '26.3.0.94', '--fml.mcVersion', '26.3'], jvm: [] }
    }))
    expect(await installedRuntimeCandidates(resourceRoot, '26.3', 'neoforge', '26.3.0.94', false)).toEqual([id])
    const profile = await Version.parse(resourceRoot, id)
    const universal = 'libraries/net/neoforged/neoforge/26.3.0.94/neoforge-26.3.0.94-universal.jar'
    const patched = 'libraries/net/neoforged/minecraft-client-patched/26.3.0.94/minecraft-client-patched-26.3.0.94.jar'
    const archive = createStoredZip([{ name: 'fixture.class', data: Buffer.from('fixture') }])
    for (const relative of [universal, patched]) {
      await expect(verifyLocalFmlLibraries(profile, resourceRoot)).rejects.toThrow('安装生成的运行库')
      await write(relative, archive)
    }
    await expect(verifyLocalFmlLibraries(profile, resourceRoot)).resolves.toBeUndefined()
  })

  it('reports the verified local runtime through the workbench MCP test tool', async () => {
    project = { ...project, kind: 'modpack' }
    const source = path.join(environment.root, 'mcp-launcher')
    await fs.rename(resourceRoot, source)
    await rememberLocalMinecraftSource(environment.root, project.path, source)
    const manager = runtime('mcp-runtime')
    const handlers = {
      testRendered: async (signal?: AbortSignal) => ({ success: (await manager.prepare(signal)).installed }),
      runtimeState: async () => manager.getState()
    } as unknown as ExternalAgentBridgeHandlers
    const bridge = new ModMindBridge(project, handlers, 'test', undefined, false, undefined, undefined, normalizeWorkbenchFeatures({ renderedTesting: true }))
    const { mcpConfigPath } = await bridge.start()
    let child: ReturnType<typeof spawn> | undefined
    try {
      await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
      const running = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
      child = running
      running.stderr.resume()
      const reader = createInterface({ input: running.stdout })[Symbol.asyncIterator]()
      let id = 0
      const rpc = async (method: string, params?: object) => {
        running.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
        const line = await reader.next()
        expect(line.done).toBe(false)
        return JSON.parse(line.value)
      }
      const call = async (name: string, args: object) => {
        const response = await rpc('tools/call', { name, arguments: args })
        expect(response.result.isError).not.toBe(true)
        return JSON.parse(response.result.content[0].text)
      }
      const listing = await rpc('tools/list')
      expect(listing.result.tools).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'modmind_test_rendered' })]))
      const start = await call('modmind_test_rendered', {})
      const result = await call('modmind_test_rendered', { operation: 'state', taskId: start.taskId, waitSeconds: 5 })
      expect(result).toMatchObject({ success: true })
      expect(await call('modmind_runtime_state', {})).toMatchObject({ installed: true, loaderVersionId: loaderId })
      expect(getVersionList).not.toHaveBeenCalled()
    } finally {
      if (child && child.exitCode === null) {
        const closed = new Promise<void>(resolve => child!.once('close', () => resolve()))
        child.kill()
        await closed
      }
      await bridge.stop()
    }
  }, 20_000)

  it('reuses an existing project record and repairs Java independently of the game', async () => {
    await runtime('existing-session').prepare()
    expect((await runtime('existing-session').prepare()).installed).toBe(true)
    expect(getVersionList).not.toHaveBeenCalled()
  })

  it('does not create metadata when preparation has been cancelled', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(runtime('cancelled').prepare(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(getVersionList).not.toHaveBeenCalled()
    await expect(fs.stat(path.join(project.path, '.modmind/player-tests/cancelled/game/runtime.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })
})
