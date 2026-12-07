import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { LinkError, writeLinkFile } from './linkApi'
import { compareProjectVersions, projectVersion, type ProjectBundle, type ProjectExclusion } from './linkProjectFiles'

async function ensureParents(root: string, relative: string): Promise<void> {
  let current = root
  for (const part of relative.split('/').slice(0, -1)) {
    current = path.join(current, part)
    const info = await fs.lstat(current).catch(error => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (info?.isDirectory() && !info.isSymbolicLink()) continue
    if (info) throw new LinkError('CONFLICT', '工程目录结构已变化，请安装为副本')
    await fs.mkdir(current)
  }
}

/** Apply only a verified fast-forward. The old bytes survive in a recovery folder. */
export async function applyLinkBundle(projectRoot: string, stage: string, bundle: ProjectBundle, signal: AbortSignal, exclude?: ProjectExclusion): Promise<string> {
  const root = await fs.realpath(projectRoot)
  const before = await projectVersion(root, signal, false, exclude)
  if (!bundle.baseRevision || before.revision !== bundle.baseRevision) throw new LinkError('REVISION_MISMATCH', '原工程已修改，请将接收版本安装为副本')
  if ((await projectVersion(stage, signal, true)).revision !== bundle.revision) throw new LinkError('INVALID_BUNDLE', '本机暂存内容已变化，请重新接收')
  const changes = compareProjectVersions(before, bundle)
  const removed = new Set(changes.filter(file => file.before && !file.after).map(file => file.path))
  const changed = new Set(changes.filter(file => file.after).map(file => file.path))
  const incoming = bundle.files.filter(file => changed.has(file.path))
  const removedParents = new Set([...removed].flatMap(file => file.split('/').slice(0, -1).map((_part, index, parts) => parts.slice(0, index + 1).join('/'))))
  for (const file of incoming) {
    const parts = file.path.split('/')
    if (parts.some((_part, index) => removed.has(parts.slice(0, index).join('/'))) ||
        removedParents.has(file.path)) throw new LinkError('CONFLICT', '文件与目录结构发生互换，请安装为副本')
  }
  const location = path.dirname(root)
  const space = await fs.statfs(location)
  if (space.bavail * space.bsize < incoming.reduce((sum, file) => sum + file.sizeBytes, 0) + 8 * 1024 ** 2) {
    throw new LinkError('DISK_FULL', '没有足够空间保留恢复点')
  }
  const recovery = await fs.mkdtemp(path.join(location, '.modmind-link-recovery-'))
  const oldFiles = path.join(recovery, 'before')
  const newFiles = path.join(recovery, 'after')
  await fs.mkdir(oldFiles)
  await fs.mkdir(newFiles)
  const journal = path.join(recovery, 'restore.json')
  const state = { project: root, baseRevision: bundle.baseRevision, resultRevision: bundle.revision, changes }
  const publishState = (status: string) => writeLinkFile(journal, JSON.stringify({ ...state, status }, null, 2))
  await publishState('preparing')
  for (const file of incoming) {
    signal.throwIfAborted()
    await ensureParents(newFiles, file.path)
    await fs.copyFile(path.join(stage, file.path), path.join(newFiles, file.path))
  }
  if ((await projectVersion(root, signal, false, exclude)).revision !== before.revision) throw new LinkError('REVISION_MISMATCH', '应用前原工程已变化')
  await publishState('applying')
  const saved: string[] = []
  const installed: string[] = []
  try {
    for (const change of changes) {
      signal.throwIfAborted()
      await ensureParents(root, change.path)
      if (change.before) {
        await ensureParents(oldFiles, change.path)
        await fs.rename(path.join(root, change.path), path.join(oldFiles, change.path))
        saved.push(change.path)
      }
      if (change.after) {
        await fs.link(path.join(newFiles, change.path), path.join(root, change.path))
        installed.push(change.path)
      }
    }
    if ((await projectVersion(root, signal, false, exclude)).revision !== bundle.revision) throw new LinkError('PROJECT_CHANGED', '写入后工程校验失败')
    await publishState('applied')
  } catch (error) {
    let rollbackFailed = false
    for (const file of installed.reverse()) {
      try {
        const target = await fs.lstat(path.join(root, file))
        const staged = await fs.lstat(path.join(newFiles, file))
        if (target.ino !== staged.ino || target.dev !== staged.dev || target.mtimeMs !== staged.mtimeMs) { rollbackFailed = true; continue }
        await fs.unlink(path.join(root, file))
      } catch { rollbackFailed = true }
    }
    for (const file of saved.reverse()) {
      try { await fs.link(path.join(oldFiles, file), path.join(root, file)) } catch { rollbackFailed = true }
    }
    await publishState(rollbackFailed ? 'restore-required' : 'rolled-back').catch(() => undefined)
    if (rollbackFailed) throw new LinkError('RESTORE_REQUIRED', '有文件需要手动恢复，恢复点已保留：' + recovery)
    throw error
  }
  // Unlink staging names. Installed files keep their own hard-link name.
  await fs.rm(newFiles, { recursive: true, force: true }).catch(() => undefined)
  return recovery
}
