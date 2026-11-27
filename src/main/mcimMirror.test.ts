import { afterEach, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import { mcimMetadataSources, mcimDownloadSources } from './mcimMirror'
import { fetchJsonWithRetry, postJsonWithRetry, httpTransport, type ProxiedResponse } from './networkRequest'

afterEach(() => vi.restoreAllMocks())
function response(value: unknown, statusCode = 200): ProxiedResponse {
  const text = JSON.stringify(value), body = Object.assign(Readable.from([text]), { text: async () => text })
  return { ok: statusCode === 200, statusCode, headers: { get: () => 'application/json' }, body: body as unknown as ProxiedResponse['body'] }
}
it('maps only documented API/CDN hosts, removes credentials from mirrors and preserves originals', () => {
  const headers = { 'x-api-key': 'fixture-key', Authorization: 'fixture-token', Cookie: 'fixture-cookie', 'User-Agent': 'ModMind' }
  const metadata = mcimMetadataSources('https://api.curseforge.com/v1/mods/123?gameId=432', headers)
  expect(metadata[1].headers).toEqual(headers)
  expect(metadata[0]).toEqual({ url: 'https://mod.mcimirror.top/curseforge/v1/mods/123?gameId=432', headers: { 'User-Agent': 'ModMind' } })
  const sources = mcimDownloadSources([{ id: 'cf', label: 'CF', url: 'https://edge.forgecdn.net/files/1/2/a.jar?token=private', headers }])
  expect(sources[0].url).toBe('https://mod.mcimirror.top/files/1/2/a.jar')
  expect(sources[0].headers).toEqual({ 'User-Agent': 'ModMind' })
  expect(sources[1].headers).toEqual(headers)
  expect(mcimMetadataSources('https://private.example/api', headers)).toHaveLength(1)
  expect(mcimDownloadSources([{ id: 'private', label: 'Private', url: 'https://private.example/a.jar', headers }])).toHaveLength(1)
})
it('existing GET and fingerprint POST business requests try MCIM first and fall back to the official API with its credentials', async () => {
  const calls: { url: string; headers: unknown; body: unknown }[] = []
  vi.spyOn(httpTransport, 'request').mockImplementation(async (url, options) => {
    calls.push({ url, headers: options?.headers, body: options?.body })
    return url.includes('mcimirror') ? response({ error: 'unavailable' }, 503) : response({ data: { id: 123 } })
  })
  expect(await fetchJsonWithRetry('https://api.curseforge.com/v1/mods/123', { headers: { 'x-api-key': 'fixture-key' } })).toEqual({ data: { id: 123 } })
  expect(await postJsonWithRetry('https://api.curseforge.com/v1/fingerprints/432', { fingerprints: [123] }, { headers: { 'x-api-key': 'fixture-key' } })).toEqual({ data: { id: 123 } })
  expect(calls.map(call => new URL(call.url).host)).toEqual(['mod.mcimirror.top', 'api.curseforge.com', 'mod.mcimirror.top', 'api.curseforge.com'])
  expect(calls[2].body).toBe(calls[3].body)
  expect(calls[3].headers).toMatchObject({ 'x-api-key': 'fixture-key' })
  expect(calls.filter((call) => call.url.includes('mcimirror')).every((call) => !JSON.stringify(call.headers).includes('fixture-key'))).toBe(true)
  expect(calls.at(-1)?.body).toBe(JSON.stringify({ fingerprints: [123] }))
})
it('tries both mirrors for the same filename before either official CDN or a different file', () => {
  const urls = ['https://cdn.modrinth.com/data/p/v/a.jar', 'https://edge.forgecdn.net/files/1/2/a.jar', 'https://edge.forgecdn.net/files/3/4/other.jar']
  const sources = urls.map((url, index) => ({ id: String(index), label: 'file', url }))
  expect(mcimDownloadSources(sources).map(source => source.url)).toEqual([
    'https://mod.mcimirror.top/data/p/v/a.jar', 'https://mod.mcimirror.top/files/1/2/a.jar', urls[0], urls[1],
    'https://mod.mcimirror.top/files/3/4/other.jar', urls[2]
  ])
})

it('cancellation stops fallback immediately', async () => {
  const controller = new AbortController()
  const request = vi.spyOn(httpTransport, 'request').mockImplementation(async () => { controller.abort(); throw new Error('cancelled') })
  await expect(fetchJsonWithRetry('https://api.modrinth.com/v2/project/example', { signal: controller.signal })).rejects.toThrow()
  expect(request).toHaveBeenCalledTimes(1)
})

it('serves a successful mirror lookup without contacting Modrinth', async () => {
  const request = vi.spyOn(httpTransport, 'request').mockResolvedValue(response({ id: 'sample' }))
  expect(await fetchJsonWithRetry('https://api.modrinth.com/v2/project/sample')).toEqual({ id: 'sample' })
  expect(request.mock.calls.map(([url]) => url)).toEqual(['https://mod.mcimirror.top/modrinth/v2/project/sample'])
})
