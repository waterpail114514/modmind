import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isJavaLoader, platformLabel } from '../shared/projectPlatform'
import type { ProjectInfo } from '../shared/types'
import { projectArtifactName } from './buildRuntime'
import { assertContentTarget } from './contentInstallTransaction'

export function managedLoaderApiName(project: ProjectInfo): string {
  const api = project.loader === 'quilt' ? 'quilted-fabric-api' : 'fabric-api'
  return `modmind-managed-${api}.jar`
}

export async function copyManagedMods(project: ProjectInfo, destination: string, filePaths: string[]): Promise<void> {
  if (!isJavaLoader(project.loader)) throw new Error(`${platformLabel(project.loader)} 不支持导入 Java Mod JAR`)
  await fs.mkdir(destination, { recursive: true })
  for (const filePath of filePaths) {
    if (path.extname(filePath).toLowerCase() !== '.jar') continue
    const name = path.basename(filePath)
    if (name.toLowerCase() === projectArtifactName(project) || (['fabric', 'quilt'].includes(project.loader) && name.toLowerCase() === managedLoaderApiName(project))) continue
    const target = path.join(destination, name)
    await assertContentTarget(destination, target)
    await fs.copyFile(filePath, target)
  }
}

export async function removeManagedMod(project: ProjectInfo, destination: string, name: string): Promise<void> {
  if (!isJavaLoader(project.loader)) throw new Error(`${platformLabel(project.loader)} 没有托管 Java Mod 列表`)
  if (name === projectArtifactName(project) || (['fabric', 'quilt'].includes(project.loader) && name === managedLoaderApiName(project)) || path.basename(name) !== name) {
    throw new Error('不能删除项目模组、托管依赖或无效路径')
  }
  const target = path.join(destination, name)
  if (path.dirname(target) !== destination) throw new Error('无效的模组路径')
  await fs.rm(target, { force: true })
}
