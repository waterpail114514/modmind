import { setTimeout as delay } from 'node:timers/promises'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { LinkApi, LinkError, linkId, sha256, writeLinkFile } from '../../../../src/main/linkApi'
import { encryptLinkObject, decryptLinkObject, LINK_BLOCK_BYTES } from '../../../../src/main/linkObjects'

export interface CollaborationObjectRef { blockHash?: string; offset?: number; length?: number; objectId: string; sizeBytes: number; sha256: string; epoch: string }
export interface CollaborationObjectCache { [id: string]: { ref: CollaborationObjectRef; plaintextHash: string; type: string; dependencies: string[] } }
interface ObjectDescriptor { sizeBytes: number; sha256: string; formatVersion: number; objectType: string; dependencies?: string[] }
export interface Grant extends CollaborationObjectRef { method?: string; url?: string; headers?: Record<string, string>; expiresAt?: string; uploadRequired?: boolean }
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64')
export const COLLABORATION_BLOCK_BYTES = LINK_BLOCK_BYTES

// Only callers in the same cancellable transfer share an in-flight object.
function shareObject<T>(tasks: WeakMap<AbortSignal, Map<string, Promise<T>>>, signal: AbortSignal,
  id: string, work: () => Promise<T>): Promise<T> {
  let pending = tasks.get(signal)
  if (!pending) { pending = new Map(); tasks.set(signal, pending) }
  const existing = pending.get(id)
  if (existing) return existing
  const task = work().finally(() => pending.delete(id))
  pending.set(id, task)
  return task
}

/** Encrypted objects are cached by identity. API credentials never enter bucket requests. */
export class CollaborationObjects {
  private readonly uploads = new WeakMap<AbortSignal, Map<string, Promise<CollaborationObjectRef>>>()
  private readonly downloads = new WeakMap<AbortSignal, Map<string, Promise<Buffer>>>()
  private readonly packs = new Map<string, Buffer>()
  constructor(private readonly api: LinkApi, private readonly directory: string,
    private readonly request: <T>(route: string, body?: object, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', signal?: AbortSignal) => Promise<T>,
    private readonly assertOwner: () => void, private readonly http = fetch) {}

  get packDirectory() { return this.directory }
  private grant(value: Grant, method: 'GET' | 'PUT'): { url: URL; headers: Headers } {
    let url: URL
    try { url = new URL(value.url!) } catch { throw new LinkError('INVALID_GRANT', '云端返回了无效的文件授权') }
    const local = url.origin === this.api.origin && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    const headers = new Headers(value.headers)
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.hash ||
      value.method !== method || headers.has('authorization') || headers.has('cookie') || headers.has('proxy-authorization')) throw new LinkError('INVALID_GRANT', '文件授权包含无效地址或凭据')
    if (value.expiresAt && (!Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now())) throw new LinkError('GRANT_EXPIRED', '文件授权已过期，请重试')
    return { url, headers }
  }
  private file(ref: CollaborationObjectRef): string { return path.join(this.directory, sha256(ref.objectId + ':' + ref.sha256)) }
  private validate(ref: CollaborationObjectRef) {
    if (!linkId(ref.objectId) || !Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes <= 40 || ref.sizeBytes > (ref.offset === undefined ? COLLABORATION_BLOCK_BYTES + 40 : 64 * 1024 ** 2) || !/^[A-Za-z0-9+/]{43}=$/.test(ref.sha256)) throw new LinkError('INVALID_OBJECT', '云端文件索引无效')
  }
  async put(projectId: string, bytes: Buffer, objectType: string, epoch: string, key: string,
    dependencies: string[], cache: CollaborationObjectCache, signal: AbortSignal): Promise<CollaborationObjectRef> {
    this.assertOwner(); signal.throwIfAborted()
    if (bytes.length > COLLABORATION_BLOCK_BYTES || dependencies.length > 64) throw new LinkError('OBJECT_TOO_LARGE', '文件或引用数量超出单个对象限制')
    const deps = [...new Set(dependencies)].sort()
    const plaintextHash = sha256(bytes), cacheKey = sha256(JSON.stringify([projectId, epoch, objectType, plaintextHash, deps]))
    return shareObject(this.uploads, signal, cacheKey, () =>
      this.upload(projectId, bytes, objectType, epoch, key, deps, cache, signal, plaintextHash, cacheKey))
  }
  private async upload(projectId: string, bytes: Buffer, objectType: string, epoch: string, key: string,
    deps: string[], cache: CollaborationObjectCache, signal: AbortSignal, plaintextHash: string, cacheKey: string): Promise<CollaborationObjectRef> {
    const previous = cache[cacheKey]
    if (previous) {
      const existing = await this.request<{ items: Array<{ available: boolean; objectId: string }> }>(`/collaboration/projects/${projectId}/objects/missing`, { objects: [{ sizeBytes: previous.ref.sizeBytes, sha256: previous.ref.sha256, formatVersion: 1, objectType }] }, 'POST', signal)
      this.assertOwner()
      if (existing.items?.[0]?.available && existing.items[0].objectId === previous.ref.objectId) return previous.ref
    }
    const pendingFile = path.join(this.directory, cacheKey + '.upload')
    let cipher: Buffer | undefined = await fs.readFile(pendingFile).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
    if (cipher) { try { if (sha256(decryptLinkObject(Buffer.from(key, 'base64url'), 0, 1, cipher)) !== plaintextHash) cipher = undefined } catch { cipher = undefined } }
    if (!cipher) { cipher = encryptLinkObject(Buffer.from(key, 'base64url'), 0, 1, bytes); await writeLinkFile(pendingFile, cipher) }
    const descriptor: ObjectDescriptor = { sizeBytes: cipher.length, sha256: digest(cipher), formatVersion: 1, objectType, dependencies: deps }
    const response = await this.request<{ items: Grant[] }>(`/collaboration/projects/${projectId}/objects/upload-grants`, { objects: [descriptor] }, 'POST', signal)
    this.assertOwner()
    const remote = response.items?.[0]
    if (!remote || !linkId(remote.objectId)) throw new LinkError('INVALID_RESPONSE', '上传授权缺少文件标识')
    const ref: CollaborationObjectRef = { objectId: remote.objectId, sizeBytes: cipher.length, sha256: descriptor.sha256, epoch }
    if (remote.uploadRequired !== false) {
      const { url, headers } = this.grant(remote, 'PUT')
      let result: Response | undefined
      try {
        result = await this.http(url, { method: 'PUT', headers, body: new Uint8Array(cipher), signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]), redirect: 'error' })
        await result.body?.cancel()
      } catch { signal.throwIfAborted(); this.assertOwner() }
      if (result && !result.ok && result.status !== 412) throw new LinkError('UPLOAD_FAILED', '文件上传失败，请重试', true)
      await this.request(`/collaboration/projects/${projectId}/objects/complete-upload`, { objectId: ref.objectId }, 'POST', signal)
    }
    this.assertOwner()
    await writeLinkFile(this.file(ref), cipher)
    cache[cacheKey] = { ref, plaintextHash, type: objectType, dependencies: deps }
    const ids = Object.keys(cache); if (ids.length > 4096) delete cache[ids[0]]
    return ref
  }
  async uploadPart(value: Grant, part: { file?: string; descriptor: [number, string] }, signal: AbortSignal, onBytes: (offset: number) => void) {
    this.assertOwner(); signal.throwIfAborted()
    if (!value || !linkId(value.objectId) || Number(value.sizeBytes) !== part.descriptor[0] || value.sha256 !== part.descriptor[1]) throw new LinkError('INVALID_GRANT', '上传授权与本地密文不一致')
    if (value.uploadRequired === false) return
    if (!part.file) throw new LinkError('PACK_CACHE_MISS', '上次上传的数据包已回收，请重试以重新打包')
    const bytes = await fs.readFile(part.file)
    if (bytes.length !== part.descriptor[0] || digest(bytes) !== part.descriptor[1]) throw new LinkError('INVALID_OBJECT', '本地数据包校验失败')
    const { url, headers } = this.grant(value, 'PUT')
    if (headers.get('if-none-match') !== '*' || headers.get('x-amz-checksum-sha256') !== part.descriptor[1] ||
      headers.get('content-type') !== 'application/octet-stream' || headers.get('content-length') !== String(bytes.length)) throw new LinkError('INVALID_GRANT', '上传授权缺少密文完整性约束')
    let offset = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        signal.throwIfAborted()
        const end = Math.min(offset + 256 * 1024, bytes.length)
        controller.enqueue(bytes.subarray(offset, end))
        offset = end
        onBytes(Math.min(offset, bytes.length - 1))
        if (offset === bytes.length) controller.close()
      }
    })
    const request: RequestInit & { duplex: 'half' } = { method: 'PUT', headers, body, duplex: 'half', credentials: 'omit', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)]) }
    const response = await this.http(url, request)
    await response.body?.cancel()
    if (!response.ok && response.status !== 412) throw new LinkError('UPLOAD_FAILED', '数据包上传失败，请重试', true)
    this.assertOwner()
  }
  async get(projectId: string, ref: CollaborationObjectRef, keys: Record<string, string>, signal: AbortSignal, onBytes?: (id: string, offset: number) => void): Promise<Buffer> {
    this.validate(ref); this.assertOwner(); signal.throwIfAborted()
    const id = JSON.stringify([projectId, ref.objectId, ref.sha256, ref.sizeBytes])
    let bytes: Buffer
    if (ref.offset === undefined && ref.length === undefined) {
      bytes = await shareObject(this.downloads, signal, id, () => this.ciphertext(projectId, ref, signal, onBytes))
    } else {
      const { offset, length } = ref
      if (offset === undefined || length === undefined || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length <= 40 || length > COLLABORATION_BLOCK_BYTES + 40 || offset + length > ref.sizeBytes) throw new LinkError('INVALID_OBJECT', '协作文件分块范围无效')
      let pack = this.packs.get(id)
      if (!pack) {
        pack = await this.cachedPack(projectId, id, ref, signal, onBytes)
      }
      bytes = pack.subarray(offset, offset + length)
    }
    this.assertOwner(); signal.throwIfAborted()
    onBytes?.(ref.objectId, ref.sizeBytes)
    const candidates = ref.epoch && keys[ref.epoch] ? [keys[ref.epoch]] : Object.values(keys).reverse()
    for (const key of candidates) {
      try { return decryptLinkObject(Buffer.from(key, 'base64url'), 0, 1, bytes) } catch { /* Try historical project keys. */ }
    }
    throw new LinkError('PROJECT_KEY_REQUIRED', '需要更新项目访问密钥，请向项目管理者获取')
  }
  private readonly pendingPacks = new Map<string, { signal: AbortSignal; task: Promise<Buffer> }>()
  private cachedPack(project: string, id: string, ref: CollaborationObjectRef, signal: AbortSignal, onBytes?: (id: string, offset: number) => void) {
    const previous = this.pendingPacks.get(id)
    if (previous && !previous.signal.aborted) return previous.task
    const task = this.ciphertext(project, ref, signal, onBytes).then(bytes => {
      this.assertOwner(); signal.throwIfAborted()
      this.packs.set(id, bytes)
      if (this.packs.size > 2) this.packs.delete(this.packs.keys().next().value!)
      return bytes
    }).finally(() => {
      if (this.pendingPacks.get(id)?.task === task) this.pendingPacks.delete(id)
    })
    this.pendingPacks.set(id, { signal, task })
    return task
  }
  private async ciphertext(projectId: string, ref: CollaborationObjectRef, signal: AbortSignal, onBytes?: (id: string, offset: number) => void): Promise<Buffer> {
    let bytes = await fs.readFile(this.file(ref)).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
    if (!bytes || bytes.length !== ref.sizeBytes || digest(bytes) !== ref.sha256) {
      let remote: Grant | undefined
      let fetched = 0
      const buffer = Buffer.allocUnsafe(ref.sizeBytes)
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted()
        this.assertOwner()
        if (!remote || remote.expiresAt && Date.parse(remote.expiresAt) <= Date.now()) {
          const response = await this.request<{items: Grant[]}>(`/collaboration/projects/${projectId}/objects/download-grants`, { objectIds: [ref.objectId] }, 'POST', signal)
          remote = response.items?.[0]
          if (!remote || remote.objectId !== ref.objectId || Number(remote.sizeBytes) !== ref.sizeBytes || remote.sha256 !== ref.sha256) throw new LinkError('INVALID_RESPONSE','下载授权与所选文件不一致')
        }
        const {url,headers} = this.grant(remote,'GET')
        if (fetched) headers.set('range','bytes='+fetched+'-')
        try {
          const result = await this.http(url,{method:'GET',headers,credentials:'omit',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(10*60_000)])})
          if (!result.ok) {
            await result.body?.cancel()
            if (result.status === 403 && remote.expiresAt && Date.parse(remote.expiresAt) <= Date.now()) remote=undefined
            throw new LinkError('DOWNLOAD_FAILED','协作文件下载失败（'+result.status+'）',result.status >= 500 || [403,408,429].includes(result.status))
          }
          if (result.status === 206 && result.headers.get('content-range') !== 'bytes '+fetched+'-'+(ref.sizeBytes-1)+'/'+ref.sizeBytes) {
            await result.body?.cancel()
            throw new LinkError('INVALID_OBJECT','下载续传范围与数据包不一致')
          }
          if (result.status === 200) fetched=0
          const reader=result.body?.getReader()
          if (!reader) throw new LinkError('DOWNLOAD_FAILED','数据包响应为空',true)
          try {
            for (;;) {
              const part=await reader.read()
              if (part.done) break
              if (fetched+part.value.byteLength>ref.sizeBytes) throw new LinkError('INVALID_OBJECT','下载数据超出声明长度')
              buffer.set(part.value,fetched)
              fetched+=part.value.byteLength
              onBytes?.(ref.objectId,fetched)
            }
          } finally { await reader.cancel().catch(()=>undefined) }
          if (fetched < ref.sizeBytes) throw new LinkError('DOWNLOAD_FAILED','下载中断，正在续传',true)
          if (digest(buffer)!==ref.sha256) throw new LinkError('INVALID_OBJECT','下载文件校验失败')
          bytes=buffer
          break
        } catch(error) {
          signal.throwIfAborted()
          if (attempt>=3 || error instanceof LinkError && !error.retryable) throw error
          if (fetched===ref.sizeBytes) fetched=0
          await delay(500*2**attempt,undefined,{signal})
        }
      }
      this.assertOwner(); await writeLinkFile(this.file(ref), bytes)
    }
    return bytes
  }
  async metadata(projectId: string, objectId: string, epoch: string, signal: AbortSignal): Promise<CollaborationObjectRef> {
    if (!linkId(objectId)) throw new LinkError('INVALID_OBJECT', '文件标识无效')
    const value = await this.request<Record<string, unknown>>(`/collaboration/projects/${projectId}/objects/${objectId}`, undefined, 'GET', signal)
    const item = (value.object ?? value) as Record<string, unknown>
    const ref = { objectId, sizeBytes: Number(item.sizeBytes), sha256: String(item.sha256), epoch }
    if (item.state !== 'ready') throw new LinkError('OBJECT_NOT_AVAILABLE', '文件尚未确认或已被清理')
    this.validate(ref); return ref
  }
  async putJson(projectId: string, value: unknown, type: string, epoch: string, key: string, dependencies: string[], cache: CollaborationObjectCache, signal: AbortSignal) {
    const bytes = Buffer.from(JSON.stringify(value))
    if (bytes.length > 12 * 1024 ** 2) throw new LinkError('OBJECT_TOO_LARGE', '项目清单过大，请拆分项目')
    return this.put(projectId, gzipSync(bytes), type, epoch, key, dependencies, cache, signal)
  }
  async json<T>(projectId: string, ref: CollaborationObjectRef, keys: Record<string, string>, signal: AbortSignal): Promise<T> {
    const bytes = await this.get(projectId, ref, keys, signal)
    try { return JSON.parse(gunzipSync(bytes, { maxOutputLength: 12 * 1024 ** 2 }).toString('utf8')) as T }
    catch { throw new LinkError('INVALID_OBJECT', '项目数据格式或解压大小无效') }
  }
  async prune(): Promise<void> {
    const entries = await fs.readdir(this.directory, { withFileTypes: true }).catch(() => [])
    const files = await Promise.all(entries.filter(entry => entry.isFile() && /^[a-f0-9]{64}(?:\.upload|\.pack(?:\.sha)?)?$/.test(entry.name)).map(async entry => ({ path: path.join(this.directory, entry.name), stat: await fs.stat(path.join(this.directory, entry.name)) })))
    let size = files.reduce((sum, item) => sum + item.stat.size, 0)
    for (const item of files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) { if (size <= 256 * 1024 ** 2) break; await fs.unlink(item.path).catch(() => undefined); size -= item.stat.size }
  }
}
