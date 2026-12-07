import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { compareMinecraftVersions } from '../../../../src/main/loaderCompatibility'
import type { ProjectInfo } from '../../../../src/shared/types'
import { builtinParents, checkChanges, isPlacementSlot, isWearableSlot, slotPose, type PlacementEdit, type PlacementState } from '../../placement'

const root = 'src/main/resources/assets/'
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
type Model = Record<string, unknown>
function object(value: unknown): Model {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('物品模型 JSON 格式无效')
  return value as Model
}
async function read(project: ProjectInfo, relative: string): Promise<string | null> {
  const file = path.join(project.path, relative)
  await assertContentTarget(project.path, file)
  try {
    if ((await fs.stat(file)).size > 4 * 1024 * 1024) throw new Error('模型超过 4 MiB')
    return await fs.readFile(file, 'utf8')
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}
export function projectItemId(project: ProjectInfo, id: unknown): string {
  if (typeof id !== 'string') throw new Error('请选择项目物品')
  const local = id.startsWith(project.namespace + ':') ? id.slice(project.namespace.length + 1) : id
  if (!/^[a-z0-9_]{1,64}$/.test(local) || !/^[a-z][a-z0-9_]*$/.test(project.namespace) || project.draft || (project.kind && project.kind !== 'mod') || !['fabric','quilt','forge','neoforge'].includes(project.loader)) throw new Error('仅可编辑当前 Java Mod 项目的物品')
  return local
}
export async function readPlacement(project: ProjectInfo, resource: unknown): Promise<{ state: PlacementState; model: Model }> {
  const id = projectItemId(project, resource)
  const base = root + project.namespace
  const file = base + '/models/item/' + id + '.json'
  const hash = createHash('sha256')
  if (compareMinecraftVersions(project.minecraftVersion, '1.21.4') >= 0) {
    const definition = await read(project, base + '/items/' + id + '.json')
    const reference = definition && object(JSON.parse(definition)).model
    if (!reference || object(reference).type !== 'minecraft:model' || object(reference).model !== project.namespace + ':item/' + id) {
      throw new Error('此物品使用动态或共享模型，请在模型源文件中调整摆放')
    }
    hash.update(String(definition))
  }
  const source = await read(project, file)
  if (!source) throw new Error('尚未找到这个物品的项目模型')
  const model = object(JSON.parse(source))
  const visited = new Set<string>([file])
  async function display(current: Model): Promise<PlacementState['slots']> {
    if (current.loader || current.parent === 'builtin/entity' || current.parent === 'minecraft:builtin/entity') throw new Error('此物品使用游戏自定义渲染器')
    let slots: PlacementState['slots'] = {}
    if (typeof current.parent === 'string') {
      const match = /^(?:([a-z0-9_.-]+):)?([a-z0-9_./-]+)$/.exec(current.parent)
      if (!match || match[1] === '..' || match[1] === '.' || match[2].split('/').some(part => !part || part === '..' || part === '.')) throw new Error('模型父级路径无效')
      const namespace = match[1] ?? 'minecraft', name = match[2]
      const relative = root + namespace + '/models/' + name + '.json'
      if (visited.size > 32 || visited.has(relative)) throw new Error('模型父级循环或层级过深')
      visited.add(relative)
      const parent = await read(project, relative)
      if (parent) { hash.update(parent); slots = await display(object(JSON.parse(parent))) }
      else if (namespace === 'minecraft') slots = builtinParents[name] ?? (['block/cube_all', 'block/cube'].includes(name) ? builtinParents['block/block'] : {})
    }
    const own = current.display === undefined ? {} : object(current.display)
    const local = Object.fromEntries(Object.entries(own).filter(([k]) => isPlacementSlot(k)))
    for (const view of ['firstperson','thirdperson']) {
      const left = view + '_lefthand', right = view + '_righthand'
      if (local[right] && !local[left]) local[left] = local[right]
    }
    return { ...slots, ...local }
  }
  hash.update(source)
  const slots = await display(model)
  return { state: { file, baseline: hash.digest('hex'), slots }, model }
}
export const wearablePlacementPath = (id: string) => `.modmind/item-fittings/${id}.json`

export async function readWearablePlacement(project: ProjectInfo, resource: unknown): Promise<PlacementState> {
  const file = wearablePlacementPath(projectItemId(project, resource))
  const source = await read(project, file)
  let slots: PlacementState['slots'] = {}
  if (source !== null) {
    try {
      const saved = object(JSON.parse(source))
      if (!Object.keys(saved).every(isWearableSlot)) throw new Error('未知挂点')
      if (Object.keys(saved).length) checkChanges(saved)
      slots = saved
    } catch {
      throw new Error(`试戴记录格式有误，修正 ${file} 后可重试`)
    }
  }
  return { file, baseline: createHash('sha256').update(source ?? '').digest('hex'), slots }
}

export async function writePlacementInto(project: ProjectInfo, id: string, edit: PlacementEdit, writes: Map<string, string>): Promise<void> {
  checkChanges(edit?.slots)
  const entries = Object.entries(edit.slots)
  const fittings = entries.filter(([slot]) => isWearableSlot(slot))
  const transforms = entries.filter(([slot]) => isPlacementSlot(slot))
  if (fittings.length) {
    const state = await readWearablePlacement(project, id)
    if ((edit.wearableBaseline ?? edit.baseline) !== state.baseline) throw new Error('试戴参数已变化，请重新载入后再保存')
    writes.set(state.file, json({ ...state.slots, ...Object.fromEntries(fittings) }))
  }
  if (!transforms.length) return
  const { state, model } = await readPlacement(project, id)
  if (state.baseline !== edit.baseline) throw new Error('物品模型已变化，请重新载入后再保存摆放')
  const pending = writes.get(state.file)
  const next = pending ? object(JSON.parse(pending)) : model
  const display = { ...object(next.display ?? {}) }
  // Java uses a local right-hand transform for both hands if the left is absent.
  for (const view of ['firstperson','thirdperson'] as const) {
    const left = `${view}_lefthand` as const, right = `${view}_righthand` as const
    if (edit.slots[right] && !edit.slots[left] && !display[left]) display[left] = slotPose(state.slots,left)
  }
  for (const [slot, pose] of transforms) display[slot] = { ...object(display[slot] ?? {}), ...pose }
  writes.set(state.file, json({ ...next, display }))
}
// A managed item's display belongs to the placement editor. Preserve it across texture edits.
export function mergeGeneratedModel(current: string, previous: string, next: string): string | undefined {
  try {
    const { display, ...base } = object(JSON.parse(current))
    if (!isDeepStrictEqual(base, JSON.parse(previous))) return undefined
    return display === undefined ? next : json({ ...JSON.parse(next), display })
  } catch { return undefined }
}
