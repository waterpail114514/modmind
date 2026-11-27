import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchAppRelease, verifyReleaseCatalog } from './releaseCatalogClient'
import { appReleaseSource, checkPublishedAppVersion } from './appReleaseSource'
import { networkFetch } from './networkRequest'
import { assertReleaseManifest, parseReleaseCatalog, selectAppRelease, type ReleaseSource } from '../shared/releaseCatalog'

const keys = generateKeyPairSync('ed25519')
const base = 'https://mmdesktop.cn-nb1.rains3.com/'
const source: ReleaseSource = { product: 'modmind-desktop', series: '2.0', channel: 'snapshot', publicBase: base, indexPath: 'releases/latest.json', publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64') }
const entry = (series = '2.0', channel = 'snapshot', version = '2.0.0-preview.2') => ({ product: 'modmind-desktop', series, channel, version, platform: 'win32', arch: 'x64', publishedAt: new Date().toISOString(), feedUrl: base + 'releases/test/', files: [{ name: 'setup.exe', url: base + 'releases/test/setup.exe', size: 100, sha256: 'a'.repeat(64), sha512: Buffer.alloc(64).toString('base64') }] })
const catalog = () => ({ format: 'modmind-releases', schemaVersion: 1, generatedAt: new Date().toISOString(), releases: [entry('1.4', 'stable', '1.4.28'), entry()] })
const envelope = (value: unknown) => { const payload = JSON.stringify(value); return JSON.stringify({ payload, signature: sign(null, Buffer.from(payload), keys.privateKey).toString('base64') }) }

vi.mock('./networkRequest', () => ({ networkFetch: vi.fn() }))
const packagedSource = { ...appReleaseSource }
afterEach(() => { Object.assign(appReleaseSource, packagedSource); vi.resetAllMocks() })

describe('2.0 stable upgrade', () => {
  it.each([['1.4', 'stable', '1.4.28'], ['2.0', 'snapshot', '2.0.0-preview.2']])('offers upgrades to %s %s from the same signed index', async (series, channel, current) => {
    Object.assign(appReleaseSource, source, { series, channel })
    const fetcher = vi.mocked(networkFetch)
    const options = { offerStable20: true, platform: 'win32', arch: 'x64' } as const
    const published = catalog()
    const stable = entry('2.0', 'stable', '2.0.0')
    stable.feedUrl = base + 'releases/stable-2.0/'
    stable.files[0].url = stable.feedUrl + 'setup.exe'
    published.releases.push({ ...stable, arch: 'arm64' })
    fetcher.mockImplementation(async () => new Response(envelope(published)))
    await expect(checkPublishedAppVersion(current, options)).resolves.toMatchObject({ latestVersion: current, updateAvailable: false })
    expect(fetcher).toHaveBeenCalledTimes(1)
    published.releases.push(stable)
    await expect(checkPublishedAppVersion(current, options)).resolves.toMatchObject({ latestVersion: '2.0.0', upgradeToStable20: true, reinstallVersion: current, updateAvailable: true, targetChannel: 'stable', feedUrl: stable.feedUrl, downloadUrl: stable.files[0].url })
    await expect(checkPublishedAppVersion(current, { ...options, offerStable20: false })).resolves.toMatchObject({ latestVersion: current })
    fetcher.mockImplementation(async () => new Response(envelope(published).replace('2.0.0-preview.2', '2.0.0-preview.9')))
    await expect(checkPublishedAppVersion(current, options)).rejects.toThrow('签名')
  })

  it('keeps a 2.0 stable install on the stable channel', async () => {
    Object.assign(appReleaseSource, source, { channel: 'stable' })
    const published = catalog()
    published.releases[1].version = '2.0.2-preview.1'
    published.releases.push(entry('2.0', 'stable', '2.0.1'))
    vi.mocked(networkFetch).mockImplementation(async () => new Response(envelope(published)))
    const result = await checkPublishedAppVersion('2.0.0', { offerStable20: true, platform: 'win32', arch: 'x64' })
    expect(result).toMatchObject({ latestVersion: '2.0.1', targetChannel: 'stable', updateAvailable: true })
    expect(result.upgradeToStable20).toBeUndefined()
  })
})

describe('signed release discovery', () => {
  it('binds feed hashes, URLs and sizes to the signed files before downloading', () => {
    const release = entry()
    const manifest = { version: release.version, files: [{ url: 'setup.exe', sha512: release.files[0].sha512, size: 100 }] }
    expect(() => assertReleaseManifest(release as any, manifest)).not.toThrow()
    for (const patch of [{ size: 99 }, { sha512: 'changed' }, { url: 'https://other.example/setup.exe' }]) {
      expect(() => assertReleaseManifest(release as any, { ...manifest, files: [{ ...manifest.files[0], ...patch }] })).toThrow('校验')
    }
  })
  it('chooses only the installed product, series, channel and architecture', async () => {
    const fetcher = async () => new Response(envelope(catalog()))
    const release = await fetchAppRelease(source, 'win32', 'x64', fetcher)
    expect(release.version).toBe('2.0.0-preview.2')
    const parsed = verifyReleaseCatalog(envelope(catalog()), source)
    expect(selectAppRelease(parsed, { ...source, series: '1.4', channel: 'stable' }, 'win32', 'x64').version).toBe('1.4.28')
    expect(() => selectAppRelease(parsed, source, 'win32', 'arm64')).toThrow('设备')
  })

  it('rejects changed signed content, duplicate channels and foreign artifact hosts', () => {
    expect(() => verifyReleaseCatalog(envelope(catalog()).replace('preview.2', 'preview.9'), source)).toThrow('签名')
    const duplicate = catalog(); duplicate.releases.push(duplicate.releases[0])
    expect(() => parseReleaseCatalog(duplicate, base)).toThrow('重复')
    const foreign = catalog(); foreign.releases[0].files[0].url = 'https://other.example/releases/setup.exe'
    expect(() => parseReleaseCatalog(foreign, base)).toThrow('地址')
  })

  it('reports unavailable or oversized catalogs as errors', async () => {
    await expect(fetchAppRelease(source, 'win32', 'x64', async () => new Response('', { status: 503 }))).rejects.toThrow('503')
    await expect(fetchAppRelease(source, 'win32', 'x64', async () => new Response('x'.repeat(1024 * 1024 + 1)))).rejects.toThrow('容量')
  })
})
