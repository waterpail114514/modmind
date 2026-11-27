import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { detectInstalledServerRuntime, installServerRuntime, type ServerRuntimeInstallOptions, type ServerRuntimeResult } from './serverPackService'
import { tryWithToolInstallLock, withToolInstallLock } from '../../../../src/main/managedToolInstall'
import { forgeInstallerVersion } from '../../../../src/main/forgeInstallerVersion'
import { neoForgeArtifactVersion } from '../../../../src/main/minecraftLoaderVersion'
import type { ProjectInfo } from '../../../../src/shared/types'

/** Share only the fixed-version runtime, never mods, worlds or session configuration. */
export async function installFixtureRuntime(cacheRoot: string, options: ServerRuntimeInstallOptions, project: ProjectInfo, configureFixtureLaunch = true): Promise<ServerRuntimeResult> {
  options.signal?.throwIfAborted()
  const version = project.loaderVersion?.trim()
  const normalized = !version ? version : project.loader === 'forge' ? forgeInstallerVersion(project.minecraftVersion, version)
    : project.loader === 'neoforge' ? neoForgeArtifactVersion(project.minecraftVersion, version) : version
  const key = createHash('sha256').update(JSON.stringify([project.minecraftVersion, project.loader, normalized, process.platform, process.arch])).digest('hex')
  await fs.mkdir(cacheRoot, { recursive: true })
  const root = path.join(cacheRoot, key)
  await withToolInstallLock(root, options.signal, async () => {
    const existing = await detectInstalledServerRuntime(root, project, options.javaPath)
    if (!existing) {
      const staging = `${root}.staging-${randomUUID()}`
      await fs.mkdir(staging)
      try {
        await installServerRuntime({ ...options, serverPack: { ...options.serverPack, root: staging } }, project)
        options.signal?.throwIfAborted()
        await fs.rm(root, { recursive: true, force: true })
        await fs.rename(staging, root)
      } finally { await fs.rm(staging, { recursive: true, force: true }) }
    }
    const entries = await fs.readdir(root, { withFileTypes: true })
    const marker = '.modmind-server-runtime.json'
    for (const entry of entries.sort((a, b) => Number(a.name === marker) - Number(b.name === marker))) {
      options.signal?.throwIfAborted()
      if (!['libraries', 'server.jar', 'quilt-server-launch.jar', 'run.bat', 'run.sh', 'user_jvm_args.txt', '.modmind-server-runtime.json'].includes(entry.name)
        && !/^(?:minecraft_server|forge|fabric|quilt|neoforge).*\.jar$/.test(entry.name)) continue
      if (entry.isSymbolicLink()) throw new Error('服务端运行时缓存包含符号链接')
      await fs.cp(path.join(root, entry.name), path.join(options.serverPack.root, entry.name), { recursive: true, filter: async source => {
        options.signal?.throwIfAborted()
        if ((await fs.lstat(source)).isSymbolicLink()) throw new Error('服务端运行时缓存包含符号链接')
        return true
      } })
    }
    await fs.utimes(root, new Date(), new Date())
  })
  const caches = await Promise.all((await fs.readdir(cacheRoot, { withFileTypes: true })).filter(entry => entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name)).map(async entry => ({ name: entry.name, time: await fs.stat(path.join(cacheRoot, entry.name)).then(stat => stat.mtimeMs).catch(() => 0) })))
  caches.sort((a, b) => b.time - a.time)
  for (const entry of caches.slice(4)) await tryPruneServerRuntime(path.join(cacheRoot, entry.name))
  const runtime = await installServerRuntime(options, project)
  if (configureFixtureLaunch && (project.loader === 'forge' || project.loader === 'neoforge')) {
    const script = path.join(options.serverPack.root, process.platform === 'win32' ? 'run.bat' : 'run.sh')
    const content = await fs.readFile(script, 'utf8').catch(() => '')
    const argumentFile = content.match(/@(libraries\/[0-9A-Za-z_./+-]+\/(?:win|unix)_args\.txt)/)?.[1]
    if (argumentFile) {
      const file = path.resolve(options.serverPack.root, argumentFile)
      if (!file.startsWith(`${path.resolve(options.serverPack.root)}${path.sep}`) || !(await fs.stat(file)).isFile()) throw new Error('生成的服务端参数文件无效')
      // Invoke Java directly: Forge's Windows launcher pauses even after a clean shutdown.
      return { ...runtime, javaPath: options.javaPath, launchCommand: [options.javaPath, '-Xms512M', '-Xmx2G', `@${argumentFile}`, 'nogui'], windowsVerbatimArguments: false }
    }
  }
  return { ...runtime, javaPath: options.javaPath }
}

async function tryPruneServerRuntime(directory: string): Promise<void> {
  await tryWithToolInstallLock(directory, async () => { await fs.rm(directory, { recursive: true, force: true }) })
}

export async function installCachedServerRuntime(cacheRoot: string | undefined, options: ServerRuntimeInstallOptions, project: ProjectInfo): Promise<ServerRuntimeResult> {
  if (!cacheRoot || !project.loaderVersion?.trim()) return installServerRuntime(options, project)
  options.signal?.throwIfAborted()
  if (!(await fs.stat(options.javaPath).then(stat => stat.isFile()).catch(() => false))) throw new Error('a valid Java executable is required')
  return await detectInstalledServerRuntime(options.serverPack.root, project, options.javaPath) ?? installFixtureRuntime(cacheRoot, options, project, false)
}
