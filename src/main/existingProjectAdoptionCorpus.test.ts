import { readFileSync, promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import vm from 'node:vm'
import { createHash } from 'node:crypto'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import * as metadata from './existingProjectMetadata'
import { inspectExternalModpack, materializeExternalModpack } from './modpackImportService'
import type { ExistingProjectAnalysis } from '../shared/types'

const fixtures = path.resolve('src/main/fixtures/adoption-upstream')
const provenance = JSON.parse(readFileSync(path.join(fixtures, 'provenance.json'), 'utf8')) as Array<{ id: string; commit: string; files: Array<{ path: string; sha256: string }> }>
const ast = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
// Execute the production classification functions with real filesystem and parsers.
// Electron app state and project creation are outside this read-only unit harness.
const functions = ['scanExternalFiles', 'analyzeExistingProject'].map(name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!.getText(ast)).join('\n')
const context = vm.createContext({ fs, path, ...metadata, inspectExternalModpack, readProjectInfo: async () => null,
  slugify: (name: string) => name.toLowerCase().replace(/[^a-z0-9_]/g, '_'),
  externalProjectIgnoredDirectories: new Set(['node_modules', '.git', '.gradle', '.idea', '.vscode', 'build', 'out', 'run', 'logs', 'target']),
  externalSourceExtensions: new Set(['.java', '.kt', '.scala', '.groovy']),
  externalDocumentExtensions: new Set(['.md', '.txt', '.html', '.htm', '.pdf', '.docx', '.yaml', '.yml', '.xml'])
})
vm.runInContext(ts.transpileModule(functions, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, context)
const analyze = async (root: string): Promise<ExistingProjectAnalysis> => (await context.analyzeExistingProject(root)).analysis
const temporary: string[] = []
afterEach(async () => { await Promise.all(temporary.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function temp(): Promise<string> { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-corpus-')); temporary.push(root); return root }
async function write(root: string, name: string, content: string): Promise<void> { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), content) }

describe('pinned upstream project corpus', () => {
  it('keeps every upstream file byte-identical to its recorded commit snapshot', async () => {
    expect(provenance).toHaveLength(15)
    for (const project of provenance) {
      expect(project.commit, project.id).toMatch(/^[a-f0-9]{40}$/)
      expect(project.files.length, project.id).toBeGreaterThan(0)
      for (const file of project.files) expect(createHash('sha256').update(await fs.readFile(path.join(fixtures, project.id, file.path))).digest('hex'), `${project.id}/${file.path}`).toBe(file.sha256)
    }
  })
  it.each([
    ['fabric-current', ['26.3'], ['fabric']], ['fabric-120', ['1.20'], ['fabric']],
    ['quilt', ['1.20.6'], ['quilt']], ['neoforge-1211', ['1.21.1'], ['neoforge']],
    ['neoforge-1204', ['1.20.4'], ['neoforge']], ['forge-1710', ['1.7.10'], ['forge']],
    ['forge-112', ['1.12.2'], ['forge']], ['forge-116', ['1.16.4', '1.16.5'], ['forge']],
    ['architectury', ['1.20'], ['fabric', 'forge']], ['stonecutter-blueprint', ['1.21.11'], ['fabric', 'neoforge']]
  ] as const)('recognizes real %s sources and all explicit targets', async (id, versions, loaders) => {
    const root = path.join(fixtures, id)
    expect(await inspectExternalModpack(root)).toBeNull()
    const result = await analyze(root)
    expect(result.kind).toBe('complete')
    expect(result.minecraftVersions).toEqual(versions)
    expect(result.loaders).toEqual(loaders)
    expect(result.inferred.minecraftVersion).toBe(versions.length === 1 ? versions[0] : '')
    expect(result.inferred.loader).toBe(loaders.length === 1 ? loaders[0] : undefined)
  })
  const packwiz = provenance.flatMap(project => project.files.filter(file => /(?:^|\/)pack\.toml$/.test(file.path)).map(file => ({ id: project.id, directory: path.dirname(file.path) })))
  it.each(packwiz)('recognizes incomplete packwiz $id/$directory without assuming Fabric 1.21.1', async ({ id, directory }) => {
    const root = path.join(fixtures, id, directory), result = await analyze(root)
    const pack = readFileSync(path.join(root, 'pack.toml'), 'utf8')
    const expected = pack.match(/^minecraft\s*=\s*"([^"]+)"/m)![1]
    expect(result.kind).toBe('modpack')
    expect(result.modpack?.format).toBe('packwiz')
    expect(result.inferred.minecraftVersion).toBe(expected)
    expect(result.modpack!.unresolvedDependencyCount).toBeGreaterThan(0)
    const destination = path.join(await temp(), 'not-created')
    await expect(materializeExternalModpack((await inspectExternalModpack(root))!, destination)).rejects.toThrow('不完整')
    await expect(fs.stat(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  })
  it.each([
    ['fabulously-optimized/CurseForge', 'curseforge', 'fabric', '26.3'],
    ['fabulously-optimized/Modrinth', 'modrinth', 'fabric', '26.3'],
    ['fabulously-optimized/MultiMC/Fabulously Optimized x.y.z', 'multimc', 'fabric', '26.3'],
    ['tfcvoltworks', 'multimc', 'forge', '1.18.2']
  ])('recognizes real %s pack metadata even without game files', async (relative, format, loader, version) => {
    const result = await analyze(path.join(fixtures, relative))
    expect(result).toMatchObject({ kind: 'modpack', inferred: { loader, minecraftVersion: version }, modpack: { format } })
  })
  it.each(['enigmatica2', 'enigmatica6'])('keeps a partial %s config tree as a pack with unknown targets', async id => {
    expect(await analyze(path.join(fixtures, id))).toMatchObject({ kind: 'modpack', inferred: { minecraftVersion: '' }, loaders: [] })
    expect((await analyze(path.join(fixtures, id))).inferred.loader).toBeUndefined()
  })
  it.each(['fabulously-optimized', 'additive'])('asks for a concrete directory in the %s pack collection', async id => {
    await expect(analyze(path.join(fixtures, id))).rejects.toThrow('多份整合包')
  })
})

describe('partial and conflicting project evidence', () => {
  it('ignores game caches in an instance instead of hitting source scan limits', async () => {
    const root = await temp()
    await write(root, 'config/example.toml', 'enabled=true')
    await write(root, 'assets/' + 'nested/'.repeat(22) + 'ignored.json', '{}')
    const result = await analyze(root)
    expect(result.kind).toBe('modpack')
    expect(result.fileCount).toBe(1)
  })
  it('keeps flat Java fragments and source descriptors as partial mods beside config/', async () => {
    for (const files of [
      { 'Example.java': 'class Example {}' },
      { 'fabric.mod.json': '{"id":"example","depends":{"minecraft":"1.20.1"}}' }
    ]) {
      const root = await temp()
      for (const [name, content] of Object.entries(files)) await write(root, name, content)
      await write(root, 'config/example.toml', 'enabled=true')
      expect((await analyze(root)).kind).toBe('partial')
    }
  })
  it('does not choose between explicit mod source and a pack manifest in the same root', async () => {
    const root = await temp()
    await write(root, 'Example.java', 'class Example {}')
    await write(root, 'modrinth.index.json', '{"dependencies":{"minecraft":"1.20.1","forge":"47.4.20"},"files":[]}')
    await expect(analyze(root)).rejects.toThrow('同时检测到')
  })
  it('does not steal incomplete source trees merely because they contain config/', async () => {
    const root = await temp()
    await write(root, 'src/main/java/Example.java', 'class Example {}')
    await write(root, 'config/example.toml', 'enabled=true')
    const result = await analyze(root)
    expect(result.kind).toBe('partial')
    expect(result.inferred.loader).toBeUndefined()
    expect(result.inferred.minecraftVersion).toBe('')
  })
  it('does not treat arbitrary manifest.json or JAR directories as pack roots', async () => {
    const root = await temp()
    await write(root, 'manifest.json', '{"name":"browser extension","version":"1.20.1"}')
    await write(root, 'library.jar', 'not a pack')
    expect(await inspectExternalModpack(root)).toBeNull()
    await expect(analyze(root)).rejects.toThrow('无法确定项目类型')
  })
  it('keeps overrides-only exports as partial packs', async () => {
    const root = await temp()
    await write(root, 'overrides/config/example.toml', 'enabled=true')
    expect(await analyze(root)).toMatchObject({ kind: 'modpack', inferred: { minecraftVersion: '' }, modpack: { layout: 'archive' } })
  })
  it('does not select the first conflicting pack manifest', async () => {
    const root = await temp()
    await write(root, 'modrinth.index.json', JSON.stringify({ dependencies: { minecraft: '1.21.1', neoforge: '21.1.265' }, files: [] }))
    await write(root, 'manifest.json', JSON.stringify({ minecraft: { version: '1.20.1', modLoaders: [{ id: 'forge-47.4.20' }] }, files: [] }))
    const result = await analyze(root)
    expect(result.kind).toBe('modpack')
    expect(result.inferred.loader).toBeUndefined()
    expect(result.inferred.minecraftVersion).toBe('')
    expect(result.reasons.join()).toContain('不同')
  })
  it('reads a MultiMC parent manifest without moving a selected minecraft directory outside its boundary', async () => {
    const root = await temp()
    await fs.copyFile(path.join(fixtures, 'tfcvoltworks/mmc-pack.json'), path.join(root, 'mmc-pack.json'))
    await write(root, 'minecraft/config/example.toml', 'enabled=true')
    const selected = path.join(root, 'minecraft'), result = await analyze(selected)
    expect(result).toMatchObject({ sourcePath: selected, kind: 'modpack', inferred: { loader: 'forge', minecraftVersion: '1.18.2' } })
  })
  it('never treats compatibility range endpoints as exact build versions', () => {
    expect(metadata.inferMinecraftVersions([{ path: 'fabric.mod.json', content: '{"depends":{"minecraft":">=1.20.1 <1.21"}}' }])).toEqual([])
    expect(metadata.inferMinecraftVersions([{ path: 'mods.toml', content: '[[dependencies.test]]\nmodId="minecraft"\nversionRange="[1.20.1,1.21)"' }])).toEqual([])
  })
})
