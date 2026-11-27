import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { createModpackTemplate, syncModpackOverrides } from './modpackService'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-override-sync-'))
  roots.push(root)
  const project: ProjectInfo = { kind: 'modpack', path: path.join(root, 'pack'), name: 'Pack', namespace: 'pack', loader: 'forge', minecraftVersion: '1.20.1', createdAt: '' }
  await fs.mkdir(project.path)
  await createModpackTemplate(project)
  const source = path.join(project.path, 'overrides', 'config')
  const runtime = path.join(root, 'runtime')
  const deployed = path.join(runtime, 'config')
  await fs.mkdir(source, { recursive: true })
  await fs.mkdir(deployed, { recursive: true })
  return { project, source, runtime, deployed }
}

describe('transactional modpack override sync', () => {
  it.skipIf(process.platform !== 'win32').each([
    ['hidden', ['+H']], ['readonly', ['+R']], ['hidden and readonly', ['+H', '+R']]
  ] as const)('replaces an existing %s Euphoria data file on Windows', async (_label, attributes) => {
    const f = await fixture()
    const source = path.join(f.source, 'euphoria_patcher', '.data.json')
    const destination = path.join(f.deployed, 'euphoria_patcher', '.data.json')
    await fs.mkdir(path.dirname(source), { recursive: true })
    await fs.mkdir(path.dirname(destination), { recursive: true })
    await fs.writeFile(source, '{"version":"project"}')
    await fs.writeFile(destination, '{"version":"runtime"}')
    execFileSync('attrib.exe', [...attributes, destination], { windowsHide: true })
    await expect(fs.copyFile(source, destination)).rejects.toMatchObject({ code: 'EPERM' })
    expect(await syncModpackOverrides(f.project, f.runtime)).toContain('config/euphoria_patcher/.data.json')
    expect(await fs.readFile(destination, 'utf8')).toBe('{"version":"project"}')
    expect(await fs.readFile(source, 'utf8')).toBe('{"version":"project"}')
    expect(await fs.readdir(path.dirname(destination))).toEqual(['.data.json'])
  })

  it('restores earlier replacements and removed managed files when a later replacement fails, then retries', async () => {
    const f = await fixture()
    for (const name of ['a.toml', 'b.toml']) {
      await fs.writeFile(path.join(f.source, name), `new-${name}`)
      await fs.writeFile(path.join(f.deployed, name), `old-${name}`)
    }
    await fs.writeFile(path.join(f.deployed, 'obsolete.toml'), 'previously managed')
    await fs.writeFile(path.join(f.deployed, 'user.toml'), 'user owned')
    const failure = Object.assign(new Error('EPERM: b.toml is locked'), { code: 'EPERM' })
    const rename = fs.rename.bind(fs)
    const blocked = vi.spyOn(fs, 'rename').mockImplementation(async (source, destination) => {
      if (String(source).includes('.pending-') && destination === path.join(f.deployed, 'b.toml')) throw failure
      return rename(source, destination)
    })
    await expect(syncModpackOverrides(f.project, f.runtime, ['config/a.toml', 'config/b.toml', 'config/obsolete.toml'])).rejects.toBe(failure)
    for (const name of ['a.toml', 'b.toml']) expect(await fs.readFile(path.join(f.deployed, name), 'utf8')).toBe(`old-${name}`)
    expect(await fs.readFile(path.join(f.deployed, 'obsolete.toml'), 'utf8')).toBe('previously managed')
    expect(await fs.readdir(f.deployed)).toEqual(['a.toml', 'b.toml', 'obsolete.toml', 'user.toml'])
    blocked.mockRestore()
    await syncModpackOverrides(f.project, f.runtime, ['config/a.toml', 'config/b.toml', 'config/obsolete.toml'])
    for (const name of ['a.toml', 'b.toml']) expect(await fs.readFile(path.join(f.deployed, name), 'utf8')).toBe(`new-${name}`)
    expect(await fs.readFile(path.join(f.deployed, 'user.toml'), 'utf8')).toBe('user owned')
    expect(await fs.readdir(f.deployed)).toEqual(['a.toml', 'b.toml', 'user.toml'])
  })

  it('rejects linked destinations before changing an external file', async () => {
    const f = await fixture()
    await fs.writeFile(path.join(f.source, 'rule.toml'), 'new')
    const outside = path.join(path.dirname(f.runtime), 'outside.toml')
    await fs.writeFile(outside, 'outside')
    await fs.link(outside, path.join(f.deployed, 'rule.toml'))
    await expect(syncModpackOverrides(f.project, f.runtime)).rejects.toThrow('链接')
    expect(await fs.readFile(outside, 'utf8')).toBe('outside')
  })
})
