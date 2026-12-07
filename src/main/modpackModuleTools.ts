import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ModpackLocalModule, ModpackManifest, ModpackModuleSide, ProjectInfo } from '../shared/types'
import { validateProjectNameInput } from '../shared/projectName'
import { assertAgentProjectAllowed } from './agentProtection'
import { addModpackModule, readModpackManifest, readModpackModuleProject, removeModpackModule, updateModpackModuleSide } from './modpackService'
import { projectSearchFiles, searchProjectText } from './projectSearch'
import { readProjectTextFile } from './projectTextRead'
import { CURRENT_PROJECT_VERSION } from './projectVersion'

export interface CreateModpackModuleDeps {
  slugify: (value: string) => string
  writeProjectTemplate: (module: ProjectInfo) => Promise<void>
  trash?: (target: string) => Promise<void>
}

export async function createModpackModuleProject(
  pack: ProjectInfo,
  rawName: unknown,
  deps: CreateModpackModuleDeps,
  rawNamespace?: unknown
): Promise<{ manifest: ModpackManifest; module: ModpackLocalModule; project: ProjectInfo }> {
  if (pack.kind !== 'modpack') throw new Error('当前项目不是整合包')
  if (typeof rawName !== 'string' || !rawName.trim()) throw new Error('请提供自制 Mod 名称')
  const name = validateProjectNameInput(rawName)
  let namespace: string
  if (rawNamespace !== undefined && rawNamespace !== '') {
    if (typeof rawNamespace !== 'string' || !/^[a-z][a-z0-9_]{1,63}$/.test(rawNamespace.trim())) {
      throw new Error('自制 Mod namespace 须为 2–64 位小写字母、数字或下划线，且以字母开头')
    }
    namespace = rawNamespace.trim()
  } else {
    namespace = deps.slugify(name)
  }
  if ((await readModpackManifest(pack)).modules.some(module => module.namespace === namespace)) {
    throw new Error('同名自制 Mod 已存在')
  }
  const relativePath = `modules/${namespace}`
  const modulePath = path.join(pack.path, ...relativePath.split('/'))
  const existingPath = await fs.stat(modulePath).then(() => true, () => false)
  if (existingPath) throw new Error('同名自制 Mod 已存在')
  const moduleProject: ProjectInfo = {
    kind: 'mod',
    name,
    path: modulePath,
    loader: pack.loader,
    minecraftVersion: pack.minecraftVersion,
    namespace,
    createdAt: new Date().toISOString(),
    loaderVersion: pack.loaderVersion,
    apiVersion: pack.apiVersion,
    qslVersion: pack.qslVersion,
    javaVersion: pack.javaVersion,
    projectVersion: CURRENT_PROJECT_VERSION,
    toolDataDirectory: '.modmind'
  }
  await fs.mkdir(modulePath, { recursive: true })
  try {
    await deps.writeProjectTemplate(moduleProject)
    await fs.mkdir(path.join(modulePath, '.modmind'), { recursive: true })
    const entry: ModpackLocalModule = { name, namespace, path: relativePath, createdAt: moduleProject.createdAt }
    const manifest = await addModpackModule(pack, entry)
    return { manifest, module: entry, project: moduleProject }
  } catch (error) {
    await fs.rm(modulePath, { recursive: true, force: true })
    throw error
  }
}

/** Resolve only registered source modules, never an arbitrary agent-supplied root. */
export async function resolveAgentModpackModule(pack: ProjectInfo, namespace: unknown): Promise<ProjectInfo> {
  if (pack.kind !== 'modpack') throw new Error('当前项目不是整合包')
  if (typeof namespace !== 'string' || !namespace) throw new Error('请提供自制 Mod 的 namespace')
  const manifest = await readModpackManifest(pack)
  const module = manifest.modules.find(entry => entry.namespace === namespace)
  if (!module) throw new Error(`找不到已登记的自制 Mod：${namespace}`)
  const project = await readModpackModuleProject(pack, module)
  assertAgentProjectAllowed(project.path)
  const realRoot = await fs.realpath(project.path)
  // Windows short (8.3) paths and realpath may spell the same directory differently.
  // Inspect ancestors instead of treating a spelling change as a symlink.
  for (let current = path.resolve(project.path); ; current = path.dirname(current)) {
    if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('自制 Mod 路径不能经过符号链接')
    if (path.dirname(current) === current) break
  }
  if (!(await fs.stat(realRoot)).isDirectory()) throw new Error('自制 Mod 源码目录不存在')
  return project
}

export async function inspectModpackModules(pack: ProjectInfo, input: Record<string, unknown>, createDeps?: CreateModpackModuleDeps): Promise<unknown> {
  if (pack.kind !== 'modpack') throw new Error('当前项目不是整合包')
  if (input.operation === 'list') {
    const manifest = await readModpackManifest(pack)
    const modules = []
    for (const module of manifest.modules) {
      try {
        const project = await resolveAgentModpackModule(pack, module.namespace)
        modules.push({ ...module, project, editable: true })
      } catch (error) {
        modules.push({ ...module, editable: false, error: error instanceof Error ? error.message : String(error) })
      }
    }
    return { modules, instruction: 'Use modmind_modpack_modules with operation=create to create and register a new self-authored mod, then use modmind_modpack_delegate_module with a registered namespace and a concrete request for source changes. The module workbench owns implementation; the pack workbench owns integration and pack-level runtime verification.' }
  }
  if (input.operation === 'create') {
    if (!createDeps) throw new Error('当前会话未开放创建自制 Mod 能力')
    const created = await createModpackModuleProject(pack, input.name, createDeps, input.namespace)
    return {
      created: true,
      module: created.module,
      project: created.project,
      nextStep: `自制 Mod「${created.module.name}」(${created.module.namespace}) 已创建并登记。下一步请调用 modmind_modpack_delegate_module 传入 namespace="${created.module.namespace}" 与具体实现需求。`
    }
  }
  if (input.operation === 'update-side') {
    if (typeof input.namespace !== 'string' || !input.namespace.trim()) throw new Error('请提供自制 Mod 的 namespace')
    if (!['client', 'server', 'both', 'unknown'].includes(String(input.side))) throw new Error('自制 Mod side 须为 client、server、both 或 unknown')
    const manifest = await updateModpackModuleSide(pack, input.namespace.trim(), input.side as ModpackModuleSide)
    return { updated: true, namespace: input.namespace.trim(), side: input.side, modules: manifest.modules }
  }
  if (input.operation === 'remove') {
    if (input.confirmed !== true) throw new Error('移除自制 Mod 需要用户明确要求并传 confirmed=true')
    if (typeof input.namespace !== 'string' || !input.namespace.trim()) throw new Error('请提供自制 Mod 的 namespace')
    if (!createDeps?.trash) throw new Error('当前会话未开放移除自制 Mod 能力')
    const manifest = await removeModpackModule(pack, input.namespace.trim(), createDeps.trash)
    return { removed: true, namespace: input.namespace.trim(), modules: manifest.modules }
  }
  const project = await resolveAgentModpackModule(pack, input.namespace)
  switch (input.operation) {
    case 'info': return { project }
    case 'files': return projectSearchFiles(project)
    case 'read': return readProjectTextFile(project, input.path, input.startLine, input.lineCount)
    case 'search': return searchProjectText(project, String(input.query ?? ''), typeof input.limit === 'number' ? input.limit : undefined)
    default: throw new Error('未知自制 Mod 操作')
  }
}
