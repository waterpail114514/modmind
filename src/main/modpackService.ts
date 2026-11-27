import { withoutLockedModProjects } from './modpackLockService'
import { serializeProjectMutation } from './projectMutation'
import { recordDiagnosticArtifact, recordDiagnosticManifest } from './diagnosticArtifacts'
import { assertContentTarget, installContentTransaction } from './contentInstallTransaction'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, type Dirent } from 'node:fs'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import { ZipFile } from 'yazl'
import type { ModpackExportMode } from '../shared/production'
import type { ModpackImportSource, ModpackImportStatus, ModpackLocalModule, ModpackManagedMod, ModpackManifest, ModpackModuleSide, ProjectInfo } from '../shared/types'
import { isJavaLoader } from '../shared/projectPlatform'
import { MODPACK_LOCK_FILE, auditModpackLock, readModpackLock, writeModpackLock } from './modpackLockService'
import { isSafeModJarFileName, safeModJarFileName } from './modpackFilename'
import { isRemoteModpackContent, readManagedModpackContent, registerImportedPackContent } from './modpackContentMetadata'
import { readCurseForgePackState, reconcileCurseForgePack } from './curseForgePackMetadata'
import { readImportedModrinthFiles } from './modpackImportService'
import { resolveImportedModrinthIdentity } from './modrinthImportIdentity'
import { hasConnectorBridge, inspectImportedModArtifact } from './modpackArtifactValidation'
import { excludesModsFromOverrides, modpackModsRoot, modpackOverridesRoot } from './modpackPaths'

export const MODPACK_MANIFEST = 'modmind.pack.json'
const manifestListeners = new Set<(projectPath: string) => void>()
export function onModpackManifestChanged(listener: (projectPath: string) => void): () => void {
  manifestListeners.add(listener)
  return () => { manifestListeners.delete(listener) }
}

export function isModpackProject(project: ProjectInfo): boolean {
  return project.kind === 'modpack'
}

function manifestPath(project: ProjectInfo): string {
  return path.join(project.path, MODPACK_MANIFEST)
}

function normalizeModule(value: unknown): ModpackLocalModule | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (
    typeof record.name !== 'string'
    || typeof record.namespace !== 'string'
    || typeof record.path !== 'string'
    || typeof record.createdAt !== 'string'
    || !/^[a-z0-9_]{1,64}$/.test(record.namespace)
    || (record.linked !== undefined && typeof record.linked !== 'boolean')
    || (record.linked === true ? !path.isAbsolute(record.path) : !/^modules\/[a-z0-9_]{1,64}$/.test(record.path.replaceAll('\\', '/')))
  ) return null
  return {
    name: record.name.slice(0, 120),
    namespace: record.namespace,
    path: record.path.replaceAll('\\', '/'),
    ...(record.linked === true ? { linked: true } : {}),
    createdAt: record.createdAt,
    side: ['client', 'server', 'both', 'unknown'].includes(String(record.side)) ? record.side as ModpackModuleSide : 'both'
  }
}

function normalizeMod(value: unknown): ModpackManagedMod | null {
  if (!value || typeof value !== 'object') return null
  const record = value as Record<string, unknown>
  if (
    typeof record.fileName !== 'string'
    || typeof record.sha256 !== 'string'
    || typeof record.size !== 'number'
    || typeof record.addedAt !== 'string'
    || !isSafeModJarFileName(record.fileName)
    || !/^[a-f0-9]{64}$/.test(record.sha256)
    || !Number.isSafeInteger(record.size)
    || record.size < 0
  ) return null
  return { fileName: record.fileName, sha256: record.sha256, size: record.size, addedAt: record.addedAt }
}

function normalizeImportSource(value: unknown): ModpackImportSource | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const format = record.format
  const layout = record.layout
  if (
    !['workspace', 'instance', 'prism', 'multimc', 'curseforge', 'modrinth', 'hmcl', 'pcl', 'packwiz'].includes(String(format))
    || (layout !== 'workspace' && layout !== 'instance' && layout !== 'archive')
    || typeof record.importedAt !== 'string'
  ) return undefined
  const unresolvedDependencies = typeof record.unresolvedDependencies === 'number' && Number.isSafeInteger(record.unresolvedDependencies) && record.unresolvedDependencies > 0
    ? record.unresolvedDependencies
    : undefined
  return { format: format as ModpackImportSource['format'], layout, importedAt: record.importedAt, ...(unresolvedDependencies ? { unresolvedDependencies } : {}) }
}

export function createModpackManifest(project: ProjectInfo): ModpackManifest {
  if (!isJavaLoader(project.loader)) throw new Error('Modpack projects require a Java Edition loader')
  return {
    version: 1,
    name: project.name,
    minecraftVersion: project.minecraftVersion,
    loader: project.loader,
    mods: [],
    modules: []
  }
}

export const writeModpackManifest = serializeProjectMutation(async function writeModpackManifest(project: ProjectInfo, manifest: ModpackManifest): Promise<ModpackManifest> {
  if (!isModpackProject(project)) throw new Error('The active project is not a modpack')
  validateManifest(manifest)
  const target = manifestPath(project)
  const pending = `${target}.pending-${randomUUID()}`
  await fs.writeFile(pending, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  try {
    await fs.rename(pending, target)
  } finally {
    await fs.rm(pending, { force: true }).catch(() => undefined)
  }
  for (const listener of manifestListeners) {
    try { listener(project.path) } catch { /* UI notifications must not fail an already completed write. */ }
  }
  await recordDiagnosticManifest(project, 'pack-manifest-committed', manifest)
  return manifest
})

export async function readModpackManifest(project: ProjectInfo): Promise<ModpackManifest> {
  if (!isModpackProject(project)) throw new Error('The active project is not a modpack')
  const fallback = createModpackManifest(project)
  let value: Record<string, unknown>
  try {
    value = JSON.parse(await fs.readFile(manifestPath(project), 'utf8')) as Record<string, unknown>
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
    if (code === 'ENOENT') throw new Error(`整合包缺少 ${MODPACK_MANIFEST}，请先恢复或重新导入整合包；为避免覆盖源文件，ModMind 未创建空清单`)
    throw new Error(`无法读取 ${MODPACK_MANIFEST}：${error instanceof Error ? error.message : String(error)}`)
  }
  if (
    value.version !== 1
    || typeof value.name !== 'string'
    || !value.name.trim()
    || typeof value.minecraftVersion !== 'string'
    || !/^\d{1,2}\.\d{1,2}(?:\.\d{1,2})?$/.test(value.minecraftVersion)
    || !isJavaLoader(value.loader)
    || !Array.isArray(value.mods)
    || !Array.isArray(value.modules)
  ) {
    throw new Error(`${MODPACK_MANIFEST} 格式无效（需要完整的版本、名称、Minecraft、Loader 和数组字段）；源清单未被修改`)
  }
  const mods = value.mods.map(normalizeMod)
  if (mods.some((entry) => !entry)) throw new Error(`${MODPACK_MANIFEST} 包含无效的 Mod 记录；源清单未被修改`)
  const normalizedMods = mods.filter((entry): entry is ModpackManagedMod => Boolean(entry))
  if (new Set(normalizedMods.map((entry) => entry.fileName.toLowerCase())).size !== normalizedMods.length) {
    throw new Error(`${MODPACK_MANIFEST} 包含重复的 Mod 文件名；源清单未被修改`)
  }
  const modules = value.modules.map(normalizeModule)
  if (modules.some((entry) => !entry)) throw new Error(`${MODPACK_MANIFEST} 包含无效的自制 Mod 记录；源清单未被修改`)
  const normalizedModules = modules.filter((entry): entry is ModpackLocalModule => Boolean(entry))
  if (new Set(normalizedModules.map((entry) => entry.namespace)).size !== normalizedModules.length) {
    throw new Error(`${MODPACK_MANIFEST} 包含重复的自制 Mod namespace；源清单未被修改`)
  }
  const source = normalizeImportSource(value.source)
  if (value.source !== undefined && !source) throw new Error(`${MODPACK_MANIFEST} 的 source 字段无效；源清单未被修改`)
  const manifest = {
    ...fallback,
    name: value.name.slice(0, 120),
    minecraftVersion: value.minecraftVersion,
    loader: value.loader,
    mods: normalizedMods,
    modules: normalizedModules,
    ...(source ? { source } : {})
  }
  validateManifest(manifest)
  return manifest
}

function validateManifest(manifest: ModpackManifest): void {
  if (manifest.version !== 1 || !Array.isArray(manifest.mods) || !Array.isArray(manifest.modules)) throw new Error(`${MODPACK_MANIFEST} 格式无效`)
  if (manifest.mods.some((entry) => !normalizeMod(entry))) throw new Error(`${MODPACK_MANIFEST} 包含无效的 Mod 记录`)
  if (manifest.modules.some((entry) => !normalizeModule(entry))) throw new Error(`${MODPACK_MANIFEST} 包含无效的自制 Mod 记录`)
  if (new Set(manifest.mods.map((entry) => entry.fileName.toLowerCase())).size !== manifest.mods.length) throw new Error(`${MODPACK_MANIFEST} 包含重复的 Mod 文件名`)
  if (new Set(manifest.modules.map((entry) => entry.namespace)).size !== manifest.modules.length) throw new Error(`${MODPACK_MANIFEST} 包含重复的自制 Mod namespace`)
  if (manifest.source && !normalizeImportSource(manifest.source)) throw new Error(`${MODPACK_MANIFEST} 的 source 字段无效`)
}

const modRefreshes = new Map<string, Promise<ModpackManifest>>()
const localModFingerprints = new Map<string, { signature: string; record: ModpackManagedMod }>()
const serializedModRefresh = serializeProjectMutation(scanModpackMods)

async function cachedModRecord(file: string, name: string, minimumSize: number): Promise<ModpackManagedMod> {
  const stat = await fs.stat(file)
  const signature = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, minimumSize].join(':')
  const cached = localModFingerprints.get(file)
  if (cached?.signature === signature) return cached.record
  const record = await fileRecord(file, name, minimumSize)
  if (localModFingerprints.size >= 2_048) localModFingerprints.delete(localModFingerprints.keys().next().value!)
  localModFingerprints.set(file, { signature, record })
  return record
}

export function refreshModpackMods(project: ProjectInfo): Promise<ModpackManifest> {
  const key = path.resolve(project.path)
  const pending = modRefreshes.get(key)
  if (pending) return pending
  const refresh = serializedModRefresh(project).finally(() => { modRefreshes.delete(key) })
  modRefreshes.set(key, refresh)
  return refresh
}

async function scanModpackMods(project: ProjectInfo): Promise<ModpackManifest> {
  const manifest = await readModpackManifest(project)
  const directory = modpackModsRoot(project, manifest)
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const previous = new Map(manifest.mods.map(mod => [mod.fileName.toLowerCase(), mod]))
  const mods: ModpackManagedMod[] = []
  // Verify changed files while reusing fingerprints for unchanged entries.
  const jars = entries.filter(entry => entry.isFile() && isSafeModJarFileName(entry.name))
  for (let offset = 0; offset < jars.length; offset += 4) {
    mods.push(...await Promise.all(jars.slice(offset, offset + 4).map(async entry => {
      const record = await cachedModRecord(path.join(directory, entry.name), entry.name, manifest.source ? 0 : 1_024)
      const old = previous.get(entry.name.toLowerCase())
      return { ...record, addedAt: old?.addedAt ?? record.addedAt }
    })))
  }
  mods.sort((left, right) => left.fileName.localeCompare(right.fileName))
  // Keep upstream locks untouched so audits can still detect missing or replaced files.
  const current = await readModpackManifest(project)
  if (JSON.stringify(current.mods) === JSON.stringify(mods)) return current
  return writeModpackManifest(project, { ...current, mods })
}

export async function createModpackTemplate(project: ProjectInfo): Promise<void> {
  const manifest = createModpackManifest(project)
  await fs.mkdir(path.join(project.path, 'mods'), { recursive: true })
  await fs.mkdir(path.join(project.path, 'modules'), { recursive: true })
  await fs.mkdir(path.join(project.path, 'overrides', 'config'), { recursive: true })
  await fs.writeFile(manifestPath(project), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await fs.writeFile(path.join(project.path, 'README.md'), '# Modpack workspace\n\nManage third-party JARs in `mods/`, pack overrides in `overrides/`, and editable self-made mods in `modules/`.\n', 'utf8')
}

export const adoptExternalModpack = serializeProjectMutation(async function adoptExternalModpack(project: ProjectInfo, source: ModpackImportSource): Promise<ModpackManifest> {
  if (!isModpackProject(project)) throw new Error('The active project is not a modpack')
  const modsDirectory = modpackModsRoot(project, source)
  await fs.mkdir(modsDirectory, { recursive: true })
  await fs.mkdir(path.join(project.path, 'modules'), { recursive: true })
  const entries = await fs.readdir(modsDirectory, { withFileTypes: true }).catch(() => [])
  const mods = (await Promise.all(entries
    .filter((entry) => entry.isFile() && isSafeModJarFileName(entry.name))
    .map(async (entry) => {
      const sourcePath = path.join(modsDirectory, entry.name)
      await assertContentTarget(project.path, sourcePath)
      return fileRecord(sourcePath, entry.name, 0)
    })))
  const previous = await fs.access(manifestPath(project)).then(() => readModpackManifest(project), () => null)
  await writeModpackManifest(project, { ...createModpackManifest(project), mods: mods.sort((left, right) => left.fileName.localeCompare(right.fileName)), modules: previous?.modules ?? [], source })
  if (source.format === 'modrinth') await registerImportedModrinthFiles(project)
  return reconcileImportedModpack(project)
})

async function registerImportedModrinthFiles(project: ProjectInfo): Promise<void> {
  const files = await readImportedModrinthFiles(project.path)
  if (!files.length) return
  const manifest = await readModpackManifest(project)
  const lock = await readModpackLock(project)
  const content: Parameters<typeof registerImportedPackContent>[1] = []
  for (const entry of files) {
    const installed = path.join(modpackOverridesRoot(project, manifest), entry.path)
    const hashes = await hashModrinthFile(installed)
    if (Object.entries(entry.hashes).some(([algorithm, expected]) => hashes[algorithm as 'sha1' | 'sha512'] !== expected)) {
      throw new Error(`导入来源校验失败：${entry.path}`)
    }
    if (!/^mods\/[^/]+\.jar$/i.test(entry.path)) {
      // Register distributable packs; other files remain embedded overrides.
      if (/^(?:resourcepacks|shaderpacks)\//i.test(entry.path)) content.push({ path: entry.path, sha1: hashes.sha1, size: hashes.size, sourceUrl: entry.downloads[0], scope: entry.side === 'client' ? 'client' : entry.side === 'server' ? 'server' : 'common' })
      continue
    }
    // Only official CDN URLs establish a Modrinth project/version identity.
    const identity = await resolveImportedModrinthIdentity(entry.downloads, hashes)
    if (!identity) continue
    const mod = manifest.mods.find(mod => mod.fileName === entry.path.slice(5))
    if (!mod) continue
    // Keep all bytes but avoid inventing an identity for ambiguous multi-file projects.
    if (lock.mods.some(item => item.provider === 'modrinth' && item.projectId === identity.projectId && item.fileName !== mod.fileName)) continue
    // The lock writer merges identities for identical bytes and rejects actual collisions.
    lock.mods.push({ provider: 'modrinth', projectId: identity.projectId, versionId: identity.versionId, versionName: identity.versionName ?? mod.fileName, fileName: mod.fileName, sha256: mod.sha256, size: mod.size, side: entry.side ?? 'both', sources: entry.downloads, installedAt: mod.addedAt })
  }
  await writeModpackLock(project, lock)
  await registerImportedPackContent(project, content)
}

export const reconcileImportedModpack = serializeProjectMutation(async function reconcileImportedModpack(project: ProjectInfo): Promise<ModpackManifest> {
  const manifest = await readModpackManifest(project)
  if (manifest.source?.format !== 'curseforge' && manifest.source?.format !== 'packwiz') return manifest
  const state = await reconcileCurseForgePack(project.path, modpackOverridesRoot(project, manifest))
  if (!state) return manifest
  const unresolvedDependencies = state.files.filter(item => item.required && item.status !== 'installed').length
  const source = { ...manifest.source, unresolvedDependencies: unresolvedDependencies || undefined }
  const lock = await readModpackLock(project)
  const importedProjects = new Set(state.files.map(item => String(item.projectID)))
  lock.mods = withoutLockedModProjects(lock.mods, 'curseforge', importedProjects)
  const content: Array<{ path: string; sha1: string; size: number; sourceUrl: string }> = []
  for (const entry of state.files) {
    if (entry.status !== 'installed' || !entry.file || !entry.installedPath) continue
    if (!entry.installedPath.startsWith('mods/')) {
      content.push({ path: entry.installedPath, sha1: entry.file.sha1, size: entry.file.size, sourceUrl: entry.file.downloads[0] })
      continue
    }
    const fileName = entry.installedPath.slice(5)
    const mod = await fileRecord(path.join(modpackModsRoot(project, manifest), fileName), fileName, 0)
    manifest.mods = [...manifest.mods.filter(item => item.fileName !== fileName), mod]
    // A manually supplied exact replacement can have a translated filename.
    // Remove only absent duplicate records for these same bytes.
    for (const old of [...manifest.mods]) {
      if (old.fileName !== fileName && old.sha256 === mod.sha256 && !await fs.access(path.join(modpackModsRoot(project, manifest), old.fileName)).then(() => true, () => false)) {
        manifest.mods = manifest.mods.filter(item => item !== old)
      }
    }
    lock.mods.push({ provider: 'curseforge', projectId: String(entry.projectID), versionId: String(entry.fileID), versionName: entry.file.path.split('/').pop()!, fileName, sha256: mod.sha256, size: mod.size, side: 'unknown', sources: entry.file.downloads, installedAt: mod.addedAt })
  }
  await writeModpackLock(project, lock)
  await registerImportedPackContent(project, content)
  return writeModpackManifest(project, { ...manifest, source })
})

export async function assertModpackDependenciesReady(project: ProjectInfo): Promise<ModpackManifest> {
  const manifest = await reconcileImportedModpack(project)
  if (manifest.source?.unresolvedDependencies) throw new Error(`整合包仍有 ${manifest.source.unresolvedDependencies} 个必需文件未完成；请在模组列表中继续安装或补入原清单指定的文件`)
  return manifest
}

const MODPACK_ARTIFACT_REPORT_VERSION = 2

export async function auditImportedPackArtifacts(project: ProjectInfo): Promise<string[]> {
  const manifest = await readModpackManifest(project)
  const warnings: string[] = []
  const artifacts = manifest.mods.map(mod => path.join(modpackModsRoot(project, manifest), mod.fileName))
  for (const artifact of artifacts) await assertContentTarget(project.path, artifact)
  const connectorBridge = await hasConnectorBridge(artifacts, project.loader)
  for (const [index, mod] of manifest.mods.entries()) {
    warnings.push(...await inspectImportedModArtifact(artifacts[index], project.loader, mod.fileName, connectorBridge))
  }
  const target = path.join(project.path, '.modmind', 'import', 'artifact-report.json')
  await assertContentTarget(project.path, target)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, JSON.stringify({ version: MODPACK_ARTIFACT_REPORT_VERSION, checked: manifest.mods.length, connectorBridge, warnings }, null, 2), 'utf8')
  return warnings
}

export async function readModpackImportStatus(project: ProjectInfo): Promise<ModpackImportStatus | null> {
  if (!isModpackProject(project)) return null
  const state = await readCurseForgePackState(project.path)
  const report = await fs.readFile(path.join(project.path, '.modmind', 'import', 'artifact-report.json'), 'utf8')
    .then(text => JSON.parse(text) as { version?: number; checked: number; warnings: string[] }).catch(() => null)
  let compatibilityWarnings = report?.warnings ?? []
  // Recheck older reports that could have misidentified a game library or bootstrap service.
  if ((project.loader === 'forge' || project.loader === 'neoforge') && report && (report.version ?? 0) < MODPACK_ARTIFACT_REPORT_VERSION && compatibilityWarnings.length) {
    compatibilityWarnings = await auditImportedPackArtifacts(project).catch(() => compatibilityWarnings)
  }
  if (state) return {
    total: state.files.length, installed: state.files.filter(file => file.status === 'installed').length,
    requiredPending: state.files.filter(file => file.required && file.status !== 'installed').length,
    failures: state.files.filter(file => file.status !== 'installed').map(file => ({
      projectId: file.projectID, fileId: file.fileID, path: file.file?.path, required: file.required, error: file.error
    })), compatibilityWarnings
  }
  if (!report) return null
  const manifest = await readModpackManifest(project)
  return { total: manifest.mods.length, installed: manifest.mods.length, requiredPending: manifest.source?.unresolvedDependencies ?? 0, failures: [], compatibilityWarnings }
}

function safeJarFileName(filePath: string): string {
  return safeModJarFileName(path.basename(filePath))
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function fileRecord(filePath: string, fileName: string, minimumSize = 1_024): Promise<ModpackManagedMod> {
  const stat = await fs.stat(filePath)
  if (!stat.isFile() || stat.size < minimumSize) throw new Error(`${fileName} is too small to be a Minecraft mod JAR`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(filePath)) hash.update(chunk as Buffer)
  return {
    fileName,
    sha256: hash.digest('hex'),
    size: stat.size,
    addedAt: new Date().toISOString()
  }
}

export const addModpackFiles = serializeProjectMutation(async function addModpackFiles(project: ProjectInfo, sources: string[]): Promise<ModpackManifest> {
  const manifest = await readModpackManifest(project)
  const additions = await Promise.all(sources.map(async (source) => {
    const fileName = safeJarFileName(source)
    const target = modpackModsRoot(project, manifest)
    const destination = path.join(target, fileName)
    await fs.mkdir(target, { recursive: true })
    if (path.resolve(source) !== path.resolve(destination)) await fs.copyFile(source, destination)
    return fileRecord(destination, fileName)
  }))
  const mods = new Map(manifest.mods.map((entry) => [entry.fileName.toLowerCase(), entry]))
  for (const entry of additions) mods.set(entry.fileName.toLowerCase(), entry)
  await writeModpackManifest(project, { ...manifest, mods: [...mods.values()].sort((left, right) => left.fileName.localeCompare(right.fileName)) })
  return reconcileImportedModpack(project)
})

export const removeModpackFile = serializeProjectMutation(async function removeModpackFile(project: ProjectInfo, fileName: string): Promise<ModpackManifest> {
  if (!isSafeModJarFileName(fileName)) throw new Error('Invalid mod file name')
  const manifest = await readModpackManifest(project)
  await recordDiagnosticManifest(project, 'pack-before-remove', manifest)
  await fs.rm(path.join(modpackModsRoot(project, manifest), fileName), { force: true })
  const nextManifest = await writeModpackManifest(project, { ...manifest, mods: manifest.mods.filter((entry) => entry.fileName !== fileName) })
  const lock = await readModpackLock(project)
  const normalizedFileName = fileName.toLowerCase()
  if (lock.mods.some((mod) => mod.fileName.toLowerCase() === normalizedFileName)) {
    await writeModpackLock(project, { ...lock, mods: lock.mods.filter((mod) => mod.fileName.toLowerCase() !== normalizedFileName) })
  }
  return nextManifest.source?.format === 'curseforge' || nextManifest.source?.format === 'packwiz' ? reconcileImportedModpack(project) : nextManifest
})

export const addModpackModule = serializeProjectMutation(async function addModpackModule(project: ProjectInfo, module: ModpackLocalModule): Promise<ModpackManifest> {
  const manifest = await readModpackManifest(project)
  const modules = [...manifest.modules.filter((entry) => entry.namespace !== module.namespace), { ...module, side: module.side ?? 'both' }]
  return writeModpackManifest(project, { ...manifest, modules })
})

export const updateModpackModuleSide = serializeProjectMutation(async function updateModpackModuleSide(project: ProjectInfo, namespace: string, side: ModpackModuleSide): Promise<ModpackManifest> {
  if (!/^[a-z0-9_]{1,64}$/.test(namespace) || !['client', 'server', 'both', 'unknown'].includes(side)) throw new Error('invalid self-made mod side')
  const manifest = await readModpackManifest(project)
  if (!manifest.modules.some((module) => module.namespace === namespace)) throw new Error('self-made mod was not found')
  return writeModpackManifest(project, { ...manifest, modules: manifest.modules.map((module) => module.namespace === namespace ? { ...module, side } : module) })
})

export const removeModpackModule = serializeProjectMutation(async function removeModpackModule(project: ProjectInfo, namespace: string, trash: (target: string) => Promise<void>): Promise<ModpackManifest> {
  if (!/^[a-z0-9_]{1,64}$/.test(namespace)) throw new Error('自制模组标识无效')
  const manifest = await readModpackManifest(project)
  const module = manifest.modules.find((entry) => entry.namespace === namespace)
  if (!module) throw new Error('找不到自制模组')
  let ownedTarget: string | null = null
  if (!module.linked) {
    const modulesRoot = path.join(project.path, 'modules')
    const target = path.join(modulesRoot, namespace)
    if (module.path !== `modules/${namespace}`) throw new Error('自制模组路径与标识不一致，无法安全移除')
    const rootStat = await fs.lstat(modulesRoot).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (rootStat && (!rootStat.isDirectory() || rootStat.isSymbolicLink())) throw new Error('自制模组目录无效，无法安全移除')
    const targetStat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (targetStat?.isSymbolicLink()) throw new Error('自制模组目录是符号链接，无法安全移除')
    if (targetStat && !targetStat.isDirectory()) throw new Error('自制模组路径不是目录，无法安全移除')
    if (targetStat) ownedTarget = target
  }
  const updated = await writeModpackManifest(project, { ...manifest, modules: manifest.modules.filter((entry) => entry.namespace !== namespace) })
  if (ownedTarget) {
    try { await trash(ownedTarget) }
    catch (error) {
      await writeModpackManifest(project, manifest)
      throw error
    }
  }
  return updated
})

async function collectPackEntries(root: string, prefix: string, include: (relative: string) => boolean = () => true): Promise<Array<{ name: string; path: string }>> {
  const entries: Array<{ name: string; path: string }> = []
  const visit = async (directory: string, relative = ''): Promise<void> => {
    const children = await fs.readdir(directory, { withFileTypes: true })
    for (const child of children.sort((left, right) => left.name.localeCompare(right.name))) {
      if (child.isSymbolicLink()) continue
      const absolute = path.join(directory, child.name)
      const childRelative = path.posix.join(relative, child.name)
      if (child.isDirectory()) await visit(absolute, childRelative)
      else if (child.isFile() && include(childRelative)) entries.push({ name: path.posix.join(prefix, childRelative), path: absolute })
    }
  }
  await visit(root)
  return entries
}

function isInstanceOverride(relative: string): boolean {
  const top = relative.split('/')[0].toLowerCase()
  if (top === 'mods') return !/\.jar$/i.test(relative)
  return !['.modmind', '.git', 'mods', 'modules', 'client-overrides', 'server-overrides', 'logs', 'crash-reports', 'saves', 'screenshots', 'assets', 'libraries', 'versions', 'natives', 'downloads', 'build', 'out', 'run'].includes(top)
    && !['modmind.project.json', 'modmind.pack.json', 'modrinth.index.json', 'manifest.json', 'minecraftinstance.json', 'modlist.html', 'instance.cfg', 'mmc-pack.json'].includes(top)
}

async function collectOverrideFiles(root: string, excludeMods: boolean, managedPaths: Set<string>, relative = ''): Promise<string[]> {
  const files: string[] = []
  let entries: Dirent[]
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : ''
    if (code === 'ENOENT') return files
    throw error
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const childRelative = path.posix.join(relative, entry.name)
    const managed = [...managedPaths].some((value) => childRelative === value || childRelative.startsWith(`${value}/`))
    if (excludeMods && !isInstanceOverride(childRelative) && !managed) continue
    const source = path.join(root, entry.name)
    if (entry.isDirectory()) files.push(...await collectOverrideFiles(source, excludeMods, managedPaths, childRelative))
    else if (entry.isFile()) files.push(childRelative)
  }
  return files
}

function managedDestination(root: string, relative: string): string {
  const target = path.resolve(root, ...relative.split('/'))
  if (!target.startsWith(`${path.resolve(root)}${path.sep}`)) throw new Error('Invalid modpack override path')
  return target
}

/** Copies pack configuration and assets to a managed test instance without touching user-owned files. */
export async function syncModpackOverrides(project: ProjectInfo, destinationRoot: string, previousFiles: string[] = [], side: 'client' | 'server' = 'client'): Promise<string[]> {
  const manifest = await readModpackManifest(project)
  const sourceRoot = modpackOverridesRoot(project, manifest)
  const content = (await readManagedModpackContent(project)).items
  const managedPaths = new Set(content.map((item) => item.path))
  const previous = previousFiles.filter((value) => typeof value === 'string' && safeRelativeOverride(value))
  const filesByPath = new Map((await collectOverrideFiles(sourceRoot, excludesModsFromOverrides(manifest), managedPaths))
    .filter(relative => !content.some(item => item.scope !== 'common' && item.scope !== side && (relative === item.path || relative.startsWith(`${item.path}/`))))
    .map(relative => [relative, managedDestination(sourceRoot, relative)]))
  const sideRoot = path.join(project.path, `${side}-overrides`)
  for (const relative of await collectOverrideFiles(sideRoot, false, new Set())) filesByPath.set(relative, managedDestination(sideRoot, relative))
  const files = [...filesByPath.keys()]
  const current = new Set(files)
  const changes: Array<{ source: string | null; destination: string }> = []
  for (const relative of previous.filter(value => !current.has(value))) {
    const target = managedDestination(destinationRoot, relative)
    await assertContentTarget(destinationRoot, target)
    changes.push({ source: null, destination: target })
  }
  for (const relative of files) {
    const source = filesByPath.get(relative)!
    const destination = managedDestination(destinationRoot, relative)
    await assertContentTarget(project.path, source)
    await assertContentTarget(destinationRoot, destination)
    const sourceStat = await fs.stat(source)
    const destinationStat = await fs.stat(destination).catch(() => null)
    if (destinationStat?.size === sourceStat.size && await sha256File(source) === await sha256File(destination)) continue
    changes.push({ source, destination })
  }
  return installContentTransaction(destinationRoot, changes, async () => {
    await recordDiagnosticArtifact(project, 'pack-overrides-synced', { entries: files.flatMap(name => [{ name: `source/${name}`, path: filesByPath.get(name)! }, { name: `deployed/${name}`, path: managedDestination(destinationRoot,name) }]), metadata: { destinationPath: destinationRoot, side, removed: previous.filter(name => !current.has(name)), copied: files.length } })
    return files
  })
}

function reloadableKubeJsScript(relative: string): boolean {
  return relative.startsWith('kubejs/server_scripts/') && relative.endsWith('.js')
}

async function assertNoDestinationLinks(root: string, relative: string): Promise<void> {
  let current = path.resolve(root)
  for (const part of ['', ...relative.split('/')]) {
    if (part) current = path.join(current, part)
    const stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (stat?.isSymbolicLink() || stat?.isFile() && stat.nlink > 1) throw new Error(`测试实例中存在链接，不能同步：${relative}`)
  }
}

/** Copies only KubeJS server scripts; the game still needs its own script reload. */
export async function syncReloadableKubeJsScripts(project: ProjectInfo, destinationRoot: string, previousFiles: string[]): Promise<{ copied: string[]; removed: string[]; overrides: string[] }> {
  const manifest = await readModpackManifest(project)
  const sourceRoot = modpackOverridesRoot(project, manifest)
  const managedPaths = new Set((await readManagedModpackContent(project)).items.map(item => item.path))
  const files = (await collectOverrideFiles(sourceRoot, excludesModsFromOverrides(manifest), managedPaths)).filter(reloadableKubeJsScript)
  const previous = previousFiles.filter(relative => safeRelativeOverride(relative) && reloadableKubeJsScript(relative))
  const current = new Set(files)
  const removed = previous.filter(relative => !current.has(relative))
  for (const relative of removed) {
    await assertNoDestinationLinks(destinationRoot, relative)
    await fs.rm(managedDestination(destinationRoot, relative), { force: true })
  }
  const copied: string[] = []
  for (const relative of files) {
    await assertNoDestinationLinks(destinationRoot, relative)
    const source = managedDestination(sourceRoot, relative)
    const destination = managedDestination(destinationRoot, relative)
    const sourceStat = await fs.stat(source)
    const destinationStat = await fs.stat(destination).catch(() => null)
    if (destinationStat?.size === sourceStat.size && await sha256File(source) === await sha256File(destination)) continue
    await fs.mkdir(path.dirname(destination), { recursive: true })
    const pending = `${destination}.pending-${process.pid}-${Date.now()}`
    try { await fs.copyFile(source, pending); await fs.rename(pending, destination) }
    finally { await fs.rm(pending, { force: true }).catch(() => undefined) }
    copied.push(relative)
  }
  return { copied, removed, overrides: [...new Set([...previousFiles.filter(relative => safeRelativeOverride(relative) && !reloadableKubeJsScript(relative)), ...files])] }
}

function safeRelativeOverride(value: string): boolean {
  const normalized = value.replaceAll('\\', '/')
  return Boolean(normalized) && !normalized.startsWith('/') && !normalized.includes('../') && normalized.split('/').every(Boolean)
}

export function resolveModpackModuleRoot(project: ProjectInfo, module: ModpackLocalModule): string {
  if (!normalizeModule(module)) throw new Error(`自制 Mod ${module.name} 的路径无效`)
  return module.linked ? path.resolve(module.path) : path.resolve(project.path, ...module.path.split('/'))
}

export async function readModpackModuleProject(project: ProjectInfo, module: ModpackLocalModule): Promise<ProjectInfo> {
  const root = resolveModpackModuleRoot(project, module)
  const metadata = await fs.readFile(path.join(root, 'modmind.project.json'), 'utf8').then(text => JSON.parse(text) as ProjectInfo).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    if (module.linked) throw new Error(`找不到直接使用的模组项目：${root}`)
    return null
  })
  if (metadata && (metadata.draft || (metadata.kind && metadata.kind !== 'mod') || metadata.loader !== project.loader || metadata.minecraftVersion !== project.minecraftVersion || metadata.namespace !== module.namespace)) {
    throw new Error(`自制 Mod ${module.name} 的项目类型、标识或目标版本已改变，请重新添加匹配的项目`)
  }
  return { ...(metadata ?? project), kind: 'mod', name: module.name, namespace: module.namespace, path: root }
}

async function latestModuleJar(project: ProjectInfo, module: ModpackLocalModule): Promise<{ path: string; name: string } | null> {
  const root = (await readModpackModuleProject(project, module)).path
  const output = path.join(root, 'build', 'libs')
  const entries = await fs.readdir(output, { withFileTypes: true }).catch(() => [])
  const candidates = await Promise.all(entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.jar') && !/(sources|javadoc|dev|shadow)/i.test(entry.name))
    .map(async (entry) => {
      const source = path.join(output, entry.name)
      return { source, stat: await fs.stat(source) }
    }))
  const latest = candidates.sort((left, right) => right.stat.mtimeMs - left.stat.mtimeMs)[0]
  return latest ? { path: latest.source, name: `modmind-local-${module.namespace}.jar` } : null
}

export interface ModpackModuleArtifact {
  module: ModpackLocalModule
  path: string
  fileName: string
}

/** Returns every local module artifact that must accompany the pack at runtime. */
export async function collectBuiltModpackModuleArtifacts(project: ProjectInfo): Promise<ModpackModuleArtifact[]> {
  const manifest = await readModpackManifest(project)
  const artifacts: ModpackModuleArtifact[] = []
  for (const module of manifest.modules) {
    const artifact = await latestModuleJar(project, module)
    if (!artifact) throw new Error(`自制 Mod ${module.name} 尚未构建，请先构建并同步整合包`)
    artifacts.push({ module, path: artifact.path, fileName: artifact.name })
  }
  return artifacts
}

const MAX_MODPACK_EXPORT_FILES = 50_000

type PackExportEntry = { name: string; path: string } | { name: string; data: Buffer }
export interface ModpackExportOptions { version?: string; summary?: string; mode?: ModpackExportMode }

export function modpackExportMode(value: unknown): ModpackExportMode {
  if (value === undefined) return 'bundled'
  if (value !== 'bundled' && value !== 'download') throw new Error('整合包导出方式无效，请选择完整包或下载包')
  return value
}

function embeddedPrefix(side: ModpackModuleSide): string {
  return side === 'client' || side === 'server' ? `${side}-overrides` : 'overrides'
}

function downloadUrls(values: string[]): string[] {
  return values.filter(value => {
    try { return new URL(value).protocol === 'https:' && !/\s/.test(value) } catch { return false }
  })
}

function modrinthLoaderDependency(loader: ProjectInfo['loader']): string {
  return loader === 'fabric' ? 'fabric-loader' : loader === 'quilt' ? 'quilt-loader' : loader
}

function modrinthEnvironment(side: 'client' | 'server' | 'both' | 'unknown'): { client: 'required' | 'unsupported'; server: 'required' | 'unsupported' } {
  return {
    client: side === 'server' ? 'unsupported' : 'required',
    server: side === 'client' ? 'unsupported' : 'required'
  }
}

async function collectModrinthPackExport(project: ProjectInfo, release: ModpackExportOptions): Promise<PackExportEntry[]> {
  const mode = modpackExportMode(release.mode)
  const manifest = await assertModpackDependenciesReady(project)
  if (await fs.access(path.join(project.path, MODPACK_LOCK_FILE)).then(() => true).catch(() => false)) {
    const lockAudit = await auditModpackLock(project)
    if (!lockAudit.success) throw new Error(`整合包锁定清单审计失败，无法导出：${lockAudit.errors.join('; ')}`)
  }
  if (manifest.source?.unresolvedDependencies) {
    throw new Error(`当前接管的整合包仍缺少 ${manifest.source.unresolvedDependencies} 个外部 Mod 依赖；请从已安装实例补齐 JAR 后再导出`)
  }
  const entries = new Map<string, PackExportEntry>()
  const addFile = async (filePath: string, name: string, owner = project.path): Promise<void> => {
    await assertContentTarget(owner, filePath)
    const stat = await fs.stat(filePath).catch(() => null)
    if (!stat?.isFile()) throw new Error(`整合包导出缺少文件：${name}`)
    if (entries.has(name)) throw new Error(`整合包导出存在重复路径：${name}`)
    if (entries.size >= MAX_MODPACK_EXPORT_FILES) throw new Error(`整合包导出文件数超过 ${MAX_MODPACK_EXPORT_FILES} 个安全上限`)
    entries.set(name, { name, path: filePath })
  }
  const lock = await readModpackLock(project)
  const lockedByFile = new Map(lock.mods.map((entry) => [entry.fileName.toLowerCase(), entry]))
  const content = await readManagedModpackContent(project)
  const remoteContent = content.items.filter(isRemoteModpackContent)
  const contentPaths = new Map(content.items.map(item => [item.path, item]))
  const managedContent = (relative: string): typeof content.items[number] | undefined => {
    let current = relative
    while (current !== '.') {
      const item = contentPaths.get(current)
      if (item) return item
      current = path.posix.dirname(current)
    }
    return undefined
  }
  const handledPaths = new Set(manifest.mods.map(mod => `mods/${mod.fileName}`))
  const files: Array<Record<string, unknown>> = []
  const index = {
    formatVersion: 1,
    game: 'minecraft',
    versionId: release.version?.trim() || '0.1.0',
    name: manifest.name,
    summary: release.summary?.trim() || `ModMind modpack for Minecraft ${manifest.minecraftVersion}`,
    dependencies: {
      minecraft: manifest.minecraftVersion,
      [modrinthLoaderDependency(manifest.loader)]: project.loaderVersion ?? ''
    },
    files
  }
  for (const mod of manifest.mods) {
    const source = path.join(modpackModsRoot(project, manifest), mod.fileName)
    await assertContentTarget(project.path, source)
    const record = await fileRecord(source, mod.fileName, manifest.source ? 0 : 1_024).catch((error) => { throw new Error(`整合包清单中的 Mod ${mod.fileName} 无法读取：${error instanceof Error ? error.message : String(error)}`) })
    if (record.size !== mod.size || record.sha256 !== mod.sha256) throw new Error(`整合包清单中的 Mod ${mod.fileName} 已被修改，请重新导入或更新清单`)
    const locked = lockedByFile.get(mod.fileName.toLowerCase())
    const downloads = downloadUrls(locked?.sources ?? [])
    if (mode === 'download' && downloads.length) {
      const hashes = await hashModrinthFile(source)
      files.push({ path: `mods/${mod.fileName}`, hashes: { sha1: hashes.sha1, sha512: hashes.sha512 }, downloads, fileSize: hashes.size, env: modrinthEnvironment(locked!.side) })
    } else {
      await addFile(source, `${embeddedPrefix(locked?.side ?? 'both')}/mods/${mod.fileName}`)
    }
  }
  // Include manually added JARs as well as managed mods. Never infer a download URL.
  const modsRoot = modpackModsRoot(project, manifest)
  if (await fs.stat(modsRoot).then(stat => stat.isDirectory()).catch(() => false)) {
    await assertContentTarget(project.path, modsRoot)
    for (const entry of await collectPackEntries(modsRoot, 'mods')) {
      if (handledPaths.has(entry.name)) continue
      await addFile(entry.path, `overrides/${entry.name}`)
      handledPaths.add(entry.name)
    }
  }
  for (const artifact of await collectBuiltModpackModuleArtifacts(project)) {
    await addFile(artifact.path, `${embeddedPrefix(artifact.module.side ?? 'both')}/mods/${artifact.fileName}`, resolveModpackModuleRoot(project, artifact.module))
    handledPaths.add(`mods/${artifact.fileName}`)
  }
  const overrides = modpackOverridesRoot(project, manifest)
  for (const item of content.items) {
    const source = path.join(overrides, ...item.path.split('/'))
    await assertContentTarget(project.path, source)
    const stat = await fs.stat(source).catch(() => null)
    if (!stat || (item.directory ? !stat.isDirectory() : !stat.isFile())) throw new Error(`整合包导出缺少文件：${item.path}`)
  }
  for (const item of remoteContent) {
    if (mode !== 'download') continue
    const source = path.join(overrides, ...item.path.split('/'))
    await assertContentTarget(project.path, source)
    // Export actual authored bytes if a downloaded resource was edited locally.
    const hashes = await hashModrinthFile(source).catch(() => null)
    if (!hashes) throw new Error(`整合包导出缺少文件：${item.path}`)
    if (hashes.sha1 !== item.sha1 || hashes.sha512 !== item.sha512 || !downloadUrls([item.sourceUrl!]).length) continue
    files.push({
      path: item.path,
      hashes: { sha1: hashes.sha1, sha512: hashes.sha512 },
      downloads: [item.sourceUrl],
      fileSize: hashes.size,
      env: modrinthEnvironment(item.scope === 'client' ? 'client' : item.scope === 'server' ? 'server' : 'both')
    })
    handledPaths.add(item.path)
  }
  if (await fs.stat(overrides).then((stat) => stat.isDirectory()).catch(() => false)) {
    const include = (relative: string): boolean => {
      if (handledPaths.has(relative)) return false
      const toolRoot = project.toolDataDirectory?.replaceAll('\\', '/').replace(/\/$/, '')
      if (toolRoot && (relative === toolRoot || relative.startsWith(`${toolRoot}/`))) return false
      if (!excludesModsFromOverrides(manifest) || isInstanceOverride(relative)) return true
      return Boolean(managedContent(relative))
    }
    const overrideEntries = await collectPackEntries(overrides, 'overrides', include)
    for (const entry of overrideEntries) {
      const relative = entry.name.slice('overrides/'.length)
      const scope = managedContent(relative)?.scope ?? 'common'
      await addFile(entry.path, `${embeddedPrefix(scope === 'common' ? 'both' : scope)}/${relative}`)
    }
  }
  for (const side of ['client', 'server']) {
    const prefix = `${side}-overrides`
    const root = path.join(project.path, prefix)
    await assertContentTarget(project.path, root)
    if (!await fs.stat(root).then(stat => stat.isDirectory()).catch(() => false)) continue
    for (const entry of await collectPackEntries(root, prefix)) {
      // Side overrides intentionally replace a scoped common file.
      entries.delete(entry.name)
      await addFile(entry.path, entry.name)
    }
  }
  entries.set('modrinth.index.json', { name: 'modrinth.index.json', data: Buffer.from(`${JSON.stringify(index, null, 2)}\n`, 'utf8') })
  return [...entries.values()].sort((left, right) => left.name.localeCompare(right.name))
}

function modrinthZipStream(entries: PackExportEntry[]): Readable {
  const zip = new ZipFile()
  const output = zip.outputStream as Readable
  zip.on('error', error => output.destroy(error))
  for (const entry of entries) {
    if ('path' in entry) zip.addFile(entry.path, entry.name)
    else zip.addBuffer(entry.data, entry.name)
  }
  zip.end()
  return output
}

/** Small in-memory callers share the same format; desktop exports use the streaming writer. */
export async function createModrinthPackArchive(project: ProjectInfo, release: ModpackExportOptions = {}): Promise<Buffer> {
  const chunks: Buffer[] = []
  for await (const chunk of modrinthZipStream(await collectModrinthPackExport(project, release))) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks)
}

/** Stream ZIP/ZIP64 to a sibling temporary file; a failed export preserves the previous archive. */
export async function writeModrinthPackArchive(project: ProjectInfo, target: string, release: ModpackExportOptions = {}): Promise<{ path: string; size: number }> {
  const entries = await collectModrinthPackExport(project, release)
  const destination = path.resolve(target)
  if (entries.some(entry => 'path' in entry && path.resolve(entry.path).toLowerCase() === destination.toLowerCase())) throw new Error('导出位置不能覆盖整合包源文件')
  await fs.mkdir(path.dirname(destination), { recursive: true })
  const pending = `${destination}.pending-${randomUUID()}`
  try {
    await pipeline(modrinthZipStream(entries), createWriteStream(pending, { flags: 'wx' }))
    const stat = await fs.stat(pending)
    await fs.rename(pending, destination)
    return { path: destination, size: stat.size }
  } finally {
    await fs.rm(pending, { force: true }).catch(() => undefined)
  }
}

async function hashModrinthFile(filePath: string): Promise<{ sha1: string; sha512: string; size: number }> {
  const stat = await fs.stat(filePath)
  const sha1 = createHash('sha1')
  const sha512 = createHash('sha512')
  for await (const chunk of createReadStream(filePath)) {
    sha1.update(chunk as Buffer)
    sha512.update(chunk as Buffer)
  }
  return { sha1: sha1.digest('hex'), sha512: sha512.digest('hex'), size: stat.size }
}
