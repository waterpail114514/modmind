import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import type { CreationTargetRecord } from '../shared/creationFeedback'
import { artifactHash, cachedFileHash, isBuildInput } from './creationBuildEvidence'
import { resolveAgentModpackModule } from './modpackModuleTools'
import { readModpackManifest } from './modpackService'
import { gradleLocalInputs, gradlePathPattern, gradleProjectDirectories, type GradleInput } from './gradleLocalInputs'

const inside = (root: string, target: string): boolean => { const relative = path.relative(root, target); return relative === '' || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative) }

export async function resolveCreationTarget(project: ProjectInfo, requested: string) {
  if (!requested.trim()) throw new Error('需要明确目标路径')
  const target = await fs.realpath(path.resolve(project.path, requested))
  const allowed = [await fs.realpath(project.path)]
  if (project.kind === 'modpack') {
    for (const module of (await readModpackManifest(project)).modules) {
      if (!module.linked) continue
      const linked = await resolveAgentModpackModule(project, module.namespace).catch(() => null)
      if (linked) allowed.push(await fs.realpath(linked.path))
    }
  }
  const visited = new Set<string>()
  for (let i = 0; i < allowed.length; i++) {
    const root = allowed[i]
    if (visited.has(root)) continue
    visited.add(root)
    if (allowed.length > 100) throw new Error('关联项目图过大，请缩小任务目标')
    const manifest = await fs.readFile(path.join(root, 'modmind.relationships.json'), 'utf8').then(text => JSON.parse(text) as { relationships?: Array<{ provider?: string; linkedProjectPath?: string }> }).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { relationships: [] }
      throw error
    })
    for (const link of manifest.relationships ?? []) if (link.provider === 'modmind-project' && link.linkedProjectPath) {
      const resolved = await fs.realpath(link.linkedProjectPath).catch(() => undefined)
      if (resolved && !allowed.includes(resolved)) allowed.push(resolved)
    }
  }
  if (!allowed.some(root => inside(root, target)) || !(await fs.stat(target)).isDirectory()) throw new Error('目标必须位于当前项目或已关联项目中；请先关联外部项目')
  return { root: target, allowedRoots: allowed }
}

type TargetScope = Awaited<ReturnType<typeof resolveCreationTarget>>

async function sourceHashes(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {}
  async function visit(directory: string, relative = ''): Promise<void> {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name
      if (!isBuildInput(name) && !name.startsWith('docs/') && name !== 'docs') continue
      if (/(?:^|\/)docs\/(?:evidence|source-snapshots|last-ai-change\.json|last-ai-response\.txt)(?:\/|$)/.test(name)) continue
      if (entry.isSymbolicLink()) throw new Error(`任务目标包含符号链接，无法记录完整变更：${name}`)
      const target = path.join(directory, entry.name)
      if (entry.isDirectory()) await visit(target, name)
      else if (entry.isFile()) result[name] = await artifactHash(target)
    }
  }
  await visit(root)
  return result
}

async function treeHasInput(directory: string, input: Extract<GradleInput, { kind: 'tree' }>, allowed: (file: string) => boolean): Promise<boolean> {
  const include = input.include.map(gradlePathPattern), exclude = input.exclude.map(gradlePathPattern)
  const recursive = !include.length || input.include.some(pattern => /[/\\]/.test(pattern) || pattern === '**')
  const ancestors = new Set<string>()
  let matched = false
  async function visit(current: string, relative: string): Promise<void> {
    ancestors.add(current)
    for await (const entry of await fs.opendir(current)) {
      const name = relative ? relative + '/' + entry.name : entry.name
      if (exclude.some(pattern => pattern.test(name) || pattern.test(name + '/'))) continue
      const included = !include.length || include.some(pattern => pattern.test(name))
      let file = path.join(current, entry.name)
      let type: Pick<typeof entry, 'isDirectory' | 'isFile'> = entry
      if (entry.isSymbolicLink() && (included || recursive)) {
        file = await fs.realpath(file)
        if (!allowed(file)) throw new Error('依赖目录中的链接指向项目范围外：' + path.join(input.path, name))
        type = await fs.stat(file)
      }
      if (type.isFile() && included) matched = true
      if (recursive && type.isDirectory() && !ancestors.has(file)) await visit(file, name)
    }
    ancestors.delete(current)
  }
  await visit(directory, '')
  return matched
}

async function checkInput(scope: TargetScope, input: GradleInput, notes: string[]): Promise<string | undefined> {
  if (input.kind === 'unverified') return '动态本地依赖未验证 ' + input.path
  const location = path.resolve(scope.root, input.path)
  const allowed = (file: string) => scope.allowedRoots.some(root => inside(root, file))
  if (!allowed(location)) return '输入位于当前项目及关联项目范围外 ' + input.path
  try {
    const real = await fs.realpath(location)
    if (!allowed(real)) return '输入位于当前项目及关联项目范围外 ' + input.path
    const stat = await fs.stat(real)
    if (input.kind === 'file' && (stat.isFile() || stat.isDirectory() && !/\.jar$/i.test(input.path))) return
    if (input.kind === 'directory' && stat.isDirectory()) return
    if (input.kind === 'tree' && stat.isDirectory()) {
      try { if (await treeHasInput(real, input, allowed)) return }
      catch (error) { return '依赖目录未通过核验 ' + input.path + '：' + (error instanceof Error ? error.message : String(error)) }
      // Gradle permits an empty file collection. Required individual artifacts
      // are verified separately from a fileTree selector.
      notes.push('依赖目录没有匹配文件 ' + input.path + (input.include.length ? ' (' + input.include.join(', ') + ')' : ''))
      return
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) throw error
    if (input.kind === 'tree' && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      notes.push('依赖目录不存在，文件集合为空 ' + input.path)
      return
    }
  }
  return (input.kind === 'directory' ? '缺少子项目 ' : '缺少本地依赖 ') + input.path
}

async function inspectProjectInputs(scope: TargetScope) {
  const { root } = scope
  const missing: string[] = []
  const notes: string[] = []
  for (const file of ['settings.gradle', 'settings.gradle.kts']) {
    for (const relative of gradleProjectDirectories(await readScript(root, file))) {
      if (relative.includes('$')) { missing.push(`${file}: 动态子项目路径未验证 ${relative}`); continue }
      const issue = await checkInput(scope, { kind: 'directory', path: relative }, notes)
      if (issue) missing.push(`${file}: ${issue}`)
    }
  }
  for (const file of ['build.gradle', 'build.gradle.kts']) {
    for (const input of gradleLocalInputs(await readScript(root, file))) {
      const issue = await checkInput(scope, input, notes)
      if (issue) missing.push(`${file}: ${issue}`)
    }
  }
  return { missing: [...new Set(missing)], inputNotes: [...new Set(notes)] }
}

async function readScript(root: string, name: string): Promise<string> {
  try {
    const file = await fs.realpath(path.join(root, name))
    if (!inside(root, file)) throw new Error(`构建脚本位于目标目录外：${name}`)
    return await fs.readFile(file, 'utf8')
  }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''; throw error }
}

export async function checkCreationTarget(scope: TargetScope, artifacts: CreationTargetRecord['artifacts']) {
  const inputs = await inspectProjectInputs(scope)
  for (const artifact of artifacts ?? []) {
    const file = await fs.realpath(artifact.path).catch(() => undefined)
    if (!file || !inside(scope.root, file) || await cachedFileHash(file).catch(() => '') !== artifact.sha256) {
      inputs.missing.push(`产物缺失或已变化：${artifact.path}`)
    }
  }
  return inputs
}

export async function beginCreationTarget(scope: TargetScope): Promise<CreationTargetRecord> {
  const { root } = scope
  const metadata = await fs.readFile(path.join(root, 'modmind.project.json'), 'utf8').then(text => JSON.parse(text) as ProjectInfo).catch(() => undefined)
  return { path: root, projectId: metadata?.projectId, before: await sourceHashes(root), ...await inspectProjectInputs(scope) }
}

export async function finishCreationTarget(scope: TargetScope, target: CreationTargetRecord, artifacts: string[] = []): Promise<CreationTargetRecord> {
  const { root } = scope
  const after = await sourceHashes(root)
  const changedFiles = [...new Set([...Object.keys(target.before), ...Object.keys(after)])].filter(name => target.before[name] !== after[name]).sort()
  const recorded = []
  for (const artifact of artifacts) {
    const file = await fs.realpath(path.resolve(root, artifact))
    if (!inside(root, file) || !(await fs.stat(file)).isFile()) throw new Error('产物必须位于对应目标内')
    recorded.push({ path: file, sha256: await cachedFileHash(file) })
  }
  const selectedArtifacts = recorded.length ? recorded : target.artifacts
  return { ...target, changedFiles, artifacts: selectedArtifacts, ...await checkCreationTarget(scope, selectedArtifacts) }
}
