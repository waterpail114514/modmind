import { createHash } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { gzipSync, gunzipSync } from 'node:zlib'
import { LinkApi, LinkError, isLinkError, linkId, sha256, writeLinkFile } from '../../../../src/main/linkApi'
import { encryptLinkObject, decryptLinkObject, LINK_BLOCK_BYTES } from '../../../../src/main/linkObjects'

export interface CollaborationObjectRef { objectId: string; sizeBytes: number; sha256: string; epoch: string }
export interface CollaborationObjectCache { [id: string]: { ref: CollaborationObjectRef; plaintextHash: string; type: string; dependencies: string[] } }
interface ObjectDescriptor { sizeBytes: number; sha256: string; formatVersion: number; objectType: string; dependencies?: string[] }
interface Grant extends CollaborationObjectRef { method?: string; url?: string; headers?: Record<string, string>; expiresAt?: string; uploadRequired?: boolean }
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64')
export const COLLABORATION_BLOCK_BYTES = LINK_BLOCK_BYTES

/** Encrypted objects are cached by identity. API credentials never enter bucket requests. */
export class CollaborationObjects {
  constructor(private readonly api: LinkApi, private readonly directory: string,
    private readonly request: <T>(route: string, body?: object, method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', signal?: AbortSignal) => Promise<T>,
    private readonly assertOwner: () => void, private readonly http = fetch) {}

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
    if (!linkId(ref.objectId) || !Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes <= 40 || ref.sizeBytes > COLLABORATION_BLOCK_BYTES + 40 || !/^[A-Za-z0-9+/]{43}=$/.test(ref.sha256)) throw new LinkError('INVALID_OBJECT', '云端文件索引无效')
  }
  async put(projectId: string, bytes: Buffer, objectType: string, epoch: string, key: string,
    dependencies: string[], cache: CollaborationObjectCache, signal: AbortSignal): Promise<CollaborationObjectRef> {
    this.assertOwner(); signal.throwIfAborted()
    if (bytes.length > COLLABORATION_BLOCK_BYTES || dependencies.length > 64) throw new LinkError('OBJECT_TOO_LARGE', '文件或引用数量超出单个对象限制')
    const deps = [...new Set(dependencies)].sort()
    const plaintextHash = sha256(bytes), cacheKey = sha256(JSON.stringify([projectId, epoch, objectType, plaintextHash, deps]))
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
        result = await this.http(url, { method: 'PUT', headers, body: new Uint8Array(cipher), signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), redirect: 'error' })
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
  async get(projectId: string, ref: CollaborationObjectRef, keys: Record<string, string>, signal: AbortSignal): Promise<Buffer> {
    this.validate(ref); this.assertOwner(); signal.throwIfAborted()
    let bytes = await fs.readFile(this.file(ref)).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
    if (!bytes || bytes.length !== ref.sizeBytes || digest(bytes) !== ref.sha256) {
      const response = await this.request<{ items: Grant[] }>(`/collaboration/projects/${projectId}/objects/download-grants`, { objectIds: [ref.objectId] }, 'POST', signal)
      this.assertOwner()
      const remote = response.items?.[0]
      if (!remote || remote.objectId !== ref.objectId || Number(remote.sizeBytes) !== ref.sizeBytes || remote.sha256 !== ref.sha256) throw new LinkError('INVALID_RESPONSE', '下载授权与所选文件不一致')
      const { url, headers } = this.grant(remote, 'GET')
      const responseBody = await this.http(url, { method: 'GET', headers, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]), redirect: 'error' })
      if (!responseBody.ok) { await responseBody.body?.cancel(); throw new LinkError('DOWNLOAD_FAILED', '文件下载失败，请重试', true) }
      const reader = responseBody.body?.getReader()
      if (!reader) throw new LinkError('DOWNLOAD_FAILED', '文件下载内容为空', true)
      const chunks: Buffer[] = []; let length = 0
      try {
        while (true) { const item = await reader.read(); if (item.done) break; length += item.value.byteLength; if (length > ref.sizeBytes) throw new LinkError('INVALID_OBJECT', '下载文件超出声明大小'); chunks.push(Buffer.from(item.value)) }
      } finally { await reader.cancel().catch(() => undefined) }
      bytes = Buffer.concat(chunks)
      if (bytes.length !== ref.sizeBytes || digest(bytes) !== ref.sha256) throw new LinkError('INVALID_OBJECT', '下载文件完整性校验失败')
      this.assertOwner(); await writeLinkFile(this.file(ref), bytes)
    }
    const candidates = ref.epoch && keys[ref.epoch] ? [keys[ref.epoch]] : Object.values(keys).reverse()
    for (const key of candidates) {
      try { const plain = decryptLinkObject(Buffer.from(key, 'base64url'), 0, 1, bytes); this.assertOwner(); return plain } catch (error) { if (isLinkError(error) && error.code === 'DEVICE_CHANGED') throw error }
    }
    throw new LinkError('PROJECT_KEY_REQUIRED', '需要更新项目访问密钥，请向项目管理者获取')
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
    const files = await Promise.all(entries.filter(entry => entry.isFile() && /^[a-f0-9]{64}(?:\.upload)?$/.test(entry.name)).map(async entry => ({ path: path.join(this.directory, entry.name), stat: await fs.stat(path.join(this.directory, entry.name)) })))
    let size = files.reduce((sum, item) => sum + item.stat.size, 0)
    for (const item of files.sort((a, b) => a.stat.mtimeMs - b.stat.mtimeMs)) { if (size <= 256 * 1024 ** 2) break; await fs.unlink(item.path).catch(() => undefined); size -= item.stat.size }
  }
}
