import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { MinecraftRuntimeManager } from '../../feature-plugins/testing/src/main/minecraftRuntime'
import { CreationFeedbackService } from './creationFeedbackService'
import { createModpackTemplate, addModpackModule } from './modpackService'
import { createStoredZip } from './bedrockAddon'
import type { ProjectInfo } from '../shared/types'
vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() } }))

function rpc(child: ChildProcessWithoutNullStreams, id: number, method: string, params?: object): Promise<any> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const timer = setTimeout(() => { clean(); reject(new Error('MCP response timed out')) }, 10_000)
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

it('builds a linked Forge module through workbench MCP and recovers a failed configuration sync', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-pack-build-mcp-'))
  let bridge: ModMindBridge | undefined
  let child: ChildProcessWithoutNullStreams | undefined
  try {
    const project: ProjectInfo = { path: path.join(root, 'pack'), name: 'Pack', namespace: 'pack', kind: 'modpack', loader: 'forge', minecraftVersion: '1.20.1', createdAt: '' }
    await fs.mkdir(project.path); await createModpackTemplate(project)
    const module: ProjectInfo = { ...project, path: path.join(root, 'linked'), name: 'Linked', namespace: 'linked', kind: 'mod' }
    await fs.mkdir(module.path)
    await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify(module))
    await fs.writeFile(path.join(module.path, 'build.gradle'), '// fixture')
    await addModpackModule(project, { name: module.name, namespace: module.namespace, path: module.path, linked: true, createdAt: '' })
    const override = path.join(project.path, 'overrides/config/euphoria_patcher/.data.json')
    await fs.mkdir(path.dirname(override), { recursive: true })
    await fs.writeFile(override, '{"version":1}')
    const runtime = new MinecraftRuntimeManager({ getProject: () => project, onState: () => {}, onEvent: () => {} })
    const compile = vi.fn(async () => {
      await fs.mkdir(path.join(module.path, 'build/libs'), { recursive: true })
      await fs.writeFile(path.join(module.path, 'build/libs/linked.jar'), createStoredZip([
        { name: 'META-INF/mods.toml', data: Buffer.from('modLoader="javafml"\n[[mods]]\nmodId="linked"') },
        { name: 'example/Mod.class', data: Buffer.alloc(2048) }
      ]))
    })
    Object.assign(runtime, { runGradleBuild: compile })
    const feedback = new CreationFeedbackService(project)
    const build = vi.fn(async () => ({ success: true, artifact: await feedback.build(() => runtime.buildProject()) }))
    bridge = new ModMindBridge(project, {
      build, runtimeState: async () => runtime.getState()
    } as unknown as ExternalAgentBridgeHandlers)
    const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath, 'utf8')).mcpServers.modmind
    child = spawn(config.command, config.args, { env: { ...process.env, ...config.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    const tools = await rpc(child, 1, 'tools/list')
    expect(tools.result.tools.some((tool: { name: string }) => tool.name === 'modmind_build_project')).toBe(true)
    const reply = await rpc(child, 2, 'tools/call', { name: 'modmind_build_project', arguments: {} })
    expect(reply.result.isError).not.toBe(true)
    const result = JSON.parse(reply.result.content[0].text)
    expect(result.success).toBe(true)
    expect(compile).toHaveBeenCalledOnce()
    expect(compile).toHaveBeenCalledWith(expect.objectContaining({ path: module.path }), expect.anything())
    expect((await fs.stat(result.artifact.path)).isFile()).toBe(true)
    expect(result.artifact.path).toMatch(/\.mrpack$/)
    const receipt = JSON.parse(await fs.readFile(path.join(project.path, '.modmind/minecraft/modmind-pack-sync.json'), 'utf8'))
    expect(receipt.files).toContain('modmind-local-linked.jar')
    expect(receipt.artifacts).toEqual([expect.objectContaining({ name: 'modmind-local-linked.jar', sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })])
    expect(await feedback.verifyLatestBuild()).toBe(true)
    const deployed = path.join(project.path, '.modmind/minecraft/config/euphoria_patcher/.data.json')
    if (process.platform === 'win32') execFileSync('attrib.exe', ['+H', deployed], { windowsHide: true })
    await fs.writeFile(override, '{"version":2}')
    const updated = await rpc(child, 3, 'tools/call', { name: 'modmind_build_project', arguments: {} })
    expect(updated.result.isError).not.toBe(true)
    expect(await fs.readFile(deployed, 'utf8')).toBe('{"version":2}')

    const failure = Object.assign(new Error('EPERM: config/euphoria_patcher/.data.json'), { code: 'EPERM' })
    await fs.writeFile(override, '{"version":3}')
    const copy = vi.spyOn(fs, 'cp').mockRejectedValueOnce(failure)
    const failed = await rpc(child, 4, 'tools/call', { name: 'modmind_build_project', arguments: {} })
    expect(failed.result.isError).toBe(true)
    const status = await rpc(child, 5, 'tools/call', { name: 'modmind_runtime_state', arguments: {} })
    expect(JSON.parse(status.result.content[0].text)).toMatchObject({ stage: 'error', message: expect.stringContaining('.data.json') })
    expect(await fs.readFile(deployed, 'utf8')).toBe('{"version":2}')
    copy.mockRestore()
    const retried = await rpc(child, 6, 'tools/call', { name: 'modmind_build_project', arguments: {} })
    expect(retried.result.isError).not.toBe(true)
    expect(await fs.readFile(deployed, 'utf8')).toBe('{"version":3}')
    const recovered = await rpc(child, 7, 'tools/call', { name: 'modmind_runtime_state', arguments: {} })
    expect(JSON.parse(recovered.result.content[0].text).stage).toBe('idle')
  } finally {
    vi.restoreAllMocks()
    if (child && child.exitCode === null) {
      const exited = new Promise<void>(resolve => child!.once('close', () => resolve()))
      child.kill(); await exited
    }
    await bridge?.stop()
    await fs.rm(root, { recursive: true, force: true })
  }
}, 20_000)
