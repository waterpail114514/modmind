import { afterEach, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createCloudFixture } from './__fixtures__/cloudStorage'
import { LinkCloudStorage } from './linkCloudStorage'
import { LinkObjects, STORAGE_LIMIT } from './linkObjects'
import { projectVersion } from './linkProjectFiles'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import type { ProjectInfo } from '../shared/types'
import { cloudSpace } from '../shared/cloudStorage'

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir(), getVersion: () => 'test', isPackaged: false } }))
const roots: string[] = [], fixtures: Awaited<ReturnType<typeof createCloudFixture>>[] = [], bridges: ModMindBridge[] = [], children: ChildProcessWithoutNullStreams[] = []
afterEach(async () => { children.splice(0).forEach(child => child.kill()); await Promise.all(bridges.splice(0).map(bridge => bridge.stop())); await Promise.all(fixtures.splice(0).map(fixture => fixture.close())); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function setupFixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-cloud-')); roots.push(root)
  const fixture = await createCloudFixture(root); fixtures.push(fixture); return { root, fixture }
}
const spec = { kind: 'private' as const, basePeriods: 0, storageSteps: 1, downloadSteps: 0 }
it('enrolls cloud access directly and polls browser authorization without enabling a remote workbench', async () => {
  const { fixture } = await setupFixture(), cloud = fixture.unenrolled()
  expect((await cloud.overview()).deviceId).toBeUndefined()
  const open = vi.fn(async () => undefined)
  expect(await cloud.connect(open)).toMatchObject({ enrollment: { userCode: 'CLOUD-CODE' } })
  expect(open).toHaveBeenCalledWith(fixture.origin + '/auth/link')
  fixture.state.enrollmentConfirmed = true
  expect(await cloud.overview()).toMatchObject({ deviceId: 'cloud-desktop', balanceCents: 300 })
})
async function projectAt(root: string): Promise<ProjectInfo> {
  const project = { path: path.join(root, 'project'), projectId: 'sample-project', kind: 'mod', name: '云端示例', namespace: 'cloud_sample', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '2026-11-13T00:00:00Z' } as ProjectInfo
  await fs.mkdir(project.path, { recursive: true }); await fs.writeFile(path.join(project.path, 'modmind.project.json'), JSON.stringify(project)); await fs.writeFile(path.join(project.path, 'Example.java'), 'class Example { /* 手机与电脑 */ }')
  return project
}
it('normalizes current and legacy usage fields, preserves partial results and reads current prices', async () => {
  const { fixture } = await setupFixture(), { cloud } = await fixture.client('desktop')
  expect(await cloud.overview()).toMatchObject({ balanceCents: 300, ordersEnabled: true, spaces: [{ totalBytes: 419430400, usedBytes: 16777216, reservedBytes: 0, remainingDownloadBytes: 1073741824 }, { totalBytes: 209715200, usedBytes: 9715000, reservedBytes: 200 }] })
  fixture.state.spacesUnavailable = true
  const partial = await cloud.overview()
  expect(partial).toMatchObject({ balanceCents: 300, errors: ['空间用量读取失败，请重试'] })
  expect(partial.spaces).toBeUndefined()
  expect(await cloud.prices()).toMatchObject({ storageSteps: 1000 })
  fixture.state.storageCents = 2000
  expect(await cloud.prices()).toMatchObject({ storageSteps: 2000 })
})
it('separates pending uploads from stored bytes and prefers the explicit pending amount', () => {
  const usage = { confirmedStoredBytes: '80', reservedBytes: '100' }
  expect(cloudSpace({ usage })).toMatchObject({ usedBytes: 80, reservedBytes: 20 })
  expect(cloudSpace({ usage: { ...usage, pendingBytes: '0' } })).toMatchObject({ usedBytes: 80, reservedBytes: 0 })
  expect(cloudSpace({ storageUsedBytes: '90', reservedBytes: '5' })).toMatchObject({ usedBytes: 90, reservedBytes: 5 })
})
it('recovers an uncertain quote with its original idempotency key after restart and isolates device/account keys', async () => {
  const { root, fixture } = await setupFixture(), { api, cloud } = await fixture.client('desktop')
  fixture.state.quoteFailureOnce = true
  await expect(cloud.quote(spec)).rejects.toMatchObject({ retryable: true })
  expect((await cloud.overview()).pendingOrder).toBe(true)
  await expect(cloud.quote({ ...spec, storageSteps: 2 })).rejects.toMatchObject({ code: 'ORDER_PENDING' })
  const restarted = new LinkCloudStorage(api, path.join(root, 'cloud')), order = await restarted.quote()
  expect(order).toMatchObject({ totalCents: 1000 }); expect(fixture.state.quotes).toBe(1)
  expect(fixture.state.quoteAttempts[0]).toBe(fixture.state.quoteAttempts[1])
  expect(await restarted.confirmationUrl(order.id)).toBe(fixture.origin + '/auth/storage?orderId=order-1')
  const stored = [...fixture.orders.values()][0]; stored.quoteExpiresAt = new Date(Date.now() - 1000).toISOString()
  await expect(restarted.confirmationUrl(order.id)).rejects.toMatchObject({ code: 'QUOTE_EXPIRED' })
  const key = randomBytes(32).toString('base64url'); await cloud.rememberKey('sample-project', key)
  expect(await restarted.recoveryKey('sample-project')).toBe(key)
  for (const file of await fs.readdir(path.join(root, 'cloud'))) expect((await fs.readFile(path.join(root, 'cloud', file))).includes(Buffer.from(key))).toBe(false)
  const other = await fixture.client('other-device', 'other-account')
  expect((await other.cloud.overview()).pendingOrder).toBe(false)
  await expect(other.cloud.recoveryKey('sample-project')).rejects.toMatchObject({ code: 'RECOVERY_KEY_REQUIRED' })
})
it('rejects invalid specifications, off-site confirmation links, revoked access and disabled purchases', async () => {
  const { fixture } = await setupFixture(), { cloud } = await fixture.client('desktop')
  await expect(cloud.quote({ ...spec, storageSteps: 1.5 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  fixture.state.confirmPath = 'https://evil.example/auth/storage'
  await expect(cloud.quote(spec)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  fixture.state.ordersEnabled = false
  await expect(cloud.quote()).rejects.toMatchObject({ code: 'ORDERS_DISABLED' })
  fixture.state.revoked = true
  await expect(cloud.orders()).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
  expect(await cloud.overview()).toMatchObject({ errors: ['云空间授权已失效，请重新连接账号'] })
  expect(cloud.api.identity).toBeUndefined()
})

it('requires a base period for first purchases, reactivation and expansion after write expiry', async () => {
  const { fixture } = await setupFixture(), { cloud } = await fixture.client('desktop')
  fixture.state.missingSpaces = true
  const downloadOnly = { ...spec, storageSteps: 0, downloadSteps: 1 }
  await expect(cloud.quote(downloadOnly)).rejects.toMatchObject({ code: 'BASE_PERIOD_REQUIRED' })
  expect(fixture.state.quoteAttempts).toHaveLength(0)
  await expect(cloud.quote({ ...downloadOnly, basePeriods: 1 })).resolves.toMatchObject({ totalCents: 150 })

  fixture.state.missingSpaces = false
  fixture.state.spaceExpiresAt = new Date(Date.now() - 1000).toISOString()
  await expect(cloud.quote(spec)).rejects.toMatchObject({ code: 'BASE_PERIOD_REQUIRED' })
  await expect(cloud.quote(downloadOnly)).resolves.toMatchObject({ totalCents: 50 })
  fixture.state.spaceRetrieveUntil = fixture.state.spaceExpiresAt
  await expect(cloud.quote(downloadOnly)).rejects.toMatchObject({ code: 'BASE_PERIOD_REQUIRED' })
  expect(fixture.state.quoteAttempts).toHaveLength(2)
})

it('sends at most ten download steps and rejects an obsolete pending quote before posting', async () => {
  const { root, fixture } = await setupFixture(), { api, cloud } = await fixture.client('desktop')
  await expect(cloud.quote({ ...spec, downloadSteps: 10 })).resolves.toMatchObject({ totalCents: 1500 })
  await expect(cloud.quote({ ...spec, downloadSteps: 11 })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  const folder = path.join(root, 'cloud'), [file] = await fs.readdir(folder)
  await fs.writeFile(path.join(folder, file), api.seal.encrypt(JSON.stringify({ pending: { key: 'previous-quote-key', spec: { ...spec, downloadSteps: 100 } } })))
  await expect(cloud.quote()).rejects.toMatchObject({ code: 'INVALID_INPUT' })
  expect((await cloud.overview()).pendingOrder).toBe(false)
  expect(fixture.state.quoteAttempts).toHaveLength(1)
  expect((await cloud.orders()).items).toHaveLength(1)
})

async function poll(service: Awaited<ReturnType<Awaited<ReturnType<typeof createCloudFixture>>['workspace']>>['service'], project: ProjectInfo, task: any) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const state: any = await service.query(project, { operation: 'task', taskId: task.id })
    if (!['running', 'cancelling'].includes(state.status)) return state
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('Cloud task fixture timed out')
}
it('uploads real encrypted blocks and restores across two clients without changing the original project', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), desktop = await fixture.workspace('desktop', project), phone = await fixture.workspace('phone', project)
  const key = randomBytes(32).toString('base64url'); await desktop.cloud.rememberKey(project.projectId!, key); await phone.cloud.rememberKey(project.projectId!, key)
  const revision = (await projectVersion(project.path)).revision
  const backup = await poll(desktop.service, project, await desktop.service.manage(project, { operation: 'backup', expectedRevision: revision, kind: 'private' }))
  expect(backup.status).toBe('succeeded'); expect(fixture.state.uploads).toBeGreaterThan(0)
  await desktop.cloud.rememberKey(project.projectId!, randomBytes(32).toString('base64url'), 'a-newer-version')
  expect(await desktop.cloud.recoveryKey(project.projectId!, backup.result.id)).toBe(key)
  expect([...fixture.blobs.values()][0].subarray(0, 4).toString()).toBe('MML1')
  const result = await poll(phone.service, project, await phone.service.manage(project, { operation: 'restore', expectedRevision: revision, versionId: backup.result.id }))
  expect(result.status).toBe('succeeded'); expect(result.result.projectId).not.toBe(project.projectId)
  const restored = phone.projects.find(item => item.projectId === result.result.projectId)!
  expect(await fs.readFile(path.join(restored.path, 'Example.java'), 'utf8')).toBe(await fs.readFile(path.join(project.path, 'Example.java'), 'utf8'))
  expect((await projectVersion(project.path)).revision).toBe(revision)
  await expect(desktop.service.manage(project, { operation: 'backup', expectedRevision: 'sha256-' + '0'.repeat(64), kind: 'private' })).rejects.toMatchObject({ code: 'REVISION_MISMATCH' })
  fixture.versions.set('other-project', { ...[...fixture.versions.values()][0], id: 'other-project', projectId: 'some-other-project' })
  await expect(desktop.service.manage(project, { operation: 'restore', expectedRevision: revision, versionId: 'other-project' })).rejects.toMatchObject({ code: 'PROJECT_BOUNDARY' })
})
it('resumes a cloud upload after key service failure and opens it on a new device only for the same account', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root)
  const desktop = await fixture.workspace('desktop', project), fresh = await fixture.workspace('fresh', null)
  await expect(desktop.service.uploadProject(project.path)).rejects.toMatchObject({ code: 'MANAGED_RECOVERY_UNAVAILABLE' })
  expect(fixture.versions.size).toBe(0)
  fixture.state.managedRecovery = true
  fixture.state.recoveryUnavailable = true
  await expect(desktop.service.uploadProject(project.path)).rejects.toMatchObject({ code: 'RECOVERY_SERVICE_UNAVAILABLE' })
  const count = fixture.state.uploads
  const [version] = (await fresh.exchange.overview(true)).versions
  expect(version?.recoveryPending).toBe(true)
  await expect(fresh.service.openProject(version.id)).rejects.toMatchObject({ code: 'VERSION_NOT_READY' })
  fixture.state.recoveryUnavailable = false
  const uploaded = await desktop.service.uploadProject(project.path)
  expect(uploaded).toMatchObject({ state: 'uploaded', version: { id: version.id, managedRecovery: true } })
  expect(fixture.versions.size).toBe(1)
  expect(fixture.state.uploads).toBe(count)
  expect((await desktop.service.uploadProject(project.path)).state).toBe('current')
  const other = await fixture.workspace('other', null, 'other-account')
  expect((await other.exchange.overview(true)).versions).toEqual([])
  await expect(other.service.openProject(version.id)).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' })
  await expect(desktop.service.openProject(version.id)).resolves.toMatchObject({ state: 'ready', project: { path: project.path } })
  const opened = await fresh.service.openProject(version.id)
  expect(opened.state).toBe('ready')
  if (opened.state === 'ready') {
    expect(await fs.readFile(path.join(opened.project.path, 'Example.java'), 'utf8')).toContain('手机与电脑')
    expect(await fresh.service.openProject(version.id)).toMatchObject({ project: { path: opened.project.path } })
  }
})
it('migrates a legacy key only after explicit consent and does not re-upload the data', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root)
  const desktop = await fixture.workspace('desktop', project), fresh = await fixture.workspace('fresh', null)
  const key = randomBytes(32).toString('base64url')
  const packageInfo = await desktop.exchange.prepare(project.projectId!, [])
  const version = await desktop.exchange.saveStorage(packageInfo.id, 'backup', key, 14)
  await desktop.cloud.rememberKey(version.projectId, key, version.id)
  fixture.state.managedRecovery = true
  await expect(fresh.service.openProject(version.id)).resolves.toEqual({ state: 'key-required' })
  await expect(desktop.service.migrateLegacyKeys()).resolves.toMatchObject({ enabled: false, migrated: 0 })
  const uploads = fixture.state.uploads
  await expect(fresh.service.migrateLegacyKeys(true)).resolves.toMatchObject({ enabled: true, migrated: 0 })
  await expect(desktop.service.migrateLegacyKeys()).resolves.toMatchObject({ enabled: true, migrated: 1 })
  await expect(fresh.service.openProject(version.id)).resolves.toMatchObject({ state: 'ready' })
  expect(fixture.state.uploads).toBe(uploads)
})
it('restores into the selected directory on a second device and deletes only the requested cloud version', async () => {
  const { root, fixture } = await setupFixture()
  fixture.state.managedRecovery = true
  const source = await projectAt(root)
  const desktop = await fixture.workspace('desktop', source)
  const previous = (await desktop.service.uploadProject(source.path)).version
  await fs.writeFile(path.join(source.path, 'Example.java'), 'class NewBackup {}')
  const latest = (await desktop.service.uploadProject(source.path)).version
  const target = await projectAt(path.join(root, 'second-computer'))
  const duplicate = await projectAt(path.join(root, 'other-directory'))
  const fresh = await fixture.workspace('fresh', duplicate)
  fresh.projects.push(target)
  await fs.writeFile(path.join(target.path, 'Example.java'), 'class LocalDraft {}')
  await fs.writeFile(path.join(duplicate.path, 'Example.java'), 'class LeaveAlone {}')
  const preview = await fresh.exchange.restoreStorage(latest.id, undefined, undefined, undefined, undefined, target.path)
  expect(preview).toMatchObject({ canApply: true, localRevision: (await projectVersion(target.path)).revision })
  const unrelated = { ...target, projectId: 'another-project' }
  await expect(fresh.exchange.applyToProject(preview.id, preview.localRevision!, unrelated)).rejects.toMatchObject({ code: 'PROJECT_CHANGED' })
  const result = await fresh.exchange.applyToProject(preview.id, preview.localRevision!, target)
  expect(result.project).toMatchObject({ path: target.path, projectId: source.projectId })
  expect(await fs.readFile(path.join(target.path, 'Example.java'), 'utf8')).toBe('class NewBackup {}')
  expect(await fs.readFile(path.join(duplicate.path, 'Example.java'), 'utf8')).toBe('class LeaveAlone {}')
  expect(await fs.readFile(path.join(result.recovery, 'before', 'Example.java'), 'utf8')).toBe('class LocalDraft {}')
  const stranger = await fixture.workspace('stranger', null, 'other-account')
  await expect(stranger.exchange.deleteStorageVersion(latest.id)).rejects.toMatchObject({ code: 'VERSION_NOT_FOUND' })
  await fresh.exchange.deleteStorageVersion(latest.id)
  expect(fixture.versions.get(latest.id).state).toBe('deleted')
  expect(fixture.versions.get(previous.id).state).toBe('ready')
  await expect(fresh.exchange.restoreStorage(latest.id, undefined)).rejects.toMatchObject({ code: 'VERSION_NOT_READY' })
})
it('builds retry descriptors from authenticated storage blocks and rejects corrupted or unrelated bytes', async () => {
  const { root, fixture } = await setupFixture(), { api } = await fixture.client('desktop')
  const payload = path.join(root, 'bundle'), directory = path.join(root, 'blocks')
  const key = randomBytes(32), signal = new AbortController().signal, objects = new LinkObjects(api)
  await fs.writeFile(payload, randomBytes(8 * 1024 ** 2))
  const original = await objects.prepare(payload, directory, key, STORAGE_LIMIT, signal)
  expect(original).toHaveLength(2)
  await fs.writeFile(path.join(directory, 'blocks.json'), '[{"sizeBytes":1,"stale":true}]')
  expect(await objects.prepare(payload, directory, key, STORAGE_LIMIT, signal)).toEqual(original)
  await expect(objects.prepare(payload, directory, randomBytes(32), STORAGE_LIMIT, signal)).rejects.toMatchObject({ code: 'INVALID_BLOCK' })
  const block = path.join(directory, 'object-1'), bytes = await fs.readFile(block)
  bytes[bytes.length - 1] ^= 1
  await fs.writeFile(block, bytes)
  await expect(objects.prepare(payload, directory, key, STORAGE_LIMIT, signal)).rejects.toMatchObject({ code: 'INVALID_BLOCK' })
})
it('recovers the same reservation and encrypted bytes after losing the version creation response', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), { exchange } = await fixture.workspace('desktop', project)
  const pack = await exchange.prepare(project.projectId!, []), key = randomBytes(32).toString('base64url')
  fixture.state.loseCreateResponseOnce = true
  await expect(exchange.saveStorage(pack.id, 'private', key)).rejects.toMatchObject({ retryable: true })
  await expect(exchange.saveStorage(pack.id, 'private', key)).resolves.toMatchObject({ status: 'ready' })
  expect(fixture.state.versionKeys).toHaveLength(2)
  expect(new Set(fixture.state.versionKeys).size).toBe(1)
  expect(fixture.versions.size).toBe(1)
})
it('releases a rejected backup request and confirms signed uploads after a 412', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), { exchange } = await fixture.workspace('desktop', project)
  const pack = await exchange.prepare(project.projectId!, [])
  fixture.state.rejectedVersionOnce = true
  await expect(exchange.saveStorage(pack.id, 'backup', randomBytes(32).toString('base64url'), 7)).rejects.toThrow('云端拒绝创建备份版本')
  expect(fixture.state.uploads).toBe(0)
  fixture.state.putStatus = 412
  fixture.state.holdConfirmation = true
  const key = randomBytes(32).toString('base64url')
  await expect(exchange.saveStorage(pack.id, 'backup', key, 14)).rejects.toMatchObject({ code: 'UPLOAD_UNCONFIRMED', retryable: true })
  const [version] = fixture.versions.values()
  version.state = 'ready'
  expect(await exchange.saveStorage(pack.id, 'backup', key, 14)).toMatchObject({ id: version.id, status: 'ready' })
  expect(new Set(fixture.state.versionKeys).size).toBe(2)
  expect(fixture.state.uploads).toBe(1)
  expect(fixture.versions.size).toBe(1)
})
it('retries the original prepared upload with the same cloud version after a transient failure', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), workspace = await fixture.workspace('desktop', project)
  await workspace.cloud.rememberKey(project.projectId!, randomBytes(32).toString('base64url'))
  fixture.state.uploadFailureOnce = true
  const revision = (await projectVersion(project.path)).revision
  const task: any = await workspace.service.manage(project, { operation: 'backup', expectedRevision: revision, kind: 'private' })
  expect(await poll(workspace.service, project, task)).toMatchObject({ status: 'failed', errorCode: 'UPLOAD_UNAVAILABLE', retryable: true })
  const retried = await workspace.service.manage(project, { operation: 'retry', taskId: task.id, expectedRevision: revision })
  expect(await poll(workspace.service, project, retried)).toMatchObject({ status: 'succeeded' })
  expect(fixture.versions.size).toBe(1)
})
it('cancels an in-progress project backup and does not expose the task to a different account', async () => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), workspace = await fixture.workspace('desktop', project)
  await workspace.cloud.rememberKey(project.projectId!, randomBytes(32).toString('base64url'))
  const task: any = await workspace.service.manage(project, { operation: 'backup', expectedRevision: (await projectVersion(project.path)).revision, kind: 'private' })
  expect(await workspace.service.manage(project, { operation: 'cancel', taskId: task.id })).toMatchObject({ status: 'cancelling' })
  expect((await poll(workspace.service, project, task)).status).toBe('cancelled')
  await workspace.api.disconnect()
  await expect(workspace.service.query(project, { operation: 'task', taskId: task.id })).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' })
})

function rpc(child: ChildProcessWithoutNullStreams, request: object): Promise<any> {
  return new Promise((resolve, reject) => {
    let output = ''; const timer = setTimeout(() => { cleanup(); reject(new Error('MCP RPC timeout')) }, 10000)
    const cleanup = () => { clearTimeout(timer); child.stdout.off('data', data) }
    const data = (chunk: Buffer) => { output += chunk; if (!output.includes('\n')) return; cleanup(); resolve(JSON.parse(output.split('\n')[0])) }
    child.stdout.on('data', data); child.stdin.write(JSON.stringify(request) + '\n')
  })
}
it.each([false, true])('discovers and invokes managed cloud backup through the real MCP transport, with project and read-only gates (standalone=%s)', async standalone => {
  const { root, fixture } = await setupFixture(), project = await projectAt(root), workspace = await fixture.workspace('desktop', project)
  fixture.state.managedRecovery = true
  const handlers = { cloudQuery: (input: Record<string, unknown>) => workspace.service.query(project, input), cloudProject: (input: Record<string, unknown>) => workspace.service.manage(project, input),
    projectInfo: {}, reviewAction: vi.fn(async () => ({ approved: true, complete: true, risk: 'low' as const, feedback: '', dangerousOperations: [] })), setIntent: async () => ({}), applyEdits: async () => ({}), updateTodo: async () => ({}), mappingsSearch: async () => ({}), mappingsClass: async () => ({}), dependencySearch: async () => ({}), dependencyInstall: async () => ({}), contentValidate: async () => ({}), testMatrix: async () => ({}), releasePreflight: async () => ({}), build: async () => ({}), testMinecraft: async () => ({}), blockbenchActions: async () => ({}), runtimeState: async () => ({}) } as ExternalAgentBridgeHandlers
  async function connect(readOnly = false) {
    const bridge = new ModMindBridge(project, handlers, 'test', undefined, readOnly); bridges.push(bridge)
    const config = await bridge.start(); await bridge.writeMcpConfig(config.mcpConfigPath)
    const runtime = JSON.parse(await fs.readFile(config.mcpConfigPath, 'utf8')).mcpServers.modmind
    const child = spawn(runtime.command, standalone ? [path.resolve('modmind-mcp-open-source/src/mcp-server.mjs')] : runtime.args, { env: { ...process.env, ...runtime.env, MODMIND_BRIDGE_CONFIG: path.join(path.dirname(config.mcpConfigPath), 'bridge.json') }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); children.push(child)
    let id = 0
    return (method: string, params: object = {}) => rpc(child, { jsonrpc: '2.0', id: ++id, method, params })
  }
  const call = await connect(), listing = await call('tools/list')
  expect(listing.result.tools.find((tool: any) => tool.name === 'modmind_cloud_query').annotations.openWorldHint).toBe(true)
  const invoke = async (name: string, args: object) => JSON.parse((await call('tools/call', { name, arguments: args })).result.content[0].text)
  const summary = await invoke('modmind_cloud_query', { operation: 'overview' })
  const task = await invoke('modmind_cloud_project', { operation: 'backup', kind: 'backup', expectedRevision: summary.revision })
  const result = await poll(workspace.service, project, task)
  expect(result).toMatchObject({ status: 'succeeded', result: { managedRecovery: true } })
  expect((await invoke('modmind_cloud_query', { operation: 'versions' })).items).toHaveLength(1)
  const restore = await invoke('modmind_cloud_project', { operation: 'restore', versionId: result.result.id, expectedRevision: summary.revision })
  expect(await poll(workspace.service, project, restore)).toMatchObject({ status: 'succeeded', result: { sourceVersionId: result.result.id } })
  expect(handlers.reviewAction).toHaveBeenCalled()
  const readonly = await connect(true)
  const denied = await readonly('tools/call', { name: 'modmind_cloud_project', arguments: { operation: 'backup', kind: 'private', expectedRevision: summary.revision } })
  expect(denied.result.isError).toBe(true)
  const invalid = await call('tools/call', { name: 'modmind_cloud_project', arguments: { operation: 'backup', kind: 'private', expectedRevision: summary.revision, recoveryKey: 'secret' } })
  expect(invalid.result.isError).toBe(true)
  const otherProject = { ...project, path: path.join(root, 'another-project') }
  await expect(workspace.service.query(otherProject, { operation: 'task', taskId: task.id })).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' })
})
