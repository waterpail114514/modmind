import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import extractZip from './safeExtractZip'
import { diagnosticJournal } from './diagnosticLog'
import { verifiedDownload } from './downloadService'
import { fetchJsonWithRetry } from './networkRequest'
import { withToolInstallLock } from './managedToolInstall'

interface AdoptiumAsset {
  binary?: {
    package?: { checksum?: string; link?: string; name?: string; size?: number }
  }
}

interface JdkPackage {
  checksum: string
  link: string
  name: string
  size?: number
}

interface TemurinRelease {
  tag_name?: string
  draft?: boolean
  prerelease?: boolean
  assets?: Array<{ name?: string; browser_download_url?: string; digest?: string; size?: number }>
}

const DOWNLOAD_ATTEMPTS_PER_SOURCE = 2

export interface ManagedJdkResult {
  home: string
  major: number
  source: string
}

export interface ManagedJdkProgress {
  downloaded: number
  total: number
  source: string
}

function platformName(platform: NodeJS.Platform): 'windows' | 'linux' | 'mac' {
  if (platform === 'win32') return 'windows'
  if (platform === 'darwin') return 'mac'
  if (platform === 'linux') return 'linux'
  throw new Error(`不支持的 JDK 平台：${platform}`)
}

function architectureName(architecture: string): 'x64' | 'aarch64' {
  if (architecture === 'arm64') return 'aarch64'
  if (architecture === 'x64') return 'x64'
  throw new Error(`不支持的 JDK 架构：${architecture}`)
}

export function adoptiumMetadataUrl(major: number, platform = process.platform, architecture = process.arch): string {
  const query = new URLSearchParams({
    architecture: architectureName(architecture),
    image_type: 'jdk',
    os: platformName(platform),
    vendor: 'eclipse'
  })
  return `https://api.adoptium.net/v3/assets/latest/${major}/hotspot?${query}`
}

export function jdkDownloadSources(fileName: string, major: number, officialUrl: string, platform = process.platform, architecture = process.arch): Array<{ label: string; url: string }> {
  const suffix = `${major}/jdk/${architectureName(architecture)}/${platformName(platform)}/${encodeURIComponent(fileName)}`
  const sources = [
    { label: '清华大学 TUNA Adoptium 镜像', url: `https://mirrors.tuna.tsinghua.edu.cn/Adoptium/${suffix}` },
  ]
  if (officialUrl.startsWith('https://github.com/adoptium/')) {
    sources.push({ label: '中国科学技术大学 Adoptium 镜像', url: officialUrl.replace('https://github.com/adoptium/', 'https://mirrors.ustc.edu.cn/adoptium/releases/') })
  }
  sources.push({ label: 'Eclipse Adoptium 官方源', url: officialUrl })
  return sources
}

function packageFromTemurinRelease(release: TemurinRelease, major: number): JdkPackage {
  const os = platformName(process.platform)
  const architecture = architectureName(process.arch)
  const extension = os === 'windows' ? 'zip' : 'tar.gz'
  const namePrefix = `OpenJDK${major}U-jdk_${architecture}_${os}_hotspot_`
  const tag = release.tag_name
  if (release.draft !== false || release.prerelease !== false || typeof tag !== 'string' || !new RegExp(`^jdk-?${major}(?:[.+u-][a-zA-Z0-9.+_-]*)?$`).test(tag)) {
    throw new Error(`Temurin 未提供 Java ${major} 的稳定版本`)
  }
  const candidates = (Array.isArray(release.assets) ? release.assets : []).filter(asset =>
    typeof asset?.name === 'string' && asset.name.startsWith(namePrefix) && asset.name.endsWith(`.${extension}`) && /^[a-zA-Z0-9._+-]+$/.test(asset.name))
  const [asset] = candidates
  const digest = typeof asset?.digest === 'string' ? /^sha256:([0-9a-f]{64})$/i.exec(asset.digest) : null
  const link = typeof asset?.browser_download_url === 'string' ? URL.parse(asset.browser_download_url) : null
  if (candidates.length !== 1 || !asset?.name || !digest || !Number.isSafeInteger(asset.size) || asset.size! <= 0 ||
    link?.origin !== 'https://github.com' || link.username || link.password ||
    decodeURIComponent(link.pathname) !== `/adoptium/temurin${major}-binaries/releases/download/${tag}/${asset.name}`) {
    throw new Error(`Temurin Java ${major} 备用元数据缺少当前平台的归档及 SHA-256`)
  }
  return { name: asset.name, link: link.href, checksum: digest[1].toLowerCase(), size: asset.size }
}

async function fetchAsset(major: number, signal?: AbortSignal): Promise<JdkPackage> {
  const primaryUrl = adoptiumMetadataUrl(major)
  const options = () => ({ headers: { 'User-Agent': 'ModMind/1.2 (managed-jdk)' }, attempts: 2, timeoutMs: 8_000,
    signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]) })
  try {
    const assets = await fetchJsonWithRetry<AdoptiumAsset[]>(primaryUrl, options())
    const value = assets?.[0]?.binary?.package
    if (!value?.checksum || !value.link || !value.name || !/^[a-f0-9]{64}$/i.test(value.checksum)) throw new Error(`JDK ${major} 元数据不完整`)
    return { ...value, checksum: value.checksum.toLowerCase(), link: value.link, name: value.name }
  } catch (primaryError) {
    signal?.throwIfAborted()
    const url = `https://api.github.com/repos/adoptium/temurin${major}-binaries/releases/latest`
    diagnosticJournal.record({ subsystem: 'jdk-download', operation: 'metadata', phase: 'fallback', message: `Trying Temurin release metadata for JDK ${major}`, data: { url }, error: primaryError })
    try { return packageFromTemurinRelease(await fetchJsonWithRetry<TemurinRelease>(url, options()), major) }
    catch (fallbackError) {
      signal?.throwIfAborted()
      const error = new AggregateError([primaryError, fallbackError], `无法获取 JDK ${major} 的官方版本信息，请检查网络后重试`)
      diagnosticJournal.record({ subsystem: 'jdk-download', operation: 'metadata', phase: 'error', message: `Unable to fetch JDK ${major} metadata`, data: { url }, error })
      throw error
    }
  }
}

async function downloadVerified(
  sources: Array<{ label: string; url: string }>,
  target: string,
  checksum: string,
  expectedSize: number,
  onProgress?: (progress: ManagedJdkProgress) => void,
  signal?: AbortSignal
): Promise<string> {
  const result = await verifiedDownload.download({
    sources: sources.map((source, index) => ({ id: `jdk-${index + 1}`, ...source, headers: { 'User-Agent': 'ModMind/1.3 (managed-jdk)' } })),
    destination: target,
    expectedHash: { algorithm: 'sha256', value: checksum },
    maxBytes: Math.max(expectedSize || 0, 512 * 1024 * 1024),
    stallTimeoutMs: 180_000, resume: true,
    retriesPerSource: DOWNLOAD_ATTEMPTS_PER_SOURCE,
    signal,
    onProgress: ({ downloaded, total, source }) => onProgress?.({ downloaded, total: total ?? expectedSize, source: source.label })
  })
  return result.source.label
}

async function extractTar(archive: string, destination: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archive, '-C', destination], { windowsHide: true, shell: false })
    let error = ''
    child.stderr.on('data', (chunk: Buffer) => { error += chunk.toString('utf8') })
    child.once('error', reject)
    child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(error.trim() || `tar exited with ${code}`)))
  })
}

async function findJdkHome(root: string): Promise<string | null> {
  const executable = process.platform === 'win32' ? 'javac.exe' : 'javac'
  const direct = path.join(root, 'bin', executable)
  if (await fs.access(direct).then(() => true).catch(() => false)) return root
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(root, entry.name)
    if (await fs.access(path.join(candidate, 'bin', executable)).then(() => true).catch(() => false)) return candidate
    if (process.platform === 'darwin') {
      const bundle = path.join(candidate, 'Contents', 'Home')
      if (await fs.access(path.join(bundle, 'bin', executable)).then(() => true).catch(() => false)) return bundle
    }
  }
  return null
}

async function validCachedJdk(home: string, major: number): Promise<boolean> {
  const release = await fs.readFile(path.join(home, 'release'), 'utf8').catch(() => '')
  const version = release.match(/^JAVA_VERSION="([^"]+)"/m)?.[1]
  const actual = version?.startsWith('1.') ? Number(version.split('.')[1]) : Number(version?.split('.')[0])
  if (actual !== major) return false
  return (await Promise.all(['java', 'javac', 'jar'].map(tool => fs.stat(path.join(home, 'bin', `${tool}${process.platform === 'win32' ? '.exe' : ''}`)).then(stat => stat.isFile() && stat.size > 0).catch(() => false)))).every(Boolean)
}

export async function ensureManagedJdk(
  cacheRoot: string,
  major: number,
  onProgress?: (progress: ManagedJdkProgress) => void,
  signal?: AbortSignal
): Promise<ManagedJdkResult> {
  signal?.throwIfAborted()
  cacheRoot = path.resolve(cacheRoot)
  await fs.mkdir(cacheRoot, { recursive: true })
  const destination = path.join(cacheRoot, `temurin-${major}-${platformName(process.platform)}-${architectureName(process.arch)}`)
  return withToolInstallLock(destination, signal, async () => {
    const installed = await findJdkHome(destination).catch(() => null)
    if (installed && await validCachedJdk(installed, major)) return { home: installed, major, source: 'ModMind JDK 缓存' }

    const asset = await fetchAsset(major, signal)
    const temporary = await fs.mkdtemp(path.join(cacheRoot, `.temurin-${major}-`))
    const archive = path.join(cacheRoot, 'archives', `${asset.checksum}-${path.basename(asset.name)}`)
    try {
      const source = await downloadVerified(jdkDownloadSources(asset.name, major, asset.link), archive, asset.checksum, asset.size ?? 0, onProgress, signal)
      const extracted = path.join(temporary, 'extracted')
      await fs.mkdir(extracted, { recursive: true })
      if (asset.name.endsWith('.zip')) await extractZip(archive, { dir: extracted })
      else if (asset.name.endsWith('.tar.gz')) await extractTar(archive, extracted)
      else throw new Error(`不支持的 JDK 归档格式：${asset.name}`)
      const home = await findJdkHome(extracted)
      if (!home || !await validCachedJdk(home, major)) throw new Error('JDK 归档缺少完整工具或 Java 主版本不匹配')
      if (process.platform !== 'win32') {
        for (const tool of ['java', 'javac', 'javap']) await fs.chmod(path.join(home, 'bin', tool), 0o755)
      }
      signal?.throwIfAborted()
      await fs.rm(destination, { recursive: true, force: true })
      await fs.mkdir(path.dirname(destination), { recursive: true })
      await fs.rename(home, destination)
      return { home: destination, major, source }
    } finally {
      // A failed transfer keeps its verified-identity partial for the next run.
      if (await validCachedJdk(destination, major)) await fs.rm(archive, { force: true }).catch(() => undefined)
      await fs.rm(temporary, { recursive: true, force: true }).catch(() => undefined)
    }
  })
}
