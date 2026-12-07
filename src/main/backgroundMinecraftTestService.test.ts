import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { BackgroundMinecraftTestService } from '../../feature-plugins/testing/src/main/backgroundMinecraftTestService'
import { PlayerTestService } from '../../feature-plugins/testing/src/main/playerTestService'
import { DualClientTest } from '../../feature-plugins/testing/src/main/dualClientTest'
import { gameDirectoryForLaunch } from '../../feature-plugins/testing/src/main/minecraftLaunchPreferences'
import type { MinecraftRuntimeManager } from '../../feature-plugins/testing/src/main/minecraftRuntime'
import type { LocalServerManager } from '../../feature-plugins/testing/src/main/localServerService'
import type { ProjectInfo } from '../shared/types'

const roots: string[] = []
const services: BackgroundMinecraftTestService[] = []
afterEach(async () => { await Promise.all(services.splice(0).map(service => service.stop())); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function fixture(version = '1.14.2', server?: () => LocalServerManager) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-background-service-')); roots.push(root)
  let project = { name: 'Owned', path: root, loader: 'quilt', minecraftVersion: version, kind: 'mod' } as ProjectInfo
  const id = randomUUID(), image = await sharp({ create: { width: 16, height: 9, channels: 3, background: '#335577' } }).png().toBuffer()
  let ready!: () => void; const waiting = new Promise<void>(resolve => { ready = resolve }); let running = false, frameId = 1
  const state = { protocol: 1, pid: 1, family: 'glfw', ownership: 'ai', active: true, ready: true, coordinateRevision: id + ':1', width: 16, height: 9, logicalWidth: 16, logicalHeight: 9, frameId: 1, actionSequence: 0, physicalCallbacksFiltered: true, keysDown: [], buttonsDown: [], error: null }
  const transport = { sessionId: id, assertProject: vi.fn(), waitUntilReady: vi.fn(async (signal: AbortSignal) => { await Promise.race([waiting, new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }))]); return state }),
    status: vi.fn(async () => state), sync: vi.fn(async () => state), input: vi.fn(async () => ({ dispatched: true, actionSequence: ++state.actionSequence })),
    capture: vi.fn(async () => ({ ...state, frameId: ++frameId, capturedAt: Date.now(), image })), release: vi.fn(async () => {}), settle: vi.fn(async () => ({ settled: true, frameId: ++frameId })), ownership: vi.fn(async owner => ({ ...state, ownership: owner })) }
  const runtime = { getState: () => ({ running }), launch: vi.fn(async () => { running = true; return { running } }), stop: vi.fn(async () => { running = false }), getBackgroundGameControl: () => transport } as unknown as MinecraftRuntimeManager
  const build = vi.fn(async () => {
    const artifact = path.join(root, 'build/libs/test.jar')
    const mods = path.join(root, '.modmind/minecraft/mods')
    await fs.mkdir(path.dirname(artifact), { recursive: true })
    await fs.mkdir(mods, { recursive: true })
    await fs.writeFile(artifact, 'current build')
    await fs.copyFile(artifact, path.join(mods, 'modmind-current-project.jar'))
    return { name: 'test.jar', path: artifact, size: 13, modifiedAt: '', projectArtifact: true }
  })
  const service = new BackgroundMinecraftTestService({ currentProject: () => project, build, instanceRoot: () => path.join(root, '.modmind/minecraft'), createRuntime: () => runtime, server }); services.push(service)
  return { project, service, transport, runtime, build, ready, setProject: (value: ProjectInfo) => { project = value } }
}

it.each([false, true])('starts two visible players on one server and scopes cleanup (already running: %s)', async alreadyRunning => {
  const room = { running: alreadyRunning, port: 25565, sessionId: 'shared-room', projectPath: '' }
  const server = {
    getState: () => ({ ...room }),
    isBusy: () => room.running,
    start: vi.fn(async () => { room.running = true; return { ...room } }),
    stop: vi.fn(async () => { room.running = false }),
    modClientSnapshot: vi.fn(() => path.join(room.projectPath, 'snapshot')),
    playerJoinCursor: () => 0,
    waitForTestPlayer: vi.fn(async () => {})
  }
  const manager = () => server as unknown as LocalServerManager
  const f = await fixture('1.21.1', manager)
  room.projectPath = f.project.path
  await fs.mkdir(server.modClientSnapshot(), { recursive: true })
  server.modClientSnapshot.mockClear()
  const players = new PlayerTestService({ currentProject: () => f.project, background: f.service, server: manager, headless: vi.fn(), javaPreferences: async () => ({ game: '', build: '', tools: '' }) })
  const test = new DualClientTest(manager(), players)
  const input = { username: 'PlayerA', secondUsername: 'PlayerB', maxMemoryMb: 2048, width: 960, height: 600 }
  expect(() => test.start(f.project, { ...input, secondUsername: 'playera' })).toThrow('需要不同')
  expect(test.start(f.project, input)).toMatchObject({ active: true })
  try {
    f.ready()
    await vi.waitFor(() => expect(test.getState().message).toContain('PlayerA、PlayerB 已加入'))
    expect(server.start).toHaveBeenCalledTimes(alreadyRunning ? 0 : 1)
    for (const username of ['PlayerA', 'PlayerB']) {
      expect(f.runtime.launch).toHaveBeenCalledWith(expect.objectContaining({ username, backgroundControl: true, server: { ip: '127.0.0.1', port: 25565 } }), expect.anything())
      expect(server.waitForTestPlayer).toHaveBeenCalledWith(username, 'shared-room', expect.anything(), 0)
    }
    expect(f.transport.ownership.mock.calls).toEqual([['human'], ['human']])
  } finally {
    expect(await test.stop()).toMatchObject({ active: false })
  }
  expect(server.stop).toHaveBeenCalledTimes(alreadyRunning ? 0 : 1)
  expect(f.runtime.stop).toHaveBeenCalledTimes(2)
})

it('starts with the synchronized project Mod when the build returns a JAR in build/libs', async () => {
  const f = await fixture()
  const started = await f.service.execute(f.project, 'session', { operation: 'start', mode: 'rendered' }) as { sessionId: string }
  f.ready()
  const state = await f.service.execute(f.project, 'session', { operation: 'state', sessionId: started.sessionId, waitSeconds: 2 })
  expect(state).toMatchObject({ ready: true })
  const game = path.join(f.project.path, '.modmind/player-tests', started.sessionId, 'game')
  expect(await fs.readFile(path.join(game, 'mods/modmind-current-project.jar'), 'utf8')).toBe('current build')
  expect(f.runtime.launch).toHaveBeenCalledOnce()
})

it('does not use control-Mod catalogs to gate existing Java versions/loaders', async () => {
  const f = await fixture()
  expect(await f.service.execute(f.project, 'session', { operation: 'capabilities' })).toMatchObject({ supported: true, backend: 'background-agent', requiresControlMod: false })
  const start = await f.service.execute(f.project, 'session', { operation: 'start', mode: 'rendered', withoutProjectMod: true }) as { sessionId: string; ready: boolean }
  expect(start.ready).toBe(false)
  await vi.waitFor(() => expect(f.runtime.launch).toHaveBeenCalled())
  expect(f.build).not.toHaveBeenCalled(); f.ready()
  const state = await f.service.execute(f.project, 'session', { operation: 'state', sessionId: start.sessionId, waitSeconds: 1 })
  expect(state).toMatchObject({ ready: true, ownership: 'ai' })
  const capture = await f.service.execute(f.project, 'capture', { sessionId: start.sessionId }) as { captures: Array<{ dataUrl: string }> }
  expect(capture.captures[0].dataUrl).toMatch(/^data:image\/png;base64,/)
  await expect(f.service.execute(f.project, 'action', { sessionId: 'wrong', operation: 'key', key: 'W' })).rejects.toThrow('过期')
})

it('exposes startup logs before the bridge connects and preserves the loader error after exit', async () => {
  const f = await fixture()
  const router = new PlayerTestService({ currentProject: () => f.project, background: f.service, server: vi.fn(), headless: vi.fn(), javaPreferences: async () => ({ game: '', build: '', tools: '' }) })
  const start = await router.execute(f.project, 'session', { operation: 'start', mode: 'rendered', withoutProjectMod: true }) as { sessionId: string }
  await vi.waitFor(() => expect(f.transport.waitUntilReady).toHaveBeenCalled())
  const directory = path.join(f.project.path, '.modmind/player-tests', start.sessionId, 'game')
  const actual = gameDirectoryForLaunch(directory, true)
  await fs.writeFile(path.join(actual, 'launcher-console.log'), 'Starting client')
  const logs = (after?: number) => router.execute(f.project, 'observe', { operation: 'logs', sessionId: start.sessionId, ...(after === undefined ? {} : { after }) }, new AbortController().signal) as Promise<{ logs: { cursor: number; text: string } }>
  const launcher = await logs()
  expect(launcher).toMatchObject({ logs: { source: 'launcher-console.log', text: 'Starting client' } })
  expect(await logs(launcher.logs.cursor)).toMatchObject({ logs: { text: '' } })
  await fs.mkdir(path.join(actual, 'logs'), { recursive: true })
  await fs.writeFile(path.join(actual, 'logs/latest.log'), 'Incompatible mods found!\nTerralith 2.6.2 requires Lithostitched >=1.7.7, installed 1.2.5a')
  const end = await router.execute(f.project, 'session', { operation: 'state', sessionId: start.sessionId, waitSeconds: 5 })
  expect(end).toMatchObject({ status: 'failed', ready: false, error: expect.stringContaining('installed 1.2.5a') })
  const game = await logs(launcher.logs.cursor)
  expect(game).toMatchObject({ logs: { source: 'logs/latest.log', text: expect.stringContaining('Incompatible mods found!') } })
  expect(await logs(game.logs.cursor)).toMatchObject({ logs: { text: '' } })
})

it('cancels preparation, deduplicates concurrent starts, and prevents stale project actions', async () => {
  const f = await fixture(), input = { operation: 'start', mode: 'rendered', withoutProjectMod: true }, owner = new AbortController()
  const start = await f.service.execute(f.project, 'session', input, owner.signal) as { sessionId: string }
  expect(await f.service.execute(f.project, 'session', input, owner.signal)).toMatchObject({ sessionId: start.sessionId })
  const other = new AbortController()
  await expect(f.service.execute(f.project, 'session', { ...input, username: 'PlayerB' }, other.signal)).rejects.toThrow('其他会话')
  await expect(f.service.execute(f.project, 'session', { operation: 'stop', sessionId: start.sessionId }, other.signal)).rejects.toThrow('其他任务')
  await f.service.stopForSignal(other.signal)
  expect(f.runtime.stop).not.toHaveBeenCalled()
  await expect(f.service.execute(f.project, 'session', { ...input, width: 900 }, owner.signal)).rejects.toThrow('不同输入')
  await f.service.execute(f.project, 'session', { operation: 'stop', sessionId: start.sessionId }); await f.service.stop()
  expect(f.runtime.stop).toHaveBeenCalledOnce()
  f.setProject({ ...f.project, path: f.project.path + '-different' })
  await expect(f.service.execute(f.project, 'capture', { sessionId: start.sessionId })).rejects.toThrow('当前项目')
})

it('routes rendered tests to the bundled backend while keeping explicit legacy/headless routes', async () => {
  const f = await fixture(); const legacy = { execute: vi.fn(async () => 'legacy'), isBusy: () => false }
  const router = new PlayerTestService({ currentProject: () => f.project, background: f.service, native: legacy as never, server: vi.fn(), headless: vi.fn(), javaPreferences: async () => ({ game: '', build: '', tools: '' }) })
  expect(await router.execute(f.project, 'session', { operation: 'capabilities' })).toMatchObject({ backend: 'background-agent' })
  expect(await router.execute(f.project, 'session', { operation: 'start', backend: 'legacy', mode: 'rendered' })).toBe('legacy')
  const started = await router.execute(f.project, 'session', { operation: 'start', mode: 'rendered', withoutProjectMod: true })
  expect(started).toHaveProperty('sessionId')
  await expect(router.execute(f.project, 'session', { operation: 'start', backend: 'legacy', mode: 'rendered' })).rejects.toThrow('更换后端')
  await f.service.stop()
})

it('stops the owned instance on project switch and leaves user files untouched', async () => {
  const f = await fixture(); await fs.writeFile(path.join(f.project.path, 'options.txt'), 'USER FILE')
  const start = await f.service.execute(f.project, 'session', { operation: 'start', mode: 'rendered', withoutProjectMod: true }) as { sessionId: string }
  f.ready(); await f.service.execute(f.project, 'session', { operation: 'state', sessionId: start.sessionId, waitSeconds: 1 })
  await f.service.projectChanged(f.project.path + '-new')
  expect(f.runtime.stop).toHaveBeenCalledOnce()
  expect(await fs.readFile(path.join(f.project.path, 'options.txt'), 'utf8')).toBe('USER FILE')
})
