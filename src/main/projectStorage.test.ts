import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copyProjectDirectory, defaultProjectDirectory, readProjectDirectory, reserveProjectDirectory, saveProjectDirectory } from './projectStorage'

const roots: string[] = []
async function temporaryDirectory(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-project-storage-')))
  roots.push(root)
  return root
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

describe('project storage', () => {
  it('uses the documents directory by default and persists a user-selected folder', async () => {
    const root = await temporaryDirectory()
    const fallback = defaultProjectDirectory(root)
    const preference = path.join(root, 'user-data', 'project-directory.json')
    expect(await readProjectDirectory(preference, fallback)).toBe(path.join(root, 'ModMind Projects'))
    const custom = path.join(root, '自定义 项目')
    await fs.mkdir(custom)
    expect(await saveProjectDirectory(preference, custom)).toBe(custom)
    expect(await readProjectDirectory(preference, fallback)).toBe(custom)
  })

  it('reserves distinct destinations without overwriting a same-name project', async () => {
    const root = await temporaryDirectory()
    await fs.mkdir(path.join(root, 'example'))
    await fs.writeFile(path.join(root, 'example', 'keep.txt'), 'original')
    const reservations = await Promise.all([reserveProjectDirectory(root, 'example'), reserveProjectDirectory(root, 'example')])
    expect(reservations.sort()).toEqual([path.join(root, 'example-2'), path.join(root, 'example-3')])
    expect(await fs.readFile(path.join(root, 'example', 'keep.txt'), 'utf8')).toBe('original')
  })

  it('copies project files and data independently and rejects a destination inside the source', async () => {
    const root = await temporaryDirectory()
    const source = await reserveProjectDirectory(root, 'project')
    await fs.mkdir(path.join(source, '.modmind'))
    await fs.writeFile(path.join(source, '.modmind', 'history.json'), 'original')
    const nested = path.join(source, 'nested')
    await expect(reserveProjectDirectory(nested, 'project', source)).rejects.toThrow('默认保存位置位于源项目中')
    await expect(fs.stat(nested)).rejects.toMatchObject({ code: 'ENOENT' })
    const destination = await reserveProjectDirectory(root, 'project', source)
    await copyProjectDirectory(source, destination)
    await fs.writeFile(path.join(destination, '.modmind', 'history.json'), 'edited')
    expect(await fs.readFile(path.join(source, '.modmind', 'history.json'), 'utf8')).toBe('original')
  })
})
