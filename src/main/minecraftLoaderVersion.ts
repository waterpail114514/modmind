import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import { forgeInstallerVersion } from './forgeInstallerVersion'

export function neoForgeArtifactVersion(minecraftVersion: string, version: string): string {
  return minecraftVersion === '1.20.1' && !version.startsWith('1.20.1-') ? `1.20.1-${version}` : version
}

export function sameLoaderVersion(loader: string, game: string, first: string, second: string): boolean {
  if (loader === 'forge') return forgeInstallerVersion(game, first) === forgeInstallerVersion(game, second)
  if (loader === 'neoforge') return neoForgeArtifactVersion(game, first) === neoForgeArtifactVersion(game, second)
  return first === second
}

export async function configuredMinecraftLoader(project: ProjectInfo): Promise<string | undefined> {
  if (project.kind === 'modpack') return project.loaderVersion
  const aliases = project.loader === 'forge' ? ['forge_version', 'loader_version']
    : project.loader === 'neoforge' ? ['neo_version', 'neoforge_version', 'loader_version']
      : ['loader_version']
  const content = await fs.readFile(path.join(project.path, 'gradle.properties'), 'utf8').catch(() => '')
  for (const alias of aliases) {
    const version = content.match(new RegExp(`^\\s*${alias}[ \\t]*=[ \\t]*([0-9A-Za-z.+_-]+)[ \\t]*(?:#.*)?$`, 'm'))?.[1]
    if (version) return version
  }
  return project.loaderVersion
}
