import type { DownloadSource } from './downloadService'

const endpoint = 'https://mod.mcimirror.top'
const publicCdns = new Set([
  'https://cdn.modrinth.com', 'https://cdn-alt.modrinth.com',
  'https://edge.forgecdn.net', 'https://mediafilez.forgecdn.net'
])

function publicHeaders(headers: Record<string, string> = {}): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([name]) =>
    !['x-api-key', 'authorization', 'proxy-authorization', 'cookie'].includes(name.toLowerCase())))
}

export function mcimMetadataSources(url: string, headers: Record<string, string> = {}) {
  const original = { url, headers }
  const target = new URL(url)
  const prefix = target.origin === 'https://api.curseforge.com' ? '/curseforge'
    : target.origin === 'https://api.modrinth.com' ? '/modrinth' : undefined
  if (!prefix || target.username || target.password) return [original]
  return [{ url: endpoint + prefix + target.pathname + target.search, headers: publicHeaders(headers) }, original]
}

export function mcimDownloadSources(sources: DownloadSource[]): DownloadSource[] {
  const candidates = new Map<string, DownloadSource>()
  const add = (source: DownloadSource) => {
    if (!candidates.has(source.url)) candidates.set(source.url, source)
  }
  // Try equivalent mirrors before their origins, keeping the manifest's filename preference.
  const originals: DownloadSource[] = []
  let lastFilename: string | undefined
  for (const source of sources) {
    const target = new URL(source.url)
    const mirrored = publicCdns.has(target.origin) && !target.username && !target.password
    const filename = target.pathname.slice(target.pathname.lastIndexOf('/') + 1)
    if (!mirrored || filename !== lastFilename) {
      originals.forEach(add)
      originals.length = 0
    }
    lastFilename = filename
    if (mirrored) {
      add({ ...source, id: source.id + '-mcim', label: 'MCIM', url: endpoint + target.pathname, headers: publicHeaders(source.headers) })
      originals.push(source)
    } else {
      add(source)
    }
  }
  originals.forEach(add)
  return [...candidates.values()]
}
