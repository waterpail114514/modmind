import { afterEach, describe, expect, it } from 'vitest'
import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { CommunityService } from './communityService'
import { createStoredZip } from './bedrockAddon'
import { inspectCommunityPackage } from './communityPackage'
import { FeaturePluginService, importLocalFeaturePlugin, prepareFeaturePlugin } from './featurePluginService'
import { PluginService } from './pluginService'
import type { CommunityWork } from '../shared/community'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import { communityCatalog, communityTools, invokeCommunityTool, type CommunityToolHost } from './communityTools'
import type { ProjectInfo } from '../shared/types'
import { LinkError } from './linkApi'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }))) })
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
export function communityArchive(kind: 'native' | 'legacy' | 'api1' = 'native', version = '1.0.0'): Buffer {
  if (kind === 'legacy') return createStoredZip([{ name: 'plugin.json', data: Buffer.from(JSON.stringify({ id: 'community-example', name: '旧功能', version, description: '说明', permissions: [], panel: { entry: 'index.html' } })) }, { name: 'index.html', data: Buffer.from('<p>旧功能</p>') }])
  const files = new Map([['main.cjs', Buffer.from('exports.activate=()=>({hello:()=>"ready"})')], ['renderer.js', Buffer.from('/* no execution during inspection */')], ['renderer.css', Buffer.from('')]])
  files.set('manifest.json', Buffer.from(JSON.stringify({ format: 'modmind-feature', apiVersion: kind === 'api1' ? 1 : 2, hostVersion: '1.5.0-plugintest', id: 'community-example', name: '社区功能', version, main: 'main.cjs', renderer: 'renderer.js', style: 'renderer.css', files: Object.fromEntries([...files].map(([name,bytes]) => [name,sha(bytes)])) })))
  return createStoredZip([...files].map(([name,data]) => ({ name,data })))
}
export async function communityFixture(kind: 'native' | 'legacy' = 'native') {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-community-')); roots.push(root)
  const bytes = communityArchive(kind), archive = path.join(root, 'example.mmfeature'); await fs.writeFile(archive, bytes)
  const work: CommunityWork = { id: 'work-1', name: '社区功能', category: 'PLUGIN', summary: '简介', description: '完整说明', reviewStatus: 'VERIFIED', marketStatus: 'ACTIVE', frozenUntil: null, author: { id: 'account-1', username: '作者' }, latestVersion: { id: 'version-1', version: '1.0.0', fileName: 'example.zip', sizeBytes: String(bytes.length), sha256: sha(bytes) }, canDownload: true, ownedByMe: true }
  const calls: { route: string; options: any }[] = [], transfers: { url: string; options: RequestInit }[] = []
  let owner = 'account-1', storageBytes: Buffer | string = bytes, termsAccepted = true, termsVersion = 'current', failPublish = false, failPut = false
  let installed = false
  const api = {
    origin: 'https://community.test',
    async initialize() {}, get identity() { return owner ? { accountId: owner, deviceId: 'device-1' } : undefined },
    async communityRequest<T>(route: string, options: any = {}): Promise<T> {
      calls.push({ route, options })
      if (route === '/') return { protocolVersion: 1, termsVersion, termsAccepted, canUpload: true, maxFileBytes: 524288000, user: { id: owner, username: '作者' } } as T
      if (route === '/terms') { if (options.method === 'POST') termsAccepted = true; return { version: termsVersion, accepted: termsAccepted, sections: [{ title: '协议', text: '完整条款' }] } as T }
      if (route.startsWith('/works?')) return { items: [work], nextCursor: null } as T
      if (route === '/uploads') return { objectKey: 'private/object-1', fileName: 'example.zip', uploadUrl: 'https://storage.test/put?secret=signed', headers: { 'Content-Type': 'application/zip', 'If-None-Match': '*', 'x-amz-acl': 'private' } } as T
      if (options.method === 'POST') { if (failPublish) { failPublish = false; throw new Error('publication response lost') } return (route === '/works' ? { plugin: { id: work.id } } : { id: 'version-2' }) as T }
      if (route.includes('/download?')) { if (!work.canDownload) throw new Error('未认证'); return { workId: work.id, versionId: work.latestVersion!.id, version: work.latestVersion!.version, sizeBytes: work.latestVersion!.sizeBytes, sha256: work.latestVersion!.sha256, url: 'https://storage.test/get?secret=signed' } as T }
      return { work } as T
    }
  }
  const service = new CommunityService(api, path.join(root, 'cache'), '2.0.0-preview.2', {
    changed() {}, installed: () => installed,
    async install(file, download, assertCurrent) {
      assertCurrent()
      const directory = path.join(root, 'installed')
      if (download.kind === 'legacy') {
        const manager = new PluginService({ globalDirectory: directory, projectRoot: () => null })
        const preview = await manager.previewZipImport(file, 'global')
        try { await manager.confirmImport(preview.stagedDirectory, 'global') }
        finally { await manager.cancelImport(preview.stagedDirectory); manager.close() }
      } else {
        const manager = new FeaturePluginService(directory, { requireFrom: path.resolve('package.json'), capabilities: {}, options: () => ({}), busy: () => false, changed() {} })
        await manager.initialize()
        await importLocalFeaturePlugin(manager, await prepareFeaturePlugin(file))
      }
      installed = true
      return true
    }
  }, async (url, options = {}) => {
    transfers.push({ url: String(url), options })
    if (options.method === 'PUT') { if (failPut) { failPut = false; throw new Error('lost PUT response') } for await (const _chunk of options.body as any) { /* consume the actual file stream */ } return new Response(null, { status: 200 }) }
    return new Response(typeof storageBytes === 'string' ? Readable.toWeb(createReadStream(storageBytes)) as ReadableStream<Uint8Array> : new Uint8Array(storageBytes))
  })
  return { root, archive, bytes, service, api, work, calls, transfers,
    owner: (value: string) => { owner = value }, storage: (value: Buffer | string) => { storageBytes = value }, terms: (value: boolean, version = 'current') => { termsAccepted = value; termsVersion = version },
    losePublish: () => { failPublish = true }, losePut: () => { failPut = true } }
}
const draft = { name: '社区功能', summary: '简介', description: '完整说明', version: '1.0.0' }
describe('community transfers and format compatibility', () => {
  it('resolves work cover URLs from list and detail responses against the community site', async () => {
    const f = await communityFixture()
    f.work.imageUrl = '/community/covers/地图.png'
    expect((await f.service.list({ category: 'PLUGIN' })).items[0].imageUrl).toBe(new URL(f.work.imageUrl, f.api.origin).href)
    f.work.imageUrl = 'https://cdn.test/cover.webp?revision=2'
    expect((await f.service.detail(f.work.id)).imageUrl).toBe(f.work.imageUrl)
    f.work.imageUrl = 'file:///cover.png'
    expect((await f.service.detail(f.work.id)).imageUrl).toBeNull()
  })
  it('downloads, verifies and installs a real API 2 package without sending site credentials to storage', async () => {
    const f = await communityFixture(), download = await f.service.download(f.work.id)
    expect(download).toMatchObject({ kind: 'feature', packageId: 'community-example', bytes: f.bytes.length })
    expect(f.transfers[0].options).toMatchObject({ credentials: 'omit', redirect: 'error' })
    expect(f.transfers[0].options.headers).toBeUndefined()
    expect(JSON.stringify(download)).not.toContain('signed')
    expect(await f.service.install(download.downloadId)).toMatchObject({ status: 'installed' })
    expect((await f.service.detail(f.work.id)).installation).toMatchObject({ versionId: 'version-1', packageId: 'community-example' })
    expect(await fs.readFile(path.join(f.root,'installed/community-example/main.cjs'),'utf8')).toContain('hello')
  })
  it('reads installed extension origins offline and clears them after replacement by a local file', async () => {
    const f = await communityFixture()
    const download = await f.service.download(f.work.id)
    const result = await f.service.install(download.downloadId)
    if (result.status !== 'installed') throw Error('Fixture installation cancelled')
    f.owner('')
    expect(await f.service.installedExtensions()).toEqual([result.installation])
    await f.service.forgetInstallation(result.installation.packageId, 'legacy')
    expect(await f.service.installedExtensions()).toHaveLength(1)
    await f.service.forgetInstallation(result.installation.packageId, 'feature')
    expect(await f.service.installedExtensions()).toEqual([])
  })
  it('detects legacy plugin.json archives and keeps the old format intact', async () => {
    const f = await communityFixture('legacy'), download = await f.service.download(f.work.id)
    expect(download.kind).toBe('legacy'); expect(await fs.readFile((await f.service.downloaded(download.downloadId)).file)).toEqual(f.bytes)
  })
  it('rejects API 1 native packages and unsafe ZIP paths', async () => {
    const f = await communityFixture()
    await fs.writeFile(f.archive, communityArchive('api1')); await expect(inspectCommunityPackage(f.archive)).rejects.toThrow('接口或版本不兼容')
    await fs.writeFile(f.archive, createStoredZip([{ name: '../plugin.json', data: Buffer.from('{}') }]))
    await expect(inspectCommunityPackage(f.archive)).rejects.toThrow()
  })
  it('rejects tampering, short downloads and declared oversized content before installation', async () => {
    const f = await communityFixture(); f.storage(Buffer.alloc(f.bytes.length)); await expect(f.service.download(f.work.id)).rejects.toThrow('校验失败')
    f.storage(f.bytes.subarray(0,10)); await expect(f.service.download(f.work.id)).rejects.toThrow('校验失败')
    f.calls.length = 0
    f.work.latestVersion!.sizeBytes = String(501 * 1024 * 1024)
    await expect(f.service.download(f.work.id)).rejects.toThrow('500 MiB 上限')
    expect(f.calls.map(call => call.route)).toEqual(['/works/work-1'])
    f.work.category = 'MODPACK'
    await expect(f.service.download(f.work.id)).rejects.toThrow('作品包超过当前客户端的 500 MiB 上限（501.00 MiB）')
  })
  it.each(['native','legacy'] as const)('downloads, verifies and installs a large %s extension', async kind => {
    const f = await communityFixture(kind)
    const assetName = 'assets/library.bin'
    const asset = path.join(f.root, 'library.bin')
    const assetBytes = Math.round(255.48 * 1024 ** 2)
    await fs.writeFile(asset, '')
    await fs.truncate(asset, assetBytes)
    const hashFile = async (file: string) => {
      const hash = createHash('sha256')
      for await (const chunk of createReadStream(file)) hash.update(chunk)
      return hash.digest('hex')
    }
    const zip = new ZipFile()
    if (kind === 'native') {
      const { files, manifest } = await prepareFeaturePlugin(f.archive)
      manifest.files[assetName] = await hashFile(asset)
      files.set('manifest.json', Buffer.from(JSON.stringify(manifest)))
      for (const [name, data] of files) zip.addBuffer(data, name)
    } else {
      zip.addBuffer(Buffer.from(JSON.stringify({ id:'community-example', name:'素材库', description:'测试素材', version:'1.0.0', permissions:[], panel:{entry:'index.html'} })), 'plugin.json')
      zip.addBuffer(Buffer.from('<p>素材库</p>'), 'index.html')
    }
    zip.addFile(asset, assetName, { compress:false })
    const writing = pipeline(zip.outputStream, createWriteStream(f.archive))
    zip.end()
    await writing
    const bytes = (await fs.stat(f.archive)).size
    f.work.latestVersion = { ...f.work.latestVersion!, sizeBytes:String(bytes), sha256:await hashFile(f.archive) }
    f.storage(f.archive)
    const download = await f.service.download(f.work.id)
    expect(download.bytes).toBe(bytes)
    expect(download.unpackedBytes).toBeGreaterThan(assetBytes)
    expect((await f.service.install(download.downloadId)).status).toBe('installed')
    expect((await fs.stat(path.join(f.root,'installed/community-example',assetName))).size).toBe(assetBytes)
  }, 60000)
  it('rechecks certification before installing and does not reuse a download from a different account', async () => {
    const f = await communityFixture(), download = await f.service.download(f.work.id)
    // A revoked work cannot be repaired by retrying, so it fails with the plain reason.
    f.work.canDownload = false; await expect(f.service.install(download.downloadId)).rejects.toThrow('不可安装')
    f.owner('other-account'); await expect(f.service.downloaded(download.downloadId)).rejects.toThrow('已失效')
  })
  it('pins download authorization to the actual latest version and checks client compatibility', async () => {
    const f = await communityFixture(); f.work.latestVersion!.minClientVersion = '9.0.0'
    expect((await f.service.detail(f.work.id)).clientCompatible).toBe(false)
    await expect(f.service.download(f.work.id)).rejects.toThrow('不兼容'); expect(f.transfers).toHaveLength(0)
    f.work.latestVersion!.minClientVersion = '1.0.0'; await f.service.download(f.work.id)
    expect(f.calls.some(call => call.route.endsWith('/download?versionId=version-1'))).toBe(true)
  })
  it('refreshes a moved version and requests a new grant only for the new version ID', async () => {
    const f = await communityFixture(), request = f.api.communityRequest.bind(f.api)
    const version = f.work.latestVersion!
    f.api.communityRequest = async (route, options) => {
      if (route.endsWith('/download?versionId=version-1')) {
        f.calls.push({ route, options })
        f.work.latestVersion = { ...version, id: 'version-2' }
        throw new LinkError('WORK_UPDATED', '作品已更新')
      }
      return request(route, options)
    }
    await expect(f.service.download(f.work.id)).resolves.toMatchObject({ versionId: 'version-2' })
    expect(f.calls.map(call => call.route)).toEqual([
      '/works/work-1', '/works/work-1/download?versionId=version-1',
      '/works/work-1', '/works/work-1/download?versionId=version-2'
    ])
    expect(f.transfers).toHaveLength(1)
  })
  it('refreshes unavailable works and distinguishes checksum and rate-limit grant errors', async () => {
    const f = await communityFixture(), request = f.api.communityRequest.bind(f.api)
    let failure = new LinkError('WORK_UNAVAILABLE', '作品不可用', false, 0, undefined, undefined, 404)
    f.api.communityRequest = async (route, options) => {
      if (route.includes('/download?')) throw failure
      return request(route, options)
    }
    await expect(f.service.download(f.work.id)).rejects.toThrow('当前作品暂不可下载，请稍后重试')
    expect(f.calls.filter(call => call.route === '/works/work-1')).toHaveLength(2)
    failure = new LinkError('CHECKSUM_UNAVAILABLE', '任意旧提示', false, 0, undefined, undefined, 409)
    await expect(f.service.download(f.work.id)).rejects.toThrow('文件校验信息尚未就绪')
    failure = new LinkError('RATE_LIMITED', '任意限流提示', true, 2_000, undefined, undefined, 429)
    await expect(f.service.download(f.work.id)).rejects.toThrow('社区请求频繁，请稍后重试')
    await expect(f.service.detail(f.work.id)).rejects.toThrow('社区请求频繁，请稍后重试')
    expect(f.transfers).toHaveLength(0)
  })
  it('rejects a mismatched grant before accessing signed storage', async () => {
    const f = await communityFixture(), request = f.api.communityRequest.bind(f.api)
    const wrong = { workId: 'other-work', versionId: 'other-version', version: '1.0.1', sizeBytes: '1', sha256: 'a'.repeat(64) }
    for (const [field, value] of Object.entries(wrong)) {
      f.api.communityRequest = async <T>(route: string, options?: Parameters<typeof request>[1]) => {
        const result = await request<T>(route, options)
        return route.includes('/download?') ? { ...result, [field]: value } : result
      }
      await expect(f.service.download(f.work.id)).rejects.toThrow('下载信息已变化，请重新下载')
    }
    expect(f.transfers).toHaveLength(0)
  })
  it('reports the extraction size limit independently of the downloaded ZIP size', async () => {
    const f = await communityFixture()
    const oversized = createStoredZip([{ name: 'large.bin', data: Buffer.alloc(1024) }], true)
    // Use an oversized declared extraction size without allocating a multi-megabyte fixture.
    const centralDirectoryOffset = oversized.readUInt32LE(oversized.length - 6)
    oversized.writeUInt32LE(1024 ** 3 + 1, 22)
    oversized.writeUInt32LE(1024 ** 3 + 1, centralDirectoryOffset + 24)
    f.storage(oversized)
    f.work.latestVersion = { ...f.work.latestVersion!, sizeBytes: String(oversized.length), sha256: sha(oversized) }
    await expect(f.service.download(f.work.id)).rejects.toThrow('插件包解压后超过 1 GiB')
  })
  it('uploads an immutable snapshot, preserves private PUT headers, and associates later releases', async () => {
    const f = await communityFixture(), source = await f.service.prepare(f.archive, f.root)
    await fs.writeFile(f.archive, 'edited source file')
    expect((await f.service.publish(source.sourceId, draft)).id).toBe('work-1')
    const put = f.transfers.find(transfer => transfer.options.method === 'PUT')!
    expect(put.options.headers).toEqual({ 'Content-Type':'application/zip','If-None-Match':'*','x-amz-acl':'private','Content-Length':String(f.bytes.length) })
    expect(JSON.stringify(put.options.headers)).not.toContain('Bearer')
    await fs.writeFile(f.archive, f.bytes)
    const next = await f.service.prepare(f.archive, f.root); expect(next.workId).toBe('work-1')
    await f.service.publish(next.sourceId, { ...draft, releaseNotes: '新版本' })
    expect(f.calls.some(call => call.route === '/works/work-1/versions' && call.options.body.description === draft.description)).toBe(true)
  })
  it('recovers a lost publish response using the existing object instead of reserving a second upload', async () => {
    const f = await communityFixture(), source = await f.service.prepare(f.archive, f.root); f.losePublish()
    await expect(f.service.publish(source.sourceId,draft)).rejects.toThrow('response lost')
    await f.service.publish(source.sourceId,draft)
    expect(f.calls.filter(call => call.route === '/uploads')).toHaveLength(1); expect(f.transfers.filter(call => call.options.method === 'PUT')).toHaveLength(1)
  })
  it('retries the same pending PUT after a network failure without weakening its headers', async () => {
    const f = await communityFixture(), source = await f.service.prepare(f.archive,f.root); f.losePut()
    await expect(f.service.publish(source.sourceId,draft)).rejects.toThrow('直传未完成')
    await f.service.publish(source.sourceId,draft)
    expect(f.calls.filter(call => call.route === '/uploads')).toHaveLength(1)
    expect(f.transfers.filter(call => call.options.method === 'PUT')).toHaveLength(2)
  })
  it('requires current terms and validates drafts and pagination before any upload', async () => {
    const f = await communityFixture(), source = await f.service.prepare(f.archive,f.root)
    f.terms(false); await expect(f.service.publish(source.sourceId,draft)).rejects.toThrow('同意社区协议')
    await expect(f.service.acceptTerms('old')).rejects.toThrow('已更新')
    await f.service.acceptTerms('current')
    await expect(f.service.publish(source.sourceId,{ ...draft, summary:'' })).rejects.toThrow('填写有效')
    await expect(f.service.publish(source.sourceId,{ ...draft, version:'2.0.0' })).rejects.toThrow('包内版本一致')
    await expect(f.service.list({ q:'x'.repeat(101) })).rejects.toThrow('查询参数')
    await expect(f.service.list({ limit:51 })).rejects.toThrow('查询参数')
    expect(f.calls.filter(call => call.route === '/uploads')).toHaveLength(0)
  })
  it('uses the exact plugin manifest version for publish and update and explains server rejections', async () => {
    const f = await communityFixture('legacy'), request = f.api.communityRequest.bind(f.api)
    const version = 'v1.2.3-rc.1+build.4'
    await fs.writeFile(f.archive, communityArchive('legacy', version))
    const source = await f.service.prepare(f.archive, f.root, 'PLUGIN', draft)
    expect(source.draft.version).toBe(version)
    await expect(f.service.publish(source.sourceId, draft)).rejects.toThrow(version)
    for (const [code, message] of [
      ['PLUGIN_MANIFEST_REQUIRED', 'plugin.json'],
      ['PLUGIN_MANIFEST_INVALID', '128 KiB'],
      ['PLUGIN_VERSION_MISMATCH', version]
    ]) {
      f.api.communityRequest = async (route, options) => {
        if (route === '/works' && options?.method === 'POST') throw new LinkError(code, '上传格式错误')
        return request(route, options)
      }
      await expect(f.service.publish(source.sourceId, source.draft)).rejects.toThrow(message)
    }
    f.api.communityRequest = request
    await f.service.publish(source.sourceId, source.draft)
    const newVersion = 'v1.2.3-rc.2+build.4'
    await fs.writeFile(f.archive, communityArchive('legacy', newVersion))
    const updated = await f.service.prepare(f.archive, f.root, 'PLUGIN', draft)
    await f.service.publish(updated.sourceId, updated.draft)
    expect(f.calls.filter(call => call.options.method === 'POST' && call.route.startsWith('/works'))
      .map(call => [call.route, call.options.body.version])).toEqual([['/works', version], ['/works/work-1/versions', newVersion]])
    expect(f.transfers.filter(call => call.options.method === 'PUT')).toHaveLength(2)
  })
  it('stops an MCP-cancelled transfer before storage access and rejects uncertified downloads locally', async () => {
    const f = await communityFixture(), controller = new AbortController()
    controller.abort()
    await expect(f.service.download(f.work.id, controller.signal)).rejects.toThrow()
    expect(f.calls).toHaveLength(0)
    f.work.canDownload = false
    await expect(f.service.download(f.work.id)).rejects.toThrow('当前版本暂不可下载')
    for (const [reason, message] of [
      ['CHECKSUM_UNAVAILABLE', '文件校验信息尚未就绪'],
      ['NOT_VERIFIED', '认证后可下载'],
      ['FROZEN', '当前版本审核冻结中'],
      ['NOT_ACTIVE', '作品暂未上架'],
      ['NO_VERSION', '作品暂无可下载版本']
    ] as const) {
      f.work.downloadUnavailableReason = reason
      await expect(f.service.download(f.work.id)).rejects.toThrow(message)
    }
    expect(f.calls.every(call => call.route === '/works/work-1')).toBe(true)
    expect(f.transfers).toHaveLength(0)
    f.work.canDownload = true
    const running = new AbortController(), request = f.api.communityRequest.bind(f.api)
    f.api.communityRequest = async (route, options) => {
      const result = await request(route, options)
      if (route.includes('/download?')) running.abort()
      return result as never
    }
    await expect(f.service.download(f.work.id, running.signal)).rejects.toThrow('已取消')
    expect(await fs.readdir(path.join(f.root,'cache',sha(Buffer.from('account-1')),'downloads'))).toEqual([])
  })
  it('discovers and calls community tools over the real MCP transport, enforcing read-only and project boundaries', async () => {
    const f = await communityFixture(), project: ProjectInfo = { name: 'Community MCP', path: f.root, kind: 'mod', loader: 'fabric', minecraftVersion: '1.20.1', namespace: 'community', createdAt: new Date().toISOString() }
    let active = true, sequence = 0, child: ChildProcessWithoutNullStreams | undefined
    const host: CommunityToolHost = { service: () => f.service, projectPath: project.path, assertActive: () => { if (!active) throw new Error('项目已切换') }, prepare: () => f.service.prepare(f.archive, project.path), confirmPublish: async () => false }
    const unavailable = async () => ({ success: false })
    const handlers: ExternalAgentBridgeHandlers = { projectInfo: { ...project }, setIntent: unavailable, applyEdits: unavailable, updateTodo: unavailable, build: unavailable, testMinecraft: unavailable, testMatrix: unavailable, runtimeState: unavailable,
      featureCatalog: async () => [communityCatalog], featureTools: async () => communityTools, featureInvoke: async (_id, action, input, context) => invokeCommunityTool(host,action,input,context) }
    const bridge = new ModMindBridge(project,handlers,'test',undefined,false,'workbench')
    try {
      const { mcpConfigPath } = await bridge.start(); await bridge.writeMcpConfig(mcpConfigPath)
      const config = JSON.parse(await fs.readFile(mcpConfigPath,'utf8')).mcpServers.modmind
      child = spawn(config.command,config.args,{ env:{ ...process.env,...config.env },stdio:['pipe','pipe','pipe'] })
      child.stderr.resume()
      const pending = new Map<number,(value:any)=>void>(); let output = ''
      child.stdout.on('data',chunk=>{ output += chunk.toString(); let end: number; while ((end=output.indexOf('\n'))>=0) { const line=output.slice(0,end); output=output.slice(end+1); try { const result=JSON.parse(line); pending.get(result.id)?.(result); pending.delete(result.id) } catch { /* protocol stderr is separate */ } } })
      const rpc = (method: string, params: object = {}) => new Promise<any>((resolve,reject)=>{ const id=++sequence; const timer=setTimeout(()=>reject(new Error('MCP response timeout')),6000); pending.set(id,value=>{clearTimeout(timer);resolve(value)}); child!.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n') })
      await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'community-test',version:'1'}})
      const list = await rpc('tools/list')
      expect(list.result.tools.some((tool:any)=>tool.name==='modmind_community_query')).toBe(true)
      const call = (name:string,input:object)=>rpc('tools/call',{name,arguments:input})
      const page = await call('modmind_community_query',{operation:'list',category:'PLUGIN'})
      expect(JSON.parse(page.result.content[0].text).items[0].id).toBe('work-1')
      const downloaded = await call('modmind_community_manage',{operation:'download',workId:'work-1'})
      expect(JSON.parse(downloaded.result.content[0].text).kind).toBe('feature')
      await expect(invokeCommunityTool(host,'manage',{operation:'download',workId:'work-1'},{projectPath:project.path,readOnly:true})).rejects.toThrow('只读')
      active=false
      expect((await call('modmind_community_query',{operation:'overview'})).result.isError).toBe(true)
    } finally { child?.kill(); await bridge.stop() }
  },20000)
})
