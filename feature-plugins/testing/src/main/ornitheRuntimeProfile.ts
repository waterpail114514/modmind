import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { MinecraftFolder } from '@xmcl/core'
import { fetchTextWithRetry } from '../../../../src/main/networkRequest'
import { isOrnitheTarget, ornitheLoaderVersion } from '../../../../src/shared/ornitheTargets'

const metadataRoot = 'https://meta.ornithemc.net/v3/versions/gen2'
const knotClient = 'net.fabricmc.loader.impl.launch.knot.KnotClient'
const mavenRoots = new Set(['https://maven.fabricmc.net/', 'https://maven.ornithemc.net/releases/', 'https://libraries.minecraft.net/'])
const coordinate = /^[\w.-]+:[\w.-]+:[\w.+-]+$/
const sha1 = /^[0-9a-f]{40}$/

export function ornitheProfileId(game: string): string {
  return `fabric-loader-${ornitheLoaderVersion}-${game}-ornithe-gen2`
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Ornithe 启动配置格式无效')
  return value as Record<string, unknown>
}

function libraries(value: unknown) {
  if (!Array.isArray(value) || value.length > 100) throw new Error('Ornithe 运行库清单格式无效')
  return value.map(raw => {
    const { name, url, sha1: checksum } = record(raw)
    if (typeof name !== 'string' || !coordinate.test(name) || name.split(':').some(part => part === '.' || part === '..')
      || typeof url !== 'string' || !mavenRoots.has(url)) throw new Error('Ornithe 运行库坐标或下载源无效')
    return { name, url, ...(typeof checksum === 'string' && sha1.test(checksum) ? { checksums: [checksum] } : {}) }
  })
}

export function createOrnitheClientProfile(game: string, raw: unknown, upgrades: unknown) {
  if (!isOrnitheTarget(game)) throw new Error(`Ornithe Gen2 尚无 Minecraft ${game} 模板`)
  const id = ornitheProfileId(game)
  const profile = record(raw)
  const launcherLibraries = libraries(profile.libraries)
  if (profile.id !== id || profile.inheritsFrom !== `${game}-vanilla` || profile.mainClass !== knotClient
    || !launcherLibraries.some(lib => lib.name === `net.ornithemc:calamus-intermediary-gen2:${game}` && lib.url === 'https://maven.ornithemc.net/releases/')
    || !launcherLibraries.some(lib => lib.name === `net.fabricmc:fabric-loader:${ornitheLoaderVersion}` && lib.url === 'https://maven.fabricmc.net/')) {
    throw new Error('Ornithe 启动配置与项目锁定的目标不一致')
  }
  // The selected numeric targets use the Mojang client already installed by XMCL.
  // The upstream installer adds the library upgrades to the child profile only.
  const logging = profile.logging === undefined ? undefined : record(record(profile.logging).client)
  const logFile = logging && record(logging.file)
  if (logFile && (typeof logFile.sha1 !== 'string' || !sha1.test(logFile.sha1)
    || typeof logFile.id !== 'string' || !/^[\w.-]+\.xml$/.test(logFile.id)
    || logFile.url !== `https://launcher.mojang.com/v1/objects/${logFile.sha1}/${logFile.id}`
    || !Number.isSafeInteger(logFile.size) || Number(logFile.size) <= 0)) throw new Error('Ornithe 日志配置的下载源无效')
  return {
    id,
    inheritsFrom: game,
    type: 'release',
    mainClass: knotClient,
    arguments: { jvm: ['-Dfabric.fixPackageAccess=true', `-Dfabric.gameVersion=${game}`], game: [] },
    libraries: [...launcherLibraries, ...libraries(upgrades)],
    ...(logFile ? { logging: { client: { argument: '-Dlog4j.configurationFile=\${path}', file: logFile, type: 'log4j2-xml' } } } : {})
  }
}

export async function installOrnitheClient(root: string, game: string, loaderVersion: string | undefined, signal?: AbortSignal): Promise<string> {
  if (!isOrnitheTarget(game) || loaderVersion !== ornitheLoaderVersion) throw new Error('Ornithe Gen2 项目缺少匹配的 Minecraft 或 Loader 版本')
  const read = async (endpoint: string): Promise<unknown> => {
    const body = await fetchTextWithRetry(`${metadataRoot}/${endpoint}`, { signal, timeoutMs: 15_000, attempts: 2 })
    if (body.length > 128 * 1024) throw new Error('Ornithe 启动配置过大')
    return JSON.parse(body)
  }
  const [raw, upgrades] = await Promise.all([read(`fabric-loader/${game}/${loaderVersion}/profile/json`), read(`libraries/${game}`)])
  const profile = createOrnitheClientProfile(game, raw, upgrades)
  const destination = MinecraftFolder.from(root).getVersionJson(profile.id)
  const temporary = `${destination}.${randomUUID()}.tmp`
  signal?.throwIfAborted()
  await fs.mkdir(path.dirname(destination), { recursive: true })
  try {
    await fs.writeFile(temporary, JSON.stringify(profile), { encoding: 'utf8', flag: 'wx' })
    signal?.throwIfAborted()
    await fs.rename(temporary, destination)
  } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  return profile.id
}
