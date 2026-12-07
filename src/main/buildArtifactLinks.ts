import path from 'node:path'
import { promises as fs } from 'node:fs'
import type { BuildArtifactLink, CreationBuild } from '../shared/creationFeedback'
import { scopedFilePath } from './scopedFilePath'
import { cachedFileHash } from './creationBuildEvidence'
import { isBuildModJar } from './modpackArtifactValidation'

function linkFor(root: string, build: CreationBuild): BuildArtifactLink | undefined {
  if (build.status !== 'built' || !build.taskId || !build.sha256 || !/^[a-f0-9]{64}$/i.test(build.sha256)) return
  const file = path.relative(root, build.path).split(path.sep).join('/')
  if (!file || file.startsWith('../') || path.isAbsolute(file) || file.includes(':') || !/\.(jar|zip|mrpack|mcaddon|mcpack)$/i.test(file)) return
  return { id: build.id, turnId: build.taskId, runId: build.runId, path: file, sha256: build.sha256.toLowerCase() }
}

type ArtifactFile = { file: string; path: string; size: number; sha256: string }

async function readArtifact(root: string, relative: string): Promise<ArtifactFile | undefined> {
  const file = await scopedFilePath(root, relative)
  const stat = await fs.stat(file, { bigint: true })
  if (stat.isFile()) return { file, path: relative, size: Number(stat.size), sha256: await cachedFileHash(file, stat) }
}

async function legacyModOutputs(root: string) {
  const byHash = new Map<string, ArtifactFile | undefined>()
  const entries = await scopedFilePath(root, 'build/libs')
    .then(directory => fs.readdir(directory, { withFileTypes: true })).catch(() => [])
  for (const entry of entries) {
    if (!entry.isFile() || !isBuildModJar(entry.name)) continue
    const output = await readArtifact(root, 'build/libs/' + entry.name).catch(() => undefined)
    // Old receipts stored only the installed copy's path and digest. A shared digest cannot identify a filename.
    if (output) byHash.set(output.sha256, byHash.has(output.sha256) ? undefined : output)
  }
  return byHash
}

async function verifiedBuildLinks(root: string, builds: Iterable<CreationBuild>) {
  let originals: Map<string, ArtifactFile | undefined> | undefined
  const results: { link: BuildArtifactLink; file: string }[] = []
  for (const build of builds) {
    const link = linkFor(root, build)
    if (!link) continue
    let current: ArtifactFile | undefined
    if (link.path === '.modmind/minecraft/mods/modmind-current-project.jar') {
      originals ??= await legacyModOutputs(root)
      current = originals.get(link.sha256)
    } else {
      current = await readArtifact(root, link.path).catch(() => undefined)
    }
    if (current?.sha256 === link.sha256) {
      results.push({ file: current.file, link: { ...link, path: current.path, size: current.size } })
    }
  }
  return results
}

export async function buildArtifactList(root: string, builds: CreationBuild[]): Promise<BuildArtifactLink[]> {
  const latest = new Map<string, CreationBuild>()
  for (const build of builds) if (build.taskId) latest.set(build.taskId, build)
  return (await verifiedBuildLinks(root, latest.values())).map(result => result.link)
}

export async function resolveBuildArtifact(root: string, builds: CreationBuild[], id: string): Promise<string | undefined> {
  const build = builds.find(item => item.id === id)
  if (build) return (await verifiedBuildLinks(root, [build]))[0]?.file
}
