import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { ModpackDependencyReport } from '../../../../src/shared/modpackDependencies'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { isSafeModJarFileName } from '../../../../src/main/modpackFilename'
import { readModpackManifest, writeModpackManifest } from '../../../../src/main/modpackService'
import { modpackModsRoot } from '../../../../src/main/modpackPaths'
import { lockedModFromFile, lockedModIdentities, mergeLockedMods, readModpackLock, writeModpackLock, MODPACK_LOCK_FILE, type LockedMod } from '../../../../src/main/modpackLockService'
import type { ModFile, ModProviderRegistry } from '../../../../src/main/modProviderService'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { applyModpackPlan, planMods, type ModpackPlan, type PlannedMod } from './modpackPlanner'

const scans = new Map<string, { root: string; expires: number; snapshot: string; plan: ModpackPlan; mods: LockedMod[]; report: ModpackDependencyReport }>()
const key = (project: ProjectInfo): string => process.platform === 'win32' ? path.resolve(project.path).toLowerCase() : path.resolve(project.path)

async function listInventory(project: ProjectInfo, signal?: AbortSignal) {
  if (project.kind !== 'modpack' || !['fabric', 'quilt', 'forge', 'neoforge'].includes(project.loader)) throw new Error('请选择 Java 整合包项目')
  const manifest = await readModpackManifest(project)
  const directory = modpackModsRoot(project, manifest)
  await assertContentTarget(project.path, path.join(directory, '.dependency-scan'))
  const entries = await fs.readdir(directory, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return []; throw error })
  const files: Array<{ name: string; file: string; signature: string }> = []
  const jars = entries.filter(entry => isSafeModJarFileName(entry.name)).sort((a, b) => a.name.localeCompare(b.name))
  for (let offset = 0; offset < jars.length; offset += 8) {
    signal?.throwIfAborted()
    files.push(...await Promise.all(jars.slice(offset, offset + 8).map(async entry => {
      if (!entry.isFile()) throw new Error('模组必须是项目内的普通文件：' + entry.name)
      const file = path.join(directory, entry.name)
      await assertContentTarget(project.path, file)
      const stat = await fs.lstat(file)
      if (!stat.isFile()) throw new Error('模组必须是项目内的普通文件：' + entry.name)
      return { name: entry.name, file, signature: [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':') }
    })))
  }
  await assertContentTarget(project.path, path.join(project.path, MODPACK_LOCK_FILE))
  const lockBytes = await fs.readFile(path.join(project.path, MODPACK_LOCK_FILE), 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error })
  const stamp = createHash('sha256').update(JSON.stringify([project.minecraftVersion, project.loader, directory, files, lockBytes])).digest('hex')
  return { files, lockBytes, stamp }
}

async function inventory(project: ProjectInfo, signal?: AbortSignal) {
  const local = await listInventory(project, signal)
  const files: Array<(typeof local.files)[number] & { sha1: string; sha256: string; size: number }> = []
  for (let offset = 0; offset < local.files.length; offset += 4) {
    files.push(...await Promise.all(local.files.slice(offset, offset + 4).map(async entry => {
      const sha1 = createHash('sha1'), sha256 = createHash('sha256')
      let size = 0
      for await (const chunk of createReadStream(entry.file)) { signal?.throwIfAborted(); sha1.update(chunk); sha256.update(chunk); size += chunk.length }
      signal?.throwIfAborted()
      return { ...entry, sha1: sha1.digest('hex'), sha256: sha256.digest('hex'), size }
    })))
  }
  const snapshot = createHash('sha256').update(JSON.stringify([local.stamp, files])).digest('hex')
  return { ...local, files, snapshot }
}

/** Read local bytes and exact platform versions; installed files only seed resolution. */
export async function scanModpackDependencies(registry: ModProviderRegistry, project: ProjectInfo, signal?: AbortSignal): Promise<ModpackDependencyReport> {
  const initial = await inventory(project, signal)
  const lock = await readModpackLock(project)
  const installed: PlannedMod[] = []
  const mods: LockedMod[] = []
  const unresolved: ModpackDependencyReport['unresolved'] = []
  const conflicts: string[] = []
  const warnings: string[] = []
  const query = { minecraftVersion: project.minecraftVersion, loader: project.loader as 'fabric' | 'quilt' | 'forge' | 'neoforge' }
  const seed = (file: ModFile, name: string): void => {
    installed.push({ request: name, candidate: { provider: file.provider, projectId: file.projectId, slug: file.projectId, name, summary: '', projectUrl: '', clientSide: 'unknown', serverSide: 'unknown', downloads: 0 }, selected: file })
  }
  const locksByFile = new Map(lock.mods.map(mod => [mod.fileName.toLowerCase(), mod]))
  async function resolveLocal(local: (typeof initial.files)[number]) {
    signal?.throwIfAborted()
    const locked = locksByFile.get(local.name.toLowerCase())
    if (locked && locked.sha256 === local.sha256 && locked.size === local.size) {
      mods.push(locked)
      for (const identity of lockedModIdentities(locked)) {
        if (identity.provider === 'mcmod') continue
        try {
          const versions = await registry.versions(identity.provider, identity.projectId, query)
          const file = versions.find(version => version.versionId === identity.versionId)
          if (!file) throw new Error('平台未返回已安装版本的兼容信息')
          seed(file, local.name)
        } catch (error) {
          unresolved.push({ fileName: local.name, reason: error instanceof Error ? error.message : String(error) })
          // Preserve the installed identity so a dependency never upgrades this file.
          seed({ ...identity, provider: identity.provider, filename: local.name, primary: true, side: locked.side, sources: [], dependencies: locked.dependencies }, local.name)
        }
      }
      if (locked.provider === 'mcmod' && !locked.aliases?.length) unresolved.push({ fileName: local.name, reason: '此文件需要手动核对前置，可在模组下载中查找' })
      return
    }
    const matches = await registry.identify(local.file, { sha1: local.sha1 }, query)
    signal?.throwIfAborted()
    if (!matches.length) {
      unresolved.push({ fileName: local.name, reason: '暂未识别平台版本，请检查网络，或手动核对私人及定制模组的前置' })
      if (locked) conflicts.push(`${local.name} 已变化，请重新安装或核对模组锁后再补齐前置`)
      return
    }
    for (const match of matches) {
      seed(match.file, local.name)
      mods.push(lockedModFromFile(match.file, local, local.name))
    }
  }
  for (let offset = 0; offset < initial.files.length; offset += 4) {
    await Promise.all(initial.files.slice(offset, offset + 4).map(resolveLocal))
  }
  installed.sort((left, right) => left.request.localeCompare(right.request) || left.selected!.provider.localeCompare(right.selected!.provider))
  mods.sort((left, right) => left.fileName.localeCompare(right.fileName) || left.provider.localeCompare(right.provider))
  unresolved.sort((left, right) => left.fileName.localeCompare(right.fileName))
  conflicts.sort()
  let merged: LockedMod[] = []
  try { merged = mergeLockedMods(mods) } catch (error) { conflicts.push(error instanceof Error ? error.message : String(error)) }
  const plan = await planMods(registry, project, { required: [] }, undefined, signal, installed)
  for (const entry of plan.dependencies ?? []) {
    if (entry.selected && initial.files.some(file => file.name.toLowerCase() === entry.selected!.filename.toLowerCase())) conflicts.push(`${entry.selected.filename} 与现有文件重名，请先核对该文件`)
  }
  plan.conflicts.push(...conflicts)
  plan.success = plan.success && !conflicts.length
  if ((await listInventory(project, signal)).stamp !== initial.stamp) throw new Error('模组在检查期间发生变化，请重新检查前置')
  const missing = (plan.dependencies ?? []).flatMap(entry => entry.selected ? [{ name: entry.request, parent: entry.parent, fileName: entry.selected.filename, provider: entry.selected.provider, version: entry.selected.versionName }] : [])
  for (const entry of plan.dependencies ?? []) if (!entry.selected) unresolved.push({ fileName: entry.parent ?? '', reason: `${entry.request}：${entry.reason ?? '未找到兼容前置'}` })
  warnings.push(...plan.warnings)
  const report: ModpackDependencyReport = { dependencyScanId: randomUUID(), status: !plan.success ? 'blocked' : missing.length ? 'ready' : unresolved.length ? 'blocked' : 'complete', scanned: initial.files.length, identified: merged.length, missing, unresolved, conflicts: [...new Set(plan.conflicts)], warnings, installed: [], canInstall: plan.success && missing.length > 0 }
  const now = Date.now()
  for (const [id, scan] of scans) if (scan.expires <= now || scan.root === key(project)) scans.delete(id)
  while (scans.size >= 16) scans.delete(scans.keys().next().value!)
  scans.set(report.dependencyScanId, { root: key(project), expires: now + 10 * 60_000, snapshot: initial.snapshot, plan, mods: merged, report })
  return report
}

/** Only an unmodified, project-bound server-side scan can supply download URLs. */
export async function installModpackDependencies(registry: ModProviderRegistry, project: ProjectInfo, input: Record<string, unknown>, signal?: AbortSignal): Promise<ModpackDependencyReport> {
  if (Object.keys(input).some(name => name !== 'dependencyScanId') || typeof input.dependencyScanId !== 'string') throw new Error('补齐前置仅接受检查结果编号，请重新检查')
  return withProjectMutation(project.path, async () => {
    signal?.throwIfAborted()
    const scan = scans.get(input.dependencyScanId as string)
    if (!scan || scan.root !== key(project) || scan.expires <= Date.now()) throw new Error('前置检查已过期或属于其他项目，请重新检查')
    if (!scan.report.canInstall) throw new Error('请先处理前置检查中的冲突')
    const current = await inventory(project, signal)
    if (scan.snapshot !== current.snapshot) throw new Error('模组或锁定清单已变化，请重新检查前置')
    const lock = await readModpackLock(project)
    const originalManifest = await readModpackManifest(project)
    // Register exact local fingerprints so the common install transaction can audit them.
    try {
      await writeModpackManifest(project, { ...originalManifest, mods: current.files.map(file => ({ fileName: file.name, sha256: file.sha256, size: file.size, addedAt: originalManifest.mods.find(mod => mod.fileName === file.name)?.addedAt ?? new Date().toISOString() })) })
      await writeModpackLock(project, { ...lock, mods: scan.mods })
      const result = await applyModpackPlan(registry, project, scan.plan, signal)
      scans.delete(input.dependencyScanId as string)
      return { ...scan.report, status: scan.report.unresolved.length ? 'blocked' : 'complete', missing: [], installed: result.installed, canInstall: false }
    } catch (error) {
      await writeModpackManifest(project, originalManifest)
      if (current.lockBytes === null) await fs.rm(path.join(project.path, MODPACK_LOCK_FILE), { force: true })
      else await fs.writeFile(path.join(project.path, MODPACK_LOCK_FILE), current.lockBytes)
      throw error
    }
  })
}
