import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { inspectPackwiz } from './packwizImport'
import { materializeExternalModpack } from './modpackImportService'
import { verifiedDownload } from './downloadService'
import { adoptExternalModpack, assertModpackDependenciesReady, readModpackManifest } from './modpackService'
import { installCurseForgePack } from '../../feature-plugins/modpack-mods/src/main/curseForgePackService'
import { configureNativeFeatureServices } from './nativeFeatureServices'
import type { ProjectInfo } from '../shared/types'

configureNativeFeatureServices(() => ({ installCurseForgePack }))

const roots: string[] = []
afterEach(async () => { vi.restoreAllMocks(); await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function temp(): Promise<string> { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-packwiz-')); roots.push(root); return root }
const sha = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')
async function fixture(content?: string): Promise<string> {
  const root = await temp(), jar = Buffer.alloc(2048, 7)
  const metadata = content ?? `name="Test"\nfilename="example.jar"\nside="client"\n[download]\nurl="https://example.test/example.jar"\nhash-format="sha256"\nhash="${sha(jar)}"`
  const index = `hash-format="sha256"\n[[files]]\nfile="mods/example.pw.toml"\nhash="${sha(metadata)}"\nmetafile=true`
  await fs.mkdir(path.join(root, 'mods'))
  await fs.writeFile(path.join(root, 'mods/example.pw.toml'), metadata)
  await fs.writeFile(path.join(root, 'index.toml'), index)
  await fs.writeFile(path.join(root, 'pack.toml'), `name="Example Pack"\npack-format="packwiz:1.1.0"\n[index]\nfile="index.toml"\nhash-format="sha256"\nhash="${sha(index)}"\n[versions]\nminecraft="1.21.1"\nneoforge="21.1.265"`)
  return root
}
it('materializes a fully specified packwiz entry through the existing verified downloader', async () => {
  const root = await fixture(), destination = path.join(await temp(), 'imported'), jar = Buffer.alloc(2048, 7)
  const download = vi.spyOn(verifiedDownload, 'download').mockImplementation(async request => {
    expect(request.expectedHash).toEqual({ algorithm: 'sha256', value: sha(jar) })
    expect(request.sources[0].url).toBe('https://example.test/example.jar')
    await fs.mkdir(path.dirname(request.destination), { recursive: true })
    await fs.writeFile(request.destination, jar)
    return { bytes: jar.length } as Awaited<ReturnType<typeof verifiedDownload.download>>
  })
  const inspected = await inspectPackwiz(root)
  expect(inspected).toMatchObject({ loader: 'neoforge', minecraftVersion: '1.21.1', unresolvedDependencyCount: 0 })
  expect(inspected!.remoteFiles[0].side).toBe('client')
  const result = await materializeExternalModpack(inspected!, destination)
  expect(result.downloadedFiles).toBe(1)
  expect(download).toHaveBeenCalledOnce()
  expect(await fs.readFile(path.join(destination, 'mods/example.jar'))).toEqual(jar)
  expect(await fs.readFile(path.join(destination, '.modmind/import/pack.toml'))).toEqual(await fs.readFile(path.join(root, 'pack.toml')))
  const project: ProjectInfo = { path: destination, name: 'Pack', namespace: 'pack', kind: 'modpack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: '' }
  await adoptExternalModpack(project, { format: 'packwiz', layout: 'instance', importedAt: '' })
  expect((await readModpackManifest(project)).source).toMatchObject({ format: 'packwiz', layout: 'instance' })
  expect((await readModpackManifest(project)).mods).toHaveLength(1)
})
it('refuses tampered local metadata instead of silently dropping a mod', async () => {
  const root = await fixture()
  await fs.appendFile(path.join(root, 'mods/example.pw.toml'), '\n# tampered')
  await expect(inspectPackwiz(root)).rejects.toThrow('哈希不匹配')
})
it('retains the exact CurseForge project and file IDs for the existing resolver', async () => {
  const root = await fixture('name="Test"\nfilename="test.jar"\n[download]\nmode="metadata:curseforge"\n[update.curseforge]\nproject-id=123\nfile-id=456')
  expect((await inspectPackwiz(root))!.curseForgeReferences).toEqual([{ projectID: 123, fileID: 456, required: true }])
})
it.each(['../outside.jar', '/outside.jar', 'subdir/test.jar', 'C:\\outside.jar'])('rejects unsafe packwiz filenames: %s', async filename => {
  const root = await fixture(`name="Test"\nfilename='${filename}'\n[download]\nurl="https://example.test/a.jar"\nhash-format="sha256"\nhash="${'a'.repeat(64)}"`)
  await expect(inspectPackwiz(root)).rejects.toThrow(/路径/)
})
it('does not invent a loader when a pack declares two loaders', async () => {
  const root = await fixture()
  await fs.appendFile(path.join(root, 'pack.toml'), '\nfabric="0.16.0"')
  expect((await inspectPackwiz(root))!.loader).toBeUndefined()
})
it('blocks unresolved optional-file choices rather than installing default-disabled mods', async () => {
  const root = await fixture(`name="Optional"\nfilename="optional.jar"\n[download]\nurl="https://example.test/optional.jar"\nhash-format="sha256"\nhash="${'a'.repeat(64)}"\n[option]\noptional=true\ndefault=false`)
  const inspection = (await inspectPackwiz(root))!
  expect(inspection.unresolvedDependencyCount).toBe(1)
  expect(inspection.remoteFiles).toEqual([])
  expect(inspection.warnings.join()).toContain('可选文件')
  await expect(materializeExternalModpack(inspection, path.join(await temp(), 'not-created'))).rejects.toThrow('不完整')
})
it('preserves failed CurseForge dependencies in packwiz projects and reconciles an exact retry', async () => {
  const root = await fixture('name="Test"\nfilename="example.jar"\n[download]\nmode="metadata:curseforge"\n[update.curseforge]\nproject-id=123\nfile-id=456')
  const destination = path.join(await temp(), 'project'), cacheDirectory = path.join(await temp(), 'cache'), bytes = Buffer.alloc(2048, 8)
  const file = { path: 'mods/example.jar', sha1: createHash('sha1').update(bytes).digest('hex'), size: bytes.length, downloads: ['https://example.test/example.jar'] }
  vi.spyOn(verifiedDownload, 'download').mockRejectedValueOnce(new Error('offline')).mockImplementation(async request => {
    await fs.mkdir(path.dirname(request.destination), { recursive: true }); await fs.writeFile(request.destination, bytes)
    return { bytes: bytes.length } as Awaited<ReturnType<typeof verifiedDownload.download>>
  })
  const inspection = (await inspectPackwiz(root))!
  const result = await materializeExternalModpack(inspection, destination, { curseForge: { cacheDirectory, resolve: async () => file } })
  const project: ProjectInfo = { path: destination, name: 'Pack', namespace: 'pack', kind: 'modpack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: '' }
  expect(result.unresolvedDependencyCount).toBe(1)
  await adoptExternalModpack(project, { format: 'packwiz', layout: 'instance', importedAt: '', unresolvedDependencies: 1 })
  await expect(assertModpackDependenciesReady(project)).rejects.toThrow('必需文件')
  await installCurseForgePack(destination, destination, inspection.curseForgeReferences!, { cacheDirectory })
  expect((await assertModpackDependenciesReady(project)).source).toMatchObject({ format: 'packwiz', layout: 'instance' })
  expect((await readModpackManifest(project)).source?.unresolvedDependencies).toBeUndefined()
})
