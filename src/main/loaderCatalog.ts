import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { XMLParser } from 'fast-xml-parser'
import type { LoaderKind, LoaderVersionOption } from '../shared/types'
import { isJavaLoader, isServerPluginPlatform, PROJECT_PLATFORMS } from '../shared/projectPlatform'
import { isOrnitheTarget, ornitheLoaderVersion, ornitheTargets } from '../shared/ornitheTargets'
import { fabricSnapshot } from '../shared/minecraftExperimentalTargets'
import { bedrockTargets, neteaseTargets } from '../shared/addonTargets'
import { ServerPluginCatalog } from './serverPluginCatalog'
import { javaVersionForMinecraft, supportsProjectCreation } from './loaderCompatibility'
import { BMCLAPI_BASE_URL } from './minecraftVersionManifest'
import { fetchTextWithRetry } from './networkRequest'
import { NEOFORGE_MAVEN_HOSTS, withNeoForgeProjectMirror } from './neoForgeMaven'

export { javaVersionForMinecraft } from './loaderCompatibility'

const CACHE_TTL_MS = 6 * 60 * 60 * 1000
const RETRY_TTL_MS = 60_000
const CATALOG_REVISION = 3
const staleSourceNote = '上游目录暂不可用，保留上次成功的版本。'
const xmlParser = new XMLParser({ ignoreAttributes: false })

interface CatalogCache {
  revision: number
  updatedAt: string
  options: LoaderVersionOption[]
}

function supportedOptions(options: LoaderVersionOption[]): LoaderVersionOption[] {
  const seen = new Set<string>()
  return options.filter((option) => {
    if (!option || !(PROJECT_PLATFORMS as readonly string[]).includes(option.loader)) return false
    if (typeof option.minecraftVersion !== 'string' || !supportsProjectCreation(option.loader, option.minecraftVersion)) return false
    if (typeof option.loaderVersion !== 'string' || !option.loaderVersion || !Number.isInteger(option.javaVersion)
      || !Array.isArray(option.notes) || !option.notes.every(note => typeof note === 'string')) return false
    if (option.minecraftVersion === fabricSnapshot.game && (option.loaderVersion !== fabricSnapshot.loader || option.apiVersion !== fabricSnapshot.api || option.channel !== 'beta')) return false
    const ornithe = option.loader === 'fabric' && isOrnitheTarget(option.minecraftVersion)
    if (ornithe ? option.loaderDistribution !== 'ornithe-gen2' || option.loaderVersion !== ornitheLoaderVersion : option.loaderDistribution !== undefined) return false
    const key = `${option.loader}:${option.minecraftVersion}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const addonOptions: LoaderVersionOption[] = [
  ...bedrockTargets.map(({ engine, api }): LoaderVersionOption => ({
    loader: 'bedrock', minecraftVersion: engine, loaderVersion: `script-api-${api}`, apiVersion: api, javaVersion: 0,
    channel: 'release', supportTier: engine === '1.20.80' ? 'experimental' : 'stable', notes: ['版本表示最低引擎版本']
  })),
  ...neteaseTargets.flatMap(({ sdk }) => (['netease-pc', 'netease-mobile'] as const).map((loader): LoaderVersionOption => ({
    loader, minecraftVersion: sdk, loaderVersion: `netease-modsdk-${sdk}`, apiVersion: sdk, javaVersion: 0,
    channel: 'release', supportTier: 'experimental', notes: ['可生成并导出工程，导入和实机测试需使用对应版本的网易开发者工作台']
  })))
]

const fabricOfflineGames = [
  '26.3', '26.2', '26.1.2', '26.1.1', '26.1', '1.21.11', '1.21.10', '1.21.9', '1.21.8', '1.21.7', '1.21.6', '1.21.5', '1.21.4', '1.21.3', '1.21.2', '1.21.1', '1.21',
  '1.20.6', '1.20.5', '1.20.4', '1.20.3', '1.20.2', '1.20.1', '1.20', '1.19.4', '1.19.3', '1.19.2', '1.19.1', '1.19', '1.18.2', '1.18.1', '1.18',
  '1.17.1', '1.17', '1.16.5', '1.16.4', '1.16.3', '1.16.2', '1.16.1', '1.16', '1.15.2', '1.15.1', '1.15', '1.14.4', '1.14.3', '1.14.2', '1.14.1', '1.14'
] as const

const fabricOfflineApi: Record<string, string> = {
  '26.3': '0.164.0+26.3',
  '26.2': '0.156.0+26.2', '26.1.2': '0.155.2+26.1.2', '26.1.1': '0.145.4+26.1.1', '26.1': '0.145.1+26.1',
  '1.21.11': '0.141.6+1.21.11', '1.21.10': '0.138.4+1.21.10', '1.21.9': '0.134.1+1.21.9', '1.21.8': '0.136.1+1.21.8',
  '1.21.7': '0.129.0+1.21.7', '1.21.6': '0.128.2+1.21.6', '1.21.5': '0.128.2+1.21.5', '1.21.4': '0.119.4+1.21.4',
  '1.21.3': '0.114.1+1.21.3', '1.21.2': '0.106.1+1.21.2', '1.21.1': '0.116.15+1.21.1', '1.21': '0.102.0+1.21',
  '1.20.6': '0.100.8+1.20.6', '1.20.5': '0.97.8+1.20.5', '1.20.4': '0.97.3+1.20.4', '1.20.3': '0.91.1+1.20.3',
  '1.20.2': '0.91.6+1.20.2', '1.20.1': '0.92.11+1.20.1', '1.20': '0.83.0+1.20',
  '1.19.4': '0.87.2+1.19.4', '1.19.3': '0.76.1+1.19.3', '1.19.2': '0.77.0+1.19.2', '1.19.1': '0.58.5+1.19.1', '1.19': '0.58.0+1.19',
  '1.18.2': '0.77.0+1.18.2', '1.18.1': '0.46.6+1.18', '1.18': '0.46.6+1.18', '1.17.1': '0.46.1+1.17', '1.17': '0.46.1+1.17',
  '1.16.5': '0.42.0+1.16', '1.16.4': '0.42.0+1.16', '1.16.3': '0.42.0+1.16', '1.16.2': '0.42.0+1.16', '1.16.1': '0.42.0+1.16', '1.16': '0.42.0+1.16',
  '1.15.2': '0.28.5+1.15', '1.15.1': '0.28.5+1.15', '1.15': '0.28.5+1.15',
  '1.14.4': '0.28.5+1.14', '1.14.3': '0.28.5+1.14', '1.14.2': '0.28.5+1.14', '1.14.1': '0.28.5+1.14', '1.14': '0.28.5+1.14'
}

const fabricFallbackOptions: LoaderVersionOption[] = fabricOfflineGames.map((minecraftVersion) => ({
  loader: 'fabric', minecraftVersion, loaderVersion: minecraftVersion === '26.3' ? '0.19.5' : '0.19.3', apiVersion: fabricOfflineApi[minecraftVersion],
  javaVersion: javaVersionForMinecraft(minecraftVersion), channel: 'release',
  supportTier: compareVersions(minecraftVersion, '1.20.1') >= 0 ? 'stable' : 'experimental',
  notes: fabricOfflineApi[minecraftVersion] ? ['离线官方分支兼容档；联网后刷新 Fabric API'] : ['离线提供 Fabric Loader；联网后自动匹配 Fabric API']
}))

const fallbackOptions: LoaderVersionOption[] = [
  ...fabricFallbackOptions,
  { loader: 'fabric', minecraftVersion: fabricSnapshot.game, loaderVersion: fabricSnapshot.loader, apiVersion: fabricSnapshot.api,
    javaVersion: 25, channel: 'beta', supportTier: 'experimental', notes: ['固定快照，仅提供独立模组目标，渲染和后台控制需独立验证'] },
  ...Object.keys(ornitheTargets).map((minecraftVersion): LoaderVersionOption => ({
    loader: 'fabric', minecraftVersion, loaderVersion: ornitheLoaderVersion, loaderDistribution: 'ornithe-gen2',
    javaVersion: 8, channel: 'release', supportTier: 'experimental', notes: ['Ornithe Gen2 旧版 Fabric 模组开发实验档']
  })),
  { loader: 'forge', minecraftVersion: '26.3', loaderVersion: '26.3-66.0.13', javaVersion: 25, channel: 'release', supportTier: 'experimental', notes: ['官方 26.3 MDK 兼容档；需要额外游戏运行验证'] },
  { loader: 'neoforge', minecraftVersion: '26.3', loaderVersion: '26.3.0.94', javaVersion: 25, channel: 'release', supportTier: 'experimental', notes: ['官方 26.3 ModDevGradle 兼容档；需要额外游戏运行验证'] },
  { loader: 'quilt', minecraftVersion: '1.20.1', loaderVersion: '0.27.1', apiVersion: '7.7.0+0.92.2-1.20.1', qslVersion: '6.3.0+1.20.1', javaVersion: 17, channel: 'release', supportTier: 'experimental', notes: ['Quilt 与 Quilted Fabric API 支持处于兼容验证阶段'] },
  { loader: 'quilt', minecraftVersion: '1.18.2', loaderVersion: '0.30.1', apiVersion: '1.0.0-beta.28+0.67.0-1.18.2', qslVersion: '1.1.0-beta.26+1.18.2', javaVersion: 17, channel: 'release', supportTier: 'experimental', notes: ['1.18.2 离线兼容目录'] },
  { loader: 'forge', minecraftVersion: '1.18.2', loaderVersion: '1.18.2-40.3.12', javaVersion: 17, channel: 'release', supportTier: 'experimental', notes: ['1.18.2 离线兼容目录'] },
  { loader: 'forge', minecraftVersion: '1.6.4', loaderVersion: '1.6.4-9.11.1.1345', javaVersion: 8, channel: 'release', supportTier: 'experimental', notes: ['遗留 ForgeGradle 1.x 工具链'] },
  { loader: 'forge', minecraftVersion: '1.7.10', loaderVersion: '1.7.10-10.13.4.1614-1.7.10', javaVersion: 8, channel: 'release', supportTier: 'experimental', notes: ['遗留 ForgeGradle 1.x 工具链'] },
  { loader: 'forge', minecraftVersion: '1.8.9', loaderVersion: '1.8.9-11.15.1.2318-1.8.9', javaVersion: 8, channel: 'release', supportTier: 'stable', notes: ['重点兼容档：ForgeGradle 2.1、Gradle 2.7、stable_20 mappings'] },
  { loader: 'forge', minecraftVersion: '1.12.2', loaderVersion: '1.12.2-14.23.5.2860', javaVersion: 8, channel: 'release', supportTier: 'stable', notes: ['重点兼容档：ForgeGradle 3、Gradle 4.9、官方 20171003-1.12 mappings'] },
  { loader: 'forge', minecraftVersion: '1.16.5', loaderVersion: '1.16.5-36.2.42', javaVersion: 8, channel: 'release', supportTier: 'experimental', notes: ['旧版 ForgeGradle 工具链'] },
  { loader: 'forge', minecraftVersion: '1.20.1', loaderVersion: '1.20.1-47.4.0', javaVersion: 17, channel: 'release', supportTier: 'stable', notes: ['离线兼容目录，联网后会刷新 Forge 版本'] },
  { loader: 'neoforge', minecraftVersion: '1.20.4', loaderVersion: '20.4.251', javaVersion: 17, channel: 'release', supportTier: 'stable', notes: [] },
  { loader: 'neoforge', minecraftVersion: '1.21.1', loaderVersion: '21.1.244', javaVersion: 21, channel: 'release', supportTier: 'stable', notes: [] },
  ...addonOptions
]

export function bundledLoaderCatalog(): LoaderVersionOption[] {
  return supportedOptions(fallbackOptions).sort(minecraftSort)
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function compareVersions(left: string, right: string): number {
  const leftParts = left.match(/\d+|[A-Za-z]+/g) ?? []
  const rightParts = right.match(/\d+|[A-Za-z]+/g) ?? []
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const a = leftParts[index]
    const b = rightParts[index]
    if (a === b) continue
    if (a === undefined) return -1
    if (b === undefined) return 1
    const aNumber = Number(a)
    const bNumber = Number(b)
    if (Number.isFinite(aNumber) && Number.isFinite(bNumber)) return aNumber - bNumber
    if (Number.isFinite(aNumber)) return 1
    if (Number.isFinite(bNumber)) return -1
    return a.localeCompare(b)
  }
  return 0
}

async function fetchText(url: string, productVersion = 'development'): Promise<string> {
  return await fetchTextWithRetry(url, { headers: { 'User-Agent': `ModMind/${productVersion} (loader-catalog)` } })
}

async function fetchMirroredCatalogText(mirrorPath: string, official: string, productVersion: string, valid: (text: string) => boolean): Promise<string> {
  try {
    const text = await fetchTextWithRetry(BMCLAPI_BASE_URL + mirrorPath, {
      headers: { 'User-Agent': `ModMind/${productVersion} (loader-catalog)` }, attempts: 1, timeoutMs: 8_000
    })
    if (valid(text)) return text
  } catch { /* Fall back when the mirror is unreachable or its catalog cannot be parsed. */ }
  return fetchText(official, productVersion)
}

async function fetchOptionalText(url: string, fallback: string, productVersion: string): Promise<string> {
  return await fetchText(url, productVersion).catch(() => fallback)
}

function metadataVersions(xml: string): string[] {
  try {
    const parsed = xmlParser.parse(xml) as {
      metadata?: { versioning?: { versions?: { version?: string | string[] } } }
    }
    return asArray(parsed.metadata?.versioning?.versions?.version).filter(version => typeof version === 'string' && /^[\w.+-]+$/.test(version))
  } catch { return [] }
}

function versionRows(text: string): Array<{ version: string; stable?: boolean }> {
  try {
    const rows: unknown = JSON.parse(text)
    return Array.isArray(rows) ? rows.filter(row => row && typeof row.version === 'string') : []
  } catch { return [] }
}

async function fetchNeoForgeMetadata(artifact: 'neoforge' | 'forge', productVersion: string): Promise<string> {
  const coordinate = `net/neoforged/${artifact}/maven-metadata.xml`
  const urls = withNeoForgeProjectMirror(NEOFORGE_MAVEN_HOSTS.map(host => `${host}/${coordinate}`), coordinate)
  for (const url of urls) {
    try {
      const xml = await fetchTextWithRetry(url, {
        headers: { 'User-Agent': `ModMind/${productVersion} (loader-catalog)` }, attempts: 1, timeoutMs: 8_000
      })
      if (metadataVersions(xml).length) return xml
    } catch { /* Try the next repository for the same Maven coordinate. */ }
  }
  return '<metadata/>'
}

function newest(values: string[]): string | undefined {
  return [...values].sort(compareVersions).at(-1)
}

function newestRelease(values: string[]): { version?: string; channel: 'release' | 'beta' } {
  const releases = values.filter((value) => !/(?:alpha|beta|rc)/i.test(value))
  return { version: newest(releases.length ? releases : values), channel: releases.length ? 'release' : 'beta' }
}

function minecraftSort(left: LoaderVersionOption, right: LoaderVersionOption): number {
  return Number(left.minecraftVersion === fabricSnapshot.game) - Number(right.minecraftVersion === fabricSnapshot.game)
    || compareVersions(right.minecraftVersion, left.minecraftVersion) || left.loader.localeCompare(right.loader)
}

export async function downloadLoaderCatalog(productVersion = 'development', previous: LoaderVersionOption[] = []): Promise<LoaderVersionOption[]> {
  const [manifestText, fabricGamesText, fabricLoadersText, fabricApiXml, quiltGamesText, quiltLoadersText, quiltedFabricApiXml, qslXml, forgeXml, neoForgeXml, neoTransitionXml] = await Promise.all([
    fetchMirroredCatalogText('/mc/game/version_manifest_v2.json', 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      productVersion, text => JSON.parse(text).versions?.some((entry: { id?: string; type?: string }) => entry?.id && entry.type === 'release')),
    fetchMirroredCatalogText('/fabric-meta/v2/versions/game', 'https://meta.fabricmc.net/v2/versions/game',
      productVersion, text => versionRows(text).length > 0).catch(() => '[]'),
    fetchMirroredCatalogText('/fabric-meta/v2/versions/loader', 'https://meta.fabricmc.net/v2/versions/loader',
      productVersion, text => versionRows(text).length > 0).catch(() => '[]'),
    fetchOptionalText('https://maven.fabricmc.net/net/fabricmc/fabric-api/fabric-api/maven-metadata.xml', '<metadata/>', productVersion),
    fetchOptionalText('https://meta.quiltmc.org/v3/versions/game', '[]', productVersion),
    fetchOptionalText('https://meta.quiltmc.org/v3/versions/loader', '[]', productVersion),
    fetchOptionalText('https://maven.quiltmc.org/repository/release/org/quiltmc/quilted-fabric-api/quilted-fabric-api/maven-metadata.xml', '<metadata/>', productVersion),
    fetchOptionalText('https://maven.quiltmc.org/repository/release/org/quiltmc/qsl/maven-metadata.xml', '<metadata/>', productVersion),
    fetchMirroredCatalogText('/maven/net/minecraftforge/forge/maven-metadata.xml', 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml',
      productVersion, text => metadataVersions(text).length > 0).catch(() => '<metadata/>'),
    fetchNeoForgeMetadata('neoforge', productVersion),
    fetchNeoForgeMetadata('forge', productVersion)
  ])

  const manifest = JSON.parse(manifestText) as { versions: Array<{ id: string; type: string }> }
  const releases = manifest.versions.filter((entry) => entry.type === 'release').map((entry) => entry.id)
  const releaseByLength = [...releases].sort((left, right) => right.length - left.length || compareVersions(right, left))
  const fallback = supportedOptions([...previous, ...bundledLoaderCatalog()])
  const fabricGames = versionRows(fabricGamesText)
  const fabricLoaders = versionRows(fabricLoadersText)
  const loaderVersion = fabricLoaders.find((entry) => entry.stable)?.version ?? fabricLoaders[0]?.version

  const fabricApiByGame = new Map<string, string>()
  for (const version of metadataVersions(fabricApiXml)) {
    const game = version.slice(version.lastIndexOf('+') + 1)
    const existing = fabricApiByGame.get(game)
    if (!existing || compareVersions(version, existing) > 0) fabricApiByGame.set(game, version)
  }

  const options: LoaderVersionOption[] = []
  for (const game of loaderVersion ? fabricGames.filter((entry) => entry.stable && releases.includes(entry.version)) : []) {
    const family = game.version.startsWith('1.') ? game.version.split('.').slice(0, 2).join('.') : game.version
    const oldApi = !fabricApiByGame.size ? fallback.find(row => row.loader === 'fabric' && row.minecraftVersion === game.version)?.apiVersion : undefined
    const apiVersion = fabricApiByGame.get(game.version) ?? fabricApiByGame.get(family) ?? oldApi
    options.push({
      loader: 'fabric', minecraftVersion: game.version, loaderVersion, apiVersion,
      javaVersion: javaVersionForMinecraft(game.version), channel: 'release',
      supportTier: apiVersion && compareVersions(game.version, '1.20.1') >= 0 ? 'stable' : 'experimental',
      notes: oldApi ? [staleSourceNote] : apiVersion
        ? (compareVersions(game.version, '1.20.1') < 0 ? ['旧版 Fabric 使用历史 Java 与资源格式，需要额外运行验证'] : [])
        : ['未找到对应的 Fabric API，模板将只包含 Fabric Loader']
    })
  }

  const quiltGames = versionRows(quiltGamesText)
  const quiltLoaders = versionRows(quiltLoadersText)
  const quiltLoaderVersion = quiltLoaders
    .map((entry) => entry.version)
    .filter((version) => !/(?:alpha|beta|rc)/i.test(version))
    .sort(compareVersions)
    .at(-1)
  const quiltedFabricApiByGame = new Map<string, string>()
  for (const version of metadataVersions(quiltedFabricApiXml)) {
    const game = releases.find((candidate) => version.endsWith(`-${candidate}`))
    if (game) quiltedFabricApiByGame.set(game, version)
  }
  const qslByGame = new Map<string, string>()
  for (const version of metadataVersions(qslXml)) {
    const game = releases.find((candidate) => version.endsWith(`+${candidate}`))
    if (!game) continue
    const existing = qslByGame.get(game)
    if (!existing || compareVersions(version, existing) > 0) qslByGame.set(game, version)
  }
  if (quiltLoaderVersion) {
    for (const game of quiltGames.map((entry) => entry.version).filter((version) => releases.includes(version))) {
      const cached = fallback.find(row => row.loader === 'quilt' && row.minecraftVersion === game)
      const apiVersion = quiltedFabricApiByGame.get(game) ?? (!quiltedFabricApiByGame.size ? cached?.apiVersion : undefined)
      const qslVersion = qslByGame.get(game) ?? (!qslByGame.size ? cached?.qslVersion : undefined)
      if (!apiVersion || !qslVersion) continue
      options.push({
        loader: 'quilt', minecraftVersion: game, loaderVersion: quiltLoaderVersion, apiVersion, qslVersion,
        javaVersion: javaVersionForMinecraft(game), channel: 'release', supportTier: 'experimental',
        notes: ['Quilt 与 Quilted Fabric API 支持处于兼容验证阶段', ...(!quiltedFabricApiByGame.size || !qslByGame.size ? [staleSourceNote] : [])]
      })
    }
  }

  const forgeGroups = new Map<string, string[]>()
  for (const version of metadataVersions(forgeXml)) {
    const game = releaseByLength.find((candidate) => version.startsWith(`${candidate}-`))
    if (!game) continue
    forgeGroups.set(game, [...(forgeGroups.get(game) ?? []), version])
  }
  for (const [game, versions] of forgeGroups) {
    const version = newest(versions)
    if (!version) continue
    const modern = compareVersions(game, '1.18') >= 0
    options.push({
      loader: 'forge', minecraftVersion: game, loaderVersion: version,
      javaVersion: javaVersionForMinecraft(game), channel: 'release',
      supportTier: compareVersions(game, '1.20.1') >= 0 ? 'stable' : 'experimental',
      notes: compareVersions(game, '1.20.1') >= 0 ? [] : [modern ? '旧版 Forge 工具链需要额外构建与启动验证' : '遗留 ForgeGradle 工具链需要 Java 8 和额外运行验证']
    })
  }

  const neoGroups = new Map<string, string[]>()
  for (const version of metadataVersions(neoForgeXml)) {
    const game = releaseByLength.find((candidate) => {
      const prefix = candidate === '1.21' ? '21.0' : candidate.startsWith('1.') ? candidate.slice(2) : candidate
      return version.startsWith(`${prefix}.`)
    })
    if (!game) continue
    neoGroups.set(game, [...(neoGroups.get(game) ?? []), version])
  }
  for (const [game, versions] of neoGroups) {
    const selected = newestRelease(versions)
    if (!selected.version) continue
    options.push({
      loader: 'neoforge', minecraftVersion: game, loaderVersion: selected.version,
      javaVersion: javaVersionForMinecraft(game), channel: selected.channel,
      supportTier: selected.channel === 'release' ? 'stable' : 'experimental',
      notes: selected.channel === 'beta' ? ['当前 Minecraft 版本只有 NeoForge 测试版'] : []
    })
  }

  const transitionVersions = metadataVersions(neoTransitionXml).filter((version) => version.startsWith('1.20.1-'))
  const transition = newest(transitionVersions)
  if (transition) {
    options.push({
      loader: 'neoforge', minecraftVersion: '1.20.1', loaderVersion: transition,
      javaVersion: 17, channel: 'release', supportTier: 'experimental',
      notes: ['NeoForge 1.20.1 过渡构件使用 net.neoforged:forge']
    })
  }
  const supported = supportedOptions(options)
  if (!supported.length) throw new Error('上游 Loader 元数据未提供受支持模板目录')
  const onlineLoaders = new Set(supported.map(option => option.loader))
  const stale = fallback.filter(option => option.javaVersion && !option.loaderDistribution && !onlineLoaders.has(option.loader))
    .map(option => ({ ...option, notes: [...new Set([...option.notes, staleSourceNote])] }))
  return supportedOptions([...supported, ...stale, ...addonOptions, ...bundledLoaderCatalog()]).sort(minecraftSort)
}

export class LoaderCatalog {
  private memory?: { options: LoaderVersionOption[]; expires: number }
  private pending?: Promise<LoaderVersionOption[]>
  private readonly plugins: ServerPluginCatalog

  constructor(private readonly cachePath: string, private readonly productVersion = 'development') {
    this.plugins = new ServerPluginCatalog(`${cachePath}.plugins`)
  }

  listPlugins(refresh = false): Promise<LoaderVersionOption[]> { return this.plugins.list(refresh) }

  async listProjectTargets(input: { kind: 'mod' | 'modpack' | 'server-plugin'; loader?: string; minecraftVersion?: string }): Promise<LoaderVersionOption[]> {
    const targets = await (input.kind === 'server-plugin' ? this.listPlugins() : this.list())
    return targets.filter(option => (!input.loader || option.loader === input.loader)
      && (!input.minecraftVersion || option.minecraftVersion === input.minecraftVersion)
      && (input.kind !== 'modpack' || (isJavaLoader(option.loader) && !option.loaderDistribution && option.minecraftVersion !== fabricSnapshot.game)))
  }

  async list(refresh = false): Promise<LoaderVersionOption[]> {
    if (!refresh && this.memory && this.memory.expires > Date.now()) return structuredClone(this.memory.options)
    const pending = this.pending ??= this.load(refresh).finally(() => { this.pending = undefined })
    return structuredClone(await pending)
  }

  private async load(refresh: boolean): Promise<LoaderVersionOption[]> {
    const cached = await fs.readFile(this.cachePath, 'utf8')
      .then(text => JSON.parse(text) as CatalogCache).catch(() => undefined)
    const previous = (this.memory?.options ?? (Array.isArray(cached?.options) ? supportedOptions(cached.options) : []))
      .filter(option => option.loader !== 'bedrock')
    const bundled = bundledLoaderCatalog()
    const merged = supportedOptions([...previous, ...bundled]).sort(minecraftSort)
    const cachedAt = Date.parse(cached?.updatedAt ?? '')
    const now = Date.now()
    const cachedTtl = previous.some(option => option.notes.includes(staleSourceNote)) ? RETRY_TTL_MS : CACHE_TTL_MS
    if (!refresh && cached?.revision === CATALOG_REVISION && previous.length && cachedAt <= now && cachedAt + cachedTtl > now) {
      this.memory = { options: merged, expires: cachedAt + cachedTtl }
      return merged
    }

    let options: LoaderVersionOption[]
    try {
      options = await downloadLoaderCatalog(this.productVersion, previous)
    } catch (error) {
      const note = `兼容目录刷新失败：${error instanceof Error ? error.message : String(error)}`
      options = merged.map(option => ({ ...option, notes: [...option.notes.filter(value => !value.startsWith('兼容目录刷新失败：')), note] }))
      this.memory = { options, expires: Date.now() + RETRY_TTL_MS }
      return options
    }

    const stale = options.some(option => option.notes.includes(staleSourceNote))
    this.memory = { options, expires: Date.now() + (stale ? RETRY_TTL_MS : CACHE_TTL_MS) }
    const temporary = `${this.cachePath}.${randomUUID()}.tmp`
    try {
      await fs.mkdir(path.dirname(this.cachePath), { recursive: true })
      await fs.writeFile(temporary, JSON.stringify({ revision: CATALOG_REVISION, updatedAt: new Date().toISOString(), options }, null, 2), 'utf8')
      await fs.rename(temporary, this.cachePath)
    } catch { /* Successful network discovery remains usable if persistence fails. */ }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    return options
  }

  async resolve(loader: LoaderKind, minecraftVersion: string, kind?: string): Promise<LoaderVersionOption> {
    if (isServerPluginPlatform(loader)) return this.plugins.resolve(loader, minecraftVersion)
    const options = await this.list()
    const match = options.find((option) => option.loader === loader && option.minecraftVersion === minecraftVersion)
    if (!match) throw new Error(`${loader} 不支持 Minecraft ${minecraftVersion}`)
    if (match.loaderDistribution && kind === 'modpack') throw new Error('Ornithe 旧版目标目前用于独立模组工程。')
    if (match.minecraftVersion === fabricSnapshot.game && kind === 'modpack') throw new Error('26.4 快照目前用于独立模组工程。')
    return match
  }
}
