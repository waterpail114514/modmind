import semver from 'semver'

export interface ReleaseFile {
  name: string
  url: string
  size: number
  sha256: string
  sha512: string
}

export interface AppRelease {
  product: 'modmind-desktop' | 'modmind-mobile' | 'moko-launcher'
  series: string
  channel: 'stable' | 'snapshot'
  version: string
  platform: string
  arch: string
  publishedAt: string
  feedUrl?: string
  files: ReleaseFile[]
  versionCode?: number
  minSdk?: number
  certificateSha256?: string
}

export interface ReleaseCatalog {
  format: 'modmind-releases'
  schemaVersion: 1
  generatedAt: string
  releases: AppRelease[]
}

export interface ReleaseSource {
  product: AppRelease['product']
  series: string
  channel: AppRelease['channel']
  publicBase: string
  indexPath: string
  publicKey: string
}

export function releaseKey(release: Pick<AppRelease, 'product' | 'series' | 'channel' | 'platform' | 'arch'>): string {
  return [release.product, release.series, release.channel, release.platform, release.arch].join('/')
}

export function releaseUrl(value: string, publicBase: string): string {
  const base = new URL(publicBase)
  const url = new URL(value, base)
  if (url.protocol !== 'https:' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname + 'releases/')
    || url.username || url.password || url.search || url.hash || /%2f|%5c/i.test(url.pathname)) throw new Error('发行地址超出公开发布目录')
  return url.href
}

export function parseReleaseCatalog(value: unknown, publicBase: string): ReleaseCatalog {
  const catalog = value as ReleaseCatalog
  if (catalog?.format !== 'modmind-releases' || catalog.schemaVersion !== 1 || !Array.isArray(catalog.releases)
    || catalog.releases.length > 100 || !Number.isFinite(Date.parse(catalog.generatedAt))) throw new Error('发行目录格式无效')
  const keys = new Set<string>()
  for (const release of catalog.releases) {
    if (!release || !['modmind-desktop', 'modmind-mobile', 'moko-launcher'].includes(release.product)
      || !/^\d+\.\d+$/.test(release.series) || !['stable', 'snapshot'].includes(release.channel)
      || !semver.valid(release.version) || !release.version.startsWith(release.series + '.')
      || Boolean(semver.prerelease(release.version)) !== (release.channel === 'snapshot')
      || !['win32', 'darwin', 'linux', 'android'].includes(release.platform) || !['x64', 'arm64', 'universal'].includes(release.arch)
      || !Number.isFinite(Date.parse(release.publishedAt)) || !Array.isArray(release.files) || !release.files.length || release.files.length > 30) throw new Error('发行条目无效')
    const key = releaseKey(release)
    if (keys.has(key)) throw new Error('发行目录包含重复渠道')
    keys.add(key)
    for (const file of release.files) {
      if (!file || typeof file.name !== 'string' || !/^[^\\/\x00-\x1f]{1,220}$/.test(file.name)
        || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 4 * 1024 ** 3
        || !/^[a-f0-9]{64}$/.test(file.sha256) || !/^[A-Za-z0-9+/]{86}==$/.test(file.sha512)) throw new Error('发行文件信息无效')
      file.url = releaseUrl(file.url, publicBase)
    }
    if (release.feedUrl) release.feedUrl = releaseUrl(release.feedUrl, publicBase)
    if (release.platform === 'android' && (!Number.isSafeInteger(release.versionCode) || release.versionCode! <= 0
      || !Number.isSafeInteger(release.minSdk) || !/^[a-f0-9]{64}$/.test(release.certificateSha256 ?? ''))) throw new Error('安卓发行身份无效')
  }
  return catalog
}

export function findAppRelease(catalog: ReleaseCatalog, source: ReleaseSource, platform: string, arch: string): AppRelease | undefined {
  const candidates = catalog.releases.filter(release => release.product === source.product && release.series === source.series
    && release.channel === source.channel && release.platform === platform && (release.arch === arch || release.arch === 'universal'))
  return candidates.find(entry => entry.arch === arch) ?? candidates[0]
}

export function selectAppRelease(catalog: ReleaseCatalog, source: ReleaseSource, platform: string, arch: string): AppRelease {
  const release = findAppRelease(catalog, source, platform, arch)
  if (!release) throw new Error('当前版本线尚未发布适用于此设备的安装包')
  return release
}

/** Bind electron-updater's feed to the hashes and URLs in the signed catalog. */
export function assertReleaseManifest(release: Pick<AppRelease, 'version' | 'feedUrl' | 'files'>, manifest: { version: string; files: Array<{ url: string; size?: number; sha512: string }> }): void {
  if (manifest.version !== release.version || !manifest.files.length) throw new Error('安装清单与签名发行目录版本不一致')
  for (const file of manifest.files) {
    const signed = release.files.find(entry => entry.url === new URL(file.url, release.feedUrl).href)
    if (!signed || signed.size !== file.size || signed.sha512 !== file.sha512) throw new Error('安装清单与签名发行目录的文件校验信息不一致')
  }
}
