import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../../../../src/shared/types'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { isSafeModJarFileName } from '../../../../src/main/modpackFilename'

const modpackSyncReceipt = 'modmind-pack-sync.json'
const excludedModpackPaths = new Set([
  modpackSyncReceipt, '.modmind-game-control', 'runtime.json', 'options.txt', 'servers.dat', 'session.lock',
  'saves', 'logs', 'crash-reports', 'screenshots', 'launcher-console.log', 'last-clean-exit'
])
const invalidOverrideSegment = /[\\:*?"<>|\x00-\x1f]|[. ]$|^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

async function copySyncedModpack(projectRoot: string, source: string, directory: string, signal: AbortSignal): Promise<void> {
  const sourceReceipt = path.join(source, modpackSyncReceipt)
  const targetReceipt = path.join(directory, modpackSyncReceipt)
  await assertContentTarget(projectRoot, sourceReceipt)
  await assertContentTarget(projectRoot, targetReceipt)
  const receiptText = await fs.readFile(sourceReceipt, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    throw new Error('整合包同步未生成 modmind-pack-sync.json，无法准备隔离测试实例')
  })
  const receipt = JSON.parse(receiptText) as { files?: unknown; overrides?: unknown } | null
  if (!receipt || !Array.isArray(receipt.files) || !receipt.files.every(isSafeModJarFileName) || !Array.isArray(receipt.overrides)) {
    throw new Error('整合包同步清单无效，无法准备隔离测试实例')
  }

  const files = new Set(receipt.files.map(name => 'mods/' + name))
  for (const relative of receipt.overrides) {
    if (typeof relative !== 'string') throw new Error('整合包同步清单包含无效的客户端覆盖路径')
    const segments = relative.split('/')
    if (segments.some(part => !part || invalidOverrideSegment.test(part))) {
      throw new Error('整合包同步清单包含无效的客户端覆盖路径')
    }
    if (!excludedModpackPaths.has(segments[0].toLowerCase())) files.add(relative)
  }

  for (const relative of files) {
    signal.throwIfAborted()
    const from = path.join(source, relative)
    const to = path.join(directory, relative)
    await assertContentTarget(source, from)
    await assertContentTarget(directory, to)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await fs.copyFile(from, to).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      throw new Error('整合包同步实例缺少文件：' + relative)
    })
  }
  signal.throwIfAborted()
  await fs.mkdir(directory, { recursive: true })
  await fs.writeFile(targetReceipt, receiptText, { flag: 'wx' })
}

export async function copyNativeTestInstance(source: string, destination: string): Promise<void> {
  await fs.mkdir(destination, { recursive: true })
  const metadata = path.join(source, 'runtime.json')
  if (await fs.lstat(metadata).then(stat => stat.isFile() && !stat.isSymbolicLink()).catch(() => false)) await fs.copyFile(metadata, path.join(destination, 'runtime.json'))
  for (const name of ['mods', 'config', 'defaultconfigs', 'resourcepacks', 'kubejs', 'scripts']) {
    const from = path.join(source, name)
    const stat = await fs.lstat(from).catch(() => null)
    if (!stat?.isDirectory() || stat.isSymbolicLink()) continue
    await fs.cp(from, path.join(destination, name), { recursive: true, filter: async file => !(await fs.lstat(file)).isSymbolicLink() })
  }
}

export async function copySyncedTestInstance(project: ProjectInfo, source: string, destination: string, signal: AbortSignal): Promise<void> {
  if (project.kind === 'modpack') await copySyncedModpack(project.path, source, destination, signal)
  else await copyNativeTestInstance(source, destination)
}
