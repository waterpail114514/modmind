import { createHash, randomUUID } from 'node:crypto'
import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import { LibraryInfo, MinecraftFolder, Version, type ResolvedVersion } from '@xmcl/core'
import type { LoaderDistribution, ProjectInfo } from '../shared/types'
import { neoForgeArtifactVersion, sameLoaderVersion } from './minecraftLoaderVersion'
import { withToolInstallLock } from './managedToolInstall'
import { validateJavaArchive } from './javaArchive'
import { archiveEntries } from './archiveInspection'
import { diagnosticJournal } from './diagnosticLog'
import { retryTransientFileLock } from './fileLockRetry'
import { copyProjectData } from './projectStorage'

const sha1 = /^[0-9a-f]{40}$/
const coordinateVersion = /^[0-9A-Za-z.+_-]{1,160}$/
const isId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160
  && !/[\\/:*?"<>|\u0000-\u001f]/.test(id) && !/[. ]$/.test(id)

function projectKey(projectPath: string): string {
  const root = path.resolve(projectPath)
  return createHash('sha256').update(process.platform === 'win32' ? root.toLowerCase() : root).digest('hex')
}

function sourceRecord(data: string, project: string): string {
  return path.join(data, 'minecraft-runtime', 'local-sources', projectKey(project) + '.json')
}

export function copyLocalMinecraftSource(data: string, source: string, target: string, rollback: string[]): Promise<void> {
  return copyProjectData(sourceRecord(data, source), sourceRecord(data, target), rollback)
}

export async function rememberLocalMinecraftSource(data: string, project: string, source: string): Promise<void> {
  const record = sourceRecord(data, project)
  await fs.mkdir(path.dirname(record), { recursive: true })
  const temp = `${record}.${randomUUID()}`
  try {
    await fs.writeFile(temp, JSON.stringify(path.resolve(source)), 'utf8')
    await fs.rename(temp, record)
  } finally { await fs.rm(temp, { force: true }) }
}

export function localMinecraftCache(data: string, project: ProjectInfo): string {
  return path.join(data, 'minecraft-runtime', 'local-clients', projectKey(project.path))
}

export async function localMinecraftRoots(data: string, projectPath: string, home: string, appData?: string): Promise<string[]> {
  const recorded: unknown = await fs.readFile(sourceRecord(data, projectPath), 'utf8').then(JSON.parse).catch(() => undefined)
  const launcher = process.platform === 'win32' ? (appData ? path.join(appData, '.minecraft') : undefined)
    : process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'minecraft') : path.join(home, '.minecraft')
  const roots = [projectPath, path.join(projectPath, '.minecraft'), path.join(projectPath, 'minecraft'), recorded, launcher]
  return [...new Set(roots.filter((root): root is string => typeof root === 'string' && path.isAbsolute(root)))]
}

async function containedFile(root: string, relative: string): Promise<string> {
  if (path.isAbsolute(relative) || relative.split(/[\\/]/).some(part => !part || part === '..' || part === '.' || part.includes(':'))) throw new Error('无效的 Minecraft 资源路径')
  const file = await fs.realpath(path.join(root, relative))
  const fromRoot = path.relative(root, file)
  if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot) || !(await fs.stat(file)).isFile()) throw new Error('Minecraft 资源不在已选目录内')
  return file
}

async function readProfile(root: string, id: string) {
  const profiles = new Map<string, string>()
  const hierarchy: ReturnType<typeof Version.normalizeVersionJson>[] = []
  let current: unknown = id
  while (current) {
    if (!isId(current) || profiles.has(current) || hierarchy.length >= 12) throw new Error('无效的 Minecraft 版本继承')
    const relative = path.join('versions', current, `${current}.json`)
    const file = await containedFile(root, relative)
    if ((await fs.stat(file)).size > 4 * 1024 * 1024) throw new Error('Minecraft 版本文件过大')
    const raw = await fs.readFile(file, 'utf8')
    const version = Version.normalizeVersionJson(raw, root)
    if (version.id !== current) throw new Error('Minecraft 版本目录与配置不匹配')
    profiles.set(current, raw)
    hierarchy.push(version)
    current = version.inheritsFrom
  }
  return { profiles, resolved: Version.resolve(root, hierarchy) }
}

export interface LocalLoaderProfile {
  root: string
  id: string
  version: string
}

function gameArgument(profile: ResolvedVersion, key: string): string | undefined {
  const args = profile.arguments.game
  const index = args.lastIndexOf(key)
  const value = args[index + 1]
  return index >= 0 && typeof value === 'string' && coordinateVersion.test(value) ? value : undefined
}

function fmlIdentity(profile: ResolvedVersion) {
  const game = profile.minecraftVersion
  if (gameArgument(profile, '--fml.mcVersion') !== game) return
  const launchTarget = gameArgument(profile, '--launchTarget')
  const neoStartup = profile.mainClass === 'net.neoforged.fml.startup.Client'
  if (!neoStartup && launchTarget !== 'forgeclient' && launchTarget !== 'neoforgeclient') return
  const neoVersion = gameArgument(profile, '--fml.neoForgeVersion')
  if (neoVersion) return { loader: 'neoforge', group: 'net.neoforged', artifact: 'neoforge', version: neoVersion, coordinate: neoVersion, neoStartup }
  const group = gameArgument(profile, '--fml.forgeGroup')
  const forgeVersion = gameArgument(profile, '--fml.forgeVersion')
  if (!forgeVersion || (group !== 'net.minecraftforge' && group !== 'net.neoforged')) return
  return group === 'net.neoforged'
    ? { loader: 'neoforge', group, artifact: 'forge', version: forgeVersion, coordinate: neoForgeArtifactVersion(game, forgeVersion), neoStartup: false }
    : { loader: 'forge', group, artifact: 'forge', version: forgeVersion, coordinate: forgeVersion.startsWith(`${game}-`) ? forgeVersion : `${game}-${forgeVersion}`, neoStartup: false }
}

/** Forge's launcher discovers additional processor outputs at runtime. */
function additionalFmlLibraries(profile: ResolvedVersion): string[][] {
  const identity = fmlIdentity(profile)
  if (!identity) return []
  const { artifact, group, coordinate } = identity
  const runtime = `${group}:${artifact}:${coordinate}`
  const required = [[`${runtime}:universal`]]
  if (identity.neoStartup) {
    required.push([`net.neoforged:minecraft-client-patched:${coordinate}`])
  } else {
    required.push([`${runtime}:client`])
    const mappings = gameArgument(profile, '--fml.mcpVersion') ?? gameArgument(profile, '--fml.neoFormVersion')
    if (mappings) {
      const game = profile.minecraftVersion
      const client = `net.minecraft:client:${game}-${mappings}`
      required.push([`${client}:srg`], [`${client}:extra`, `net.minecraft:client:${game}:extra`, `net.minecraft:client:${game}:extra-stable`])
    }
    if (artifact === 'forge' && profile.libraries.some(library => library.groupId === group && library.artifactId === 'fmlloader')) {
      for (const dependency of ['fmlcore', 'javafmllanguage', 'lowcodelanguage', 'mclanguage']) required.push([`${group}:${dependency}:${coordinate}`])
    }
  }
  return required.map(alternatives => alternatives.map(name => path.join('libraries', LibraryInfo.resolve(name).path)))
}

export async function verifyLocalFmlLibraries(profile: ResolvedVersion, directory: string): Promise<void> {
  const required = additionalFmlLibraries(profile)
  if (!required.length) return
  const root = await fs.realpath(directory)
  for (const alternatives of required) {
    const files = await Promise.all(alternatives.map(relative => containedFile(root, relative).catch(() => undefined)))
    const file = files.find(Boolean)
    if (!file || !(await archiveEntries(file)).length) throw new Error('本地加载器缺少安装生成的运行库')
  }
}

export function uniqueLocalLoaderVersion(profiles: LocalLoaderProfile[], loader: string, game: string): string | undefined {
  const first = profiles[0]?.version
  if (first && profiles.some(profile => !sameLoaderVersion(loader, game, first, profile.version))) {
    const choices = [...new Set(profiles.map(profile => profile.version))].join('、')
    throw new Error(`找到多个 ${loader} 本地版本（${choices}）。请在整合包清单中指定 Loader 版本，或选择对应的游戏实例目录。`)
  }
  return first
}

export async function findLocalLoaderProfiles(
  directory: string, game: string, loader: string, version?: string, vanilla = false, signal?: AbortSignal, distribution?: LoaderDistribution
): Promise<LocalLoaderProfile[]> {
  const selected = path.basename(path.dirname(directory)).toLowerCase() === 'versions' ? path.basename(directory) : undefined
  const root = await fs.realpath(selected ? path.dirname(path.dirname(directory)) : directory).catch(() => '')
  if (!root) return []
  const ids = vanilla ? [game] : selected ? [selected] : (await fs.readdir(path.join(root, 'versions'), { withFileTypes: true }).catch(() => []))
    .filter(entry => entry.isDirectory() && isId(entry.name)).map(entry => entry.name).sort()
  const result: LocalLoaderProfile[] = []
  for (const id of ids) {
    signal?.throwIfAborted()
    try {
      const { resolved } = await readProfile(root, id)
      if (resolved.minecraftVersion !== game) continue
      if (vanilla) {
        if (id === game && resolved.id === game) result.push({ root, id, version: 'vanilla' })
        continue
      }
      const calamus = resolved.libraries.find(lib => lib.groupId === 'net.ornithemc' && lib.artifactId === 'calamus-intermediary-gen2')
      if (distribution === 'ornithe-gen2' ? calamus?.version !== game : calamus !== undefined) continue
      const versions = [...new Set(resolved.libraries.filter(lib =>
        (loader === 'fabric' && lib.groupId === 'net.fabricmc' && lib.artifactId === 'fabric-loader')
        || (loader === 'quilt' && lib.groupId === 'org.quiltmc' && lib.artifactId === 'quilt-loader')
        || (loader === 'forge' && lib.groupId === 'net.minecraftforge' && ['forge', 'minecraftforge'].includes(lib.artifactId))
        || (loader === 'neoforge' && lib.groupId === 'net.neoforged' && lib.artifactId === (game === '1.20.1' ? 'forge' : 'neoforge'))
      ).map(lib => lib.version).filter(value => coordinateVersion.test(value)))]
      const identity = fmlIdentity(resolved)
      if (identity?.loader === loader && !versions.some(value => sameLoaderVersion(loader, game, value, identity.version))) versions.push(identity.version)
      if (versions.length === 1 && (!version || sameLoaderVersion(loader, game, version, versions[0]))) result.push({ root, id, version: versions[0] })
    } catch {
      // Incomplete profiles can coexist with installed versions.
    }
  }
  return result
}

/** Keep the selected launch profile and its dependencies isolated from the shared installer cache. */
export async function snapshotLocalMinecraft(
  candidate: LocalLoaderProfile, destination: string,
  verify: (root: string) => Promise<boolean>, signal?: AbortSignal
): Promise<boolean> {
  return withToolInstallLock(destination, signal, async () => {
    if (await verify(destination)) return true
    const stage = `${destination}.staging-${randomUUID()}`
    try {
      const { profiles, resolved } = await readProfile(candidate.root, candidate.id)
      const folder = MinecraftFolder.from(stage)
      let totalBytes = 0
      const copy = async (target: string, alternatives = [path.relative(stage, target)]): Promise<void> => {
        signal?.throwIfAborted()
        for (const relative of alternatives) {
          const source = await containedFile(candidate.root, relative).catch(() => undefined)
          if (!source) continue
          totalBytes += (await fs.stat(source)).size
          if (totalBytes > 8 * 1024 ** 3) throw new Error('本地 Minecraft 运行文件超过 8 GiB')
          await fs.mkdir(path.dirname(target), { recursive: true })
          await fs.copyFile(source, target, constants.COPYFILE_FICLONE)
          return
        }
        throw new Error('本地 Minecraft 运行文件缺失')
      }
      if (!isId(resolved.minecraftVersion) || !isId(resolved.assets) || !sha1.test(resolved.assetIndex?.sha1 ?? '')
        || !sha1.test(resolved.downloads.client?.sha1 ?? '')) return false
      for (const [id, raw] of profiles) {
        const target = folder.getVersionJson(id)
        await fs.mkdir(path.dirname(target), { recursive: true })
        await fs.writeFile(target, raw, 'utf8')
      }
      await copy(folder.getVersionJar(resolved.minecraftVersion))
      for (const library of resolved.libraries) {
        const relative = library.download.path
        if (relative !== library.path || path.isAbsolute(relative)) return false
        const target = folder.getLibraryByPath(relative)
        await copy(target)
        if (!library.download.sha1) await validateJavaArchive(target)
      }
      for (const alternatives of additionalFmlLibraries(resolved)) {
        // Keep the actual classifier/path, including old versions' extra-stable layout.
        let copied = false
        for (const relative of alternatives) {
          if (!await containedFile(candidate.root, relative).catch(() => undefined)) continue
          await copy(path.join(stage, relative))
          copied = true
          break
        }
        if (!copied) return false
      }
      const config = resolved.logging?.client?.file.id
      if (config) {
        if (!isId(config)) return false
        await copy(folder.getLogConfig(config))
      }
      const index = folder.getAssetsIndex(resolved.assets)
      await copy(index, [path.relative(stage, index), path.join('assets', 'indexes', `${resolved.assetIndex!.sha1}.json`)])
      if ((await fs.stat(index)).size > 32 * 1024 * 1024) return false
      const indexBytes = await fs.readFile(index)
      if (createHash('sha1').update(indexBytes).digest('hex') !== resolved.assetIndex!.sha1) return false
      const manifest = JSON.parse(indexBytes.toString('utf8')) as { objects: Record<string, { hash: string }> }
      const objects = Object.entries(manifest.objects)
      if (objects.length > 100_000) return false
      const copied = new Set<string>()
      for (const [name, object] of objects) {
        if (!sha1.test(object.hash) || path.isAbsolute(name) || name.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || part.includes(':'))) return false
        if (copied.has(object.hash)) continue
        await copy(folder.getAsset(object.hash))
        copied.add(object.hash)
      }
      if (!await verify(stage)) return false
      signal?.throwIfAborted()
      await fs.rm(destination, { force: true, recursive: true })
      await retryTransientFileLock(async () => {
        signal?.throwIfAborted()
        await fs.rename(stage, destination)
      })
      return true
    } catch (error) {
      signal?.throwIfAborted()
      diagnosticJournal.record({ subsystem: 'minecraft-download', operation: 'local-runtime', phase: 'rejected', level: 'warning',
        message: 'Local Minecraft runtime could not be adopted', data: { versionId: candidate.id }, error })
      return false
    } finally { await fs.rm(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) }
  })
}
