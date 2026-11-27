import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { bundledLoaderCatalog, downloadLoaderCatalog, LoaderCatalog } from './loaderCatalog'
import { fetchTextWithRetry } from './networkRequest'

vi.mock('./networkRequest', () => ({ fetchTextWithRetry: vi.fn() }))
it('uses working catalog mirrors and falls back when a mirror returns an error page', async () => {
  const request = vi.mocked(fetchTextWithRetry).mockImplementation(async url => {
    if (url.endsWith('version_manifest_v2.json')) return '{"versions":[{"id":"1.21.1","type":"release"}]}'
    if (url.includes('/fabric-meta/v2/versions/loader')) return '<html>unavailable</html>'
    if (url.endsWith('/versions/loader') || url.endsWith('/versions/game')) return '[{"version":"1.21.1","stable":true}]'
    if (url.includes('/net/minecraftforge/forge/')) return '<metadata><versioning><versions><version>1.21.1-52.1.0</version></versions></versioning></metadata>'
    throw new Error('offline')
  })
  await downloadLoaderCatalog()
  const urls = request.mock.calls.map(([url]) => url)
  expect(urls.filter(url => url.endsWith('version_manifest_v2.json'))).toEqual(['https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json'])
  expect(urls).not.toContain('https://meta.fabricmc.net/v2/versions/game')
  expect(urls).not.toContain('https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml')
  expect(urls.filter(url => url.endsWith('/v2/versions/loader'))).toEqual([
    'https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader', 'https://meta.fabricmc.net/v2/versions/loader'
  ])
})

const roots: string[] = []
afterEach(async () => {
  vi.resetAllMocks()
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

it('adds bundled 26.3 targets when an older fresh cache cannot be refreshed offline', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-catalog-263-')); roots.push(root)
  const cachePath = path.join(root, 'catalog.json')
  const options = structuredClone(bundledLoaderCatalog()).filter(option => option.minecraftVersion !== '26.3')
  options.find(option => option.loader === 'fabric' && option.minecraftVersion === '26.2')!.loaderVersion = 'cached-loader'
  Object.assign(options.find(option => option.loader === 'bedrock' && option.minecraftVersion === '1.26.30')!, { apiVersion: '2.9.0', loaderVersion: 'script-api-2.9.0' })
  await fs.writeFile(cachePath, JSON.stringify({ revision: 1, updatedAt: new Date().toISOString(), options }))
  vi.mocked(fetchTextWithRetry).mockRejectedValue(new Error('offline'))
  const catalog = new LoaderCatalog(cachePath)
  for (const loader of ['fabric', 'forge', 'neoforge'] as const) {
    await expect(catalog.resolve(loader, '26.3')).resolves.toMatchObject({ minecraftVersion: '26.3', javaVersion: 25 })
  }
  await expect(catalog.resolve('fabric', '26.2')).resolves.toMatchObject({ loaderVersion: 'cached-loader' })
  await expect(catalog.resolve('forge', '1.18.2')).resolves.toMatchObject({ loaderVersion: '1.18.2-40.3.12' })
  await expect(catalog.resolve('quilt', '1.18.2')).resolves.toMatchObject({ loaderVersion: '0.30.1' })
  await expect(catalog.resolve('quilt', '26.3')).rejects.toThrow('不支持')
  await expect(catalog.resolve('fabric', '26.4')).rejects.toThrow('不支持')
  await expect(catalog.resolve('fabric', '26.4-snapshot-7', 'mod')).resolves.toMatchObject({ loaderVersion: '0.20.1', apiVersion: '0.165.4+26.4', supportTier: 'experimental' })
  await expect(catalog.resolve('fabric', '26.4-snapshot-7', 'modpack')).rejects.toThrow('独立模组工程')
  await expect(catalog.resolve('bedrock', '1.26.30')).resolves.toMatchObject({ apiVersion: '2.8.0' })
  await expect(catalog.resolve('bedrock', '1.26.40')).resolves.toMatchObject({ apiVersion: '2.9.0' })
  await expect(catalog.resolve('bedrock', '1.26.50')).resolves.toMatchObject({ apiVersion: '2.10.0' })
  await expect(catalog.resolve('netease-pc', '3.9')).resolves.toMatchObject({ loaderVersion: 'netease-modsdk-3.9' })
  await expect(catalog.resolve('netease-mobile', '3.10')).resolves.toMatchObject({ loaderVersion: 'netease-modsdk-3.10' })
  await expect(catalog.resolve('fabric', '1.7.9', 'mod')).resolves.toMatchObject({ loaderDistribution: 'ornithe-gen2', supportTier: 'experimental', javaVersion: 8 })
  await expect(catalog.resolve('fabric', '1.7.9', 'modpack')).rejects.toThrow('独立模组工程')
  expect(await catalog.listProjectTargets({ kind: 'mod', loader: 'fabric', minecraftVersion: '1.7.9' })).toHaveLength(1)
  expect(await catalog.listProjectTargets({ kind: 'modpack', loader: 'fabric', minecraftVersion: '1.7.9' })).toEqual([])
  const returned = await catalog.list()
  returned[0].minecraftVersion = 'corrupted'
  expect((await catalog.list())[0].minecraftVersion).toBe('26.3')
})

it('keeps each unavailable source while refreshing the others', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-catalog-partial-')); roots.push(root)
  const cachePath = path.join(root, 'catalog.json')
  const old = bundledLoaderCatalog().find(row => row.loader === 'forge' && row.minecraftVersion === '1.18.2')!
  await fs.writeFile(cachePath, JSON.stringify({ revision: 1, updatedAt: new Date().toISOString(), options: [{ ...old, loaderVersion: '1.18.2-40.3.9' }] }))
  vi.mocked(fetchTextWithRetry).mockImplementation(async url => {
    if (url.includes('piston-meta.mojang.com')) return JSON.stringify({ versions: [{ id: '1.18.2', type: 'release' }] })
    if (url === 'https://meta.fabricmc.net/v2/versions/game') return '[{"version":"1.18.2","stable":true}]'
    if (url === 'https://meta.fabricmc.net/v2/versions/loader') return '[{"version":"0.20.1","stable":true}]'
    throw new Error('source offline')
  })
  const catalog = new LoaderCatalog(cachePath)
  const [first, second] = await Promise.all([catalog.list(true), catalog.list(true)])
  expect(first).toEqual(second)
  expect(vi.mocked(fetchTextWithRetry).mock.calls.filter(([url]) => url.includes('piston-meta.mojang.com'))).toHaveLength(1)
  await expect(catalog.resolve('forge', '1.18.2')).resolves.toMatchObject({ loaderVersion: '1.18.2-40.3.9', notes: expect.arrayContaining([expect.stringContaining('上次成功')]) })
  await expect(catalog.resolve('fabric', '1.18.2')).resolves.toMatchObject({ loaderVersion: '0.20.1', apiVersion: '0.77.0+1.18.2' })
  expect(JSON.parse(await fs.readFile(cachePath, 'utf8')).options).toEqual(first)
})
