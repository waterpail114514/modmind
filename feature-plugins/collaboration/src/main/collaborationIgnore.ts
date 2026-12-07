import { promises as fs } from 'node:fs'
import path from 'node:path'
import ignore from 'ignore'
import { LinkError, sha256 } from '../../../../src/main/linkApi'
import { PROJECT_MANIFEST, projectVersion, type LinkFile, type ProjectExclusion } from '../../../../src/main/linkProjectFiles'

export const COLLAB_IGNORE = '.collabignore'
export const IGNORE_LIMIT = 64 * 1024
const protectedPath = (name: string) => name === COLLAB_IGNORE || name === PROJECT_MANIFEST
const invalid = () => new LinkError('INVALID_COLLAB_IGNORE', '.collabignore 需要是 64 KiB 以内的 UTF-8 文本文件')

export function rulesFrom(bytes: Buffer): ProjectExclusion {
  if (bytes.length > IGNORE_LIMIT || bytes.includes(0)) throw invalid()
  let source: string
  try { source = new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { throw invalid() }
  const rules = ignore({ ignorecase: false }).add(source)
  return (relative, directory) => !protectedPath(relative) && rules.ignores(directory ? relative + '/' : relative)
}

export async function localRules(root: string) {
  const file = path.join(root, COLLAB_IGNORE)
  const info = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return undefined })
  if (!info) return undefined
  if (!info.isFile() || info.size > IGNORE_LIMIT) throw invalid()
  const handle = await fs.open(file, 'r')
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size) throw invalid()
    const buffer = Buffer.alloc(info.size + 1)
    let length = 0
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, length)
      if (!read.bytesRead) break
      length += read.bytesRead
    }
    if (length !== info.size) throw invalid()
    const bytes = buffer.subarray(0, length)
    return { exclude: rulesFrom(bytes), hash: sha256(bytes) }
  } finally { await handle.close() }
}

export async function uploadVersion(root: string, signal: AbortSignal) {
  const rules = await localRules(root)
  const version = await projectVersion(root, signal, false, rules?.exclude)
  if (version.files.find(file => file.path === COLLAB_IGNORE)?.sha256 !== rules?.hash) throw new LinkError('PROJECT_CHANGED', '.collabignore 已修改，请重新提交')
  return version
}

// A pull installs the explicit cloud manifest. Keep ignored local extras out of its deletion list.
export function syncExclusion(files: LinkFile[], local?: ProjectExclusion, incoming?: ProjectExclusion): ProjectExclusion | undefined {
  if (!local && !incoming) return undefined
  const tracked = new Set<string>()
  for (const file of files) {
    let name = file.path
    while (!tracked.has(name)) {
      tracked.add(name)
      const slash = name.lastIndexOf('/')
      if (slash < 0) break
      name = name.slice(0, slash)
    }
  }
  return (name, directory) => !tracked.has(name) && Boolean(local?.(name, directory) || incoming?.(name, directory))
}
