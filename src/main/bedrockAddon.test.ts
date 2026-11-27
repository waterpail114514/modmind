import { describe, expect, it } from 'vitest'
import { promises as fs } from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import os from 'node:os'
import path from 'node:path'
import extractZip from 'extract-zip'
import { bedrockTemplateFiles, neteaseTemplateFiles } from '../../feature-plugins/studio-mod/src/main/addonTemplates'
import { buildBedrockAddon, buildNeteaseArchive, inspectBedrockAddon, inspectNeteaseProject } from './bedrockAddon'
import type { LoaderKind, ProjectInfo } from '../shared/types'

const execFileAsync = promisify(execFile)

function project(loader: LoaderKind, minecraftVersion: string): ProjectInfo {
  return {
    name: 'Addon Test', path: '', loader, minecraftVersion, loaderVersion: loader === 'bedrock' ? '2.9.0' : '3.8',
    apiVersion: loader === 'bedrock' ? '2.9.0' : undefined, namespace: `addon_test_${loader.replaceAll('-', '_')}`,
    createdAt: '2026-01-01T00:00:00.000Z'
  }
}

async function writeTemplate(root: string, files: Record<string, string>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, ...relative.split('/'))
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, content, 'utf8')
  }
}

describe('Bedrock and NetEase addon templates', () => {
  it('packages the latest canonical source edit into the behavior pack', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'addon-source-'))
    try {
      const info = { ...project('bedrock', '1.21.1'), path: root }
      await writeTemplate(root, bedrockTemplateFiles(info, true))
      await fs.writeFile(path.join(root, 'src/main.js'), '// edited source\n')
      const artifact = await buildBedrockAddon(info)
      const unpack = path.join(root, 'unpacked')
      await extractZip(artifact, { dir: unpack })
      const pack = path.join(root, 'unpacked-pack')
      await extractZip(path.join(unpack, `${info.namespace}-behavior.mcpack`), { dir: pack })
      expect(await fs.readFile(path.join(pack, 'scripts/main.js'), 'utf8')).toBe('// edited source\n')
    } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
  })

  it.each(['version', 'header', 'entry', 'dependency', 'module', 'escape'])('rejects an incomplete format-2 manifest: %s', async fault => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'addon-invalid-'))
    try {
      const info = { ...project('bedrock', '1.21.1'), path: root }
      await writeTemplate(root, bedrockTemplateFiles(info, true))
      const target = path.join(root, 'behavior_pack/manifest.json')
      const manifest = JSON.parse(await fs.readFile(target, 'utf8'))
      if (fault === 'version') manifest.header.version = ['0', 1, 0]
      if (fault === 'header') delete manifest.header.min_engine_version
      if (fault === 'entry') delete manifest.modules[1].entry
      if (fault === 'dependency') manifest.dependencies[0].version = [9, 9, 9]
      if (fault === 'module') delete manifest.modules[0].version
      if (fault === 'escape') { manifest.modules[1].entry = '../outside.js'; await fs.writeFile(path.join(root, 'outside.js'), '// exists') }
      await fs.writeFile(target, JSON.stringify(manifest))
      expect((await inspectBedrockAddon(info)).success).toBe(false)
      await expect(buildBedrockAddon(info)).rejects.toThrow(/validation failed/)
    } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
  })

  it.each(['bedrock', 'netease-pc', 'netease-mobile'] as const)('rejects unsafe archive names and output junctions for %s', async loader => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'addon-scope-'))
    try {
      const projectRoot = path.join(root, 'project'), outside = path.join(root, 'outside')
      await fs.mkdir(projectRoot); await fs.mkdir(outside)
      const info = { ...project(loader, loader === 'bedrock' ? '1.21.1' : '3.8'), path: projectRoot }
      await writeTemplate(projectRoot, loader === 'bedrock' ? bedrockTemplateFiles(info, true) : neteaseTemplateFiles(info, true))
      const build = loader === 'bedrock' ? buildBedrockAddon : buildNeteaseArchive
      await expect(build({ ...info, namespace: '../../outside/existing' })).rejects.toThrow(/namespace/)
      await fs.symlink(outside, path.join(projectRoot, 'build'), process.platform === 'win32' ? 'junction' : 'dir')
      try {
        await expect(build(info)).rejects.toThrow(/link/)
        expect(await fs.readdir(outside)).toEqual([])
      } finally { await fs.unlink(path.join(projectRoot, 'build')) }
    } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
  })
  it('resolves nested snake-case entrypoints and exports only clean compressed game packs', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'netease 路径 '))
    try {
      const info = { ...project('netease-mobile', '3.9'), path: root }
      await writeTemplate(root, neteaseTemplateFiles(info, true))
      const namespaceRoot = path.join(root, 'behavior_pack', info.namespace)
      let main = await fs.readFile(path.join(root, 'behavior_pack/modMain.py'), 'utf8')
      main = `SYSTEM_PATH = '${info.namespace}.server_system.ServerSystem'\n` + main.replace(JSON.stringify(`${info.namespace}.serverSystem.ServerSystem`), 'SYSTEM_PATH').replace('clientSystem.ClientSystem', 'client_system.ClientSystem')
      await fs.writeFile(path.join(namespaceRoot, 'modMain.py'), main)
      await fs.rm(path.join(root, 'behavior_pack/modMain.py'))
      await fs.rename(path.join(namespaceRoot, 'serverSystem.py'), path.join(namespaceRoot, 'server_system.py'))
      await fs.rename(path.join(namespaceRoot, 'clientSystem.py'), path.join(namespaceRoot, 'client_system.py'))
      await fs.mkdir(path.join(namespaceRoot, '__pycache__'))
      await fs.writeFile(path.join(namespaceRoot, '__pycache__/cached.pyc'), 'cache')
      expect((await inspectNeteaseProject(info)).success).toBe(true)
      const archive = await buildNeteaseArchive(info)
      const extracted = path.join(root, 'extracted')
      await extractZip(archive, { dir: extracted })
      expect((await fs.readdir(extracted)).sort()).toEqual(['behavior_pack', 'resource_pack'])
      expect(await fs.readFile(path.join(extracted, 'behavior_pack', info.namespace, 'server_system.py'), 'utf8')).toContain('class ServerSystem')
      expect(await fs.stat(path.join(extracted, 'behavior_pack', info.namespace, '__pycache__')).catch(() => null)).toBeNull()
      const bytes = await fs.readFile(archive)
      let offset = 0; const methods = []
      while (bytes.readUInt32LE(offset) === 0x04034b50) {
        methods.push(bytes.readUInt16LE(offset + 8))
        offset += 30 + bytes.readUInt16LE(offset + 26) + bytes.readUInt16LE(offset + 28) + bytes.readUInt32LE(offset + 18)
      }
      expect(methods).toContain(8)
      await fs.rm(path.join(namespaceRoot, 'server_system.py'))
      expect((await inspectNeteaseProject(info)).success).toBe(false)
      await expect(buildNeteaseArchive(info)).rejects.toThrow('validation failed')
    } finally { await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
  })
  it.each([['1.20.80', '1.10.0'], ['1.26.30', '2.8.0'], ['1.26.40', '2.9.0'], ['1.26.50', '2.10.0']])('creates and packages a Bedrock %s dual-pack with stable API %s', async (engine, api) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-bedrock-'))
    try {
      const info = { ...project('bedrock', engine), loaderVersion: '', apiVersion: undefined, path: root }
      await writeTemplate(root, bedrockTemplateFiles(info, true))
      const inspection = await inspectBedrockAddon(info)
      expect(inspection.success).toBe(true)
      expect(inspection.logs.join('\n')).toContain('pack and module UUIDs are unique')
      const manifest = JSON.parse(await fs.readFile(path.join(root, 'behavior_pack/manifest.json'), 'utf8'))
      expect(manifest.header.min_engine_version).toEqual(engine.split('.').map(Number))
      expect(manifest.dependencies).toContainEqual({ module_name: '@minecraft/server', version: api })
      const artifact = await buildBedrockAddon(info)
      expect((await fs.stat(artifact)).size).toBeGreaterThan(100)
      const standalone = await execFileAsync(process.execPath, ['tools/build-addon.mjs'], { cwd: root })
      expect(standalone.stdout).toContain('.mcaddon')
      expect((await fs.readFile(artifact)).readUInt32LE(0)).toBe(0x04034b50)
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })

  it.each([['3.8', [1, 21, 0]], ['3.9', [1, 21, 120]], ['3.10', [1, 21, 130]]])('creates NetEase %s archives for PC and mobile', async (sdk, engine) => {
    for (const loader of ['netease-pc', 'netease-mobile'] as const) {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), `modmind-${loader}-`))
      try {
        const info = { ...project(loader, sdk), path: root }
        await writeTemplate(root, neteaseTemplateFiles(info, true))
        const inspection = await inspectNeteaseProject(info)
        expect(inspection.success).toBe(true)
        expect((await fs.readFile(path.join(root, 'netease.project.json'), 'utf8'))).toContain(`"target": "${loader === 'netease-mobile' ? 'mobile' : 'pc'}"`)
        expect(JSON.parse(await fs.readFile(path.join(root, 'behavior_pack/manifest.json'), 'utf8')).header.min_engine_version).toEqual(engine)
        expect((await fs.readFile(path.join(root, 'behavior_pack', 'modMain.py'), 'utf8'))).toContain('RegisterSystem')
        const artifact = await buildNeteaseArchive(info)
        expect((await fs.stat(artifact)).size).toBeGreaterThan(100)
        expect((await fs.readFile(artifact)).readUInt32LE(0)).toBe(0x04034b50)
      } finally {
        await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      }
    }
  })
})
