import { constants, createReadStream, createWriteStream, promises as fs, type Stats } from 'node:fs'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

type Stamp = Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'ino' | 'dev'>
interface Entry { name: string; size: number; link: boolean }
interface Watched { name: string; stamp: Stamp; directory: boolean }
export interface AdoptionInventory {
  root: string
  files: Entry[]
  directories: string[]
  watched: Watched[]
  bytes: number
}

const importantFile = /^(?:(?:build|settings|stonecutter)\.gradle(?:\.kts)?|(?:gradle|build|version)\.properties|libs\.versions\.toml|stonecutter\.properties\.toml|\.build-target-props\.json|pom\.xml|fabric\.mod\.json|quilt\.mod\.json|(?:neoforge\.)?mods\.toml|mcmod\.info|(?:paper-)?plugin\.yml|velocity-plugin\.json|modmind\.project\.json)$/i
const changed = () => new Error('接管期间源文件有变化，请重新选择项目后重试')
const stampOf = ({size, mtimeMs, ctimeMs, ino, dev}: Stats): Stamp => ({size, mtimeMs, ctimeMs, ino, dev})
const same = (a: Stamp, b: Stamp) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino && a.dev === b.dev

async function inBatches<T>(items: T[], signal: AbortSignal | undefined, visit: (item: T) => Promise<void>) {
  let cursor = 0, failed = false
  const worker = async () => {
    try {
      while (!failed && cursor < items.length) {
        signal?.throwIfAborted()
        await visit(items[cursor++])
      }
    } catch (error) { failed = true; throw error }
  }
  const results = await Promise.allSettled(Array.from({length: Math.min(8, items.length)}, worker))
  for (const result of results) if (result.status === 'rejected') throw result.reason
}

async function scan(plan: AdoptionInventory, roots: string[], signal?: AbortSignal) {
  let level = roots
  while (level.length) {
    const next: string[] = []
    const leaves: string[] = []
    await inBatches(level, signal, async name => {
      const absolute = path.join(plan.root, name)
      const stat = await fs.lstat(absolute)
      if (!stat.isDirectory() || path.relative(absolute, await fs.realpath(absolute)) !== '') throw changed()
      plan.directories.push(name)
      plan.watched.push({name, stamp:stampOf(stat), directory:true})
      for (const entry of await fs.readdir(absolute, {withFileTypes:true})) {
        const relative = path.join(name, entry.name)
        if (entry.isDirectory()) next.push(relative)
        else leaves.push(relative)
      }
    })
    await inBatches(leaves, signal, async name => {
      const stat = await fs.lstat(path.join(plan.root, name))
      const link = stat.isSymbolicLink()
      if (!link && !stat.isFile()) throw new Error('不支持复制此文件类型：' + name)
      const size = link ? 0 : stat.size
      plan.files.push({name, size, link})
      plan.bytes += size
      if (link || importantFile.test(path.basename(name))) plan.watched.push({name, stamp:stampOf(stat), directory:false})
    })
    level = next
  }
}

export async function buildAdoptionInventory(root: string, signal?: AbortSignal) {
  const plan: AdoptionInventory = {root:await fs.realpath(root), files:[], directories:[], watched:[], bytes:0}
  await scan(plan, [''], signal)
  return plan
}

export async function inventoryIsCurrent(plan: AdoptionInventory, signal?: AbortSignal) {
  let fresh = true
  await inBatches(plan.watched, signal, async item => {
    if (!fresh) return
    try {
      const stat = await fs.lstat(path.join(plan.root, item.name))
      if (item.directory !== stat.isDirectory() || !same(item.stamp, stat)) fresh = false
    } catch (error) {
      if (!['ENOENT','ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
      fresh = false
    }
  })
  return fresh
}

export interface CopyCounts { files: number; totalFiles: number; bytes: number; totalBytes: number }
export async function copyAdoptionInventory(plan: AdoptionInventory, target: string, signal: AbortSignal, report: (value: CopyCounts) => void) {
  const counts = {files:0, totalFiles:plan.files.length, bytes:0, totalBytes:plan.bytes}
  let lastUpdate = 0
  function progress(force = false) {
    const now = Date.now()
    if (force || now - lastUpdate >= 100) { report({...counts}); lastUpdate = now }
  }
  progress(true)
  // No links are created before the destination directory tree is established.
  await inBatches(plan.directories.filter(Boolean), signal, async name => {
    await fs.mkdir(path.join(target, name), {recursive:true})
  })
  function inside(parent: string, child: string) {
    const relative = path.relative(parent, child)
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
  }
  await inBatches(plan.files, signal, async entry => {
    const src = path.join(plan.root, entry.name), dest = path.join(target, entry.name)
    const parent = path.dirname(src)
    if (path.relative(parent, await fs.realpath(parent)) !== '') throw changed()
    const stat = await fs.lstat(src)
    if (entry.link) {
      if (!stat.isSymbolicLink()) throw changed()
      const link = await fs.readlink(src)
      const resolved = await fs.realpath(src)
      if (path.isAbsolute(link) || !inside(plan.root, resolved) || !inside(plan.root, path.resolve(parent, link))) throw new Error('项目包含无法随目录复制的链接：' + entry.name)
      await fs.cp(src, dest, {verbatimSymlinks:true, force:false, errorOnExist:true})
    } else {
      if (!stat.isFile()) throw changed()
      counts.totalBytes += stat.size - entry.size
      if (stat.size >= 4 * 1024 * 1024) {
        const reader = createReadStream(src)
        reader.on('data', chunk => { counts.bytes += chunk.length; progress() })
        await pipeline(reader, createWriteStream(dest, {flags:'wx', mode:stat.mode}), {signal})
      } else {
        await fs.copyFile(src, dest, constants.COPYFILE_EXCL)
        counts.bytes += stat.size
      }
      if (!same(stat, await fs.lstat(src))) throw changed()
      await fs.utimes(dest, stat.atime, stat.mtime)
    }
    counts.files++
    progress()
  })
  signal.throwIfAborted()
  if (!await inventoryIsCurrent(plan, signal)) throw changed()
  progress(true)
}
