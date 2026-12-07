import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { LinkApi, LinkError, linkId, linkKey, sha256, writeLinkFile } from './linkApi'

const MAGIC = Buffer.from('MML1')
export const LINK_OBJECT_OVERHEAD = 40
const OVERHEAD = LINK_OBJECT_OVERHEAD
const OBJECT_LIMIT = 8 * 1024 ** 2
export const TRANSFER_LIMIT = 32 * 1024 ** 2
export const STORAGE_LIMIT = 128 * 1024 ** 2
export const LINK_BLOCK_BYTES = OBJECT_LIMIT - OVERHEAD
const dataPerBlock = LINK_BLOCK_BYTES

export interface LinkObject {
  sizeBytes: number
  sha256: string
}

interface RemoteObject extends LinkObject {
  id?: string
  objectId?: string
  index?: number
  status?: string
}

interface ObjectGrant {
  url: string
  headers?: Record<string, string>
  method?: string
  expiresAt?: string
}

export function linkEntity<T>(value: unknown, key: string): T {
  const outer = value as Record<string, unknown> | null
  return (outer?.[key] ?? outer) as T
}

export function encryptLinkObject(key: Buffer, index: number, count: number, plaintext: Buffer): Buffer {
  const header = Buffer.alloc(24)
  MAGIC.copy(header)
  header.writeUInt32BE(index, 4)
  header.writeUInt32BE(count, 8)
  randomBytes(12).copy(header, 12)
  const cipher = createCipheriv('aes-256-gcm', key, header.subarray(12))
  cipher.setAAD(header)
  return Buffer.concat([header, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()])
}

export function decryptLinkObject(key: Buffer, index: number, count: number, bytes: Buffer): Buffer {
  if (bytes.length <= OVERHEAD || bytes.length > OBJECT_LIMIT || !bytes.subarray(0, 4).equals(MAGIC) ||
      bytes.readUInt32BE(4) !== index || bytes.readUInt32BE(8) !== count) throw new LinkError('INVALID_BLOCK', '对象序号或大小无效')
  const header = bytes.subarray(0, 24)
  const decipher = createDecipheriv('aes-256-gcm', key, header.subarray(12))
  decipher.setAAD(header)
  decipher.setAuthTag(bytes.subarray(-16))
  try { return Buffer.concat([decipher.update(bytes.subarray(24, -16)), decipher.final()]) }
  catch { throw new LinkError('INVALID_BLOCK', '对象密钥或完整性校验失败') }
}

export function storageKey(value: string, projectId: string, revision: string): Buffer {
  if (!/^[A-Za-z0-9_-]{43}$/.test(value) || Buffer.from(value, 'base64url').toString('base64url') !== value) {
    throw new LinkError('INVALID_RECOVERY_KEY', '请输入完整的备份恢复密钥')
  }
  const raw = Buffer.from(value, 'base64url')
  try {
    const info = JSON.stringify(['modmind-link-storage-v1', projectId, revision])
    return Buffer.from(hkdfSync('sha256', raw, Buffer.from('modmind-link-storage-v1'), Buffer.from(info), 32))
  } finally { raw.fill(0) }
}

function objectHash(value: Buffer): string {
  return createHash('sha256').update(value).digest('base64')
}

function objectId(value: RemoteObject): string {
  const id = value.objectId ?? value.id
  if (!linkId(id)) throw new LinkError('INVALID_RESPONSE', '云端对象缺少标识')
  return id
}

function objectBytes(objects: RemoteObject[], max: number): number {
  if (!Array.isArray(objects) || !objects.length || objects.length > (max === TRANSFER_LIMIT ? 8 : 16)) throw new LinkError('INVALID_RESPONSE', '云端对象数量无效')
  let size = 0
  const seen = new Set<string>()
  for (const object of objects) {
    const id = objectId(object)
    if (seen.has(id) || !Number.isSafeInteger(object.sizeBytes) || object.sizeBytes <= OVERHEAD || object.sizeBytes > OBJECT_LIMIT ||
        !/^[a-zA-Z0-9+/]{43}=$/.test(object.sha256)) throw new LinkError('INVALID_RESPONSE', '云端对象大小或校验值无效')
    seen.add(id)
    size += object.sizeBytes
  }
  if (size > max) throw new LinkError('TRANSFER_TOO_LARGE', '云端对象超出本机传输限额')
  return size
}

function signedGrant(value: unknown, method: 'GET' | 'PUT', origin: string): { url: URL; headers: Headers } {
  const grant = linkEntity<ObjectGrant>(value, 'grant')
  let url: URL
  try { url = new URL(grant.url) } catch { throw new LinkError('INVALID_GRANT', '对象短期授权地址无效') }
  const dev = url.origin === origin && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(dev && url.protocol === 'http:')) || url.username || url.password || url.hash ||
      (grant.method && grant.method !== method)) throw new LinkError('INVALID_GRANT', '对象短期授权地址无效')
  if (grant.expiresAt !== undefined && !(Date.parse(grant.expiresAt) > Date.now())) throw new LinkError('GRANT_EXPIRED', '对象授权已过期，请重试', true)
  const headers = new Headers(grant.headers)
  if (headers.has('authorization') || headers.has('cookie') || headers.has('proxy-authorization')) throw new LinkError('INVALID_GRANT', '对象授权返回了额外凭据')
  return { url, headers }
}

export class LinkObjects {
  constructor(private readonly api: LinkApi, private readonly http = fetch) {}

  async prepare(payload: string, directory: string, key: Buffer, limit: number, signal: AbortSignal,
    range?: { offset: number; length: number; prefix: Buffer }): Promise<LinkObject[]> {
    const prior = await fs.readFile(path.join(directory, 'blocks.json'), 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    // Storage retries declare the bytes that will actually be uploaded. A stale
    // JSON descriptor must never become part of a version creation request.
    const reuseStorageBlocks = prior !== undefined && limit === STORAGE_LIMIT
    if (prior && !reuseStorageBlocks) return JSON.parse(prior)
    const input = await fs.open(payload, 'r')
    try {
      const info = await input.stat()
      const length = range?.length ?? info.size
      const prefix = range?.prefix ?? Buffer.alloc(0)
      const offset = range?.offset ?? 0
      const size = length + prefix.length
      const count = Math.ceil(size / dataPerBlock)
      if (!info.isFile() || length <= 0 || offset + length > info.size || size + count * OVERHEAD > limit) {
        throw new LinkError('TRANSFER_TOO_LARGE', '文件超出此传输方式的容量限制')
      }
      await fs.mkdir(directory, { recursive: true, mode: 0o700 })
      const space = await fs.statfs(directory)
      if (!reuseStorageBlocks && space.bavail * space.bsize < size + count * OVERHEAD + 8 * 1024 ** 2) throw new LinkError('DISK_FULL', '没有足够空间准备加密文件')
      const manifest: LinkObject[] = []
      for (let index = 0; index < count; index++) {
        signal.throwIfAborted()
        const position = index * dataPerBlock
        const plain = Buffer.alloc(Math.min(dataPerBlock, size - position))
        const prefixBytes = index === 0 ? prefix.copy(plain) : 0
        const length = plain.length - prefixBytes
        const { bytesRead } = await input.read(plain, prefixBytes, length, offset + position + prefixBytes - prefix.length)
        if (bytesRead !== length) throw new LinkError('PROJECT_CHANGED', '正在准备的文件发生变化')
        const block = path.join(directory, 'object-' + index)
        let bytes: Buffer
        if (reuseStorageBlocks) {
          if ((await fs.stat(block)).size !== plain.length + OVERHEAD) throw new LinkError('INVALID_BLOCK', '暂存块大小已变化，请重新准备备份')
          bytes = await fs.readFile(block)
          if (!decryptLinkObject(key, index, count, bytes).equals(plain)) throw new LinkError('INVALID_BLOCK', '暂存块与工程包不一致，请重新准备备份')
        } else {
          bytes = encryptLinkObject(key, index, count, plain)
          await writeLinkFile(block, bytes)
        }
        manifest.push({ sizeBytes: bytes.length, sha256: objectHash(bytes) })
      }
      const serialized = JSON.stringify(manifest)
      if (prior !== serialized) await writeLinkFile(path.join(directory, 'blocks.json'), serialized)
      return manifest
    } finally { await input.close() }
  }

  async upload(route: string, remote: RemoteObject[], directory: string, limit: number, signal: AbortSignal, progress: (done: number, total: number) => void): Promise<void> {
    const total = objectBytes(remote, limit)
    let done = 0
    for (const [index, object] of remote.entries()) {
      signal.throwIfAborted()
      const id = objectId(object)
      const body = { objectId: id }
      const data = await fs.readFile(path.join(directory, 'object-' + (object.index ?? index)))
      if (data.length !== object.sizeBytes || objectHash(data) !== object.sha256) throw new LinkError('INVALID_BLOCK', '本机暂存和云端清单不一致')
      if (!['uploaded', 'complete', 'verified', 'ready', 'confirmed'].includes(object.status ?? '')) {
        let alreadyUploaded = false
        const attempt = path.join(directory, 'attempt-' + sha256(id))
        const prior = await fs.stat(attempt).then(() => true, () => false)
        if (prior) {
          try {
            await this.api.request(route + '/complete-upload', { method: 'POST', body, signal })
            alreadyUploaded = true
          } catch (error) {
            if (!(error instanceof LinkError) || !/MISSING|INCOMPLETE|NOT_UPLOADED|NOT_FOUND|OBJECT_NOT_READY/.test(error.code)) throw error
          }
        }
        if (!alreadyUploaded) {
          const reply = await this.api.request(route + '/upload-grants', { method: 'POST', body, signal })
          const grant = signedGrant(reply, 'PUT', this.api.origin)
          await writeLinkFile(attempt, '')
          const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(90_000)])
          let result: Response | undefined
          try {
            result = await this.http(grant.url, { method: 'PUT', headers: grant.headers, body: new Uint8Array(data), credentials: 'omit', redirect: 'error', signal: requestSignal })
            await result.body?.cancel()
          } catch { signal.throwIfAborted() }
          if (result && !result.ok && result.status !== 412 && result.status < 500) throw new LinkError('UPLOAD_FAILED', '对象上传失败，请重试', true)
          await this.api.request(route + '/complete-upload', { method: 'POST', body, signal })
        }
      }
      done += object.sizeBytes
      progress(done, total)
    }
  }

  async download(route: string, remote: RemoteObject[], directory: string, limit: number, key: Buffer, signal: AbortSignal,
    progress: (done: number, total: number) => void, reuseGrants = false): Promise<string> {
    const total = objectBytes(remote, limit)
    await fs.mkdir(directory, { recursive: true, mode: 0o700 })
    const space = await fs.statfs(directory)
    if (space.bavail * space.bsize < total * 2 + 8 * 1024 ** 2) throw new LinkError('DISK_FULL', '没有足够空间下载和校验')
    const out = path.join(directory, 'download-' + linkKey())
    const output = await fs.open(out, 'wx', 0o600)
    let done = 0
    let success = false
    try {
      const ordered = [...remote].sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      for (const [index, object] of ordered.entries()) {
        signal.throwIfAborted()
        if (object.index !== undefined && object.index !== index) throw new LinkError('INVALID_BLOCK', '对象清单块号不连续')
        const objectFile = path.join(directory, 'received-' + sha256(objectId(object)))
        let data: Buffer | undefined = await fs.readFile(objectFile).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error
          return undefined
        })
        if (!data || data.length !== object.sizeBytes || objectHash(data) !== object.sha256) {
          const id = objectId(object)
          const response = await this.api.request(route + '/download-grants', {
            method: 'POST', body: { objectId: id }, signal,
            key: reuseGrants ? 'batch-get-' + sha256(id + ':' + Math.floor(Date.now() / 30_000)) : undefined
          })
          const grant = signedGrant(response, 'GET', this.api.origin)
          data = await this.downloadBlock(grant, object, signal, offset => progress(done + offset, total))
          await writeLinkFile(objectFile, data)
        }
        await output.writeFile(decryptLinkObject(key, index, ordered.length, data))
        done += object.sizeBytes
        progress(done, total)
      }
      await output.sync()
      success = true
      return out
    } finally {
      await output.close()
      if (!success) await fs.rm(out, { force: true }).catch(() => undefined)
    }
  }

  private async downloadBlock(grant: { url: URL; headers: Headers }, object: RemoteObject, signal: AbortSignal, progress: (bytes: number) => void): Promise<Buffer> {
    let response: Response
    try { response = await this.http(grant.url, { headers: grant.headers, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(90_000)]) }) }
    catch { signal.throwIfAborted(); throw new LinkError('DOWNLOAD_FAILED', '对象下载中断，可重新尝试', true) }
    const reader = response.body?.getReader()
    if (!reader) throw new LinkError('DOWNLOAD_FAILED', '对象下载失败，请重试', true)
    const data = Buffer.alloc(object.sizeBytes)
    let offset = 0
    try {
      if (response.status !== 200) throw new LinkError('DOWNLOAD_FAILED', '对象授权暂不可用，请重试', true)
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        if (offset + value.length > data.length) throw new LinkError('INVALID_BLOCK', '对象下载超出申报大小')
        data.set(value, offset)
        offset += value.length
        progress(offset)
      }
    } catch (error) {
      signal.throwIfAborted()
      if (error instanceof LinkError) throw error
      throw new LinkError('DOWNLOAD_FAILED', '对象下载中断，可重新尝试', true)
    } finally { await reader.cancel().catch(() => undefined) }
    if (offset !== object.sizeBytes || objectHash(data) !== object.sha256) throw new LinkError('INVALID_BLOCK', '下载对象校验失败')
    return data
  }
}
