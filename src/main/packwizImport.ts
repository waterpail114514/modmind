import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parse as parseToml } from 'smol-toml'
import { assertContentTarget } from './contentInstallTransaction'
import { isMinecraftVersion } from './existingProjectMetadata'
import type { ExternalModpackInspection } from './modpackImportService'

function relativePath(value: unknown): string {
  if (typeof value !== 'string' || !value || value.length > 1000 || /[\\\x00-\x1f:]/.test(value) || value.startsWith('/') || value.split('/').some(part => !part || part === '.' || part === '..') || /^(?:\.git|\.modmind|node_modules)(?:\/|$)/i.test(value)) throw new Error('packwiz 文件路径无效')
  return value
}
async function read(root: string, relative: string): Promise<Buffer | null> {
  const target = path.join(root, relativePath(relative))
  await assertContentTarget(root, target)
  const stat = await fs.stat(target).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
  if (!stat) return null
  if (!stat.isFile() || stat.size > 2 * 1024 * 1024) throw new Error('packwiz 元数据文件过大或不是普通文件')
  return fs.readFile(target)
}
function verify(bytes: Buffer, algorithm: unknown, expected: unknown): void {
  if (expected === undefined) return
  if (typeof algorithm !== 'string' || !['sha1', 'sha256', 'sha512'].includes(algorithm) || typeof expected !== 'string' || !/^[\da-f]+$/i.test(expected) || createHash(algorithm).update(bytes).digest('hex') !== expected.toLowerCase()) throw new Error('packwiz 元数据哈希不匹配或算法不支持')
}

/** Inspect local metadata only. Inspection never executes packwiz or fetches its index. */
export async function inspectPackwiz(root: string): Promise<ExternalModpackInspection | null> {
  const bytes = await read(root, 'pack.toml')
  if (!bytes) return null
  const pack = parseToml(bytes.toString('utf8')) as Record<string, any>
  if (typeof pack['pack-format'] !== 'string' || !pack['pack-format'].startsWith('packwiz:')) return null
  const versions = pack.versions ?? {}, targets = (['fabric', 'forge', 'neoforge', 'quilt'] as const).filter(key => typeof versions[key] === 'string')
  const loader = targets.length === 1 ? targets[0] : undefined
  const inspection: ExternalModpackInspection = {
    root, format: 'packwiz', layout: 'instance', name: typeof pack.name === 'string' ? pack.name : undefined,
    loader, loaderVersion: loader ? versions[loader] : undefined,
    minecraftVersion: typeof versions.minecraft === 'string' && isMinecraftVersion(versions.minecraft) ? versions.minecraft : undefined,
    localModFiles: [], overrideFiles: [], remoteFiles: [], unresolvedDependencyCount: 0, warnings: []
  }
  const indexPath = relativePath(pack.index?.file ?? 'index.toml'), indexBytes = await read(root, indexPath)
  if (!indexBytes) { inspection.unresolvedDependencyCount++; inspection.warnings.push('packwiz 索引缺失，已识别工程类型和目标版本；补齐索引后才能接管。'); return inspection }
  verify(indexBytes, pack.index?.['hash-format'], pack.index?.hash)
  const index = parseToml(indexBytes.toString('utf8')) as Record<string, any>
  if (!Array.isArray(index.files) || index.files.length > 10_000) throw new Error('packwiz 索引文件列表无效或过大')
  const seen = new Set<string>()
  const destinations = new Set<string>()
  for (const entry of index.files) {
    const relative = relativePath(entry.file)
    if (seen.has(relative.toLowerCase())) throw new Error('packwiz 索引包含重复路径')
    seen.add(relative.toLowerCase())
    if (!entry.metafile) {
      const target = path.join(root, relative)
      await assertContentTarget(root, target)
      if (!(await fs.stat(target).catch(() => null))?.isFile()) inspection.unresolvedDependencyCount++
      else if (/^mods\/[^/]+\.jar$/i.test(relative)) inspection.localModFiles.push(relative)
      else inspection.overrideFiles.push(relative)
      continue
    }
    const metadata = await read(root, relative)
    if (!metadata) { inspection.unresolvedDependencyCount++; continue }
    verify(metadata, entry['hash-format'] ?? index['hash-format'], entry.hash)
    const file = parseToml(metadata.toString('utf8')) as Record<string, any>
    // Packwiz's interactive optional-file choices are not an import default.
    // Keep them explicit until a selection/export supplies a concrete pack.
    if (file.option?.optional === true) {
      inspection.unresolvedDependencyCount++
      inspection.warnings.push(`packwiz 含可选文件 ${relative}，请先在 packwiz 中确认选择并导出 Modrinth 或 CurseForge 包。`)
      continue
    }
    const destination = relativePath(path.posix.join(path.posix.dirname(relative), relativePath(file.filename)))
    if (destinations.has(destination.toLowerCase())) throw new Error('packwiz 包含重复的下载目标')
    destinations.add(destination.toLowerCase())
    if (!/^(?:mods|resourcepacks|shaderpacks)\/[^/]+$/.test(destination)) throw new Error('packwiz 下载路径不属于受支持的内容目录')
    const download = file.download ?? {}
    if (download.url && download.mode !== 'metadata:curseforge') {
      let url: URL
      try { url = new URL(download.url) } catch { throw new Error('packwiz 下载地址无效') }
      const algorithm = download['hash-format'], hash = download.hash
      const length = algorithm === 'sha512' ? 128 : algorithm === 'sha256' ? 64 : algorithm === 'sha1' ? 40 : 0
      if (url.protocol !== 'https:' || url.username || url.password || !length || typeof hash !== 'string' || hash.length !== length || !/^[\da-f]+$/i.test(hash)) throw new Error('packwiz 下载地址或哈希无效')
      inspection.remoteFiles.push({ path: destination, downloads: [url.toString()], hashes: { [algorithm]: hash.toLowerCase() }, ...(file.side === 'client' || file.side === 'server' ? { side: file.side } : {}) })
    } else {
      // Resolve the exact CurseForge file through the existing pack installer.
      const cf = file.update?.curseforge
      if (Number.isSafeInteger(cf?.['project-id']) && cf['project-id'] > 0 && Number.isSafeInteger(cf?.['file-id']) && cf['file-id'] > 0) {
        (inspection.curseForgeReferences ??= []).push({ projectID: cf['project-id'], fileID: cf['file-id'], required: true })
      } else inspection.unresolvedDependencyCount++
    }
  }
  if (inspection.unresolvedDependencyCount) inspection.warnings.push(`packwiz 有 ${inspection.unresolvedDependencyCount} 项缺失或尚未确认的内容；请处理上述提示后再接管，不会跳过这些文件。`)
  return inspection
}
