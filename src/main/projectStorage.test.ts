import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { configureAgentProtection } from './agentProtection'
import { copyProjectDirectory, defaultProjectDirectory, readProjectDirectory, reserveProjectDirectory, resetProjectDirectory, saveProjectDirectory } from './projectStorage'

const roots: string[] = []
async function temporaryDirectory(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-project-storage-')))
  roots.push(root)
  return root
}

afterEach(async () => {
  configureAgentProtection([])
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

  it('rejects saving, reading, or reserving projects inside protected ModMind directories and allows reset', async () => {
    const root = await temporaryDirectory()
    const install = path.join(root, 'ModMind')
    const nestedInstall = path.join(install, 'projects')
    const userData = path.join(root, 'user-data')
    const preference = path.join(userData, 'project-directory.json')
    const fallback = defaultProjectDirectory(path.join(root, 'Documents'))
    await fs.mkdir(nestedInstall, { recursive: true })
    await fs.mkdir(userData, { recursive: true })
    configureAgentProtection([install, userData])

    await expect(saveProjectDirectory(preference, install)).rejects.toThrow('ModMind 安装目录或应用数据目录')
    await expect(saveProjectDirectory(preference, nestedInstall)).rejects.toThrow('ModMind 安装目录或应用数据目录')
    await expect(saveProjectDirectory(preference, userData)).rejects.toThrow('ModMind 安装目录或应用数据目录')
    await expect(reserveProjectDirectory(install, 'demo')).rejects.toThrow('ModMind 安装目录或应用数据目录')
    await expect(reserveProjectDirectory(path.join(install, 'missing-sub'), 'demo')).rejects.toThrow('ModMind 安装目录或应用数据目录')
    await expect(fs.stat(path.join(install, 'missing-sub'))).rejects.toMatchObject({ code: 'ENOENT' })

    // Reserving under the parent of the install dir still works and skips the protected folder name.
    const allocated = await reserveProjectDirectory(root, 'ModMind')
    expect(allocated).toBe(path.join(root, 'ModMind-2'))

    // A previously saved protected preference is rejected on read and can be restored to default.
    await fs.writeFile(preference, JSON.stringify(install), 'utf8')
    await expect(readProjectDirectory(preference, fallback)).rejects.toThrow('恢复默认位置')
    expect(await resetProjectDirectory(preference, fallback)).toBe(fallback)
    expect(await readProjectDirectory(preference, fallback)).toBe(fallback)
  })
})
