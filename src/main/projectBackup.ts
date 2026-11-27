import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import type { ProjectInfo } from '../shared/types'
import { recordZipExpansion } from './archiveImportPolicy'
import { sameProjectPath } from './projectPath'
import safeExtractZip from './safeExtractZip'

const format = 'modmind-local-backup-v1'
const header = 'modmind-backup.json'
const manifest = 'modmind.project.json'
const limits = { maxExpandedBytes: 2 * 1024 ** 3, maxEntries: 100_000 }
const excluded = new Set(['project/.modmind/external-agents/mcp-bridge.json', 'project/.modmind/collaboration-checkout'])

function validateEntry(name: string, size: number, state: { entryCount: number; expandedBytes: number }, seen: Set<string>): void {
  recordZipExpansion(state, { fileName: name, uncompressedSize: size }, limits)
  const normalized = name.replace(/\/$/, '')
  if (normalized !== header && !/^(project|data)(\/|$)/.test(normalized)) throw new Error('备份项目结构无效')
  if (normalized.split('/').some(part => !part || part === '..' || /[<>:"\\|?*\u0000-\u001f]|[. ]$|^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part))) {
    throw new Error(`备份含有不可移植的路径：${name}`)
  }
  const key = normalized.normalize('NFC').toLowerCase()
  if (seen.has(key)) throw new Error(`备份含有重名文件：${name}`)
  seen.add(key)
}

export async function exportProjectBackup(project: ProjectInfo, data: string, destination: string): Promise<void> {
  const root = await fs.realpath(project.path)
  const parent = await fs.realpath(path.dirname(destination))
  const relative = path.relative(root, parent)
  if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`)) throw new Error('请将备份保存到项目文件夹之外')
  const work = await fs.mkdtemp(path.join(parent, '.modmind-backup-'))
  const temporary = path.join(work, 'backup.zip')
  const zip = new ZipFile()
  const state = { entryCount: 0, expandedBytes: 0 }, seen = new Set<string>()
  const addBuffer = (name: string, content: string) => {
    const bytes = Buffer.from(content)
    validateEntry(name, bytes.length, state, seen)
    zip.addBuffer(bytes, name)
  }
  async function walk(directory: string, prefix: string): Promise<void> {
    for (const name of await fs.readdir(directory)) {
      const file = path.join(directory, name), archiveName = `${prefix}/${name}`
      if (excluded.has(archiveName) || archiveName === `project/${manifest}`) continue
      const stat = await fs.lstat(file)
      validateEntry(archiveName, stat.isFile() ? stat.size : 0, state, seen)
      if (stat.isDirectory()) {
        zip.addEmptyDirectory(archiveName)
        await walk(file, archiveName)
      } else if (stat.isFile()) zip.addFile(file, archiveName)
      else throw new Error(`备份不支持符号链接或特殊文件：${archiveName}`)
    }
  }
  const output = zip.outputStream as Readable
  zip.on('error', error => output.destroy(error))
  const completed = pipeline(output, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }))
  void completed.catch(() => undefined)
  try {
    addBuffer(header, JSON.stringify({ format }))
    const stored = JSON.parse(await fs.readFile(path.join(root, manifest), 'utf8')) as ProjectInfo
    addBuffer(`project/${manifest}`, JSON.stringify({ ...stored, path: '' }))
    await walk(root, 'project')
    await walk(data, 'data')
    zip.end()
    await completed
    await fs.rename(temporary, path.join(parent, path.basename(destination)))
  } finally {
    output.destroy()
    await completed.catch(() => undefined)
    await fs.rm(work, { recursive: true, force: true })
  }
}

export async function extractProjectBackup(archive: string, staging: string): Promise<void> {
  const state = { entryCount: 0, expandedBytes: 0 }, seen = new Set<string>()
  await safeExtractZip(archive, { dir: staging, onEntry(entry) {
    if (entry.fileName === header && entry.uncompressedSize > 4096) throw new Error('备份清单无效')
    validateEntry(entry.fileName, entry.uncompressedSize, state, seen)
  } })
  const metadata = JSON.parse(await fs.readFile(path.join(staging, header), 'utf8').catch(() => '{}'))
  if (metadata?.format !== format || !seen.has(`project/${manifest}`)) throw new Error('所选 ZIP 不是 ModMind 项目备份')
}

export function findProjectPathReferences(content: string, current: string, previous?: string): string[] {
  if (!previous || sameProjectPath(current, previous)) return []
  const normalize = (value: string) => value.replace(/[\\/]+/g, '/').toLowerCase()
  const old = normalize(previous).replace(/\/$/, '')
  const normalized = normalize(content)
  let index = normalized.indexOf(old)
  while (index !== -1) {
    const after = normalized[index + old.length] ?? ''
    if ((!after || /[/\s"'`),;}\]]/.test(after)) && !/[\w/]/.test(normalized[index - 1] ?? '')) return [previous]
    index = normalized.indexOf(old, index + old.length)
  }
  return []
}
