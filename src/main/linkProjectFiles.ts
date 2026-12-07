import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform, type Readable } from 'node:stream'
import { ZipFile } from 'yazl'
import { open, type Entry, type ZipFile as ZipReader } from 'yauzl'
import { LinkError, linkId, sha256 } from './linkApi'

export const PROJECT_LINK_FORMAT = 'modmind.project-zip.v1'
export const PROJECT_MANIFEST = 'modmind.project.json'
const LINK_MANIFEST = 'handoff.json'
const MAX_FILES = 20_000
const MAX_PROJECT_BYTES = 2 * 1024 ** 3
const MAX_MANIFEST_BYTES = 12 * 1024 ** 2
export const MAX_HANDOFF_MESSAGES = 1900
const excludedDirectories = new Set([
  '.git', '.gradle', '.modmind', '.modtool', '.idea', 'node_modules', 'build', 'out', 'target', 'dist',
  'run', 'run-client', 'run-server', 'logs', 'crash-reports', 'headlessmc', '__pycache__'
])
const reservedName = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[. ]|$)/i
const unsafePath = /[<>:"\\|?*\u0000-\u001f\u007f]/

export interface LinkFile {
  path: string
  sizeBytes: number
  sha256: string
}

export interface ProjectVersion {
  revision: string
  files: LinkFile[]
  sizeBytes: number
}

export interface PortableConversation {
  id: string
  title: string
  surface: 'workspace' | 'inspiration'
  messages: { role: 'user' | 'assistant'; text: string }[]
}

export interface ProjectBundle extends ProjectVersion {
  format: typeof PROJECT_LINK_FORMAT
  projectId: string
  baseRevision: string | null
  conversations: PortableConversation[]
}

function included(relative: string, directory: boolean): boolean {
  const name = path.posix.basename(relative).toLowerCase()
  if (directory) return !excludedDirectories.has(name)
  if (name === '.ds_store' || relative.toLowerCase() === 'exports/mobile.project.json' || relative.toLowerCase() === 'modmind-transfer.json') return false
  return name !== '.git' && !/^(?:\.env(?:\.|$)|\.npmrc$|\.pypirc$|id_(?:rsa|ecdsa|ed25519)(?:\.|$))/.test(name) &&
    !/\.(?:log|tmp|pyc|pyo|pem|pfx|p12|jks|keystore|key)$/i.test(name)
}

function safeRelative(relative: unknown): relative is string {
  return typeof relative === 'string' && relative.length > 0 && Buffer.byteLength(relative) <= 1024 && !unsafePath.test(relative) &&
    relative.split('/').every(part => part && part !== '.' && part !== '..' && !/[. ]$/.test(part) && !reservedName.test(part))
}

function sortFiles(files: LinkFile[]): LinkFile[] {
  return files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
}

export function versionOf(files: LinkFile[]): ProjectVersion {
  const hash = createHash('sha256').update('modmind-project-revision-v1\0')
  let sizeBytes = 0
  for (const file of sortFiles(files)) {
    hash.update(file.path).update('\0').update(String(file.sizeBytes)).update('\0').update(file.sha256).update('\0')
    sizeBytes += file.sizeBytes
  }
  return { files, sizeBytes, revision: 'sha256-' + hash.digest('hex') }
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value && typeof value === 'object') {
    return '{' + Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, entry]) => JSON.stringify(key) + ':' + canonicalJson(entry)).join(',') + '}'
  }
  return JSON.stringify(value)
}

async function portableManifest(root: string): Promise<Buffer> {
  const file = path.join(root, PROJECT_MANIFEST)
  const stat = await fs.lstat(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw new LinkError('INVALID_PROJECT', '工程清单无法安全读取')
  const value = JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>
  delete value.path
  return Buffer.from(canonicalJson(value))
}

const hashCache = new Map<string, { fingerprint: string; hash: string }>()
async function linkFileHash(target: string, stat: Awaited<ReturnType<typeof fs.lstat>>, signal?: AbortSignal): Promise<string> {
  const fingerprint = [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join('/')
  const cached = hashCache.get(target)
  if (cached?.fingerprint === fingerprint) return cached.hash
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(target, { signal })) hash.update(chunk)
  const after = await fs.lstat(target)
  if (!after.isFile() || [after.size, after.mtimeMs, after.ctimeMs, after.ino].join('/') !== fingerprint) {
    throw new LinkError('PROJECT_CHANGED', '工程文件正在变化，请稍后重试')
  }
  const value = hash.digest('hex')
  hashCache.set(target, { fingerprint, hash: value })
  if (hashCache.size > 16_000) hashCache.delete(hashCache.keys().next().value!)
  return value
}

export type ProjectExclusion = (relative: string, directory: boolean) => boolean

export async function projectVersion(root: string, signal?: AbortSignal, archivedManifest = false, exclude?: ProjectExclusion): Promise<ProjectVersion> {
  const actualRoot = await fs.realpath(root)
  const files: LinkFile[] = []
  const keys = new Set<string>()
  let bytes = 0
  let entries = 0
  const walk = async (dir: string, relative = '', depth = 0): Promise<void> => {
    if (depth > 48) throw new LinkError('PROJECT_TOO_LARGE', '工程目录层级过深')
    const directory = await fs.opendir(dir)
    for await (const entry of directory) {
      signal?.throwIfAborted()
      const name = relative ? relative + '/' + entry.name : entry.name
      if (exclude?.(name, entry.isDirectory())) continue
      if (++entries > MAX_FILES) throw new LinkError('PROJECT_TOO_LARGE', '工程文件数量超出联动限制')
      if (!included(name, entry.isDirectory())) continue
      if (!safeRelative(name)) throw new LinkError('INVALID_PROJECT_PATH', '工程含有不兼容的文件名')
      const key = name.normalize('NFC').toLowerCase()
      if (keys.has(key)) throw new LinkError('INVALID_PROJECT_PATH', '工程含有跨平台重名文件')
      keys.add(key)
      const target = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        await walk(target, name, depth + 1)
        continue
      }
      if (!entry.isFile()) throw new LinkError('INVALID_PROJECT_PATH', '联动工程含有符号链接或特殊文件')
      const stat = await fs.lstat(target)
      if (!stat.isFile()) throw new LinkError('PROJECT_CHANGED', '工程文件正在变化，请稍后重试')
      bytes += stat.size
      if (bytes > MAX_PROJECT_BYTES) throw new LinkError('PROJECT_TOO_LARGE', '工程超出 2 GiB 联动扫描限制')
      if (name === PROJECT_MANIFEST && !archivedManifest) {
        const manifest = await portableManifest(actualRoot)
        files.push({ path: name, sizeBytes: manifest.length, sha256: sha256(manifest) })
      } else {
        files.push({ path: name, sizeBytes: stat.size, sha256: await linkFileHash(target, stat, signal) })
      }
    }
  }
  await walk(actualRoot)
  if (!files.some(file => file.path === PROJECT_MANIFEST)) throw new LinkError('INVALID_PROJECT', '找不到工程清单')
  return versionOf(files)
}

export function compareProjectVersions(before: ProjectVersion, after: ProjectVersion): { path: string; before?: string; after?: string }[] {
  const previous = new Map(before.files.map(file => [file.path, file.sha256]))
  const changes: ReturnType<typeof compareProjectVersions> = []
  for (const file of after.files) {
    const hash = previous.get(file.path)
    if (hash !== file.sha256) changes.push({ path: file.path, before: hash, after: file.sha256 })
    previous.delete(file.path)
  }
  for (const [file, hash] of previous) changes.push({ path: file, before: hash })
  return changes
}

/** Use exactly the same portable bytes as projectVersion and exportProjectBundle. */
export async function readLinkProjectFile(root: string, relative: string): Promise<Buffer> {
  if (!safeRelative(relative) || !included(relative, false)) throw new LinkError('INVALID_PROJECT_PATH', '工程文件路径无效')
  const actualRoot = await fs.realpath(root)
  const target = path.join(actualRoot, relative)
  const resolved = await fs.realpath(target)
  const within = path.relative(actualRoot, resolved)
  if (!within || within.startsWith('..') || path.isAbsolute(within) || !(await fs.lstat(target)).isFile()) throw new LinkError('INVALID_PROJECT_PATH', '工程文件已移出项目目录')
  return relative === PROJECT_MANIFEST ? portableManifest(actualRoot) : fs.readFile(target)
}

export async function exportProjectBundle(
  root: string, destination: string, projectId: string, baseRevision: string | null, conversations: PortableConversation[],
  signal?: AbortSignal, maxZipBytes = MAX_PROJECT_BYTES
): Promise<ProjectBundle> {
  if (!linkId(projectId)) throw new LinkError('INVALID_PROJECT', '工程标识无效')
  if (conversations.reduce((total, chat) => total + chat.messages.length, 0) > MAX_HANDOFF_MESSAGES) throw new LinkError('HISTORY_TOO_LARGE', '一个工程包最多交接 1900 条可见消息')
  const version = await projectVersion(root, signal)
  const manifest: ProjectBundle = { format: PROJECT_LINK_FORMAT, projectId, baseRevision, ...version, conversations }
  const metadata = Buffer.from(JSON.stringify(manifest))
  if (metadata.length > MAX_MANIFEST_BYTES) throw new LinkError('PROJECT_TOO_LARGE', '交接清单超出大小限制')
  const zip = new ZipFile()
  zip.addBuffer(metadata, LINK_MANIFEST)
  zip.addBuffer(await portableManifest(root), 'project/' + PROJECT_MANIFEST)
  for (const file of version.files) {
    if (file.path !== PROJECT_MANIFEST) zip.addFile(path.join(root, file.path), 'project/' + file.path)
  }
  const output = createWriteStream(destination, { flags: 'wx', mode: 0o600 })
  zip.on('error', error => (zip.outputStream as Readable).destroy(error))
  let compressedBytes = 0
  const bound = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      compressedBytes += chunk.length
      if (compressedBytes > maxZipBytes) callback(new LinkError('TRANSFER_TOO_LARGE', '工程压缩包超出联动容量限制'))
      else callback(null, chunk)
    }
  })
  const completed = pipeline(zip.outputStream, bound, output, { signal })
  zip.end()
  try {
    await completed
    if ((await projectVersion(root, signal)).revision !== manifest.revision) throw new LinkError('PROJECT_CHANGED', '工程在打包期间发生变化，请重新发送')
    return manifest
  } catch (error) {
    if (output.bytesWritten > 0) await fs.rm(destination, { force: true }).catch(() => undefined)
    throw error
  }
}

function openZip(source: string): Promise<ZipReader> {
  return new Promise((resolve, reject) => open(source, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true }, (error, zip) =>
    error ? reject(error) : resolve(zip)))
}

function nextEntry(zip: ZipReader): Promise<Entry | null> {
  return new Promise((resolve, reject) => {
    const clean = () => {
      zip.removeListener('entry', entry)
      zip.removeListener('end', end)
      zip.removeListener('error', error)
    }
    const entry = (value: Entry) => { clean(); resolve(value) }
    const end = () => { clean(); resolve(null) }
    const error = (cause: Error) => { clean(); reject(cause) }
    zip.once('entry', entry).once('end', end).once('error', error)
    zip.readEntry()
  })
}

function zipStream(zip: ZipReader, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolve, reject) => zip.openReadStream(entry, (error, stream) => error ? reject(error) : resolve(stream)))
}

export function checkBundle(value: ProjectBundle): ProjectBundle {
  if (value?.format !== PROJECT_LINK_FORMAT || !linkId(value.projectId) || !Array.isArray(value.files) || value.files.length > MAX_FILES ||
      !Array.isArray(value.conversations) || value.conversations.length > 50 ||
      !(value.baseRevision === null || /^sha256-[0-9a-f]{64}$/.test(value.baseRevision))) throw new LinkError('INVALID_BUNDLE', '工程交接清单无效')
  const keys = new Set<string>()
  for (const file of value.files) {
    if (!safeRelative(file?.path) || !included(file.path, false) ||
        file.path.split('/').slice(0, -1).some(part => excludedDirectories.has(part.toLowerCase())) ||
        !Number.isSafeInteger(file.sizeBytes) || file.sizeBytes < 0 || !/^[a-f0-9]{64}$/.test(file.sha256)) {
      throw new LinkError('INVALID_BUNDLE', '工程交接文件清单无效')
    }
    const key = file.path.normalize('NFC').toLowerCase()
    if (keys.has(key)) throw new LinkError('INVALID_BUNDLE', '工程交接含有重名文件')
    keys.add(key)
  }
  const version = versionOf(value.files)
  if (version.sizeBytes !== value.sizeBytes || version.sizeBytes > MAX_PROJECT_BYTES || version.revision !== value.revision) {
    throw new LinkError('INVALID_BUNDLE', '工程交接版本或体积校验失败')
  }
  let totalMessages = 0
  for (const chat of value.conversations) {
    if (!linkId(chat?.id) || typeof chat.title !== 'string' || chat.title.length > 200 ||
        !['workspace', 'inspiration'].includes(chat.surface) || !Array.isArray(chat.messages) || (totalMessages += chat.messages.length) > MAX_HANDOFF_MESSAGES ||
        chat.messages.some(message => !['user', 'assistant'].includes(message?.role) || typeof message.text !== 'string' || message.text.length > 64_000)) {
      throw new LinkError('INVALID_BUNDLE', '工程交接对话格式无效')
    }
  }
  return value
}

/** Extract only into a new, caller-owned staging directory. */
export async function receiveProjectBundle(source: string, staging: string, signal?: AbortSignal): Promise<ProjectBundle> {
  const zip = await openZip(source)
  try {
    if (zip.entryCount > MAX_FILES + 1) throw new LinkError('INVALID_BUNDLE', '工程交接文件过多')
    const header = await nextEntry(zip)
    if (!header || header.fileName !== LINK_MANIFEST || header.uncompressedSize > MAX_MANIFEST_BYTES) throw new LinkError('INVALID_BUNDLE', '找不到有效交接清单')
    const chunks: Buffer[] = []
    for await (const chunk of await zipStream(zip, header)) {
      signal?.throwIfAborted()
      chunks.push(Buffer.from(chunk))
    }
    const manifest = checkBundle(JSON.parse(Buffer.concat(chunks).toString('utf8')) as ProjectBundle)
    const space = await fs.statfs(staging)
    if (space.bavail * space.bsize < manifest.sizeBytes + 16 * 1024 ** 2) throw new LinkError('DISK_FULL', '电脑没有足够空间接收工程')
    const pending = new Map(manifest.files.map(file => [file.path, file]))
    let entry: Entry | null
    while ((entry = await nextEntry(zip))) {
      signal?.throwIfAborted()
      const relative = entry.fileName.startsWith('project/') ? entry.fileName.slice(8) : ''
      const file = pending.get(relative)
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000
      if (!file || entry.uncompressedSize !== file.sizeBytes || (mode !== 0 && mode !== 0x8000)) throw new LinkError('INVALID_BUNDLE', '工程交接含有未声明文件或非普通文件')
      const target = path.join(staging, relative)
      await fs.mkdir(path.dirname(target), { recursive: true })
      const stream = await zipStream(zip, entry)
      await pipeline(stream, createWriteStream(target, { flags: 'wx', mode: 0o600 }), { signal })
      if (await linkFileHash(target, await fs.lstat(target), signal) !== file.sha256) throw new LinkError('INVALID_BUNDLE', '文件校验失败：' + relative)
      pending.delete(relative)
    }
    if (pending.size) throw new LinkError('INVALID_BUNDLE', '工程交接缺少文件')
    const project = JSON.parse((await portableManifest(staging)).toString()) as { projectId?: string }
    if (project.projectId !== manifest.projectId) throw new LinkError('INVALID_BUNDLE', '工程标识与交接清单不一致')
    return manifest
  } finally { zip.close() }
}
