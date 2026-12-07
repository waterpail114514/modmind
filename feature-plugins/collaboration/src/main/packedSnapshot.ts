import * as fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { LinkError, sha256, writeLinkFile } from '../../../../src/main/linkApi'
import { COLLAB_IGNORE, uploadVersion } from './collaborationIgnore'
import { readLinkProjectFile, PROJECT_LINK_FORMAT, type ProjectBundle } from '../../../../src/main/linkProjectFiles'
import { encryptLinkObject, LINK_BLOCK_BYTES } from '../../../../src/main/linkObjects'
import type { CollaborationObjectRef } from './collaborationObjects'
import { mapTransfers, TRANSFER_CONCURRENCY } from './collaborationTransfers'

export const PACK_BYTES = 64 * 1024 ** 2
export type PackDescriptor = [size: number, digest: string]
type Slice = [pack: number, offset: number, length: number]
export interface PackedManifest extends ProjectBundle {
  kind: 'modmind.collaboration.packed.v2' | 'modmind.collaboration.packed.v3'
  epoch: string
  baseVersionId: string | null
  packs: PackDescriptor[]
  parts: Slice[][]
}
type CollaborationFile = ProjectBundle['files'][number] & { objects: CollaborationObjectRef[] }
export type PackCache = Record<string, PackDescriptor>
export type UploadPart = { descriptor: PackDescriptor; file?: string }
const checksum = (bytes: Buffer) => createHash('sha256').update(bytes).digest('base64')
export const packId = (project: string, descriptor: PackDescriptor) => sha256(JSON.stringify(['modmind-pack-v2', project, ...descriptor])).slice(0, 32)
export function expandPacked(m: PackedManifest, project: string) {
  if (!Array.isArray(m.parts) || m.parts.length !== m.files.length || !Array.isArray(m.packs) || m.packs.length > 64 ||
    typeof m.epoch !== 'string' || m.packs.some(p => !Array.isArray(p) || p.length !== 2 || !Number.isSafeInteger(p[0]) || p[0] <= 40 || p[0] > PACK_BYTES || !/^[A-Za-z0-9+/]{43}=$/.test(p[1]))) throw new LinkError('INVALID_OBJECT', '协作数据包索引无效')
  const refs = m.packs.map(p => ({ objectId: packId(project, p), sizeBytes: p[0], sha256: p[1], epoch: m.epoch }))
  const entries = m.files.map((file, i) => {
    const slices = m.parts[i]
    if (!Array.isArray(slices) || slices.length > 64) throw new LinkError('INVALID_OBJECT', '协作文件分块无效')
    let size = 0
    const objects: CollaborationObjectRef[] = slices.map(slice => {
      if (!Array.isArray(slice) || slice.length !== 3 || !slice.every(Number.isSafeInteger)) throw new LinkError('INVALID_OBJECT', '协作文件分块格式无效')
      const [index, offset, length] = slice, ref = refs[index]
      if (!ref || offset < 0 || length <= 40 || length > LINK_BLOCK_BYTES + 40 || offset + length > ref.sizeBytes) throw new LinkError('INVALID_OBJECT', '协作文件分块范围无效')
      size += length - 40
      return { ...ref, offset, length }
    })
    if (size !== file.sizeBytes) throw new LinkError('INVALID_OBJECT', '协作文件分块大小不符')
    return { ...file, objects }
  })
  return { format: m.format, projectId: m.projectId, revision: m.revision, sizeBytes: m.sizeBytes, files: m.files, conversations: m.conversations,
    baseRevision: m.baseRevision, baseVersionId: m.baseVersionId, kind: 'modmind.collaboration.v2' as const, entries }
}

export function encryptedJson(value: unknown, key: Buffer) {
  const raw = Buffer.from(JSON.stringify(value))
  if (raw.length > 12 * 1024 ** 2) throw new LinkError('OBJECT_TOO_LARGE', '项目清单过大')
  const compressed = gzipSync(raw)
  if (compressed.length > LINK_BLOCK_BYTES) throw new LinkError('OBJECT_TOO_LARGE', '压缩后的项目清单过大')
  return encryptLinkObject(key, 0, 1, compressed)
}
export async function stagePart(dir: string, bytes: Buffer): Promise<UploadPart> {
  const file = path.join(dir, sha256(bytes))
  await writeLinkFile(file, bytes)
  return { file, descriptor: [bytes.length, checksum(bytes)] }
}
export async function packSnapshot(root: string, dir: string, project: string, epoch: string, key: Buffer,
  baseVersionId: string | null, baseRevision: string | null, cache: PackCache, signal: AbortSignal, incremental?: { previous: Array<CollaborationFile>; cacheDirectory: string }) {
  const version = await uploadVersion(root, signal)
  const original = new Map(incremental?.previous.map(entry => [entry.path, entry]))
  const sameContent = new Map(incremental?.previous.filter(file => file.objects.every(ref => ref.epoch === epoch))
    .map(file => [file.sha256, file]))
  const reusableFiles = version.files.map(file => {
    const previous = sameContent.get(file.sha256)
    return previous?.sizeBytes === file.sizeBytes ? previous.objects : undefined
  })
  const parts: Slice[][] = version.files.map(() => [])
  const layout: Array<Array<CollaborationObjectRef | Slice>> = version.files.map(() => [])
  const blockHashes = new Map<number, string[]>()
  type Block = { file: number; start: number; length: number }
  const targetSize = incremental ? 8 * 1024 ** 2 : Math.max(8 * 1024 ** 2, Math.min(PACK_BYTES, Math.ceil(version.sizeBytes / 4)))
  const groups: Block[][] = []
  let group: Block[] = [], size = 0
  for (const [index, file] of version.files.entries()) {
    signal.throwIfAborted()
    const prior = original.get(file.path)
    if (reusableFiles[index]) continue
    if (file.sizeBytes > LINK_BLOCK_BYTES * 64) throw new LinkError('FILE_TOO_LARGE', '单个文件超过协作传输上限：' + file.path)
    if (incremental && file.sizeBytes > LINK_BLOCK_BYTES) {
      const bytes = await readLinkProjectFile(root, file.path)
      if (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256) throw new LinkError('PROJECT_CHANGED', '计算文件差异时工程已修改')
      const hashes: string[] = []
      for (let offset = 0; offset < bytes.length; offset += LINK_BLOCK_BYTES) {
        hashes.push(sha256(bytes.subarray(offset, offset + LINK_BLOCK_BYTES)))
      }
      blockHashes.set(index, hashes)
    }
    for (let start = 0; start < file.sizeBytes; start += LINK_BLOCK_BYTES) {
      const length = Math.min(LINK_BLOCK_BYTES, file.sizeBytes - start)
      const blockIndex = start / LINK_BLOCK_BYTES
      const hash = blockHashes.get(index)?.[blockIndex]
      const previous = prior?.objects[blockIndex]
      if (hash && previous?.blockHash === hash && previous.epoch === epoch && (previous.length ?? previous.sizeBytes) === length + 40) {
        layout[index].push(previous)
        continue
      }
      if (size && size + length + 40 > targetSize) { groups.push(group); group = []; size = 0 }
      const slice: Slice = [groups.length, size, length + 40]
      parts[index].push(slice)
      layout[index].push(slice)
      group.push({ file: index, start, length })
      size += length + 40
    }
  }
  if (group.length) groups.push(group)
  const nextCache: PackCache = {}, blobs: UploadPart[] = []
  let held: { index: number; bytes: Buffer } | undefined
  for (const blocks of groups) {
    signal.throwIfAborted()
    const signature = sha256(JSON.stringify([project, epoch, blocks.map(b => [version.files[b.file].sha256, b.start, b.length])]))
    let blob: UploadPart | undefined = cache[signature] ? { descriptor: cache[signature] } : undefined
    const pending = incremental && path.join(incremental.cacheDirectory, signature + '.pack')
    if (!blob && pending) {
      const bytes = await fs.readFile(pending).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
      if (bytes && bytes.length === blocks.reduce((n, b) => n + b.length + 40, 0)) {
        const expected = await fs.readFile(pending + '.sha', 'utf8').catch(() => '')
        if (expected === checksum(bytes)) blob = { file: pending, descriptor: [bytes.length, checksum(bytes)] }
      }
    }
    if (!blob) {
      const pieces = new Array<Buffer>(blocks.length)
      // Read small files concurrently. Larger files are verified once before slicing across packs.
      const byFile = new Map<number, number[]>()
      blocks.forEach((b, i) => { const list = byFile.get(b.file); if (list) list.push(i); else byFile.set(b.file, [i]) })
      const indexes = [...byFile.keys()]
      const large = indexes.some(i => version.files[i].sizeBytes > LINK_BLOCK_BYTES)
      await mapTransfers(indexes, signal, large ? 1 : TRANSFER_CONCURRENCY, async (index, active) => {
        const file = version.files[index]
        const bytes = held?.index === index ? held.bytes : await readLinkProjectFile(root, file.path)
        if (held?.index !== index && (bytes.length !== file.sizeBytes || sha256(bytes) !== file.sha256)) throw new LinkError('PROJECT_CHANGED', '工程在打包期间发生变化')
        if (file.sizeBytes > LINK_BLOCK_BYTES) held = { index, bytes }
        for (const i of byFile.get(index)!) {
          const b = blocks[i]
          active.throwIfAborted()
          pieces[i] = encryptLinkObject(key, 0, 1, bytes.subarray(b.start, b.start + b.length))
        }
      })
      const bytes = Buffer.concat(pieces)
      if (pending) {
        await writeLinkFile(pending, bytes)
        await writeLinkFile(pending + '.sha', checksum(bytes))
        blob = { descriptor: [bytes.length, checksum(bytes)], file: pending }
      } else blob = await stagePart(dir, bytes)
    }
    nextCache[signature] = blob.descriptor
    blobs.push(blob)
  }
  const local = JSON.parse((await readLinkProjectFile(root, 'modmind.project.json')).toString())
  const ignoreHash = version.files.find(file => file.path === COLLAB_IGNORE)?.sha256
  // Readers of v3 preserve newly excluded files when applying the shared rules.
  const manifest: PackedManifest = { ...version, format: PROJECT_LINK_FORMAT, projectId: local.projectId,
    kind: ignoreHash ? 'modmind.collaboration.packed.v3' : 'modmind.collaboration.packed.v2',
    conversations: [], epoch, baseVersionId, baseRevision, packs: blobs.map(b => b.descriptor), parts }
  const entries = version.files.map((file, i) => {
    if (reusableFiles[i]) return { ...file, objects: reusableFiles[i] }
    return { ...file, objects: layout[i].map((block, blockIndex) => {
      if (!Array.isArray(block)) return block
      const [index, offset, length] = block
      const descriptor = blobs[index].descriptor
      return { objectId: packId(project, descriptor), sizeBytes: descriptor[0], sha256: descriptor[1], epoch, offset, length, blockHash: blockHashes.get(i)?.[blockIndex] }
    }) }
  })
  const expanded: ProjectBundle & {kind:'modmind.collaboration.v2';baseVersionId:string|null;entries:CollaborationFile[]} = { ...version, projectId: local.projectId as string, format: PROJECT_LINK_FORMAT, kind: 'modmind.collaboration.v2' as const,
    baseVersionId, baseRevision, conversations: [], entries }
  const manifestBlob = await stagePart(dir, encryptedJson(manifest, key))
  return { expanded, revision: version.revision, ignoreHash, nextCache, blobs, manifestBlob }
}
