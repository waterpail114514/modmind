import { createPublicKey, verify } from 'node:crypto'
import { parseReleaseCatalog, selectAppRelease, type AppRelease, type ReleaseSource } from '../shared/releaseCatalog'

export function verifyReleaseCatalog(text: string, source: ReleaseSource) {
  if (Buffer.byteLength(text) > 1024 * 1024) throw new Error('发行目录超过容量限制')
  const envelope = JSON.parse(text) as { payload?: unknown; signature?: unknown }
  if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string'
    || !verify(null, Buffer.from(envelope.payload), createPublicKey({ key: Buffer.from(source.publicKey, 'base64'), format: 'der', type: 'spki' }), Buffer.from(envelope.signature, 'base64'))) throw new Error('发行目录签名验证失败')
  return parseReleaseCatalog(JSON.parse(envelope.payload), source.publicBase)
}

export async function fetchReleaseCatalog(source: ReleaseSource, fetcher: (input: string | URL, init?: RequestInit) => Promise<Response> = fetch) {
  const response = await fetcher(new URL(source.indexPath, source.publicBase), { signal: AbortSignal.timeout(12_000), redirect: 'error', cache: 'no-cache' })
  if (!response.ok) throw new Error(`读取发行目录失败（HTTP ${response.status}）`)
  if (Number(response.headers.get('content-length')) > 1024 * 1024) { await response.body?.cancel(); throw new Error('发行目录超过容量限制') }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('发行目录为空')
  const parts: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 1024 * 1024) throw new Error('发行目录超过容量限制')
      parts.push(part.value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  return verifyReleaseCatalog(Buffer.concat(parts).toString('utf8'), source)
}

export async function fetchAppRelease(source: ReleaseSource, platform: string, arch: string, fetcher: (input: string | URL, init?: RequestInit) => Promise<Response> = fetch): Promise<AppRelease> {
  return selectAppRelease(await fetchReleaseCatalog(source, fetcher), source, platform, arch)
}
