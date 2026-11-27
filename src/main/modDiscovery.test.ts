import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { discoverModpackMods } from '../../feature-plugins/modpack-mods/src/main/modDiscovery'
import { MODPACK_LOCK_FILE, type LockedMod } from './modpackLockService'
import type { ModCandidate, ModFile, ModProviderRegistry } from './modProviderService'
import type { ProjectInfo } from '../shared/types'

const provider = 'modrinth' as const
const ref = (projectId: string) => ({ provider, projectId })
const hit = (id: string, downloads = 10): ModCandidate => ({ ...ref(id), downloads, slug: id, name: id, summary: '', projectUrl: '', clientSide: 'unknown', serverSide: 'unknown' })
const file = (id: string, extra: Partial<ModFile> = {}): ModFile => ({
  ...ref(id), versionId: 'v1', versionName: '1', filename: id + '.jar', primary: true, side: 'unknown', sources: [], channel: 'release', ...extra
})
const registry = () => ({
  search: vi.fn<ModProviderRegistry['search']>(async () => [{ provider, total: 0, hits: [] }]),
  details: vi.fn(async (_provider: string, id: string) => ({ ...ref(id), name: id, slug: id, projectUrl: 'https://modrinth.com/mod/' + id, projectType: 'mod' })),
  versions: vi.fn(async (_provider: string, id: string) => [file(id)]),
  releaseNotes: vi.fn(async () => 'Requires Fabric API')
})
let project: ProjectInfo
beforeEach(async () => {
  project = { path: await fs.mkdtemp(path.join(os.tmpdir(), 'mm-discovery-')), kind: 'modpack', loader: 'fabric', minecraftVersion: '1.20.1', name: 'Pack', namespace: 'pack', createdAt: '' }
})
afterEach(async () => { await fs.rm(project.path, { recursive: true, force: true }) })

it('gives each mechanic and updated results space beside popular hits and reports failed catalogs', async () => {
  const r = registry()
  r.search.mockImplementation(async q => {
    expect(q).toMatchObject({ loader: 'fabric', minecraftVersion: '1.20.1' })
    const hits = q.index ? [hit('recent')] : q.query === 'fish' ? Array.from({ length: 10 }, (_, i) => hit('popular' + i, 100000)) : [hit('journal', 4), hit('popular0')]
    return [{ provider, hits, total: hits.length }, { provider: 'curseforge', hits: [], total: 0, error: 'offline' }]
  })
  const result = await discoverModpackMods(r, project, { operation: 'search', queries: ['fish', ' Fish ', 'journal'] })
  expect(r.search).toHaveBeenCalledTimes(3)
  if (!('candidates' in result)) throw new Error('expected a catalog search')
  expect(result.candidates.slice(0, 3).map(row => row.projectId)).toEqual(['popular0', 'journal', 'recent'])
  expect(result.candidates).toHaveLength(12)
  expect(result.candidates[0].matchedQueries).toEqual(['fish', 'journal'])
  expect(result.searches).toContainEqual(expect.objectContaining({ provider: 'curseforge', error: 'offline' }))
  expect(r.versions).not.toHaveBeenCalled()
})

it('checks the selected file against client requirements, channel and author notes and isolates failed lookups', async () => {
  const r = registry()
  r.versions.mockImplementation(async (_p, id) => {
    if (id === 'missing') return []
    if (id === 'offline') throw new Error('catalog offline')
    if (id === 'unknown') return [file(id)]
    return [file(id, { environment: 'client_and_server' }), file(id, { versionId: 'beta', channel: 'beta', environment: 'server_only' }), file(id, { versionId: 'release', environment: 'server_only' })]
  })
  const result = await discoverModpackMods(r, project, { operation: 'check', vanillaClients: true, projects: ['mail', 'missing', 'offline', 'unknown'].map(ref) })
  expect(result).toMatchObject({ checked: [
    { status: 'file-found', file: { versionId: 'release', versionUrl: 'https://modrinth.com/mod/mail/version/release', releaseNotes: 'Requires Fabric API' }, declaredRequiredCount: 0 },
    { status: 'no-compatible-file' }, { status: 'lookup-failed' }, { status: 'vanilla-clients-unknown' }
  ] })
  expect(await fs.readdir(project.path)).toEqual([])
  r.versions.mockResolvedValue([file('both', { environment: 'client_and_server' })])
  r.releaseNotes.mockRejectedValue(new Error('offline'))
  expect(await discoverModpackMods(r, project, { operation: 'check', vanillaClients: true, projects: [ref('both')] })).toMatchObject({ checked: [{ status: 'vanilla-clients-unsupported', file: { releaseNotesUnavailable: true } }] })
})

it('uses cross-platform lock aliases, pinned requirements and conflicts declared by an installed mod', async () => {
  const r = registry()
  const locked: LockedMod = { provider: 'curseforge', projectId: '1', versionId: '2', versionName: '1.0', fileName: 'local.jar', size: 1, side: 'both', installedAt: '', sources: [], sha256: '0'.repeat(64),
    aliases: [{ ...ref('base'), versionId: 'old', versionName: 'base v1' }], dependencies: [{ ...ref('other'), versionId: 'v1', kind: 'incompatible' }] }
  const lock = JSON.stringify({ version: 1, minecraftVersion: project.minecraftVersion, loader: project.loader, mods: [locked] })
  const lockPath = path.join(project.path, MODPACK_LOCK_FILE)
  await fs.writeFile(lockPath, lock)
  r.versions.mockImplementation(async (_p, id) => [file(id, { dependencies: id === 'addon' ? [{ ...ref('base'), versionId: 'new', kind: 'required' }] : [] })])
  const result = await discoverModpackMods(r, project, { operation: 'check', projects: ['addon', 'other', 'base'].map(ref) })
  expect(result).toMatchObject({ checked: [
    { status: 'declared-lock-conflict', declaredRequired: [{ projectId: 'base', lockedVersion: 'old' }], conflicts: ['local.jar'] },
    { status: 'declared-lock-conflict', conflicts: ['local.jar'] }, { lockedVersion: 'old' }
  ] })
  expect(await fs.readFile(lockPath, 'utf8')).toBe(lock)
})

it('rejects unbounded searches, invalid references and draft target placeholders before querying a provider', async () => {
  const r = registry()
  await expect(discoverModpackMods(r, project, { operation: 'search', queries: ['a', 'b', 'c', 'd'] })).rejects.toThrow()
  await expect(discoverModpackMods(r, project, { operation: 'check', projects: [ref('../other')] })).rejects.toThrow()
  await expect(discoverModpackMods(r, { ...project, draft: { target: {} } }, { operation: 'search', queries: ['fish'] })).rejects.toThrow()
  expect(r.search).not.toHaveBeenCalled()
  expect(r.details).not.toHaveBeenCalled()
})
