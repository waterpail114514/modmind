import { promises as fs } from 'node:fs'
import os from 'node:os'
import http from 'node:http'
import path from 'node:path'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, it } from 'vitest'
import { createHash } from 'node:crypto'
import { build } from 'esbuild'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { FeaturePluginService } from './featurePluginService'
import * as modpackService from './modpackService'
import * as downloadService from './downloadService'
import * as networkRequest from './networkRequest'
import * as curseForgePackMetadata from './curseForgePackMetadata'
import * as downloadActivityService from './downloadActivityService'
import * as projectMutation from './projectMutation'
import { ModProviderRegistry, type ModFile } from './modProviderService'
import type { ProjectInfo } from '../shared/types'
import { normalizeInspirationFeatures } from '../shared/inspirationFeatures'

function rpc(child: ChildProcessWithoutNullStreams, id: number, method: string, params?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => { clean(); reject(new Error('MCP response timed out')) }, 10000)
    const onClose = (): void => { clean(); reject(new Error('MCP process exited')) }
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString()
      const newline = buffer.indexOf('\n')
      if (newline < 0) return
      clean()
      try { resolve(JSON.parse(buffer.slice(0, newline))) } catch (error) { reject(error) }
    }
    const clean = (): void => { clearTimeout(timer); child.stdout.off('data', onData); child.off('close', onClose) }
    child.stdout.on('data', onData); child.once('close', onClose)
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
  })
}

it('checks and fills installed-JAR dependencies through the packaged feature and real workbench MCP with schema and permission checks', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-mod-refresh-mcp-'))
  const project: ProjectInfo = { path: root, kind: 'modpack', name: 'Pack', namespace: 'pack', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
  const original = Buffer.alloc(2048, 1), dependency = Buffer.alloc(2048, 2)
  const file = (id: string): ModFile => ({ provider: 'modrinth', projectId: id, versionId: 'v1', versionName: '1.0', filename: id + '.jar', sha1: createHash('sha1').update(dependency).digest('hex'), side: 'both', primary: true, sources: [{ id: 'fixture', label: 'fixture', url: 'https://example.test/' + id + '.jar' }], dependencies: id === 'root' ? [{ provider: 'modrinth', projectId: 'api', versionId: 'v1', kind: 'required' }] : [] })
  const registry = { identify: async (_file: string, hash: { sha1: string }) => hash.sha1 === createHash('sha1').update(original).digest('hex') ? [{ candidate: { provider: 'modrinth', projectId: 'root', slug: 'root', name: 'Root', summary: '', projectUrl: '', clientSide: 'both', serverSide: 'both', downloads: 1 }, file: file('root') }] : [], versions: async (_provider: string, id: string) => id === 'api' ? [file(id), { ...file(id), versionId: 'v2' }] : [file(id)], install: async (_file: ModFile, target: string) => { await fs.writeFile(target, dependency); return { path: target, size: dependency.length, sha256: createHash('sha256').update(dependency).digest('hex') } } } as unknown as ModProviderRegistry
  const bridges: ModMindBridge[] = []
  const children: ChildProcessWithoutNullStreams[] = []
  const plugins = new FeaturePluginService(path.join(root, 'features'), {
    requireFrom: path.resolve('package.json'),
    capabilities: { runtime: { modpackService, downloadService, networkRequest, curseForgePackMetadata, downloadActivityService, projectMutation } },
    options: () => ({ host: { requireProject: () => project, requireModProviderRegistry: () => registry } }), busy: () => false, changed: () => {}, project: () => project, projectRoot: () => project.path
  })
  let id = 0
  const connect = async (readOnly = false, minecraftResearch = true) => {
    const handlers = { featureCatalog: async () => plugins.catalog(), featureTools: async (surface: 'workbench' | 'inspiration') => plugins.tools(surface, project), featureInvoke: (feature: string, action: string, input: Record<string, unknown>, context: any) => plugins.invoke(feature, action, input, context) } as unknown as ExternalAgentBridgeHandlers
    const bridge = new ModMindBridge(project, handlers, 'test', undefined, readOnly, readOnly ? 'readonly-' + minecraftResearch : 'write', undefined, undefined, normalizeInspirationFeatures({ minecraftResearch }))
    bridges.push(bridge)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, stdio: ['pipe', 'pipe', 'pipe'] })
    children.push(child)
    return child
  }
  try {
    await modpackService.createModpackTemplate(project)
    const directory = path.join(root, 'packaged-feature')
    await fs.mkdir(directory)
    const runtime = { modpackService, downloadService, networkRequest, curseForgePackMetadata, downloadActivityService, projectMutation }
    await build({ entryPoints: ['feature-plugins/modpack-mods/main.ts'], outfile: path.join(directory, 'main.cjs'), platform: 'node', format: 'cjs', bundle: true, packages: 'external', external: ['@modmind/host'], plugins: [{ name: 'host-runtime', setup(builder) {
      builder.onResolve({ filter: /\/(?:modpackService|downloadService|networkRequest|curseForgePackMetadata|downloadActivityService|projectMutation)$/ }, args => ({ path: path.basename(args.path), namespace: 'host-runtime' }))
      builder.onLoad({ filter: /.*/, namespace: 'host-runtime' }, args => {
        const key = args.path as keyof typeof runtime
        return { contents: `const value = require('@modmind/host').runtime.${key};\n` + Object.keys(runtime[key]).map(name => `export const ${name} = value.${name};`).join('\n'), loader: 'js' }
      })
    } }] })
    await fs.writeFile(path.join(directory, 'renderer.js'), '')
    await fs.writeFile(path.join(directory, 'renderer.css'), '')
    const manifest = JSON.parse(await fs.readFile('feature-plugins/modpack-mods/manifest.json', 'utf8'))
    const contributions = JSON.parse(await fs.readFile('feature-plugins/modpack-mods/main-contributions.json', 'utf8'))
    const files = Object.fromEntries(await Promise.all(['main.cjs', 'renderer.js', 'renderer.css'].map(async name => [name, createHash('sha256').update(await fs.readFile(path.join(directory, name))).digest('hex')])))
    await fs.writeFile(path.join(directory, 'manifest.json'), JSON.stringify({ ...manifest, ...contributions, hostCapabilities: ['runtime'], files }))
    await plugins.initialize([{ id: 'modpack-mods', directory }])
    expect(plugins.catalog().find(entry => entry.id === 'modpack-mods')?.enabled).toBe(true)
    const child = await connect()
    const name = 'modmind_modpack_plan', apply = 'modmind_modpack_apply_plan'
    const tools = (await rpc(child, ++id, 'tools/list')).result.tools
    expect(tools.find((tool: any) => tool.name === name).inputSchema.properties.scanInstalled).toEqual({ type: 'boolean' })
    await fs.writeFile(path.join(root, 'mods', 'renamed-root.jar'), original)
    const reply = await rpc(child, ++id, 'tools/call', { name, arguments: { required: [], scanInstalled: true } })
    expect(reply.result.isError).not.toBe(true)
    const report = JSON.parse(reply.result.content[0].text)
    expect(report).toMatchObject({ canInstall: true, missing: [{ fileName: 'api.jar' }] })
    await expect(fs.access(path.join(root, 'mods/api.jar'))).rejects.toThrow()
    const reader = await connect(true)
    const discover = 'modmind_modpack_discover'
    const check = { operation: 'check', projects: [{ provider: 'modrinth', projectId: 'root' }] }
    Object.assign(registry, { details: async () => ({ provider: 'modrinth', projectId: 'root', name: 'Root', projectUrl: 'https://modrinth.com/mod/root' }), releaseNotes: async () => '' })
    expect((await rpc(reader, ++id, 'tools/list')).result.tools.find((tool: any) => tool.name === discover).annotations.readOnlyHint).toBe(true)
    const discovered = await rpc(reader, ++id, 'tools/call', { name: discover, arguments: check })
    expect(JSON.parse(discovered.result.content[0].text)).toMatchObject({ checked: [{ status: 'file-found', declaredRequired: [{ projectId: 'api' }] }] })
    expect((await rpc(reader, ++id, 'tools/call', { name: discover, arguments: { operation: 'search', queries: [] } })).result.isError).toBe(true)
    const disabled = await connect(true, false)
    expect((await rpc(disabled, ++id, 'tools/list')).result.tools.some((tool: any) => tool.name === discover)).toBe(false)
    expect((await rpc(disabled, ++id, 'tools/call', { name: discover, arguments: check })).result.isError).toBe(true)
    await expect(plugins.invoke('modpack-mods', 'modpack_discover', check, { projectPath: path.join(root, 'other'), surface: 'inspiration', readOnly: true })).rejects.toThrow('PROJECT_MISMATCH')
    expect((await rpc(reader, ++id, 'tools/call', { name: apply, arguments: { plan: { dependencyScanId: report.dependencyScanId } } })).result.isError).toBe(true)
    await expect(plugins.invoke('modpack-mods', 'modpack_plan', { required: [], scanInstalled: 'invalid' }, { projectPath: root, surface: 'workbench' })).rejects.toThrow()
    await expect(plugins.invoke('modpack-mods', 'modpack_plan', { required: [], scanInstalled: true }, { projectPath: path.join(root, 'other'), surface: 'workbench' })).rejects.toThrow('PROJECT_MISMATCH')
    const installed = await rpc(child, ++id, 'tools/call', { name: apply, arguments: { plan: { dependencyScanId: report.dependencyScanId } } })
    expect(installed.result.isError, JSON.stringify(installed.result)).not.toBe(true)
    expect(JSON.parse(installed.result.content[0].text)).toMatchObject({ installed: ['api.jar'], status: 'complete' })
    expect(await fs.readFile(path.join(root, 'mods/api.jar'))).toEqual(dependency)
    expect(await fs.readFile(path.join(root, 'mods/renamed-root.jar'))).toEqual(original)
    const rechecked = await rpc(child, ++id, 'tools/call', { name, arguments: { required: [], scanInstalled: true } })
    expect(JSON.parse(rechecked.result.content[0].text)).toMatchObject({ canInstall: false, missing: [] })
    const selected = { provider: 'modrinth', projectId: 'catalog', versionId: 'v1' }
    expect(tools.find((tool: any) => tool.name === name).inputSchema.properties.catalogVersion).toBeDefined()
    const preview = async () => {
      const reply = await rpc(child, ++id, 'tools/call', { name, arguments: { required: [], catalogVersion: selected } })
      expect(reply.result.isError, JSON.stringify(reply.result)).not.toBe(true)
      return JSON.parse(reply.result.content[0].text)
    }
    const firstPreview = await preview()
    expect(firstPreview).toMatchObject({ root: 'modrinth:catalog', entries: [{ id: 'modrinth:catalog', status: 'new' }], issues: [] })
    await expect(fs.access(path.join(root, 'mods/catalog.jar'))).rejects.toThrow()
    await expect(plugins.invoke('modpack-mods', 'modpack_apply_plan', { plan: { catalogPlanId: firstPreview.catalogPlanId } }, {
      projectPath: path.join(root, 'other'), surface: 'workbench'
    })).rejects.toThrow('PROJECT_MISMATCH')
    await fs.writeFile(path.join(root, 'mods/catalog.jar'), original)
    expect((await preview()).issues).toContain('已存在同名文件 catalog.jar')
    const stale = await rpc(child, ++id, 'tools/call', { name: apply, arguments: { plan: { catalogPlanId: firstPreview.catalogPlanId } } })
    expect(stale.result.isError).toBe(true)
    expect(await fs.readFile(path.join(root, 'mods/catalog.jar'))).toEqual(original)
    await fs.unlink(path.join(root, 'mods/catalog.jar'))
    const reviewed = await preview()
    const inputs = { plan: { catalogPlanId: reviewed.catalogPlanId } }
    expect((await rpc(reader, ++id, 'tools/call', { name: apply, arguments: inputs })).result.isError).toBe(true)
    const attached = await rpc(child, ++id, 'tools/call', { name: apply, arguments: inputs })
    expect(attached.result.isError, JSON.stringify(attached.result)).not.toBe(true)
    expect(JSON.parse(attached.result.content[0].text)).toMatchObject({ installed: ['catalog.jar'], audit: { success: true } })
    expect(await fs.readFile(path.join(root, 'mods/catalog.jar'))).toEqual(dependency)
    expect((await preview()).entries).toMatchObject([{ id: 'modrinth:catalog', status: 'installed' }])
    const reverse = await rpc(child, ++id, 'tools/call', { name, arguments: { required: [], catalogVersion: { ...selected, projectId: 'api', versionId: 'v2' } } })
    expect(JSON.parse(reverse.result.content[0].text)).toMatchObject({ issues: [expect.stringContaining('renamed-root.jar 需要前置的指定版本 v1')] })
    const racing = await rpc(child, ++id, 'tools/call', { name, arguments: { required: [], catalogVersion: { ...selected, projectId: 'racing' } } })
    const racingPlan = JSON.parse(racing.result.content[0].text)
    const baseInstall = registry.install
    Object.assign(registry, { install: async (input: ModFile, target: string) => {
      await fs.writeFile(path.join(root, 'mods/racing.jar'), original)
      return baseInstall(input, target)
    } })
    const changedDuringDownload = await rpc(child, ++id, 'tools/call', { name: apply, arguments: { plan: { catalogPlanId: racingPlan.catalogPlanId } } })
    expect(changedDuringDownload.result.isError).toBe(true)
    expect(await fs.readFile(path.join(root, 'mods/racing.jar'))).toEqual(original)
    const batch = 'modmind_modpack_download_batch'
    expect(tools.find((tool: any) => tool.name === batch).inputSchema.properties.versions.maxItems).toBe(200)
    const callBatch = async (args: object) => {
      const reply = await rpc(child, ++id, 'tools/call', { name: batch, arguments: args })
      expect(reply.result.isError, JSON.stringify(reply.result)).not.toBe(true)
      return JSON.parse(reply.result.content[0].text)
    }
    const versions = ['a', 'b', 'c', 'd', 'e'].map(projectId => ({ ...selected, projectId }))
    expect((await rpc(reader, ++id, 'tools/list')).result.tools.some((tool: any) => tool.name === batch)).toBe(false)
    expect((await rpc(reader, ++id, 'tools/call', { name: batch, arguments: { versions } })).result.isError).toBe(true)
    expect((await rpc(child, ++id, 'tools/call', { name: batch, arguments: { versions: [] } })).result.isError).toBe(true)
    await expect(plugins.invoke('modpack-mods', 'modpack_download_batch', { versions }, { surface: 'workbench', projectPath: path.join(root, 'other') })).rejects.toThrow('PROJECT_MISMATCH')
    let active = 0, peak = 0, requests = 0, corrupt = true
    const server = http.createServer((req, res) => {
      requests++; peak = Math.max(peak, ++active)
      res.once('close', () => { active-- })
      if (req.url !== '/slow.jar') setTimeout(() => res.end(req.url === '/bad.jar' && corrupt ? original : dependency), 100)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const port = (server.address() as { port: number }).port
      Object.assign(registry, { versions: async (_provider: string, id: string) => [{
        ...file(id), sources: [{ id: 'fixture', label: 'fixture', url: 'http://127.0.0.1:' + port + '/' + id + '.jar' }],
        dependencies: ['a','b'].includes(id) ? [{ provider: 'modrinth', projectId: 'base', kind: 'required' }] : []
      }], install: ModProviderRegistry.prototype.install })
      const started = await callBatch({ versions: [...versions, versions[0]] })
      expect(started).toMatchObject({ status: 'resolving', requested: 5 })
      expect((await callBatch({ versions })).taskId).toBe(started.taskId)
      const collect = (taskId: string) => callBatch({ operation: 'state', taskId, waitSeconds: 8 })
      const done = await collect(started.taskId)
      expect(done).toMatchObject({ status: 'completed', ready: 6, total: 6, audit: { success: true }, installed: ['a.jar','b.jar','c.jar','d.jar','e.jar','base.jar'] })
      expect(peak).toBe(4)
      expect(requests).toBe(6)
      expect(await fs.readFile(path.join(root, 'mods/base.jar'))).toEqual(dependency)
      expect(await modpackService.readModpackManifest(project)).toMatchObject({ mods: expect.arrayContaining([expect.objectContaining({ fileName: 'base.jar' })]) })
      const repeated = await collect((await callBatch({ versions })).taskId)
      expect(repeated).toMatchObject({ status: 'completed', installed: [], skipped: done.installed })
      expect(requests).toBe(6)
      const blocked = await collect((await callBatch({ versions: [versions[0], { ...selected, versionId: 'missing' }] })).taskId)
      expect(blocked).toMatchObject({ status: 'failed', issues: [expect.stringContaining('missing')] })
      const pending = await callBatch({ versions: [{ ...selected, projectId: 'slow' }] })
      for (let wait = 0; requests === 6 && wait < 100; wait++) await new Promise(resolve => setTimeout(resolve, 10))
      expect(requests).toBe(7)
      expect(await callBatch({ operation: 'cancel', taskId: pending.taskId, waitSeconds: 8 })).toMatchObject({ status: 'cancelled' })
      await expect(fs.access(path.join(root, 'mods/slow.jar'))).rejects.toThrow()
      const retryVersions = ['good','bad'].map(projectId => ({ ...selected, projectId }))
      const lockPath = path.join(root, 'modmind.modpack.lock.json')
      const originalLock = await fs.readFile(lockPath)
      const failed = await collect((await callBatch({ versions: retryVersions })).taskId)
      expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('bad.jar') })
      expect(await fs.readFile(lockPath)).toEqual(originalLock)
      for (const { projectId } of retryVersions) await expect(fs.access(path.join(root, 'mods', projectId + '.jar'))).rejects.toThrow()
      corrupt = false
      const retry = await collect((await callBatch({ versions: retryVersions })).taskId)
      expect(retry).toMatchObject({ status: 'completed', installed: ['good.jar','bad.jar'], audit: { success: true } })
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  } finally {
    for (const child of children) if (child.exitCode === null) { const closed = new Promise<void>(resolve => child.once('close', () => resolve())); child.kill(); await closed }
    for (const bridge of bridges) await bridge.stop()
    await fs.rm(root, { recursive: true, force: true })
  }
}, 20000)
