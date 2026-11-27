import { createHash } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { JavaLoaderKind, ModpackImportFormat, ModpackLayout, ModpackModuleSide } from '../shared/types'
import { verifiedDownload } from './downloadService'
import { pruneDownloadCache } from './downloadCache'
import { withToolInstallLock } from './managedToolInstall'
import { assertContentTarget, installContentTransaction } from './contentInstallTransaction'
import { parseCurseForgeReferences, type CurseForgePackReference } from './curseForgePackMetadata'
import type { CurseForgePackInstallOptions } from '../../feature-plugins/modpack-mods/src/main/curseForgePackService'
import { nativeFeatureFunction } from './nativeFeatureServices'
import { inspectPackwiz } from './packwizImport'
import { isMinecraftVersion } from './existingProjectMetadata'
const installCurseForgePack = nativeFeatureFunction<typeof import('../../feature-plugins/modpack-mods/src/main/curseForgePackService').installCurseForgePack>('modpack-mods', 'installCurseForgePack')

const PACK_CONTENT_DIRECTORIES = new Set([
  'mods', 'config', 'defaultconfigs', 'kubejs', 'scripts', 'resourcepacks', 'shaderpacks',
  'datapacks', 'global_packs', 'openloader', 'patchouli_books', 'fancymenu_data', 'paxi', 'defaultoptions'
])
const RUNTIME_DIRECTORIES = new Set([
  '.modmind', '.git', '.gradle', 'assets', 'libraries', 'versions', 'natives', 'logs',
  'crash-reports', 'saves', 'screenshots', 'downloads', 'node_modules', 'build', 'out', 'run'
])
const PACK_METADATA_FILES = new Set(['modmind.project.json', 'modmind.pack.json', 'modrinth.index.json', 'manifest.json', 'minecraftinstance.json', 'modlist.html', 'instance.cfg', 'mmc-pack.json', 'pack.toml', 'index.toml'])
const MAX_REMOTE_FILE_BYTES = 512 * 1024 * 1024
const MAX_REMOTE_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
const MAX_IMPORT_FILE_COUNT = 100_000
const MAX_IMPORT_TOTAL_BYTES = 8 * 1024 * 1024 * 1024

interface ModrinthFile {
  path?: unknown
  downloads?: unknown
  hashes?: unknown
  env?: { client?: unknown; server?: unknown }
}

interface ModrinthIndex {
  name?: unknown
  dependencies?: unknown
  files?: unknown
}

interface CurseForgeManifest {
  manifestType?: unknown
  name?: unknown
  minecraft?: { version?: unknown; modLoaders?: unknown }
  files?: unknown
  overrides?: unknown
}

function isCurseForgeManifest(value: CurseForgeManifest | null): value is CurseForgeManifest {
  return Boolean(value && (value.manifestType === 'minecraftModpack' || value.minecraft && typeof value.minecraft === 'object' || Array.isArray(value.files) && value.files.length > 0 && value.files.every(entry => Number.isSafeInteger(entry?.projectID) && Number.isSafeInteger(entry?.fileID))))
}

interface MmcPack {
  components?: unknown
}

export interface ExternalModpackInspection {
  root: string
  format: ModpackImportFormat
  layout: ModpackLayout
  name?: string
  loader?: JavaLoaderKind
  loaderVersion?: string
  minecraftVersion?: string
  localModFiles: string[]
  overrideFiles: string[]
  unresolvedDependencyCount: number
  warnings: string[]
  remoteFiles: Array<{ path: string; downloads: string[]; hashes: Record<string, string>; side?: ModpackModuleSide }>
  curseForgeReferences?: CurseForgePackReference[]
  overridesDirectory?: string
}

export interface ExternalModpackMaterialization {
  copiedFiles: number
  downloadedFiles: number
  unresolvedDependencyCount: number
  warnings: string[]
}

export interface ExternalModpackMaterializationProgress {
  path: string
  fileIndex: number
  fileCount: number
  phase: 'checking' | 'downloading' | 'completed'
  sourceLabel?: string
  attempt?: number
  attemptsPerSource?: number
}

export interface ExternalModpackMaterializationOptions {
  downloadCacheDirectory?: string
  trackDownloadActivities?: boolean
  onProgress?: (progress: ExternalModpackMaterializationProgress) => void
  curseForge?: CurseForgePackInstallOptions
  signal?: AbortSignal
}

function isDirectory(value: Awaited<ReturnType<typeof fs.stat>> | null): boolean {
  return Boolean(value?.isDirectory())
}

async function pathIsDirectory(target: string): Promise<boolean> {
  return isDirectory(await fs.stat(target).catch(() => null))
}

async function readJson<T>(target: string): Promise<T | null> {
  try {
    const stat = await fs.lstat(target)
    if (stat.isSymbolicLink()) throw new Error('整合包元数据不能使用符号链接')
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error('整合包元数据过大或不是普通文件')
    return JSON.parse(await fs.readFile(target, 'utf8')) as T
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

function minecraftVersion(value: unknown): string | undefined {
  return typeof value === 'string' && isMinecraftVersion(value.trim()) ? value.trim() : undefined
}

function loaderFromText(value: unknown): JavaLoaderKind | undefined {
  const text = typeof value === 'string' ? value.toLowerCase() : ''
  if (/^(?:net\.neoforged(?:\.neoforge)?|neoforge(?:d)?(?:[-_:].*)?)$/.test(text)) return 'neoforge'
  if (/^(?:net\.minecraftforge|forge(?:[-_:].*)?)$/.test(text)) return 'forge'
  if (/^(?:org\.quiltmc\.quilt-loader|quilt(?:[-_:].*)?)$/.test(text)) return 'quilt'
  if (/^(?:net\.fabricmc\.fabric-loader|fabric(?:[-_:].*)?)$/.test(text)) return 'fabric'
  return undefined
}

function cleanLoaderVersion(value: unknown): string | undefined {
  const text = typeof value === 'string' ? value.trim() : ''
  return text && text.length <= 120 && /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/.test(text) ? text : undefined
}

function inferDependencyLoader(value: unknown): { loader?: JavaLoaderKind; loaderVersion?: string } {
  const dependencies = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const candidates = [...new Set(Object.keys(dependencies).map(loaderFromText).filter((entry): entry is JavaLoaderKind => Boolean(entry)))]
  const loader = candidates.length === 1 ? candidates[0] : undefined
  if (!loader) return {}
  const match = Object.entries(dependencies).find(([key]) => loaderFromText(key) === loader)
  return { loader, loaderVersion: cleanLoaderVersion(match?.[1]) }
}

function inferCurseForgeLoader(value: unknown): JavaLoaderKind | undefined {
  const entries = Array.isArray(value) ? value : []
  const primary = entries.filter(entry => entry?.primary === true)
  const candidates = [...new Set((primary.length === 1 ? primary : entries).map(entry => loaderFromText(entry?.id)).filter((entry): entry is JavaLoaderKind => Boolean(entry)))]
  return candidates.length === 1 ? candidates[0] : undefined
}

function loaderVersionFromId(value: unknown, loader: JavaLoaderKind | undefined): string | undefined {
  if (typeof value !== 'string' || !loader) return undefined
  const prefix = loader === 'neoforge'
    ? /^(?:neoforge|neoforged)(?:-loader)?[-_:](.+)$/i
    : loader === 'fabric'
      ? /^fabric(?:-loader)?[-_:](.+)$/i
      : loader === 'quilt'
        ? /^quilt(?:-loader)?[-_:](.+)$/i
        : /^forge(?:-loader)?[-_:](.+)$/i
  return cleanLoaderVersion(value.trim().match(prefix)?.[1])
}

function cleanName(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : undefined
}

function safeRelativePath(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const normalized = value.trim().replaceAll('\\', '/').replace(/^\.\/+/, '')
  if (normalized.length > 480 || normalized.startsWith('/') || /^[a-z]:/i.test(normalized) || normalized.split('/').some((part) => !part || part === '.' || part === '..')) return null
  const top = normalized.split('/')[0].toLowerCase()
  if (RUNTIME_DIRECTORIES.has(top) || PACK_METADATA_FILES.has(top)) return null
  return normalized
}

function isPackContentFile(relative: string): boolean {
  const top = relative.split('/')[0].toLowerCase()
  if (PACK_CONTENT_DIRECTORIES.has(top)) return true
  if (relative.includes('/') || PACK_METADATA_FILES.has(top) || top.startsWith('.')) return false
  return ['.cfg', '.conf', '.json', '.toml', '.properties', '.txt', '.yml', '.yaml', '.mcmeta', '.dat'].includes(path.extname(top).toLowerCase())
}

async function scanFiles(root: string, predicate: (relative: string) => boolean): Promise<string[]> {
  const output: string[] = []
  const queue = [{ directory: root, relative: '' }]
  while (queue.length) {
    const current = queue.shift()!
    const entries = await fs.readdir(current.directory, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue
      const relative = path.posix.join(current.relative, entry.name)
      if (entry.isDirectory()) {
        const top = relative.split('/')[0].toLowerCase()
        if (!RUNTIME_DIRECTORIES.has(top)) queue.push({ directory: path.join(current.directory, entry.name), relative })
      } else if (entry.isFile() && predicate(relative)) {
        if (output.length >= MAX_IMPORT_FILE_COUNT) throw new Error(`整合包文件数超过 ${MAX_IMPORT_FILE_COUNT} 个安全限制`)
        output.push(relative)
      }
    }
  }
  return output.sort((left, right) => left.localeCompare(right))
}

async function findInstanceRoot(source: string): Promise<{ root: string; format: ModpackImportFormat }> {
  const nested = await pathIsDirectory(path.join(source, '.minecraft')) ? path.join(source, '.minecraft') : path.join(source, 'minecraft')
  if (await pathIsDirectory(nested)) {
    const format: ModpackImportFormat = await fs.access(path.join(source, 'mmc-pack.json')).then(() => true).catch(() => false)
      ? 'prism'
      : await fs.access(path.join(source, 'instance.cfg')).then(() => true).catch(() => false)
        ? 'multimc'
        : 'instance'
    return { root: nested, format }
  }
  return { root: source, format: 'instance' }
}

function parseModrinthFiles(value: unknown, expandMirrors = true): ExternalModpackInspection['remoteFiles'] {
  if (!Array.isArray(value)) throw new Error('Modrinth 清单缺少有效的 files 数组')
  const files: ExternalModpackInspection['remoteFiles'] = []
  for (const [index, entry] of (value as ModrinthFile[]).entries()) {
    const relative = safeRelativePath(entry?.path)
    if (!relative) throw new Error(`Modrinth 清单第 ${index + 1} 个文件路径无效`)
    if (!Array.isArray(entry.downloads) || entry.downloads.some((url) => typeof url !== 'string' || !/^https:\/\//i.test(url))) {
      throw new Error(`Modrinth 文件 ${relative} 只能使用 HTTPS 下载地址`)
    }
    const downloads = Array.isArray(entry.downloads)
      ? entry.downloads.filter((url): url is string => typeof url === 'string' && /^https:\/\//i.test(url))
      : []
    if (!downloads.length) throw new Error(`Modrinth 文件 ${relative} 没有 HTTPS 下载地址`)
    const hashes = entry.hashes && typeof entry.hashes === 'object'
      ? Object.fromEntries(Object.entries(entry.hashes as Record<string, unknown>)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && /^[a-f0-9]{32,128}$/i.test(entry[1]))
        .map(([algorithm, hash]) => [algorithm.toLowerCase(), hash.toLowerCase()]))
      : {}
    const sha1 = hashes.sha1
    const sha512 = hashes.sha512
    if (!sha1 && !sha512) throw new Error(`Modrinth 文件 ${relative} 缺少 sha1 或 sha512 校验值`)
    if (sha1 && !/^[a-f0-9]{40}$/i.test(sha1)) throw new Error(`Modrinth 文件 ${relative} 的 sha1 无效`)
    if (sha512 && !/^[a-f0-9]{128}$/i.test(sha512)) throw new Error(`Modrinth 文件 ${relative} 的 sha512 无效`)
    const customMirror = (process.env.MODMIND_MODRINTH_MIRROR ?? '').trim().replace(/\/+$/, '')
    const sameFilename = (url: string): boolean => {
      try { return decodeURIComponent(path.posix.basename(new URL(url).pathname)).toLowerCase() === path.posix.basename(relative).toLowerCase() }
      catch { return false }
    }
    const preferred = expandMirrors ? [...downloads].sort((a, b) => Number(sameFilename(b)) - Number(sameFilename(a))) : downloads
    const expandedDownloads = new Set<string>()
    for (const url of preferred) {
      if (expandMirrors && customMirror) {
        try {
          const parsed = new URL(url)
          if (['https://cdn.modrinth.com', 'https://cdn-alt.modrinth.com'].includes(parsed.origin)) {
            const candidate = new URL(customMirror + parsed.pathname)
            if (candidate.protocol === 'https:' && !candidate.username && !candidate.password) expandedDownloads.add(candidate.href)
          }
        } catch { /* Keep the original when the custom mirror is invalid. */ }
      }
      expandedDownloads.add(url)
    }
    const side = entry.env?.server === 'unsupported' ? 'client' : entry.env?.client === 'unsupported' ? 'server' : 'both'
    files.push({ path: relative, downloads: [...expandedDownloads], side, hashes: Object.fromEntries(Object.entries(hashes).filter(([algorithm]) => algorithm === 'sha1' || algorithm === 'sha512')) })
  }
  return files
}

/** Read the preserved upstream manifest, without adding download-only mirrors. */
export async function readImportedModrinthFiles(projectRoot: string): Promise<ExternalModpackInspection['remoteFiles']> {
  const content = await fs.readFile(path.join(projectRoot, '.modmind', 'import', 'modrinth.index.json'), 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return content === null ? [] : parseModrinthFiles((JSON.parse(content) as ModrinthIndex).files, false)
}

function inferMmcLoader(value: MmcPack | null): { loader?: JavaLoaderKind; loaderVersion?: string; minecraftVersion?: string } {
  const components = Array.isArray(value?.components) ? value!.components : []
  let loader: JavaLoaderKind | undefined
  let loaderVersion: string | undefined
  let version: string | undefined
  for (const component of components) {
    if (!component || typeof component !== 'object') continue
    const record = component as Record<string, unknown>
    const uid = typeof record.uid === 'string' ? record.uid : ''
    const componentLoader = loaderFromText(uid)
    if (!loader && componentLoader) {
      loader = componentLoader
      loaderVersion = cleanLoaderVersion(record.version)
    }
    if (uid === 'net.minecraft') version ||= minecraftVersion(record.version)
  }
  const declaredLoaders = new Set(components.map((entry: any) => loaderFromText(entry?.uid)).filter(Boolean))
  const declaredVersions = new Set(components.filter((entry: any) => entry?.uid === 'net.minecraft').map((entry: any) => minecraftVersion(entry.version)).filter(Boolean))
  return { loader: declaredLoaders.size === 1 ? loader : undefined, loaderVersion: declaredLoaders.size === 1 ? loaderVersion : undefined, minecraftVersion: declaredVersions.size === 1 ? version : undefined }
}

async function nestedPackRoots(root: string): Promise<string[]> {
  const queue = [{ root, depth: 0 }], found: string[] = []
  for (let cursor = 0; cursor < queue.length; cursor++) {
    if (cursor > 200) throw new Error('目录包含过多子工程，请选择具体的整合包目录')
    const current = queue[cursor]
    if (current.depth) {
      const cf = await readJson<CurseForgeManifest>(path.join(current.root, 'manifest.json'))
      if (isCurseForgeManifest(cf) || (await Promise.all(['modrinth.index.json', 'pack.toml', 'mmc-pack.json', 'minecraftinstance.json'].map(file => fs.access(path.join(current.root, file)).then(() => true, () => false)))).some(Boolean)) { found.push(current.root); continue }
    }
    if (current.depth >= 3) continue
    for (const entry of await fs.readdir(current.root, { withFileTypes: true })) if (entry.isDirectory() && !entry.isSymbolicLink() && !entry.name.startsWith('.') && !PACK_CONTENT_DIRECTORIES.has(entry.name.toLowerCase()) && (!RUNTIME_DIRECTORIES.has(entry.name.toLowerCase()) || entry.name === 'versions') && !['src', 'buildSrc', 'gradle'].includes(entry.name)) queue.push({ root: path.join(current.root, entry.name), depth: current.depth + 1 })
  }
  return found
}

export async function inspectExternalModpack(sourcePath: string): Promise<ExternalModpackInspection | null> {
  const selectedRoot = path.resolve(sourcePath)
  const packwiz = await inspectPackwiz(selectedRoot)
  const rootEntries = await fs.readdir(selectedRoot, { withFileTypes: true })
  const looksLikeJavaMod = rootEntries.some(entry => entry.isFile() && /\.(?:java|kt|scala|groovy)$|^(?:fabric\.mod\.json|quilt\.mod\.json|(?:neoforge\.)?mods\.toml|mcmod\.info)$/i.test(entry.name))
    || (await Promise.all(['src/main', 'common/src/main', 'fabric/src/main', 'forge/src/main', 'neoforge/src/main', 'quilt/src/main'].map(directory => pathIsDirectory(path.join(selectedRoot, directory))))).some(Boolean)
  if (looksLikeJavaMod) {
    const explicitPack = packwiz || isCurseForgeManifest(await readJson<CurseForgeManifest>(path.join(selectedRoot, 'manifest.json'))) || (await Promise.all(['modrinth.index.json', 'mmc-pack.json', 'minecraftinstance.json'].map(file => fs.access(path.join(selectedRoot, file)).then(() => true, () => false)))).some(Boolean)
    if (explicitPack) throw new Error('同时检测到模组源码和整合包清单，请选择具体的源码或整合包子目录')
    return null
  }
  if (packwiz) return packwiz
  const modrinth = await readJson<ModrinthIndex>(path.join(selectedRoot, 'modrinth.index.json'))
  const manifest = await readJson<CurseForgeManifest>(path.join(selectedRoot, 'manifest.json'))
  const curseforge = isCurseForgeManifest(manifest) ? manifest : null
  const hasModrinthIndex = await fs.access(path.join(selectedRoot, 'modrinth.index.json')).then(() => true).catch(() => false)
  const hasCurseForgeManifest = await fs.access(path.join(selectedRoot, 'manifest.json')).then(() => true).catch(() => false)
  if (hasModrinthIndex && !modrinth) throw new Error('Modrinth 清单无法解析，未创建或覆盖任何项目文件')
  if (hasCurseForgeManifest && !manifest && await pathIsDirectory(path.join(selectedRoot, 'overrides'))) throw new Error('CurseForge 清单无法解析，未创建或覆盖任何项目文件')
  const instance = await findInstanceRoot(selectedRoot)
  const metadataRoot = /^(?:\.minecraft|minecraft)$/i.test(path.basename(selectedRoot)) && await fs.access(path.join(path.dirname(selectedRoot), 'mmc-pack.json')).then(() => true, () => false) ? path.dirname(selectedRoot) : selectedRoot
  const mmc = await readJson<MmcPack>(path.join(metadataRoot, 'mmc-pack.json'))
  if (!mmc && await fs.access(path.join(metadataRoot, 'mmc-pack.json')).then(() => true, () => false)) throw new Error('Prism / MultiMC 清单无法解析，请补齐或修复实例信息后重试')
  const installed = await readJson<Record<string, any>>(path.join(selectedRoot, 'minecraftinstance.json'))
  const hasOverrides = await pathIsDirectory(path.join(selectedRoot, 'overrides'))
  const hasContent = await Promise.all([...PACK_CONTENT_DIRECTORIES].map((name) => pathIsDirectory(path.join(instance.root, name))))
  const directContent = hasContent.some(Boolean) || await fs.access(path.join(instance.root, 'options.txt')).then(() => true).catch(() => false)
  if (!modrinth && !curseforge && !mmc && !installed && !directContent && !hasOverrides) {
    const nested = await nestedPackRoots(selectedRoot)
    if (nested.length > 1) throw new Error(`检测到多份整合包工程，请选择具体子目录：${nested.slice(0, 5).map(root => path.relative(selectedRoot, root)).join('、')}`)
    if (nested.length === 1) return inspectExternalModpack(nested[0])
    const bareEntries = await fs.readdir(selectedRoot, { withFileTypes: true }).catch(() => [])
    const bareJars = bareEntries.filter((entry) => entry.isFile() && /^.+\.jar$/i.test(entry.name))
    if (!bareJars.length || path.basename(selectedRoot).toLowerCase() !== 'mods') return null
    const bareRoot = path.dirname(selectedRoot)
    const relative = bareJars.map((entry) => `mods/${entry.name}`)
    return {
      root: bareRoot,
      format: 'instance',
      layout: 'instance',
      name: path.basename(bareRoot),
      localModFiles: relative,
      overrideFiles: [],
      unresolvedDependencyCount: 0,
      warnings: ['仅检测到裸 mods 文件夹，Minecraft 版本和 Loader 无法从 JAR 可靠推断；接管前必须确认'],
      remoteFiles: []
    }
  }

  let format: ModpackImportFormat = instance.format
  let root = instance.root
  let name = path.basename(selectedRoot)
  let loader: JavaLoaderKind | undefined
  let loaderVersion: string | undefined
  let version: string | undefined
  let remoteFiles: ExternalModpackInspection['remoteFiles'] = []
  let unresolvedDependencyCount = 0
  let curseForgeReferences: CurseForgePackReference[] | undefined
  let overridesDirectory = 'overrides'
  const warnings: string[] = []

  if (modrinth) {
    format = 'modrinth'
    root = selectedRoot
    name = cleanName(modrinth.name) ?? name
    const dependencies = modrinth.dependencies && typeof modrinth.dependencies === 'object' ? modrinth.dependencies as Record<string, unknown> : {}
    version = minecraftVersion(dependencies.minecraft)
    const inferred = inferDependencyLoader(dependencies)
    loader = inferred.loader
    loaderVersion = inferred.loaderVersion
    remoteFiles = parseModrinthFiles(modrinth.files)
    if (!remoteFiles.length) warnings.push('Modrinth 清单没有可下载的远程文件')
  } else if (curseforge) {
    format = 'curseforge'
    root = selectedRoot
    name = cleanName(curseforge.name) ?? name
    version = minecraftVersion(curseforge.minecraft?.version)
    const loaders = Array.isArray(curseforge.minecraft?.modLoaders) ? curseforge.minecraft!.modLoaders : []
    const primary = loaders.filter((item: any) => item?.primary === true)
    const loaderIds = (primary.length === 1 ? primary : loaders).map((item) => item && typeof item === 'object' ? String((item as Record<string, unknown>).id ?? '') : '')
    const candidates = [...new Set(loaderIds.map(loaderFromText).filter((entry): entry is JavaLoaderKind => Boolean(entry)))]
    loader = candidates.length === 1 ? candidates[0] : undefined
    loaderVersion = loaderVersionFromId(loaderIds.find((id) => loaderFromText(id) === loader), loader)
    curseForgeReferences = parseCurseForgeReferences(curseforge.files)
    unresolvedDependencyCount = curseForgeReferences.filter(entry => entry.required).length
    if (curseforge.overrides !== undefined) {
      const relative = safeRelativePath(curseforge.overrides)
      if (!relative) throw new Error('CurseForge overrides 路径无效')
      overridesDirectory = relative
    }
    if (unresolvedDependencyCount) warnings.push(`CurseForge 清单含 ${unresolvedDependencyCount} 个必需文件，导入时将按指定版本解析、下载并校验模组、资源包和光影`)
  } else {
    const inferred = inferMmcLoader(mmc)
    loader = inferred.loader
    loaderVersion = inferred.loaderVersion
    version = inferred.minecraftVersion
    if (installed) {
      format = 'curseforge'
      name = cleanName(installed.name) ?? name
      version = minecraftVersion(installed.gameVersion) ?? minecraftVersion(installed.baseModLoader?.minecraftVersion) ?? version
      loader = loaderFromText(String(installed.baseModLoader?.name ?? installed.baseModLoader?.id ?? '')) ?? loader
      loaderVersion = cleanLoaderVersion(installed.baseModLoader?.forgeVersion ?? installed.baseModLoader?.version) ?? loaderVersion
    }
    if (mmc) format = await fs.access(path.join(metadataRoot, 'instance.cfg')).then(() => 'multimc' as const).catch(() => 'prism' as const)
    if (instance.format === 'instance' && await fs.access(path.join(selectedRoot, 'hmclversion.json')).then(() => true).catch(() => false)) format = 'hmcl'
    if (instance.format === 'instance' && await fs.access(path.join(selectedRoot, 'PCL')).then(() => true).catch(() => false)) format = 'pcl'
  }

  const declaredVersions = new Set([minecraftVersion(modrinth?.dependencies && typeof modrinth.dependencies === 'object' ? (modrinth.dependencies as Record<string, unknown>).minecraft : undefined), minecraftVersion(curseforge?.minecraft?.version), inferMmcLoader(mmc).minecraftVersion, minecraftVersion(installed?.gameVersion)].filter(Boolean))
  const declaredLoaders = new Set([modrinth ? inferDependencyLoader(modrinth.dependencies).loader : undefined, inferCurseForgeLoader(curseforge?.minecraft?.modLoaders), inferMmcLoader(mmc).loader].filter(Boolean))
  if (declaredVersions.size > 1) { version = undefined; warnings.push('多个整合包清单声明了不同的 Minecraft 版本，请先核对原始清单。') }
  if (declaredLoaders.size > 1) { loader = undefined; loaderVersion = undefined; warnings.push('多个整合包清单声明了不同的加载器，请先核对原始清单。') }

  const archiveLayout = Boolean((modrinth || curseforge || hasOverrides)
    && !await pathIsDirectory(path.join(root, 'mods')))
  const localModFiles = archiveLayout
    ? await scanFiles(path.join(root, overridesDirectory), (relative) => /^mods\/[^/]+\.jar$/i.test(relative)).then((files) => files.map((relative) => `${overridesDirectory}/${relative}`))
    : await scanFiles(root, (relative) => /^mods\/[^/]+\.jar$/i.test(relative))
  const overrideFiles = (modrinth || archiveLayout)
    ? (await Promise.all((modrinth ? ['overrides', 'client-overrides', 'server-overrides'] : [overridesDirectory]).map(async (prefix) => (await scanFiles(path.join(root, prefix), (relative) => !/^mods\/.*\.jar$/i.test(relative)).catch(() => [])).map((entry) => `${prefix}/${entry}`)))).flat()
    : await scanFiles(root, isPackContentFile).then((files) => files.filter((relative) => !/^mods\/[^/]+\.jar$/i.test(relative)))
  if (!localModFiles.length && !remoteFiles.length && !overrideFiles.length && !curseForgeReferences?.length && !modrinth && !curseforge && !mmc && !installed && !hasOverrides) return null

  if (!loader) warnings.push('未能自动识别加载器，请在接管前确认 Fabric、Forge、NeoForge 或 Quilt')
  if (!version) warnings.push('未能自动识别 Minecraft 版本，请在接管前确认')
  return {
    root,
    format,
    layout: archiveLayout ? 'archive' : 'instance',
    name,
    loader,
    loaderVersion,
    minecraftVersion: version,
    localModFiles,
    overrideFiles,
    unresolvedDependencyCount,
    warnings,
    remoteFiles,
    ...(curseForgeReferences ? { curseForgeReferences, overridesDirectory } : {})
  }
}

async function copyFile(source: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.copyFile(source, target)
}

async function copyDirectory(source: string, target: string, budget: { files: number; bytes: number } = { files: 0, bytes: 0 }): Promise<number> {
  let copied = 0
  const entries = await fs.readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.isDirectory()) copied += await copyDirectory(from, to, budget)
    else if (entry.isFile()) {
      const stat = await fs.stat(from)
      if (stat.size > MAX_REMOTE_FILE_BYTES || budget.bytes + stat.size > MAX_IMPORT_TOTAL_BYTES) throw new Error(`整合包本地文件超过 ${MAX_IMPORT_TOTAL_BYTES / 1024 / 1024 / 1024} GB 安全限制`)
      if (budget.files >= MAX_IMPORT_FILE_COUNT) throw new Error(`整合包文件数超过 ${MAX_IMPORT_FILE_COUNT} 个安全限制`)
      await copyFile(from, to)
      copied += 1
      budget.files += 1
      budget.bytes += stat.size
    }
  }
  return copied
}

async function downloadRemoteFile(
  entry: ExternalModpackInspection['remoteFiles'][number],
  cache: string,
  stagedPath: string,
  budget: { bytes: number },
  options: ExternalModpackMaterializationOptions,
  fileIndex: number,
  fileCount: number
): Promise<boolean> {
  const expectedHash = entry.hashes.sha512 ? { algorithm: 'sha512' as const, value: entry.hashes.sha512 } : entry.hashes.sha256 ? { algorithm: 'sha256' as const, value: entry.hashes.sha256 } : entry.hashes.sha1 ? { algorithm: 'sha1' as const, value: entry.hashes.sha1 } : undefined
  if (!expectedHash) throw new Error(`下载文件缺少清单哈希：${entry.path}`)
  const remaining = MAX_REMOTE_TOTAL_BYTES - budget.bytes
  if (remaining <= 0) throw new Error('pack download total exceeds the safety limit')
  const hashes = Object.entries(entry.hashes).sort()
  const key = createHash('sha256').update(JSON.stringify(hashes)).digest('hex')
  const target = path.join(cache, key)
  return await withToolInstallLock(`${target}.lease`, options.signal, async () => {
    const result = await verifiedDownload.download({
      sources: entry.downloads.map((url, index) => ({ id: `pack-${index + 1}`, label: `pack source ${index + 1}`, url })),
      destination: target,
      expectedHash,
      maxBytes: Math.min(MAX_REMOTE_FILE_BYTES, remaining),
      retriesPerSource: 2,
      stallTimeoutMs: 180_000, resume: true,
      signal: options.signal,
      trackActivity: options.trackDownloadActivities !== false,
      validate: hashes.length > 1 ? async file => {
        if (!await matchesRemoteHash(file, entry, options.signal)) throw new Error(`下载文件未通过全部清单哈希校验：${entry.path}`)
      } : undefined,
      onAttempt: ({ source, attempt, attemptsPerSource }) => options.onProgress?.({
        path: entry.path,
        fileIndex,
        fileCount,
        phase: 'downloading',
        sourceLabel: source.label,
        attempt,
        attemptsPerSource
      })
    })
    options.signal?.throwIfAborted()
    await copyFile(target, stagedPath)
    budget.bytes += result.bytes
    return result.attempts !== 0
  })
}

async function matchesRemoteHash(filePath: string, entry: ExternalModpackInspection['remoteFiles'][number], signal?: AbortSignal): Promise<boolean> {
  const stat = await fs.stat(filePath).catch(() => null)
  if (!stat?.isFile() || stat.size > MAX_REMOTE_FILE_BYTES) return false
  const hashes = Object.fromEntries(Object.entries(entry.hashes).map(([algorithm, expected]) => [algorithm, { expected, hash: createHash(algorithm) }]))
  for await (const chunk of createReadStream(filePath)) {
    signal?.throwIfAborted()
    for (const value of Object.values(hashes)) value.hash.update(chunk as Buffer)
  }
  const values = Object.values(hashes)
  return values.length > 0 && values.every((value) => value.hash.digest('hex') === value.expected)
}

function destinationFor(targetRoot: string, relative: string): string {
  const target = path.resolve(targetRoot, ...relative.split('/'))
  if (!target.startsWith(`${path.resolve(targetRoot)}${path.sep}`)) throw new Error('整合包文件路径无效')
  return target
}

export async function materializeExternalModpack(
  inspection: ExternalModpackInspection,
  targetRoot: string,
  options: ExternalModpackMaterializationOptions = {}
): Promise<ExternalModpackMaterialization> {
  options.signal?.throwIfAborted()
  if (inspection.format === 'packwiz' && inspection.unresolvedDependencyCount) throw new Error('packwiz 仍有未确认或不完整的索引内容，请核对提示后重试；未创建或覆盖项目文件')
  const target = path.resolve(targetRoot)
  const source = path.resolve(inspection.root)
  let copiedFiles = 0
  let downloadedFiles = 0
  let curseForgeResult: ExternalModpackMaterialization | undefined
  const localBudget = { files: 0, bytes: 0 }
  if (source !== target) {
    const installedInstance = (inspection.format === 'modrinth' || inspection.format === 'curseforge') && inspection.layout !== 'archive' && await pathIsDirectory(path.join(source, 'mods'))
    if (inspection.layout === 'archive') {
      const from = path.join(source, inspection.overridesDirectory ?? 'overrides')
      if (await pathIsDirectory(from)) copiedFiles += await copyDirectory(from, path.join(target, 'overrides'), localBudget)
      for (const directory of ['client-overrides', 'server-overrides']) {
        const scoped = path.join(source, directory)
        if (await pathIsDirectory(scoped)) copiedFiles += await copyDirectory(scoped, path.join(target, directory), localBudget)
      }
    } else if ((inspection.format === 'modrinth' || inspection.format === 'curseforge') && !installedInstance) {
      for (const directory of ['overrides', 'client-overrides', 'server-overrides']) {
        const from = path.join(source, directory)
        if (await pathIsDirectory(from)) copiedFiles += await copyDirectory(from, directory === 'overrides' ? target : path.join(target, directory), localBudget)
      }
    } else {
      const entries = await fs.readdir(source, { withFileTypes: true }).catch(() => [])
      for (const entry of entries) {
        if (entry.isSymbolicLink() || RUNTIME_DIRECTORIES.has(entry.name.toLowerCase()) || PACK_METADATA_FILES.has(entry.name.toLowerCase())) continue
        const from = path.join(source, entry.name)
        const to = path.join(target, entry.name)
        if (entry.isDirectory()) copiedFiles += await copyDirectory(from, to, localBudget)
        else if (entry.isFile()) {
          const stat = await fs.stat(from)
          if (stat.size > MAX_REMOTE_FILE_BYTES || localBudget.bytes + stat.size > MAX_IMPORT_TOTAL_BYTES) throw new Error(`整合包本地文件超过 ${MAX_IMPORT_TOTAL_BYTES / 1024 / 1024 / 1024} GB 安全限制`)
          if (localBudget.files >= MAX_IMPORT_FILE_COUNT) throw new Error(`整合包文件数超过 ${MAX_IMPORT_FILE_COUNT} 个安全限制`)
          await copyFile(from, to)
          copiedFiles += 1
          localBudget.files += 1
          localBudget.bytes += stat.size
        }
      }
    }
  }
  if (inspection.curseForgeReferences) {
    if (source === target && inspection.layout === 'archive' && inspection.overridesDirectory && inspection.overridesDirectory !== 'overrides') {
      copiedFiles += await copyDirectory(path.join(source, inspection.overridesDirectory), path.join(target, 'overrides'), localBudget)
    }
    const provenance = path.join(target, '.modmind', 'import')
    await fs.mkdir(provenance, { recursive: true })
    for (const file of ['manifest.json', 'modlist.html']) {
      if (await fs.access(path.join(source, file)).then(() => true, () => false)) await copyFile(path.join(source, file), path.join(provenance, file))
    }
    const archiveIdentity = path.join(source, '.modmind', 'import', 'source-archive.json')
    if (source !== target && await fs.access(archiveIdentity).then(() => true, () => false)) await copyFile(archiveIdentity, path.join(provenance, 'source-archive.json'))
    const result = await installCurseForgePack(target, inspection.layout === 'archive' ? path.join(target, 'overrides') : target, inspection.curseForgeReferences, {
      ...options.curseForge, signal: options.signal ?? options.curseForge?.signal,
      trackDownloadActivities: options.trackDownloadActivities,
      onProgress: options.onProgress
    })
    curseForgeResult = { copiedFiles, ...result }
  }
  const budget = { bytes: 0 }
  const stagingParent = path.join(target, '.modmind', 'import')
  await assertContentTarget(target, stagingParent)
  await fs.mkdir(stagingParent, { recursive: true })
  const cache = options.downloadCacheDirectory ? path.resolve(options.downloadCacheDirectory) : path.join(stagingParent, 'download-cache')
  if (inspection.remoteFiles.length) {
    if (!options.downloadCacheDirectory) await assertContentTarget(target, cache)
    await fs.mkdir(cache, { recursive: true })
    if (!(await fs.lstat(cache)).isDirectory()) throw new Error('整合包下载缓存不是普通目录')
  }
  const remoteStaging = await fs.mkdtemp(path.join(stagingParent, 'remote-'))
  const downloadedPaths: Array<{ staged: string; target: string }> = []
  try {
    for (const [index, entry] of inspection.remoteFiles.entries()) {
      options.signal?.throwIfAborted()
      const fileIndex = index + 1
      const fileCount = inspection.remoteFiles.length
      options.onProgress?.({ path: entry.path, fileIndex, fileCount, phase: 'checking' })
      const relative = inspection.layout === 'archive' ? `overrides/${entry.path}` : entry.path
      const finalPath = destinationFor(target, relative)
      if (await matchesRemoteHash(finalPath, entry, options.signal)) {
        options.onProgress?.({ path: entry.path, fileIndex, fileCount, phase: 'completed' })
        continue
      }
      const stagedPath = destinationFor(remoteStaging, relative)
      const downloaded = await downloadRemoteFile(entry, cache, stagedPath, budget, options, fileIndex, fileCount)
      if (stagedPath !== finalPath) downloadedPaths.push({ staged: stagedPath, target: finalPath })
      if (downloaded) downloadedFiles += 1
      options.onProgress?.({ path: entry.path, fileIndex, fileCount, phase: 'completed' })
    }
    options.signal?.throwIfAborted()
    await installContentTransaction(target, downloadedPaths.map(entry => ({ source: entry.staged, destination: entry.target })), async () => { options.signal?.throwIfAborted() })
  } finally {
    if (remoteStaging) await fs.rm(remoteStaging, { recursive: true, force: true }).catch(() => undefined)
    if (inspection.remoteFiles.length) await pruneDownloadCache(cache, /^[a-f0-9]{64}$/, MAX_REMOTE_TOTAL_BYTES, 7 * 24 * 60 * 60 * 1000).catch(() => undefined)
  }
  if (inspection.format === 'modrinth') {
    const provenance = path.join(target, '.modmind', 'import')
    await fs.mkdir(provenance, { recursive: true })
    const index = path.join(source, 'modrinth.index.json')
    if (await fs.access(index).then(() => true, () => false)) await copyFile(index, path.join(provenance, 'modrinth.index.json'))
    const identity = path.join(source, '.modmind', 'import', 'source-archive.json')
    if (source !== target && await fs.access(identity).then(() => true, () => false)) await copyFile(identity, path.join(provenance, 'source-archive.json'))
  }
  if (inspection.format === 'packwiz') {
    const provenance = path.join(target, '.modmind', 'import')
    await fs.mkdir(provenance, { recursive: true })
    for (const file of ['pack.toml', 'index.toml']) if (await fs.access(path.join(source, file)).then(() => true, () => false)) await copyFile(path.join(source, file), path.join(provenance, file))
  }
  return { copiedFiles, downloadedFiles: downloadedFiles + (curseForgeResult?.downloadedFiles ?? 0), unresolvedDependencyCount: curseForgeResult?.unresolvedDependencyCount ?? inspection.unresolvedDependencyCount, warnings: [...inspection.warnings, ...(curseForgeResult?.warnings ?? [])] }
}
