import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { assertContentTarget, installContentTransaction } from '../../../../src/main/contentInstallTransaction'
import { safeModJarFileName } from '../../../../src/main/modpackFilename'
import { hashModpackFile, lockedModFromFile, matchesLockedMod, readModpackLock, upsertLockedMod, writeModpackLock, MODPACK_LOCK_FILE } from '../../../../src/main/modpackLockService'
import { modpackModsRoot } from '../../../../src/main/modpackPaths'
import { addModpackFiles, readModpackManifest, writeModpackManifest } from '../../../../src/main/modpackService'
import type { ModFile, ModProviderRegistry } from '../../../../src/main/modProviderService'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { isJavaLoader } from '../../../../src/shared/projectPlatform'
import type { ProjectInfo } from '../../../../src/shared/types'

const activeInstalls = new Set<string>()

export async function installProviderFile(registry: ModProviderRegistry, project: ProjectInfo, provider: ModFile['provider'], projectId: string, versionId: string) {
  const { minecraftVersion, loader } = project
  if (project.kind !== 'modpack' || !isJavaLoader(loader)) throw new Error('只有 Java 整合包支持第三方 Mod 下载')
  const root = path.resolve(project.path)
  const key = JSON.stringify([process.platform === 'win32' ? root.toLowerCase() : root, provider, projectId])
  if (activeInstalls.has(key)) throw new Error('该模组正在下载，请等当前版本完成')
  activeInstalls.add(key)
  const staging = path.join(root, project.toolDataDirectory ?? '.modmind', 'provider-downloads', randomUUID())
  let ownsStaging = false
  try {
    const files = await registry.versions(provider, projectId, { minecraftVersion, loader })
    const file = files.find(candidate => candidate.versionId === versionId)
    if (!file) throw new Error('该 Mod 版本已不可用，请选择其他版本')
    const fileName = safeModJarFileName(file.filename)
    await assertContentTarget(root, staging)
    await fs.mkdir(staging, { recursive: true })
    ownsStaging = true
    const result = await registry.install(file, path.join(staging, fileName))
    return await withProjectMutation(root, async () => {
      const previousManifest = await readModpackManifest(project)
      const previousLock = await readModpackLock(project)
      const modsRoot = modpackModsRoot(project, previousManifest)
      await assertContentTarget(root, modsRoot)
      const names = await fs.readdir(modsRoot).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return []
        throw error
      })
      const sameNames = names.filter(name => name.toLowerCase() === fileName.toLowerCase())
      const targetName = sameNames[0] ?? previousLock.mods.find(mod => mod.fileName.toLowerCase() === fileName.toLowerCase())?.fileName ?? fileName
      const target = path.join(modsRoot, targetName)
      const sameMod = previousLock.mods.some(mod => mod.fileName.toLowerCase() === fileName.toLowerCase() && matchesLockedMod(mod, { provider, projectId }))
      if (sameNames.length > 1 || sameNames.length === 1 && !sameMod && (await hashModpackFile(project, target)).sha256 !== result.sha256) {
        throw new Error(`整合包已有不同内容的同名文件 ${targetName}，请先在模组列表中处理`)
      }
      const incoming = lockedModFromFile(file, result, targetName)
      upsertLockedMod(previousLock.mods, incoming)
      const lockPath = path.join(root, MODPACK_LOCK_FILE)
      await assertContentTarget(root, lockPath)
      const previousLockBytes = await fs.readFile(lockPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      return installContentTransaction(root, [{ source: result.path, destination: target }], async () => {
        try {
          const manifest = await addModpackFiles(project, [target])
          const lock = await readModpackLock(project)
          await writeModpackLock(project, { ...lock, mods: upsertLockedMod(lock.mods, incoming) })
          return manifest
        } catch (error) {
          const restored = await Promise.allSettled([
            writeModpackManifest(project, previousManifest),
            previousLockBytes === null ? fs.rm(lockPath, { force: true }) : fs.writeFile(lockPath, previousLockBytes)
          ])
          const failures = restored.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
          if (failures.length) throw new AggregateError([error, ...failures], '安装中断，整合包清单恢复失败')
          throw error
        }
      })
    })
  } finally {
    activeInstalls.delete(key)
    if (ownsStaging) await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}
