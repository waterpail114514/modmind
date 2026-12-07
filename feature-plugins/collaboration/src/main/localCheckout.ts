import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { PROJECT_MANIFEST, projectVersion } from '../../../../src/main/linkProjectFiles'
import { CURRENT_PROJECT_VERSION } from '../../../../src/main/projectVersion'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { CollaborationProject } from '../../../../src/shared/collaboration'

const markerFile = path.join('.modmind', 'collaboration-checkout')
export interface LocalCheckout { root: string; marker: string; seedRevision?: string; localId?: string; pendingRestore?: boolean }

export async function localIdentity(root: string) {
  const file = path.join(root, PROJECT_MANIFEST)
  const info = await fs.lstat(file)
  if (!info.isFile() || info.size > 128 * 1024) throw new Error('项目清单无效')
  const { projectId } = JSON.parse(await fs.readFile(file, 'utf8'))
  let marker = ''
  try {
    const target = path.join(root, markerFile)
    if ((await fs.lstat(path.dirname(target))).isDirectory() && (await fs.lstat(target)).isFile() && (await fs.stat(target)).size < 128) {
      marker = await fs.readFile(target, 'utf8')
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  return { localId: typeof projectId === 'string' ? projectId : undefined, marker }
}

export async function markExistingCheckout(root: string) {
  const identity = await localIdentity(root)
  if (!identity.marker) {
    const folder = path.join(root, '.modmind')
    await fs.mkdir(folder, { recursive: true })
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error('项目工具目录无效')
    identity.marker = randomUUID()
    try { await fs.writeFile(path.join(root, markerFile), identity.marker, { flag: 'wx' }) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      identity.marker = (await localIdentity(root)).marker
      if (!identity.marker) throw new Error('本地协作标记无效')
    }
  }
  return { root, ...identity }
}

export async function checkoutExists(checkout: LocalCheckout): Promise<boolean> {
  try {
    return await fs.realpath(checkout.root) === checkout.root
      && (await fs.lstat(path.join(checkout.root, PROJECT_MANIFEST))).isFile()
      && await fs.readFile(path.join(checkout.root, markerFile), 'utf8') === checkout.marker
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false
    throw error
  }
}

export async function createCheckout(project: CollaborationProject, allocate: (folder: string) => Promise<string>): Promise<LocalCheckout> {
  const name = project.name.trim().slice(0, 100) || '协作项目'
  const folder = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/^[. ]+|[. ]+$/g, '').slice(0, 64).trimEnd().replace(/\.+$/, '') || '协作项目'
  const root = await fs.realpath(await allocate(folder))
  const marker = randomUUID()
  // Until a formal version arrives this is an ordinary ModMind draft with no build target.
  const seed: ProjectInfo = { name, path: root, projectId: marker, namespace: 'collab_' + project.projectId.slice(0, 12),
    loader: 'fabric', minecraftVersion: '', createdAt: new Date().toISOString(), draft: { target: {} },
    projectVersion: CURRENT_PROJECT_VERSION, toolDataDirectory: '.modmind' }
  try {
    await fs.mkdir(path.join(root, '.modmind'))
    await fs.writeFile(path.join(root, markerFile), marker, { flag: 'wx' })
    await fs.writeFile(path.join(root, PROJECT_MANIFEST), JSON.stringify(seed), { flag: 'wx' })
    return { root, marker, seedRevision: (await projectVersion(root)).revision }
  } catch (error) {
    await discardCheckout(root)
    throw error
  }
}

// Only used before registration, on a directory exclusively reserved for this attempt.
export async function discardCheckout(root: string): Promise<void> {
  await fs.rm(path.join(root, markerFile), { force: true })
  await fs.rm(path.join(root, PROJECT_MANIFEST), { force: true })
  await fs.rmdir(path.join(root, '.modmind')).catch(() => undefined)
  await fs.rmdir(root).catch(() => undefined)
}
