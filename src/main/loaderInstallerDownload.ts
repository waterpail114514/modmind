import { MinecraftFolder } from '@xmcl/core'
import { DownloadForgeInstallerTask, DownloadNeoForgedInstallerTask, resolveLibraryDownloadUrls } from '@xmcl/installer'
import type { LibraryOptions } from '@xmcl/installer'
import { verifiedDownload, type DownloadRequest } from './downloadService'
import { fetchTextWithRetry } from './networkRequest'
import { validateJavaArchive } from './javaArchive'
import { BMCLAPI_BASE_URL } from './minecraftVersionManifest'
import { diagnosticJournal } from './diagnosticLog'
import { NEOFORGE_CDN_MAVEN, NEOFORGE_MAVEN_HOSTS, NEOFORGE_OFFICIAL_MAVEN, NEOFORGE_QLU_MAVEN, neoForgeInstallerSha256, withNeoForgeProjectMirror } from './neoForgeMaven'
import { neoForgeArtifactVersion } from './minecraftLoaderVersion'

// Keep XMCL's artifact coordinates and legacy archive selection in one place.
class ForgeInstaller extends DownloadForgeInstallerTask { get request() { return this.options } }
class NeoForgeInstaller extends DownloadNeoForgedInstallerTask { get request() { return this.options } }

export function loaderLibraryHost(mavenHost: string[]): NonNullable<LibraryOptions['libraryHost']> {
  return library => {
    const coordinate = library.download.path
    const urls = resolveLibraryDownloadUrls(library, { mavenHost }).filter(url =>
      !coordinate.startsWith('net/neoforged/') || !url.startsWith('https://repo1.maven.org/'))
    return withNeoForgeProjectMirror(urls, coordinate)
  }
}

export async function prepareLoaderInstaller(options: {
  loader: 'forge' | 'neoforge'
  minecraftVersion: string
  version: string
  installerUrl?: string
  resourceRoot: string
  signal?: AbortSignal
  onProgress?: DownloadRequest['onProgress']
}): Promise<void> {
  const folder = MinecraftFolder.from(options.resourceRoot)
  const legacy = options.loader === 'forge' && options.minecraftVersion.startsWith('1.4.')
  const officialMaven = options.loader === 'forge' ? 'https://maven.minecraftforge.net' : NEOFORGE_OFFICIAL_MAVEN
  const hosts = options.loader === 'forge' ? [`${BMCLAPI_BASE_URL}/maven`, officialMaven] : NEOFORGE_MAVEN_HOSTS
  const installOptions = { mavenHost: hosts, libraryHost: loaderLibraryHost(hosts) }
  const forgeVersion = `${options.minecraftVersion}-${options.version}${/^1\.(?:7|8)\./.test(options.minecraftVersion) ? `-${options.minecraftVersion}` : ''}`
  const request = options.loader === 'forge'
    ? new ForgeInstaller(forgeVersion, options.installerUrl ? { path: options.installerUrl } : undefined, folder, installOptions, legacy).request
    : new NeoForgeInstaller(options.minecraftVersion === '1.20.1' ? 'forge' : 'neoforge', neoForgeArtifactVersion(options.minecraftVersion, options.version), folder, installOptions).request
  const resolvedUrls = typeof request.url === 'string' ? [request.url] : request.url
  // Old Forge catalog builds can use a different suffix from XMCL's generated coordinate.
  const explicitUrl = options.installerUrl
  const forgePrefix = 'https://maven.minecraftforge.net/'
  const urls = explicitUrl?.startsWith(forgePrefix)
    ? [...new Set([`${BMCLAPI_BASE_URL}/maven/${explicitUrl.slice(forgePrefix.length)}`, explicitUrl, ...resolvedUrls])]
    : explicitUrl ? [...new Set([explicitUrl, ...resolvedUrls])] : resolvedUrls
  const validate = async (file: string): Promise<void> => {
    await validateJavaArchive(file, { installer: !legacy })
  }
  options.signal?.throwIfAborted()
  if (await validate(request.destination).then(() => true, () => false)) return
  let expectedHash: DownloadRequest['expectedHash']
  try {
    const official = urls.find(url => url.startsWith(`${officialMaven}/`))!
    if (options.loader === 'neoforge') {
      const hash = await neoForgeInstallerSha256(official, options.signal)
      if (!hash) throw new Error('未取得 NeoForge 安装器 SHA-256')
      expectedHash = { algorithm: 'sha256', value: hash }
    } else {
      // Use the upstream checksum to verify the mirror's installer.
      const hash = (await fetchTextWithRetry(official + '.sha1', { attempts: 1, timeoutMs: 5_000, signal: options.signal })).trim().split(/\s+/)[0]
      if (!/^[a-f0-9]{40}$/i.test(hash)) throw new Error('安装器 SHA-1 格式无效')
      expectedHash = { algorithm: 'sha1', value: hash }
    }
  } catch (error) {
    options.signal?.throwIfAborted()
    diagnosticJournal.record({ subsystem: 'minecraft-download', operation: 'installer-checksum', phase: 'unavailable', level: 'warning', message: 'Installer checksum unavailable; requiring JAR content validation', error })
  }
  await verifiedDownload.download({
    sources: urls.map((url, index) => ({ id: `loader-${index}`, label: url.startsWith(`${BMCLAPI_BASE_URL}/`) ? 'BMCLAPI'
      : url.startsWith(`${NEOFORGE_CDN_MAVEN}/`) ? 'NeoForge ForgeCDN' : url.startsWith(`${NEOFORGE_QLU_MAVEN}/`) ? '齐鲁工业大学镜像' : `${options.loader} 官方源`, url })),
    destination: request.destination, expectedHash, validate, maxBytes: 128 * 1024 * 1024, resume: Boolean(expectedHash),
    retriesPerSource: 2, signal: options.signal, trackActivity: false, onProgress: options.onProgress
  })
}
