import { createReadStream, createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import semver from 'semver'
import { accountImageUrl } from '../shared/accountProfile'
import { PACKAGE_ARCHIVE_MAX_BYTES } from '../shared/packageLimits'
import { communityDownloadBlock, communitySizeBytes, type CommunityOverview, type CommunityTerms, type CommunityQuery, type CommunityPage, type CommunityWork, type CommunitySource, type CommunityDraft, type CommunityDownload, type CommunityInstallation, type CommunityInstallResult, type CommunityJob, type CommunityCategory } from '../shared/community'
import type { LinkApi } from './linkApi'
import { isLinkError, writeLinkFile } from './linkApi'
import { communityManifestInvalid, communityManifestRequired, inspectCommunityPackage } from './communityPackage'

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const hashFile = async (file: string) => { const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex') }
type Api = Pick<LinkApi, 'initialize' | 'communityRequest' | 'identity' | 'origin'>
type Source = CommunitySource & { file: string; scope: string; owner: string }
type Download = CommunityDownload & { file: string; owner: string; sha256: string; work: CommunityWork }
interface UploadRecord { objectKey: string; fileName: string; sizeBytes: number; workId?: string; uploaded?: boolean; done?: string }
interface Grant { objectKey: string; fileName: string; uploadUrl: string; headers: Record<string, string> }
interface DownloadGrant { workId: string; versionId: string; version: string; sizeBytes: string; sha256: string; url: string }
const rateLimitMessage = '社区请求频繁，请稍后重试'
const unavailableMessage = '当前作品暂不可下载，请稍后重试'
const updatedMessage = '当前版本已更新，请稍后重试'
const downloadMismatchMessage = '下载信息已变化，请重新下载'
const checksumUnavailableMessage = '文件校验信息尚未就绪'

const publishVersionMessage = (version: string): string => `发布版本须与包内版本一致（${version}），请核对清单后重新准备发布包`
export interface CommunityHost {
  changed(job: CommunityJob): void
  installed?(packageId: string, kind: CommunityDownload['kind'], version?: string): boolean
  install(file: string, download: CommunityDownload, assertCurrent: () => void): Promise<boolean>
}

export class CommunityService {
  private sources = new Map<string, Source>()
  private downloads = new Map<string, Download>()
  private controller?: AbortController
  private retryAt = 0
  private grants = new Map<string, { grant: Grant; expires: number }>()
  constructor(readonly api: Api, private root: string, private clientVersion: string, private host: CommunityHost, private fetcher: typeof fetch = fetch) {}
  private async owner(): Promise<string> { await this.api.initialize(); const id = this.api.identity?.accountId; if (!id) throw new Error('请先通过系统浏览器连接社区账号'); return id }
  private assertOwner(owner: string): void { if (owner !== this.api.identity?.accountId) throw new Error('社区账号已切换，请重新操作') }
  private async request<T>(route: string, options: Parameters<LinkApi['communityRequest']>[1] = {}): Promise<T> {
    if (Date.now() < this.retryAt) throw new Error(rateLimitMessage)
    await this.owner()
    try { return await this.api.communityRequest<T>(route, options) }
    catch (error) {
      if (isLinkError(error)) {
        if (error.retryAfterMs) this.retryAt = Date.now() + Math.min(error.retryAfterMs, 3600_000)
        if (error.status === 429 || error.code === 'HTTP_429') throw new Error(rateLimitMessage)
      }
      throw error
    }
  }
  async overview(): Promise<CommunityOverview> {
    const result = await this.request<CommunityOverview>('/')
    if (result.protocolVersion !== 1 || !result.user?.id || typeof result.termsAccepted !== 'boolean' || !Number.isSafeInteger(result.maxFileBytes)) throw new Error('社区返回的协议版本或账号信息无效')
    return result
  }
  terms(): Promise<CommunityTerms> { return this.request('/terms') }
  async acceptTerms(version: string): Promise<CommunityOverview> {
    const terms = await this.terms()
    if (typeof version !== 'string' || !version || terms.version !== version) throw new Error('社区协议已更新，请重新阅读后同意')
    await this.request('/terms', { method: 'POST', body: { accepted: true } }); return this.overview()
  }
  async list(query: CommunityQuery = {}): Promise<CommunityPage> {
    if (!query || typeof query !== 'object' || Object.keys(query).some(k => !['scope','category','q','cursor','limit'].includes(k)) || query.scope && !['mine','verified'].includes(query.scope) || query.category && !['PLUGIN','MOD','MODPACK'].includes(query.category) || query.q !== undefined && (typeof query.q !== 'string' || query.q.length > 100) || query.cursor !== undefined && (typeof query.cursor !== 'string' || query.cursor.length > 4096) || query.limit !== undefined && (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > 50)) throw new Error('社区查询参数无效')
    const parameters = new URLSearchParams(Object.entries(query).filter(([,value]) => value !== undefined && value !== '').map(([key,value]) => [key,String(value)]))
    const result = await this.request<CommunityPage>('/works?' + parameters)
    if (!Array.isArray(result.items) || result.items.length > 50 || result.nextCursor !== null && typeof result.nextCursor !== 'string') throw new Error('社区返回了无效的作品列表')
    const receipts = await this.installations()
    return { ...result, items: result.items.map(work => this.describeWork(work, receipts.get(work.id))) }
  }
  async detail(id: string, signal?: AbortSignal): Promise<CommunityWork> {
    if (!validId(id)) throw new Error('社区作品标识无效')
    // A response that names another work is a stale read, not something the
    // reader can fix. Refetch once before reporting a plain retryable failure.
    let result = await this.request<{ work: CommunityWork }>('/works/' + id, { signal })
    if (result.work?.id !== id) result = await this.request<{ work: CommunityWork }>('/works/' + id, { signal })
    if (result.work?.id !== id) throw new Error('社区作品信息暂时读不到，请稍后重试')
    return this.describeWork(result.work, (await this.installations()).get(id))
  }
  private describeWork(work: CommunityWork, installation: CommunityWork['installation']): CommunityWork {
    const { minClientVersion, maxClientVersion } = work.latestVersion ?? {}
    const clientCompatible = !minClientVersion && !maxClientVersion || Boolean(semver.valid(this.clientVersion)
      && (!minClientVersion || semver.valid(minClientVersion) && semver.gte(this.clientVersion, minClientVersion))
      && (!maxClientVersion || semver.valid(maxClientVersion) && semver.lte(this.clientVersion, maxClientVersion)))
    return { ...work, imageUrl: accountImageUrl(work.imageUrl, this.api.origin), clientCompatible, installation }
  }
  async installedExtensions(): Promise<CommunityInstallation[]> {
    return [...(await this.installations()).values()]
  }
  async forgetInstallation(packageId: string, kind: CommunityDownload['kind']): Promise<void> {
    // Native features and studios share one installation namespace.
    const kinds = kind === 'legacy' ? ['legacy'] : ['feature', 'studio']
    for (const value of kinds) {
      await fs.rm(path.join(this.root, 'installed', digest(value + ':' + packageId) + '.json'), { force: true })
    }
  }
  private async installations(): Promise<Map<string, CommunityInstallation>> {
    const result = new Map<string, CommunityInstallation>()
    const directory = path.join(this.root, 'installed')
    const files = await fs.readdir(directory).catch(error => { if (error.code === 'ENOENT') return []; throw error })
    for (const file of files.slice(0,2048)) {
      if (!/^[a-f0-9]{64}\.json$/.test(file)) continue
      try {
        const receipt = JSON.parse(await fs.readFile(path.join(directory,file),'utf8'))
        if (receipt.workId && receipt.packageId && receipt.version && this.host.installed?.(receipt.packageId, receipt.kind, receipt.version) !== false) result.set(receipt.workId, { version: receipt.version, versionId: receipt.versionId, kind: receipt.kind, packageId: receipt.packageId })
      } catch { /* An unreadable receipt does not hide the remote work. */ }
    }
    return result
  }
  private async bindings(owner: string): Promise<Record<string, string>> {
    try { return JSON.parse(await fs.readFile(path.join(this.root, digest(owner), 'bindings.json'), 'utf8')) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}; throw new Error('社区作品关联读取失败') }
  }
  private async cacheDirectory(owner: string, kind: 'sources' | 'downloads'): Promise<string> {
    const directory = path.join(this.root, digest(owner), kind)
    await fs.mkdir(directory, { recursive: true })
    const entries = await Promise.all((await fs.readdir(directory, { withFileTypes: true })).filter(entry => entry.isFile() && /^[a-f0-9-]{36}\.zip$/.test(entry.name)).map(async entry => ({ file: path.join(directory, entry.name), modified: (await fs.stat(path.join(directory, entry.name))).mtimeMs })))
    entries.sort((a,b) => b.modified - a.modified)
    for (const [index,entry] of entries.entries()) if (index >= 7 || entry.modified < Date.now() - 24 * 3600_000) await fs.rm(entry.file, { force: true })
    return directory
  }
  async prepare(file: string, scope: string, category: CommunityCategory = 'PLUGIN', draft?: CommunityDraft): Promise<CommunitySource> {
    const owner = await this.owner(), sourceId = randomUUID()
    const target = path.join(await this.cacheDirectory(owner, 'sources'), sourceId + '.zip')
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > PACKAGE_ARCHIVE_MAX_BYTES) throw new Error('请选择 500 MiB 以内的发布包')
    await fs.mkdir(path.dirname(target), { recursive: true })
    try {
      await fs.copyFile(file, target, fs.constants.COPYFILE_EXCL)
      const metadata = category === 'PLUGIN' ? await inspectCommunityPackage(target) : undefined
      const sha256 = await hashFile(target), bytes = (await fs.stat(target)).size
      if (bytes !== stat.size) throw new Error('发布包在准备时发生变化，请重试')
      this.assertOwner(owner)
      const suggestedDraft = draft ?? { name: metadata?.name ?? path.basename(file), version: '1.0.0', summary: '', description: '', releaseNotes: '' }
      const source: Source = { sourceId, owner, file: target, scope, category, kind: metadata?.kind ?? 'artifact', packageId: metadata?.id,
        bytes, sha256, fileName: metadata ? metadata.id + (metadata.kind === 'studio' ? '.mmstudio' : metadata.kind === 'feature' ? '.mmfeature' : '.zip') : path.basename(file),
        draft: metadata ? { ...suggestedDraft, version: metadata.version } : suggestedDraft,
        workId: (await this.bindings(owner))[digest(scope)] }
      while (this.sources.size >= 8) { const old = this.sources.values().next().value!; this.sources.delete(old.sourceId); await fs.rm(old.file, { force: true }) }
      this.sources.set(sourceId, source)
      const { file: _file, scope: _scope, owner: _owner, ...publicSource } = source
      return publicSource
    } catch (error) { await fs.rm(target, { force: true }); throw error }
  }
  private validateDraft(draft: CommunityDraft): void {
    if (!draft || typeof draft !== 'object' || Object.keys(draft).some(k => !['name','summary','description','version','releaseNotes'].includes(k))) throw new Error('社区发布参数无效')
    for (const [key,max] of [['name',80],['summary',200],['description',10000],['version',40],['releaseNotes',10000]] as const) {
      const value = draft[key]
      if (key === 'releaseNotes' && value === undefined) continue
      if (typeof value !== 'string' || value.length > max || key !== 'releaseNotes' && !value.trim()) throw new Error('请填写有效的作品名称、简介、说明和版本号')
    }
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/.test(draft.version)) throw new Error('社区版本号格式无效')
  }
  private async exclusive<T>(phase: CommunityJob['phase'], total: number, run: (signal: AbortSignal, report: (completed: number, phase?: CommunityJob['phase']) => void) => Promise<T>, externalSignal?: AbortSignal): Promise<T> {
    externalSignal?.throwIfAborted()
    if (this.controller) throw new Error('已有社区传输任务，请等待完成或取消')
    const controller = new AbortController(); this.controller = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15 * 60_000), ...(externalSignal ? [externalSignal] : [])])
    let last = 0
    const report = (completed: number, next = phase) => { if (completed < total && next === phase && Date.now() - last < 150) return; last = Date.now(); this.host.changed({ phase: next, completed, total }) }
    this.host.changed({ phase, completed: 0, total })
    try { const result = await run(signal, report); this.host.changed({ phase: 'done', completed: total, total }); return result }
    catch (error) {
      const cancelled = controller.signal.aborted || externalSignal?.aborted
      const message = cancelled ? '已取消，可重新操作' : signal.aborted ? '社区传输超时，请重试' : '社区操作未完成，请重试'
      this.host.changed({ phase: cancelled ? 'cancelled' : 'error', completed: 0, total, message })
      throw signal.aborted ? new Error(message) : error
    }
    finally { this.controller = undefined }
  }
  cancel(): void { this.controller?.abort() }
  assertSourceScope(id: string, scope: string): void {
    const source = this.sources.get(id)
    if (!source || path.resolve(source.scope) !== path.resolve(scope)) throw new Error('发布包属于其他项目或已失效，请重新准备')
    this.assertOwner(source.owner)
  }
  reviewSource(id: string): CommunitySource {
    const source = this.sources.get(id)
    if (!source) throw new Error('发布准备已失效')
    this.assertOwner(source.owner)
    const { file: _file, scope: _scope, owner: _owner, ...result } = source
    return result
  }
  private storageUrl(value: string): string {
    let url: URL
    try { url = new URL(value) } catch { throw new Error('社区存储地址无效') }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash) throw new Error('社区存储地址无效')
    return url.href
  }
  async publish(sourceId: string, draft: CommunityDraft, signal?: AbortSignal): Promise<CommunityWork> {
    this.validateDraft(draft)
    const source = this.sources.get(sourceId), owner = await this.owner()
    if (!source || source.owner !== owner) throw new Error('发布准备已失效，请重新选择发布包')
    if (source.category === 'PLUGIN' && draft.version !== source.draft.version) throw new Error(publishVersionMessage(source.draft.version))
    return this.exclusive('uploading', source.bytes, async (signal, report) => {
      const overview = await this.overview()
      if (!overview.termsAccepted) throw new Error('请先阅读并同意社区协议')
      if (!overview.canUpload) throw new Error('当前账号暂未开放上传')
      if (source.bytes > overview.maxFileBytes) throw new Error('发布包超过社区当前大小限制')
      if (await hashFile(source.file) !== source.sha256) throw new Error('发布包发生变化，请重新准备')
      const recordFile = path.join(this.root, digest(owner), 'uploads', digest(JSON.stringify([source.scope, source.sha256, draft])) + '.json')
      let record: UploadRecord | undefined
      try { record = JSON.parse(await fs.readFile(recordFile, 'utf8')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('上传恢复记录读取失败') }
      if (record?.done) return this.detail(record.done)
      if (!record) {
        const grant = await this.request<Grant>('/uploads', { method: 'POST', body: { fileName: path.parse(source.fileName).name.slice(0,170) + '.zip', sizeBytes: source.bytes }, signal })
        if (!grant.objectKey || typeof grant.fileName !== 'string' || !grant.fileName.endsWith('.zip') || !grant.headers || Object.entries(grant.headers).some(([key,value]) => !/^(content-type|if-none-match|x-amz-[a-z0-9-]+)$/i.test(key) || typeof value !== 'string' || /[\r\n]/.test(value))) throw new Error('社区上传凭证无效')
        record = { objectKey: grant.objectKey, fileName: grant.fileName, sizeBytes: source.bytes, workId: source.workId }
        await writeLinkFile(recordFile, JSON.stringify(record))
        for (const [key,value] of this.grants) if (value.expires <= Date.now()) this.grants.delete(key)
        while (this.grants.size >= 8) this.grants.delete(this.grants.keys().next().value!)
        this.grants.set(recordFile, { grant, expires: Date.now() + 9 * 60_000 })
      }
      const pending = this.grants.get(recordFile)
      if (!record.uploaded && pending && pending.expires > Date.now()) {
        const { grant } = pending
        const stream = createReadStream(source.file); let completed = 0
        stream.on('data', chunk => { completed += chunk.length; report(completed) })
        try {
          const response = await this.fetcher(this.storageUrl(grant.uploadUrl), { method: 'PUT', headers: { ...grant.headers, 'Content-Length': String(source.bytes) }, body: stream as unknown as BodyInit, duplex: 'half', credentials: 'omit', redirect: 'error', signal } as RequestInit & { duplex: 'half' })
          await response.body?.cancel()
          if (!response.ok && response.status !== 412) throw new Error('文件直传失败（' + response.status + '），可重试发布以核对上传结果')
          record.uploaded = true; await writeLinkFile(recordFile, JSON.stringify(record)); this.grants.delete(recordFile)
        } catch { throw new Error('文件直传未完成。重试发布会先核对原上传结果；如文件尚未到达，请重新准备发布包') }
        finally { stream.destroy() }
      }
      this.assertOwner(owner); signal.throwIfAborted(); report(source.bytes, 'publishing')
      const body = { ...draft, category: source.category, objectKey: record.objectKey, fileName: record.fileName, sizeBytes: record.sizeBytes }
      let result: { plugin?: { id?: string }; id?: string }
      try { result = await this.request(record.workId ? '/works/' + record.workId + '/versions' : '/works', { method: 'POST', body, signal }) }
      catch (error) {
        const work = record.workId ? await this.detail(record.workId).catch(() => undefined) : undefined
        if (work?.ownedByMe && work.latestVersion?.sha256 === source.sha256 && work.latestVersion.version === draft.version) result = { id: work.latestVersion.id }
        else {
          if (['UPLOAD_EXPIRED','UPLOAD_NOT_FOUND','UPLOAD_OBJECT_NOT_FOUND','UPLOAD_CREDENTIAL_EXPIRED'].includes((error as {code?:string}).code ?? '')) {
            await fs.rm(recordFile, { force: true }); this.grants.delete(recordFile)
            throw new Error('原上传凭证已失效，重新点击上传会申请新的上传地址')
          }
          if (isLinkError(error)) {
            if (error.code === 'PLUGIN_MANIFEST_REQUIRED') throw new Error(communityManifestRequired)
            if (error.code === 'PLUGIN_MANIFEST_INVALID') throw new Error(communityManifestInvalid)
            if (error.code === 'PLUGIN_VERSION_MISMATCH') throw new Error(publishVersionMessage(source.draft.version))
          }
          throw error
        }
      }
      const workId = record.workId ?? result.plugin?.id
      if (!validId(workId)) throw new Error('社区未返回作品标识，请在“我的作品”核对提交结果')
      record.done = workId; await writeLinkFile(recordFile, JSON.stringify(record))
      this.assertOwner(owner)
      const bindings = await this.bindings(owner); bindings[digest(source.scope)] = workId
      await writeLinkFile(path.join(this.root, digest(owner), 'bindings.json'), JSON.stringify(bindings))
      return this.detail(workId)
    }, signal)
  }
  private async authorizeDownload(workId: string, owner: string, signal: AbortSignal): Promise<{
    work: CommunityWork; version: NonNullable<CommunityWork['latestVersion']>; bytes: number; grant: DownloadGrant
  }> {
    let retry: { versionId: string; message: string } | undefined
    for (;;) {
      const work = await this.detail(workId, signal).catch(error => {
        if (isLinkError(error) && (error.code === 'WORK_UNAVAILABLE' || error.status === 404)) throw new Error(unavailableMessage)
        throw error
      })
      this.assertOwner(owner)
      signal.throwIfAborted()
      const blocked = communityDownloadBlock(work)
      if (blocked) throw new Error(blocked)
      const version = work.latestVersion
      if (!version || !validId(version.id) || typeof version.version !== 'string' || !version.version) throw new Error('作品暂无可下载版本')
      if (retry?.versionId === version.id) throw new Error(retry.message)
      const bytes = communitySizeBytes(version.sizeBytes)!
      if (typeof version.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(version.sha256)) throw new Error(checksumUnavailableMessage)
      let grant: DownloadGrant
      try {
        grant = await this.request<DownloadGrant>('/works/' + workId + '/download?versionId=' + encodeURIComponent(version.id), { signal })
      } catch (error) {
        if (!isLinkError(error)) throw error
        if (error.code === 'CHECKSUM_UNAVAILABLE') throw new Error(checksumUnavailableMessage)
        if (error.code !== 'WORK_UPDATED' && error.code !== 'WORK_UNAVAILABLE') throw error
        const message = error.code === 'WORK_UPDATED' ? updatedMessage : unavailableMessage
        if (retry) throw new Error(message)
        retry = { versionId: version.id, message }
        continue
      }
      if (grant?.workId !== work.id || grant.versionId !== version.id || grant.version !== version.version || grant.sizeBytes !== version.sizeBytes || grant.sha256 !== version.sha256) throw new Error(downloadMismatchMessage)
      return { work, version, bytes, grant }
    }
  }
  async download(workId: string, externalSignal?: AbortSignal): Promise<CommunityDownload> {
    const owner = await this.owner()
    return this.exclusive('downloading', 0, async (signal) => {
      const { work, version, bytes, grant } = await this.authorizeDownload(workId, owner, signal)
      const id = randomUUID(), file = path.join(await this.cacheDirectory(owner, 'downloads'), id + '.zip')
      await fs.mkdir(path.dirname(file), { recursive: true })
      try {
        this.assertOwner(owner)
        signal.throwIfAborted()
        let response: Response
        try { response = await this.fetcher(this.storageUrl(grant.url), { signal, credentials: 'omit', redirect: 'error' }) }
        catch { throw new Error('作品下载连接失败，请重试') }
        if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('作品下载失败，请重新申请下载') }
        const hash = createHash('sha256'); let completed = 0, last = 0
        await pipeline(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream), new Transform({ transform: (chunk: Buffer, _encoding, next) => {
          completed += chunk.length; hash.update(chunk)
          if (completed > bytes) return next(new Error('下载内容超过声明大小'))
          if (Date.now() - last > 150) { last = Date.now(); this.host.changed({ phase: 'downloading', completed, total: bytes }) }
          next(null, chunk)
        } }), createWriteStream(file, { flags: 'wx' }), { signal })
        if (completed !== bytes || hash.digest('hex') !== grant.sha256) throw new Error('作品校验失败，请重新下载')
        const metadata = work.category === 'PLUGIN' ? await inspectCommunityPackage(file) : undefined
        this.assertOwner(owner)
        const download: Download = { downloadId: id, workId, versionId: version.id, owner, file, sha256: grant.sha256, work,
          kind: metadata?.kind ?? 'artifact', packageId: metadata?.id, name: work.name, version: version.version, bytes, unpackedBytes: metadata?.unpackedBytes }
        if (metadata && metadata.version !== version.version) throw new Error('包内版本与社区版本不一致')
        while (this.downloads.size >= 8) { const old = this.downloads.values().next().value!; this.downloads.delete(old.downloadId); await fs.rm(old.file, { force: true }) }
        this.downloads.set(id, download)
        const { file: _file, owner: _owner, sha256: _sha256, work: _work, ...publicDownload } = download
        return publicDownload
      } catch (error) { await fs.rm(file, { force: true }); throw error }
    }, externalSignal)
  }
  async downloaded(id: string): Promise<Download> {
    const entry = this.downloads.get(id), owner = await this.owner()
    if (!entry || entry.owner !== owner) throw new Error('下载记录已失效，请重新下载')
    if (await hashFile(entry.file) !== entry.sha256) throw new Error('下载文件已变化，请重新下载')
    this.assertOwner(owner); return entry
  }
  async install(id: string, retried = false): Promise<CommunityInstallResult> {
    let entry = await this.downloaded(id)
    if (entry.kind === 'artifact') throw new Error('此作品请保存后使用对应的游戏导入流程')
    let current = await this.detail(entry.workId)
    if (!current.canDownload || current.latestVersion?.id !== entry.versionId) {
      // The author published while this download was pending. Repackaging is
      // the app's job, so fetch the current version once instead of handing the
      // mismatch back to the reader.
      if (retried || !current.canDownload) throw new Error(current.canDownload ? '作品刚刚更新，安装未完成，请稍后重试' : '作品当前不可安装')
      const replacement = await this.download(entry.workId)
      return this.install(replacement.downloadId, true)
    }
    const receiptFile = path.join(this.root, 'installed', digest(entry.kind + ':' + entry.packageId!) + '.json')
    let previous: { workId: string; authorId: string } | undefined
    try { previous = JSON.parse(await fs.readFile(receiptFile, 'utf8')) } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('社区安装来源记录读取失败') }
    if (previous && (previous.workId !== entry.workId || previous.authorId !== current.author.id) && this.host.installed?.(entry.packageId!, entry.kind) !== false) throw new Error('此功能 ID 已由另一社区作品使用，请先卸载原功能并核对来源')
    const installed = await this.host.install(entry.file, entry, () => this.assertOwner(entry.owner))
    this.assertOwner(entry.owner)
    if (!installed) return { status: 'cancelled', kind: entry.kind }
    const installation = { versionId: entry.versionId, version: entry.version, kind: entry.kind, packageId: entry.packageId! }
    await writeLinkFile(receiptFile, JSON.stringify({ workId: entry.workId, authorId: current.author.id, ...installation }))
    return { status: 'installed', kind: entry.kind, installation }
  }
}
