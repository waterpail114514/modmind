import { constants, promises as fs } from 'node:fs'
import path from 'node:path'
import {
  assertProjectStorageParentAllowed,
  containsProtectedApplicationDirectory,
  isProtectedApplicationDirectory
} from './agentProtection'
import { writeSettingsFile } from './settingsFile'

export function defaultProjectDirectory(documents: string): string {
  return path.join(documents, 'ModMind Projects')
}

export async function readProjectDirectory(file: string, fallback: string): Promise<string> {
  const stored = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (stored === null) {
    assertProjectStorageParentAllowed(fallback, '默认项目保存位置位于 ModMind 安装目录或应用数据目录中，请到 设置 → 通用 → 项目存储 重新选择')
    return fallback
  }
  const directory: unknown = JSON.parse(stored)
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('项目保存位置无效，请到 设置 → 通用 → 项目存储 重新选择或恢复默认位置')
  assertProjectStorageParentAllowed(directory, '项目保存位置不能位于 ModMind 安装目录或应用数据目录中，请到 设置 → 通用 → 项目存储 重新选择或恢复默认位置')
  return directory
}

export async function saveProjectDirectory(file: string, directory: string): Promise<string> {
  const selected = await fs.realpath(directory)
  if (!(await fs.stat(selected)).isDirectory()) throw new Error('请选择有效的项目保存文件夹')
  assertProjectStorageParentAllowed(selected)
  await fs.access(selected, constants.W_OK)
  await writeSettingsFile(file, selected)
  return selected
}

export async function resetProjectDirectory(file: string, fallback: string): Promise<string> {
  assertProjectStorageParentAllowed(fallback, '默认项目保存位置位于 ModMind 安装目录或应用数据目录中，请手动选择其他文件夹')
  await fs.rm(file, { force: true })
  return fallback
}

function inside(parent: string, candidate: string): boolean {
  const relative = path.relative(parent, candidate)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function resolveMissingDirectory(directory: string): Promise<string> {
  try {
    return await fs.realpath(directory)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || directory === path.dirname(directory)) throw error
    return path.join(await resolveMissingDirectory(path.dirname(directory)), path.basename(directory))
  }
}

export async function reserveProjectDirectory(parent: string, folder: string, source?: string): Promise<string> {
  if (!folder || folder === '.' || folder === '..' || /[\\/]/.test(folder)) throw new Error('项目文件夹名称无效')
  const directory = await resolveMissingDirectory(parent)
  assertProjectStorageParentAllowed(directory, '项目保存位置不能位于 ModMind 安装目录或应用数据目录中，请到 设置 → 通用 → 项目存储 更换或恢复默认位置')
  if (source && inside(await fs.realpath(source), directory)) throw new Error('默认保存位置位于源项目中，请到 设置 → 通用 → 项目保存位置 更换')
  await fs.mkdir(directory, { recursive: true })
  const name = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(folder) ? `project-${folder}` : folder
  for (let index = 1; index <= 1000; index++) {
    const target = path.join(directory, index === 1 ? name : `${name}-${index}`)
    if (isProtectedApplicationDirectory(target) || containsProtectedApplicationDirectory(target)) continue
    try {
      await fs.mkdir(target)
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('同名项目过多，请到 设置 → 通用 → 项目保存位置 更换')
}

export async function copyProjectDirectory(source: string, target: string, signal?: AbortSignal, concurrency: 1 | 4 = 1): Promise<void> {
  // The destination root is reserved already. Some Electron Node versions
  // reject an existing destination even when copying a directory into it.
  const entries = (await fs.readdir(source)).values()
  let failed = false
  async function copyEntry(name: string): Promise<void> {
    signal?.throwIfAborted()
    await fs.cp(path.join(source, name), path.join(target, name), {
      recursive: true, preserveTimestamps: true, force: false, errorOnExist: true, verbatimSymlinks: true,
      filter: async (entry) => {
        signal?.throwIfAborted()
        if (!(await fs.lstat(entry)).isSymbolicLink()) return true
        const link = await fs.readlink(entry)
        const resolved = await fs.realpath(entry).catch(() => null)
        if (path.isAbsolute(link) || !resolved || !inside(source, resolved) || !inside(source, path.resolve(path.dirname(entry), link))) {
          throw new Error(`项目包含无法随目录复制的链接：${path.relative(source, entry)}`)
        }
        return true
      }
    })
  }
  async function copyNext(): Promise<void> {
    try {
      while (!failed) {
        const entry = entries.next()
        if (entry.done) break
        await copyEntry(entry.value)
      }
    } catch (error) {
      failed = true
      throw error
    }
  }
  // Let in-flight writes finish before the caller removes a failed destination.
  const results = await Promise.allSettled(Array.from({ length: concurrency }, copyNext))
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

/** Copy path-keyed application data that may not yet have a project-local replica. */
export async function copyProjectData(source: string, target: string, rollback: string[]): Promise<void> {
  if (await fs.lstat(target).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return false
  })) throw new Error('新位置已有关联的项目数据，请更换保存位置')
  const exists = await fs.lstat(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!exists) return
  rollback.push(target)
  await fs.cp(source, target, { recursive: true, force: false, errorOnExist: true })
}

export type ProjectDataEndpoint = string | { backupDirectory: string }

export function projectDataPath(endpoint: ProjectDataEndpoint, portableName: string, local: (projectPath: string) => string): string {
  return typeof endpoint === 'string' ? local(endpoint) : path.join(endpoint.backupDirectory, portableName)
}
