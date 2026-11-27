import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { PROJECT_MANIFEST, projectVersion } from '../../../../src/main/linkProjectFiles'
import { CURRENT_PROJECT_VERSION } from '../../../../src/main/projectVersion'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { CollaborationProject } from '../../../../src/shared/collaboration'

const markerFile = path.join('.modmind', 'collaboration-checkout')
export interface LocalCheckout { root: string; marker: string; seedRevision: string }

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
