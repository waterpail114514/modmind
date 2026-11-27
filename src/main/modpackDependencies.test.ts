import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import type { ModFile, ModProviderRegistry } from './modProviderService'
import { createModpackTemplate, readModpackManifest } from './modpackService'
import { readModpackLock, MODPACK_LOCK_FILE } from './modpackLockService'
import { scanModpackDependencies, installModpackDependencies } from '../../feature-plugins/modpack-mods/src/main/modpackDependencies'
import { installProviderFile } from '../../feature-plugins/modpack-mods/src/main/installProviderFile'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-missing-deps-')); roots.push(root)
  const project: ProjectInfo = { kind: 'modpack', name: 'Pack', namespace: 'pack', path: root, loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
  await createModpackTemplate(project)
  const bytes = { root: Buffer.alloc(2048, 1), api: Buffer.alloc(2048, 2), core: Buffer.alloc(2048, 3) }
  const file = (id: keyof typeof bytes): ModFile => ({ provider: 'modrinth', projectId: id, versionId: `${id}-v1`, versionName: '1.0', filename: `${id}.jar`, primary: true, side: 'both', sha1: createHash('sha1').update(bytes[id]).digest('hex'), sources: [{ id: 'fixture', label: 'fixture', url: `https://example.test/${id}.jar` }], dependencies: id === 'root' ? [{ provider: 'modrinth', projectId: 'api', kind: 'required' }, { provider: 'modrinth', projectId: 'optional', kind: 'optional' }] : id === 'api' ? [{ provider: 'modrinth', projectId: 'core', kind: 'required' }] : [] })
  const identify = vi.fn(async (_file: string, hashes: { sha1: string }) => Object.keys(bytes).flatMap(id => hashes.sha1 === file(id as keyof typeof bytes).sha1 ? [{ candidate: { provider: 'modrinth', projectId: id, slug: id, name: id, summary: '', projectUrl: '', clientSide: 'both', serverSide: 'both', downloads: 1 }, file: file(id as keyof typeof bytes) }] : []))
  const install = vi.fn(async (selected: ModFile, target: string) => { const data = bytes[selected.projectId as keyof typeof bytes]; await fs.writeFile(target, data); return { path: target, sha256: createHash('sha256').update(data).digest('hex'), size: data.length } })
  const versions = vi.fn(async (_provider: string, id: string) => id in bytes ? [file(id as keyof typeof bytes)] : [])
  const registry = { identify, versions, install } as unknown as ModProviderRegistry
  await fs.writeFile(path.join(root, 'mods', 'renamed-root.jar'), bytes.root)
  return { project, root, bytes, registry, install, identify, versions, file }
}

it('downloads distinct mods while the first is pending and retains both lock entries', async () => {
  const f = await fixture()
  let markFirstStarted!: () => void
  let releaseFirst!: () => void
  const firstStarted = new Promise<void>(resolve => { markFirstStarted = resolve })
  const allowFirst = new Promise<void>(resolve => { releaseFirst = resolve })
  const install = f.install.getMockImplementation()!
  f.install.mockImplementation(async (file, target) => {
    if (file.projectId === 'api') {
      markFirstStarted()
      await allowFirst
    }
    return install(file, target)
  })
  const first = installProviderFile(f.registry, f.project, 'modrinth', 'api', 'api-v1')
  try {
    await Promise.race([firstStarted, first])
    await expect(installProviderFile(f.registry, f.project, 'modrinth', 'api', 'api-v1')).rejects.toThrow('正在下载')
    await installProviderFile(f.registry, f.project, 'modrinth', 'core', 'core-v1')
    expect((await readModpackLock(f.project)).mods.map(mod => mod.fileName)).toEqual(['core.jar'])
  } finally {
    releaseFirst()
    await first
  }
  expect((await readModpackManifest(f.project)).mods.map(mod => mod.fileName)).toEqual(['api.jar', 'core.jar'])
  expect((await readModpackLock(f.project)).mods.map(mod => mod.fileName).sort()).toEqual(['api.jar', 'core.jar'])
  expect(await fs.readFile(path.join(f.root, 'mods', 'api.jar'))).toEqual(f.bytes.api)
  expect(await fs.readFile(path.join(f.root, 'mods', 'core.jar'))).toEqual(f.bytes.core)
})

it('preserves the installed file and both manifests when another mod uses its filename', async () => {
  const f = await fixture()
  await installProviderFile(f.registry, f.project, 'modrinth', 'core', 'core-v1')
  f.versions.mockResolvedValueOnce([{ ...f.file('api'), filename: 'CORE.jar' }])
  await expect(installProviderFile(f.registry, f.project, 'modrinth', 'api', 'api-v1')).rejects.toThrow('同名文件')
  expect((await readModpackManifest(f.project)).mods.map(mod => mod.fileName)).toEqual(['core.jar'])
  expect((await readModpackLock(f.project)).mods.map(mod => mod.projectId)).toEqual(['core'])
  expect(await fs.readFile(path.join(f.root, 'mods', 'core.jar'))).toEqual(f.bytes.core)
})

it('restores the original JAR and manifests when committing a replacement fails', async () => {
  const f = await fixture()
  await installProviderFile(f.registry, f.project, 'modrinth', 'core', 'core-v1')
  const manifestPath = path.join(f.root, 'modmind.pack.json')
  const lockPath = path.join(f.root, MODPACK_LOCK_FILE)
  const [manifest, lock] = await Promise.all([fs.readFile(manifestPath), fs.readFile(lockPath)])
  f.install.mockImplementationOnce(async (_file, target) => {
    const replacement = Buffer.alloc(2048, 9)
    await fs.writeFile(target, replacement)
    return { path: target, size: replacement.length, sha256: 'invalid' }
  })
  await expect(installProviderFile(f.registry, f.project, 'modrinth', 'core', 'core-v1')).rejects.toThrow('invalid locked mod')
  expect(await fs.readFile(path.join(f.root, 'mods', 'core.jar'))).toEqual(f.bytes.core)
  expect(await fs.readFile(manifestPath)).toEqual(manifest)
  expect(await fs.readFile(lockPath)).toEqual(lock)
})

it('checks renamed local JARs without writing and fills required transitive dependencies once', async () => {
  const f = await fixture()
  const manifest = await fs.readFile(path.join(f.root, 'modmind.pack.json'), 'utf8')
  const report = await scanModpackDependencies(f.registry, f.project)
  expect(report).toMatchObject({ canInstall: true, scanned: 1, identified: 1, missing: [{ fileName: 'api.jar' }, { fileName: 'core.jar' }] })
  expect(f.install).not.toHaveBeenCalled()
  expect(await fs.readFile(path.join(f.root, 'modmind.pack.json'), 'utf8')).toBe(manifest)
  await expect(fs.access(path.join(f.root, MODPACK_LOCK_FILE))).rejects.toThrow()
  const result = await installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId })
  expect(result).toMatchObject({ status: 'complete', installed: ['api.jar', 'core.jar'], canInstall: false })
  expect(f.install.mock.calls.map(([file]) => file.projectId)).toEqual(['api', 'core'])
  expect(await fs.readFile(path.join(f.root, 'mods', 'renamed-root.jar'))).toEqual(f.bytes.root)
  expect((await readModpackLock(f.project)).mods).toHaveLength(3)
  expect((await readModpackManifest(f.project)).mods).toHaveLength(3)
  expect(await scanModpackDependencies(f.registry, f.project)).toMatchObject({ status: 'complete', missing: [], canInstall: false })
})

it('uses the exact installed dependency version and reports conflicts instead of replacing it', async () => {
  const f = await fixture()
  await fs.writeFile(path.join(f.root, 'mods', 'api.jar'), f.bytes.api)
  const originalIdentify = f.identify.getMockImplementation()!
  f.identify.mockImplementation(async (file, hashes) => (await originalIdentify(file, hashes)).map(match => match.file.projectId === 'root' ? { ...match, file: { ...match.file, dependencies: [{ provider: 'modrinth', projectId: 'api', versionId: 'api-v2', kind: 'required' }] } } : match))
  const report = await scanModpackDependencies(f.registry, f.project)
  expect(report.canInstall).toBe(false)
  expect(report.conflicts.join(' ')).toContain('api-v2')
  await expect(installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId })).rejects.toThrow('冲突')
  expect(f.install).not.toHaveBeenCalled()
})

it.each(['file', 'lock', 'new-file'])('rejects a stale %s snapshot and cross-project replay', async change => {
  const f = await fixture()
  const report = await scanModpackDependencies(f.registry, f.project)
  await expect(installModpackDependencies(f.registry, { ...f.project, path: f.root + '-other' }, { dependencyScanId: report.dependencyScanId })).rejects.toThrow('其他项目')
  if (change === 'file') await fs.appendFile(path.join(f.root, 'mods', 'renamed-root.jar'), 'changed')
  else if (change === 'new-file') await fs.writeFile(path.join(f.root, 'mods', 'new.jar'), Buffer.alloc(2048))
  else await fs.writeFile(path.join(f.root, MODPACK_LOCK_FILE), '{}')
  await expect(installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId })).rejects.toThrow('已变化')
  expect(f.install).not.toHaveBeenCalled()
})

it('rolls back installed files and the lock after a failed download, and accepts a retry', async () => {
  const f = await fixture()
  const report = await scanModpackDependencies(f.registry, f.project)
  f.install.mockImplementationOnce(async () => { throw new Error('network interrupted') })
  await expect(installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId })).rejects.toThrow('network interrupted')
  expect(await fs.readdir(path.join(f.root, 'mods'))).toEqual(['renamed-root.jar'])
  await expect(fs.access(path.join(f.root, MODPACK_LOCK_FILE))).rejects.toThrow()
  await expect(installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId })).resolves.toMatchObject({ installed: ['api.jar', 'core.jar'] })
})

it('reports unidentified files and refuses to overwrite a same-name local file', async () => {
  const f = await fixture()
  await fs.writeFile(path.join(f.root, 'mods', 'api.jar'), Buffer.alloc(2048, 7))
  const report = await scanModpackDependencies(f.registry, f.project)
  expect(report.unresolved[0].fileName).toBe('api.jar')
  expect(report.canInstall).toBe(false)
  expect(report.conflicts.join(' ')).toContain('重名')
  expect(f.install).not.toHaveBeenCalled()
})

it('rejects forged download input and cancelled scans', async () => {
  const f = await fixture()
  const report = await scanModpackDependencies(f.registry, f.project)
  await expect(installModpackDependencies(f.registry, f.project, { dependencyScanId: report.dependencyScanId, sources: ['https://example.test/forged.jar'] })).rejects.toThrow('仅接受')
  const controller = new AbortController(); controller.abort()
  await expect(scanModpackDependencies(f.registry, f.project, controller.signal)).rejects.toThrow()
})
