import { BMCLAPI_BASE_URL } from './minecraftVersionManifest'
import { fetchTextWithRetry } from './networkRequest'

export const NEOFORGE_OFFICIAL_MAVEN = 'https://maven.neoforged.net/releases'
export const NEOFORGE_CDN_MAVEN = 'https://neoforged.forgecdn.net/releases'
export const NEOFORGE_QLU_MAVEN = 'https://mirrors4.qlu.edu.cn/bmclapi'
export const NEOFORGE_MAVEN_HOSTS = [`${BMCLAPI_BASE_URL}/maven`, NEOFORGE_CDN_MAVEN, NEOFORGE_OFFICIAL_MAVEN]

/** Prefer QLU for the modern NeoForge catalog and installers it mirrors. */
export function withNeoForgeProjectMirror(urls: string[], coordinate: string): string[] {
  const cdn = urls.indexOf(`${NEOFORGE_CDN_MAVEN}/${coordinate}`)
  if (cdn < 0 || !coordinate.startsWith('net/neoforged/neoforge/') || !(coordinate.endsWith('-installer.jar') || coordinate.endsWith('/maven-metadata.xml'))) return urls
  return [...urls.slice(0, cdn), `${NEOFORGE_QLU_MAVEN}/${coordinate}`, ...urls.slice(cdn)]
}

export async function neoForgeInstallerSha256(officialUrl: string, signal?: AbortSignal): Promise<string | undefined> {
  const mirrorUrl = NEOFORGE_CDN_MAVEN + officialUrl.slice(NEOFORGE_OFFICIAL_MAVEN.length)
  for (const url of [mirrorUrl, officialUrl]) {
    signal?.throwIfAborted()
    try {
      const hash = (await fetchTextWithRetry(`${url}.sha256`, { attempts: 1, timeoutMs: 5_000, signal })).trim().split(/\s+/)[0]
      if (/^[a-f0-9]{64}$/i.test(hash)) return hash.toLowerCase()
    } catch { signal?.throwIfAborted() }
  }
  return undefined
}
