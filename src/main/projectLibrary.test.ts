import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { exportProjectBackup, extractProjectBackup, findProjectPathReferences } from './projectBackup'
import { projectIdentityMatch, projectLibraryRows, readRecentProjectRecords, relocateProjectRecord, rememberProjectRecord, trimRecentProjectRecords } from './recentProjectRecords'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true })))
})

function projectAt(projectPath: string): ProjectInfo {
  return { name: '测试项目', path: projectPath, loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'fixture', createdAt: '2026-01-01', projectId: 'fixture-identity' }
}

async function temporaryRoot(): Promise<string> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-project-library-'))
  roots.push(directory)
  return directory
}

it('keeps lost paths in the library, recovers their name, and preserves pinned rows', () => {
  const base = path.resolve('fixtures')
  const project = projectAt(path.join(base, 'original'))
  const records = readRecentProjectRecords([
    path.join(base, 'legacy-unknown'),
    rememberProjectRecord(project, { path: project.path, pinned: true }),
    { path: project.path },
    { path: 'relative' }
  ])
  expect(records).toHaveLength(2)
  const rows = projectLibraryRows(records, [null, null])
  expect(rows.map(row => [row.name, row.pinned, row.project])).toEqual([
    ['测试项目', true, null], ['legacy-unknown', false, null]
  ])
  expect(trimRecentProjectRecords([...Array.from({ length: 14 }, (_, index) => ({ path: path.join(base, String(index)) })), records[1]]))
    .toContainEqual(records[1])
})

it('relocates the same identity and separates mismatched and path-only legacy records', () => {
  const original = projectAt(path.resolve('original'))
  const renamed = { ...original, path: path.resolve('renamed'), name: '已改名', namespace: 'other' }
  const record = rememberProjectRecord(original)
  expect(projectIdentityMatch(record, renamed)).toBe('match')
  expect(projectIdentityMatch(record, { ...renamed, projectId: 'other-identity' })).toBe('mismatch')
  expect(projectIdentityMatch({ path: original.path }, renamed)).toBe('unknown')
  expect(projectIdentityMatch(rememberProjectRecord({ ...original, projectId: undefined }), { ...original, path: renamed.path })).toBe('match')
})

it('retains the pin and previous locations when migrating more than once', () => {
  const original = projectAt(path.resolve('original'))
  const intermediate = { ...original, path: path.resolve('intermediate') }
  const current = { ...original, path: path.resolve('current') }
  const record = relocateProjectRecord(relocateProjectRecord({ ...rememberProjectRecord(original), pinned: true }, intermediate), current)
  expect(readRecentProjectRecords([record])).toMatchObject([{ path: current.path, pinned: true, previousPaths: [intermediate.path, original.path] }])
  expect(relocateProjectRecord(record, original).previousPaths).toEqual([current.path, intermediate.path])
})

it('round trips project and host data in a portable local backup', async () => {
  const root = await temporaryRoot()
  const project = projectAt(path.join(root, 'project'))
  const data = path.join(root, 'data'), staging = path.join(root, 'staging')
  const archive = path.join(root, 'backup.zip')
  await fs.mkdir(path.join(project.path, '.modmind', 'external-agents'), { recursive: true })
  await fs.mkdir(path.join(project.path, 'empty'))
  await fs.mkdir(data)
  await fs.writeFile(path.join(project.path, 'modmind.project.json'), JSON.stringify(project))
  await fs.writeFile(path.join(project.path, 'source.txt'), 'source')
  await fs.writeFile(path.join(project.path, '.modmind', 'external-agents', 'mcp-bridge.json'), 'machine state')
  await fs.writeFile(path.join(data, 'knowledge.json'), '[]')
  await expect(exportProjectBackup(project, data, path.join(project.path, 'recursive.zip'))).rejects.toThrow('项目文件夹之外')
  await exportProjectBackup(project, data, archive)
  await extractProjectBackup(archive, staging)
  expect(JSON.parse(await fs.readFile(path.join(staging, 'project', 'modmind.project.json'), 'utf8'))).toMatchObject({ path: '', projectId: project.projectId })
  await expect(fs.readFile(path.join(staging, 'project', 'source.txt'), 'utf8')).resolves.toBe('source')
  await expect(fs.readdir(path.join(staging, 'project', 'empty'))).resolves.toEqual([])
  await expect(fs.readdir(path.join(staging, 'project', '.modmind', 'external-agents'))).resolves.toEqual([])
  await expect(fs.readFile(path.join(staging, 'data', 'knowledge.json'), 'utf8')).resolves.toBe('[]')
})

it('reports escaped Windows paths without confusing sibling folder names', () => {
  const previous = 'E:\\Projects\\Old'
  expect(findProjectPathReferences(JSON.stringify({ cwd: 'e:\\projects\\old\\run' }), 'D:\\New', previous)).toEqual([previous])
  expect(findProjectPathReferences('cwd=E:/Projects/Old-copy/run', 'D:\\New', previous)).toEqual([])
})
