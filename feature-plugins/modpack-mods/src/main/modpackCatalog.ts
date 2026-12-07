import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { safeModJarFileName } from '../../../../src/main/modpackFilename'
import { hashModpackFile, lockedModIdentities, readModpackLock } from '../../../../src/main/modpackLockService'
import { modpackModsRoot } from '../../../../src/main/modpackPaths'
import { readModpackManifest } from '../../../../src/main/modpackService'
import type { ModProviderRegistry } from '../../../../src/main/modProviderService'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { isJavaLoader } from '../../../../src/shared/projectPlatform'
import type { ModpackCatalogPlan, ModpackCatalogSelection, ProjectInfo } from '../../../../src/shared/types'
import { applyModpackPlan, planMods, type ModpackPlan } from './modpackPlanner'

const reviews = new Map<string, { project: string; expires: number; plan: ModpackPlan; snapshot: string; }>()
const versionKey = (item: { provider: string; projectId: string }): string => item.provider + ':' + item.projectId
const projectKey = (project: ProjectInfo): string => JSON.stringify([project.path, project.minecraftVersion, project.loader])
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(value)

function readSelection(project: ProjectInfo, input: unknown): ModpackCatalogSelection {
  if (project.kind !== 'modpack' || !isJavaLoader(project.loader)) throw new Error('请选择 Java 整合包项目')
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('请选择要加入的模组版本')
  const value = input as Record<string, unknown>
  if ((value.provider !== 'modrinth' && value.provider !== 'curseforge') || !validId(value.projectId) || !validId(value.versionId)) {
    throw new Error('模组来源或版本无效')
  }
  if (value.projectPath !== undefined && value.projectPath !== project.path) throw new Error('当前整合包已切换')
  return { provider: value.provider, projectId: value.projectId, versionId: value.versionId }
}

async function inspectPlan(project: ProjectInfo, plan: ModpackPlan) {
  const [manifest, lock] = await Promise.all([readModpackManifest(project), readModpackLock(project)])
  const directory = modpackModsRoot(project, manifest)
  await assertContentTarget(project.path, directory)
  const files = await fs.readdir(directory).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const names = new Map<string, string[]>()
  for (const file of files) {
    const key = file.toLowerCase()
    names.set(key, [...(names.get(key) ?? []), file])
  }
  const installed = new Map(lock.mods.flatMap(mod => lockedModIdentities(mod).map(identity => [versionKey(identity), { mod, identity }] as const)))
  const issues = [...plan.conflicts]
  const entries: ModpackCatalogPlan['entries'] = []
  const relationships: ModpackCatalogPlan['relationships'] = []
  const checked: Array<[string, number, string]> = []
  const plannedNames = new Map<string, string>()
  const priorOwners = new Map<string, string>()

  const selected = [...plan.required, ...(plan.dependencies ?? [])]
  const planned = new Map(selected.flatMap(entry => entry.selected ? [[versionKey(entry.selected), entry.selected] as const] : []))
  for (const entry of selected) {
    const item = entry.selected ?? entry.candidate
    if (!item) { if (entry.reason) issues.push(entry.reason); continue }
    const id = versionKey(item)
    const file = entry.selected
    if (!file) {
      entries.push({ id, provider: item.provider, projectId: item.projectId, name: entry.request, status: 'unresolved' })
      if (entry.reason) issues.push(entry.request + '：' + entry.reason)
      continue
    }
    const target = safeModJarFileName(file.filename).toLowerCase()
    const current = installed.get(id)
    const existingName = current?.mod.fileName.toLowerCase()
    const existing = existingName ? names.get(existingName) ?? [] : []
    if (existingName && existing.length) {
      const prior = priorOwners.get(existingName)
      if (prior && prior !== id) issues.push('多个选定模组对应同一本地文件 ' + existing[0])
      priorOwners.set(existingName, id)
    }
    const disabled = names.has(target + '.disabled') || Boolean(existingName && names.has(existingName + '.disabled'))
    const other = plannedNames.get(target)
    if (other && other !== id) issues.push('计划包含重名文件 ' + file.filename)
    plannedNames.set(target, id)
    if (disabled) issues.push(file.filename + ' 已禁用，请先处理本地文件')
    if ((names.get(target)?.length ?? 0) > 1 || names.has(target) && target !== existingName) issues.push('已存在同名文件 ' + file.filename)
    let reuse = false
    if (current && existing.length === 1) {
      const filePath = path.join(directory, existing[0])
      await assertContentTarget(project.path, filePath)
      const actual = await hashModpackFile(project, filePath)
      checked.push([existing[0], actual.size, actual.sha256])
      if (actual.sha256 !== current.mod.sha256 || actual.size !== current.mod.size) {
        issues.push(existing[0] + ' 已在本地修改，请先核对')
      } else if (current.identity.versionId === file.versionId && existingName === target) {
        reuse = true
      }
    }
    for (const dependency of file.dependencies ?? []) {
      const to = versionKey(dependency)
      relationships.push({ from: id, to, kind: dependency.kind })
      const incompatible = installed.get(to)
      if (dependency.kind === 'incompatible' && incompatible && names.has(incompatible.mod.fileName.toLowerCase())) {
        issues.push(entry.request + ' 与已安装的 ' + incompatible.mod.fileName + ' 不兼容')
      }
    }
    entries.push({ id, provider: item.provider, projectId: item.projectId, name: entry.request, version: file.versionName, versionId: file.versionId,
      status: reuse ? 'installed' : current && existing.length ? 'update' : 'new', bytes: file.size })
    if (!reuse && (!file.sources.length || !file.sha1 && !file.sha512)) issues.push(file.filename + ' 缺少可校验的下载源')
  }

  for (const mod of lock.mods) {
    if (!names.has(mod.fileName.toLowerCase()) || lockedModIdentities(mod).some(identity => planned.has(versionKey(identity)))) continue
    for (const dependency of mod.dependencies ?? []) {
      const candidate = planned.get(versionKey(dependency))
      if (!candidate) continue
      if (dependency.kind === 'incompatible') issues.push(mod.fileName + ' 与 ' + candidate.filename + ' 不兼容')
      if (dependency.kind === 'required' && dependency.versionId && dependency.versionId !== candidate.versionId) {
        issues.push(mod.fileName + ' 需要前置的指定版本 ' + dependency.versionId + '，请检查 ' + candidate.filename)
      }
    }
  }
  return { entries, relationships, issues: [...new Set(issues)], snapshot: JSON.stringify([directory, files.sort(), lock.mods, checked]) }
}

export async function previewModpackCatalogVersion(registry: ModProviderRegistry, project: ProjectInfo, input: unknown, signal?: AbortSignal): Promise<ModpackCatalogPlan> {
  const selection = readSelection(project, input)
  const preview = await previewCatalogSelections(registry, project, [selection], signal)
  return { ...preview, root: versionKey(selection) }
}

export function readBatchSelections(project: ProjectInfo, input: unknown): ModpackCatalogSelection[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200) throw new Error('请一次提交 1–200 个模组版本')
  const unique = new Map<string, ModpackCatalogSelection>()
  for (const item of input) {
    const selection = readSelection(project, item)
    const key = versionKey(selection)
    const previous = unique.get(key)
    if (previous && previous.versionId !== selection.versionId) throw new Error(key + ' 指定了两个不同版本')
    unique.set(key, selection)
  }
  return [...unique.values()]
}

export async function previewCatalogSelections(registry: ModProviderRegistry, project: ProjectInfo, selections: ModpackCatalogSelection[], signal?: AbortSignal): Promise<Omit<ModpackCatalogPlan, 'root'>> {
  const lock = await readModpackLock(project)
  const preferred = new Map(lock.mods.flatMap(lockedModIdentities).map(identity => [versionKey(identity), identity.versionId]))
  const concept = { required: [], requiredProjects: selections, maxMods: selections.length > 1 ? 500 : 80 }
  let plan = await planMods(registry, project, concept, undefined, signal, [], preferred)
  // A later branch may pin a version that an earlier branch left unspecified.
  // Only converge when all declarations for that dependency agree.
  for (let pass = 0; pass < 4; pass++) {
    const constraints = new Map<string, Set<string>>()
    for (const entry of [...plan.required, ...(plan.dependencies ?? [])]) {
      for (const dependency of entry.selected?.dependencies ?? []) {
        if (dependency.kind !== 'required' || !dependency.versionId) continue
        const key = versionKey(dependency)
        const versions = constraints.get(key) ?? new Set<string>()
        versions.add(dependency.versionId)
        constraints.set(key, versions)
      }
    }
    let changed = false
    for (const [key, versions] of constraints) {
      if (versions.size !== 1) continue
      const id = versions.values().next().value!
      if (preferred.get(key) === id) continue
      preferred.set(key, id)
      changed = true
    }
    if (!changed) break
    plan = await planMods(registry, project, concept, undefined, signal, [], preferred)
  }
  const { entries, relationships, issues, snapshot } = await inspectPlan(project, plan)
  if (!plan.success && !issues.length) issues.push(...plan.warnings)
  if (issues.length || !plan.success) return { entries, relationships, issues }
  const now = Date.now()
  for (const [id, review] of reviews) if (review.expires <= now) reviews.delete(id)
  if (reviews.size >= 32) reviews.delete(reviews.keys().next().value!)
  const catalogPlanId = randomUUID()
  reviews.set(catalogPlanId, { project: projectKey(project), expires: now + 10 * 60_000, plan, snapshot })
  return { catalogPlanId, entries, relationships, issues }
}

export async function applyModpackCatalogVersion(registry: ModProviderRegistry, project: ProjectInfo, input: Record<string, unknown>, signal?: AbortSignal, progress?: (ready: number, total: number) => void) {
  if (typeof input.catalogPlanId !== 'string' || Object.keys(input).length !== 1) throw new Error('请重新生成模组安装预览')
  const id = input.catalogPlanId
  return withProjectMutation(project.path, async () => {
    signal?.throwIfAborted()
    const review = reviews.get(id)
    if (!review || review.project !== projectKey(project) || review.expires <= Date.now()) throw new Error('安装预览已过期或属于其他整合包，请重新预览')
    const verifyPreview = async () => {
      const current = await inspectPlan(project, review.plan)
      if (current.issues.length || current.snapshot !== review.snapshot) throw new Error('整合包内容已变化，请重新预览')
    }
    await verifyPreview()
    const result = await applyModpackPlan(registry, project, review.plan, signal, verifyPreview, progress)
    reviews.delete(id)
    return { installed: result.installed, skipped: result.skipped, audit: result.audit }
  })
}
