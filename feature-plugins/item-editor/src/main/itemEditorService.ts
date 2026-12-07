import fs from 'node:fs/promises'
import { recordDiagnosticArtifact } from '../../../../src/main/diagnosticArtifacts'
import { constants } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import type { ItemEditorSaveInput, ItemEditorState, ManagedItem, ManagedItemKind } from '../../../../src/shared/itemEditor'
import { itemAttackDamageIsInteger } from '../../../../src/shared/itemEditor'
import type { ProjectInfo } from '../../../../src/shared/types'
import { compareMinecraftVersions } from '../../../../src/main/loaderCompatibility'
import { discoverSourceItems, javaRegistrations, readItemLanguages, sourceBaseline } from './itemSourceIndex'
import { generatedItemJava, itemEditorPaths, itemEditorSupportReason, supportsBasicBlocks } from './itemEditorGenerator'
import { assertContentTarget, installContentTransaction } from '../../../../src/main/contentInstallTransaction'

import { mergeGeneratedModel, projectItemId, wearablePlacementPath, writePlacementInto } from './itemPlacement'
import type { PlacementEdit } from '../../placement'

const metadataPath = '.modmind/item-editor.json'

interface ItemDocument { revision: number; items: ManagedItem[] }
const activeMutations = new Set<string>()

async function mutateProject<T>(project: ProjectInfo, action: () => Promise<T>): Promise<T> {
  const key = path.resolve(project.path).toLowerCase()
  if (activeMutations.has(key)) throw new Error('物品编辑器正在保存，请稍后重试')
  activeMutations.add(key)
  try { return await action() }
  finally { activeMutations.delete(key) }
}

function target(project: ProjectInfo, relative: string): string {
  return path.join(project.path, ...relative.split('/'))
}

async function assertNoSymlinks(project: ProjectInfo, relative: string): Promise<void> {
  await assertContentTarget(project.path, target(project, relative))
  let current = project.path
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    const stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (stat?.isSymbolicLink()) throw new Error(`${relative} 经过符号链接，无法由物品编辑器修改`)
  }
}

async function readOptional(file: string): Promise<string | null> {
  try { return await fs.readFile(file, 'utf8') }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
}

function validItem(value: unknown, legacy = false): value is ManagedItem {
  if (!value || typeof value !== 'object') return false
  const item = value as ManagedItem
  return typeof item.id === 'string' && /^[a-z0-9_]+$/.test(item.id) && item.id.length <= 64
    && typeof item.name === 'string' && item.name.trim().length > 0 && item.name.length <= 80
    && typeof item.englishName === 'string' && item.englishName.trim().length > 0 && item.englishName.length <= 80
    && Number.isInteger(item.stackSize) && item.stackSize >= 1 && item.stackSize <= 99
    && Number.isInteger(item.durability) && item.durability >= 0 && item.durability <= 100000
    && (item.durability === 0 || item.stackSize === 1)
    && typeof item.texture === 'string' && /^[a-z][a-z0-9_]*:(?:item|block)\/[a-z0-9_./-]+$/.test(item.texture)
    && ((legacy && item.kind === undefined) || ['item', 'sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'armor', 'block'].includes(item.kind))
    && (item.kind === undefined || item.kind === 'item' || item.kind === 'block' || item.stackSize === 1)
    && (item.kind === undefined || item.kind === 'item' || item.kind === 'block' || item.durability > 0)
    && (item.kind !== 'block' || item.durability === 0 && typeof item.hardness === 'number' && Number.isFinite(item.hardness) && item.hardness >= 0 && item.hardness <= 100)
    && (item.kind === undefined || !['sword', 'pickaxe', 'axe', 'shovel', 'hoe'].includes(item.kind)
      || (['wood', 'stone', 'iron', 'gold', 'diamond', 'netherite'].includes(item.tier ?? '')
        && typeof item.attackDamage === 'number' && Number.isFinite(item.attackDamage) && item.attackDamage >= 0 && item.attackDamage <= 100
        && typeof item.attackSpeed === 'number' && Number.isFinite(item.attackSpeed) && item.attackSpeed >= -4 && item.attackSpeed <= 4))
    && (item.kind !== 'sword' || Number.isInteger(item.attackDamage))
    && (item.kind !== 'armor' || (['helmet', 'chestplate', 'leggings', 'boots'].includes(item.armorSlot ?? '')
      && ['leather', 'chain', 'iron', 'gold', 'diamond', 'netherite'].includes(item.armorMaterial ?? '')))
}

async function readDocument(project: ProjectInfo): Promise<ItemDocument> {
  const source = await readOptional(target(project, metadataPath))
  if (!source) return { revision: 0, items: [] }
  const value = JSON.parse(source) as ItemDocument
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.items)
    || !value.items.every(item => validItem(item, true)) || new Set(value.items.map(item => item.id)).size !== value.items.length) {
    throw new Error('物品编辑器数据无效，请检查 .modmind/item-editor.json')
  }
  return { revision: value.revision, items: value.items.map(item => ({ ...item, kind: (item.kind ?? 'item') as ManagedItemKind })) }
}

function modelText(texture: string): string {
  return `${JSON.stringify({ parent: 'minecraft:item/generated', textures: { layer0: texture } }, null, 2)}\n`
}

function legacyJavaText(project: ProjectInfo, items: ManagedItem[]): string {
  const identifier = compareMinecraftVersions(project.minecraftVersion, '1.21') >= 0
    ? 'Identifier.of(MOD_ID, id)' : 'new Identifier(MOD_ID, id)'
  const lines = items.map(item => {
    const settings = `new Item.Settings().maxCount(${item.stackSize})${item.durability ? `.maxDamage(${item.durability})` : ''}`
    return `        register(${JSON.stringify(item.id)}, new Item(${settings}));`
  })
  return `// Generated by ModMind item editor. Edit items in the app.
package dev.modmind.${project.namespace}.generated;

import net.fabricmc.api.ModInitializer;
import net.minecraft.item.Item;
import net.minecraft.registry.Registries;
import net.minecraft.registry.Registry;
import net.minecraft.util.Identifier;

public final class ModMindItems implements ModInitializer {
    private static final String MOD_ID = ${JSON.stringify(project.namespace)};

    @Override
    public void onInitialize() {
${lines.join('\n')}
    }

    private static void register(String id, Item item) {
        Registry.register(Registries.ITEM, ${identifier}, item);
    }
}
`
}

function parseObject(source: string, label: string): Record<string, unknown> {
  const value: unknown = JSON.parse(source)
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} 不是 JSON 对象`)
  return value as Record<string, unknown>
}

function languagePath(project: ProjectInfo, locale: string): string {
  return `${itemEditorPaths(project).assets}/lang/${locale}.json`
}

function itemModelFiles(project: ProjectInfo, item: ManagedItem): Array<[path: string, text: string]> {
  const assets = itemEditorPaths(project).assets
  if (item.kind === 'block') {
    const id = project.namespace + ':' + item.id
    const model = project.namespace + ':block/' + item.id
    const table = project.minecraftVersion === '1.21.1' ? 'loot_table' : 'loot_tables'
    const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'
    return [
      [`${assets}/blockstates/${item.id}.json`, json({ variants: { '': { model } } })],
      [`${assets}/models/block/${item.id}.json`, json({ parent: 'minecraft:block/cube_all', textures: { all: item.texture } })],
      [`${assets}/models/item/${item.id}.json`, json({ parent: model })],
      [`src/main/resources/data/${project.namespace}/${table}/blocks/${item.id}.json`, json({ type: 'minecraft:block', pools: [{ rolls: 1, entries: [{ type: 'minecraft:item', name: id }], conditions: [{ condition: 'minecraft:survives_explosion' }] }] })]
    ]
  }
  const files: Array<[string, string]> = [[`${assets}/models/item/${item.id}.json`, modelText(item.texture)]]
  if (project.minecraftVersion === '26.3') {
    const definition = { model: { type: 'minecraft:model', model: `${project.namespace}:item/${item.id}` } }
    files.push([`${assets}/items/${item.id}.json`, `${JSON.stringify(definition, null, 2)}\n`])
  }
  return files
}

async function assertManagedFiles(project: ProjectInfo, oldItems: ManagedItem[], nextItems: ManagedItem[]): Promise<Map<string, string>> {
  const paths = itemEditorPaths(project)
  const previousModels = new Map(oldItems.flatMap(item => itemModelFiles(project, item)))
  const nextModels = new Map(nextItems.flatMap(item => itemModelFiles(project, item)))
  for (const relative of [metadataPath, paths.java, ...(paths.descriptor ? [paths.descriptor] : []), languagePath(project, 'zh_cn'), languagePath(project, 'en_us'), ...new Set([...previousModels.keys(), ...nextModels.keys()])]) {
    await assertNoSymlinks(project, relative)
  }
  const writes = new Map<string, string>()
  const currentJava = await readOptional(target(project, paths.java))
  if (currentJava !== null && currentJava !== generatedItemJava(project, oldItems)
    && !(project.loader === 'fabric' && currentJava === legacyJavaText(project, oldItems))) throw new Error('生成的 Java 文件已被手动修改；请先处理冲突')
  if (nextItems.length || currentJava !== null) writes.set(paths.java, generatedItemJava(project, nextItems))

  if (paths.descriptor) {
    const descriptorSource = await readOptional(target(project, paths.descriptor))
    if (!descriptorSource) throw new Error(`缺少 ${paths.descriptor}`)
    const descriptor = parseObject(descriptorSource, paths.descriptor)
    const root = project.loader === 'quilt' ? descriptor.quilt_loader as Record<string, unknown> : descriptor
    if (!root || root.id !== project.namespace) throw new Error('模组描述文件的 ID 与项目命名空间不一致')
    const entrypoints = root.entrypoints && typeof root.entrypoints === 'object' && !Array.isArray(root.entrypoints)
      ? root.entrypoints as Record<string, unknown> : {}
    const key = project.loader === 'quilt' ? 'init' : 'main'
    const main = entrypoints[key] === undefined ? [] : entrypoints[key]
    if (!Array.isArray(main) || !main.every(value => typeof value === 'string')) throw new Error('模组入口格式暂不支持自动修改')
    if (project.loader === 'fabric' && nextItems.some(item => item.kind === 'block')) {
      const deps = descriptor.depends
      if (deps !== undefined && (!deps || typeof deps !== 'object' || Array.isArray(deps))) throw new Error('模组描述文件的 depends 格式无效')
      const dependencies = deps as Record<string, unknown> | undefined
      if (!dependencies?.['fabric-api'] && !dependencies?.['fabric-registry-sync-v0']) {
        descriptor.depends = { ...dependencies, 'fabric-registry-sync-v0': '*' }
        writes.set(paths.descriptor, JSON.stringify(descriptor, null, 2) + '\n')
      }
    }
    const entry = `dev.modmind.${project.namespace}.generated.ModMindItems`
    if (nextItems.length && !main.includes(entry)) {
      root.entrypoints = { ...entrypoints, [key]: [...main, entry] }
      writes.set(paths.descriptor, `${JSON.stringify(descriptor, null, 2)}\n`)
    }
  }

  const oldById = new Map(oldItems.map(item => [item.id, item]))
  for (const [relative, text] of nextModels) {
    const current = await readOptional(target(project, relative))
    const previous = previousModels.get(relative)
    if (current !== null && previous !== undefined && relative.includes('/models/item/')) {
      if (previous === text) continue
      const merged = mergeGeneratedModel(current, previous, text)
      if (merged === undefined) throw new Error(`${relative} 是自定义模型，请在模型中修改贴图`)
      writes.set(relative, merged)
      continue
    }
    if (current !== null && current !== previousModels.get(relative)) throw new Error(`${relative} 已存在或被手动修改`)
    writes.set(relative, text)
  }
  for (const [relative, text] of previousModels) {
    if (nextModels.has(relative)) continue
    const current = await readOptional(target(project, relative))
    if (current !== null && current !== text && !(relative.includes('/models/item/') && mergeGeneratedModel(current, text, text))) throw new Error(`${relative} 已被手动修改`)
  }

  for (const [locale, field] of [['zh_cn', 'name'], ['en_us', 'englishName']] as const) {
    const relative = languagePath(project, locale)
    const source = await readOptional(target(project, relative))
    const language = source ? parseObject(source, relative) : {}
    for (const previous of oldItems) {
      const key = `${previous.kind === 'block' ? 'block' : 'item'}.${project.namespace}.${previous.id}`
      if (language[key] !== undefined && language[key] !== previous[field]) throw new Error(`${relative} 中 ${key} 已被手动修改`)
      if (!nextItems.some(item => item.id === previous.id)) delete language[key]
    }
    for (const item of nextItems) {
      const key = `${item.kind === 'block' ? 'block' : 'item'}.${project.namespace}.${item.id}`
      if (!oldById.has(item.id) && language[key] !== undefined) throw new Error(`${relative} 中 ${key} 已存在`)
      language[key] = item[field]
    }
    if (nextItems.length || source) writes.set(relative, `${JSON.stringify(language, null, 2)}\n`)
  }
  return writes
}

async function textureList(project: ProjectInfo): Promise<string[]> {
  const relative = `${itemEditorPaths(project).assets}/textures/item`
  const entries = await fs.readdir(target(project, relative), { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return entries.filter(entry => entry.isFile() && /^[a-z0-9_]+\.png$/.test(entry.name))
    .map(entry => `${project.namespace}:item/${entry.name.slice(0, -4)}`).sort()
}

export async function listManagedItems(project: ProjectInfo): Promise<ItemEditorState> {
  const reason = itemEditorSupportReason(project)
  if (reason) {
    const javaSourceProject = !project.draft && project.kind === 'mod' && ['fabric','forge','neoforge','quilt'].includes(project.loader) && /^[a-z][a-z0-9_]*$/.test(project.namespace)
    const sources = javaSourceProject ? await discoverSourceItems(project) : { sourceItems: [] }
    const document = sources.sourceItems.length ? await readDocument(project) : { revision: 0 }
    return { supported: false, supportedKinds: [], reason, revision: document.revision, items: [], textures: [], ...sources }
  }
  const document = await readDocument(project)
  const [textures, sources] = await Promise.all([textureList(project), discoverSourceItems(project)])
  const supportsBlocks = supportsBasicBlocks(project)
  const supportedKinds: ManagedItemKind[] = ['item', 'sword', 'pickaxe', 'axe', 'shovel', 'hoe', 'armor']
  if (supportsBlocks) supportedKinds.push('block')
  return { supported: true, supportedKinds, supportsBlocks, revision: document.revision, items: document.items, textures, ...sources }
}

async function applyItems(project: ProjectInfo, document: ItemDocument, nextItems: ManagedItem[], sourceWrites?: Map<string, string>): Promise<ItemEditorState> {
  const writes = sourceWrites ?? await assertManagedFiles(project, document.items, nextItems)
  const next = { revision: document.revision + 1, items: nextItems }
  writes.set(metadataPath, `${JSON.stringify(next, null, 2)}\n`)
  const removals = document.items.filter(item => !nextItems.some(nextItem => nextItem.id === item.id)).flatMap(item => [...itemModelFiles(project, item).map(([file]) => file), wearablePlacementPath(item.id)])
  const stagingRoot = target(project, '.modmind/item-editor-staging')
  await assertContentTarget(project.path, stagingRoot)
  await fs.mkdir(stagingRoot, { recursive: true })
  const staging = await fs.mkdtemp(path.join(stagingRoot, 'save-'))
  try {
    const entries: Array<{ source: string | null; destination: string }> = []
    for (const [relative, content] of writes) {
      const source = path.join(staging, String(entries.length))
      await fs.writeFile(source, content, 'utf8')
      entries.push({ source, destination: target(project, relative) })
    }
    entries.push(...removals.map(relative => ({ source: null, destination: target(project, relative) })))
    await recordDiagnosticArtifact(project,'item-save-plan',{entries:[...writes].map(([name,content])=>({name,data:Buffer.from(content)})),metadata:{revision:next.revision,removed:removals}})
    const result = await installContentTransaction(project.path, entries, () => listManagedItems(project))
    await recordDiagnosticArtifact(project,'item-files-saved',{entries:[...writes.keys()].map(name=>({name,path:target(project,name)})),metadata:{revision:result.revision,removed:removals}})
    return result
  } finally { await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined) }
}

export async function saveManagedItem(project: ProjectInfo, input: ItemEditorSaveInput & { placement?: PlacementEdit }): Promise<ItemEditorState> {
  return mutateProject(project, async () => {
    const reason = itemEditorSupportReason(project)
    if (reason && !(input?.source && !project.draft && project.kind === 'mod' && /^[a-z][a-z0-9_]*$/.test(project.namespace) && ['fabric','quilt','forge','neoforge'].includes(project.loader))) throw new Error(reason)
    if (!input || !validItem(input.item)) throw new Error('物品字段无效：检查 ID、名称、堆叠数、耐久和贴图')
    if (itemAttackDamageIsInteger(project.minecraftVersion, input.item.kind) && !Number.isInteger(input.item.attackDamage)) throw new Error('当前物品的攻击伤害必须为整数')
    const document = await readDocument(project)
    if (input.revision !== document.revision) throw new Error('物品列表刚被其他操作改过，请重新打开这条物品再保存')
    const item = { ...input.item, name: input.item.name.trim(), englishName: input.item.englishName.trim() }
    if (input.source) {
      const { sourceItems } = await discoverSourceItems(project)
      const entry = sourceItems.find(candidate => candidate.id === item.id && candidate.path === input.source!.path)
      if (!entry || entry.baseline !== input.source.baseline) throw new Error('这条物品的源码在编辑期间被改动，请重新打开后再比较修改')
      const java = await fs.readFile(target(project, entry.path), 'utf8')
      const langs = await readItemLanguages(project)
      const key = [entry.kind, project.namespace, entry.id].join('.')
      if (sourceBaseline(java, langs.zh_cn[key], langs.en_us[key]) !== entry.baseline) throw new Error('这条物品的源码在编辑期间被改动，请重新打开后再比较修改')
      const writes = new Map<string, string>()
      if (item.durability !== 0 || item.tier || item.armorSlot || item.attackDamage !== undefined || item.attackSpeed !== undefined ||
          item.texture !== (entry.kind === 'block' ? 'minecraft:block/bricks' : 'minecraft:item/iron_ingot') ||
          entry.kind === 'block' && item.hardness !== 2) throw new Error('源码条目支持修改名称和可定位的堆叠数，其他属性请打开源码')
      if (item.kind !== entry.kind || item.stackSize !== (entry.stackSize ?? 64) && entry.stackSize === undefined) throw new Error('该源码注册项仅支持编辑名称')
      if (entry.stackSize !== undefined && entry.stackSize !== item.stackSize) {
        const matches = javaRegistrations(java, project.namespace).filter(candidate => candidate.id === item.id && candidate.kind === 'item')
        const stack = matches.length === 1 ? matches[0].stack : null
        if (!stack) throw new Error('注册位置不唯一，请在源码中修改')
        const literal = stack.from === stack.to
          ? `.${stack.method}(${item.stackSize})`
          : String(item.stackSize)
        writes.set(entry.path, java.slice(0, stack.from) + literal + java.slice(stack.to))
      }
      for (const [locale, field] of [['zh_cn','name'], ['en_us','englishName']] as const) {
        if (item[field] !== entry[field]) writes.set(languagePath(project, locale), JSON.stringify({ ...langs[locale], [key]: item[field] }, null, 2) + '\n')
      }
      if (input.placement) await writePlacementInto(project, item.id, input.placement, writes)
      return applyItems(project, document, document.items, writes)
    }
    if (item.kind === 'block' && !supportsBasicBlocks(project)) throw new Error('普通方块制作支持 Fabric 1.20.1 和 1.21.1')
    const index = document.items.findIndex(existing => existing.id === item.id)
    const nextItems = [...document.items]
    if (index < 0 && (await discoverSourceItems(project)).sourceItems.some(entry => entry.id === item.id)) throw new Error('项目源码已注册此 ID，请选择已有条目进行编辑')
    if (index >= 0 && (item.kind === 'block') !== (document.items[index].kind === 'block')) throw new Error('已注册的物品和方块不能互换类型')
    if (index < 0) nextItems.push(item)
    else nextItems[index] = item
    const writes = await assertManagedFiles(project, document.items, nextItems)
    if (input.placement) {
      if (index < 0) throw new Error('请先创建物品再调整摆放')
      await writePlacementInto(project, item.id, input.placement, writes)
    }
    return applyItems(project, document, nextItems, writes)
  })
}

export async function saveItemPlacement(project: ProjectInfo, resource: unknown, revision: unknown, edit: PlacementEdit): Promise<ItemEditorState> {
  const id = projectItemId(project, resource)
  return mutateProject(project, async () => {
    const document = await readDocument(project)
    if (document.revision !== revision) throw new Error('物品列表已变化，请重新载入后再调整摆放')
    const state = await listManagedItems(project)
    if (![...state.items, ...(state.sourceItems ?? [])].some(item => item.id === id)) throw new Error('请选择已注册的项目物品')
    const writes = new Map<string, string>()
    await writePlacementInto(project, id, edit, writes)
    return applyItems(project, document, document.items, writes)
  })
}

export async function removeManagedItem(project: ProjectInfo, id: string, revision: number): Promise<ItemEditorState> {
  return mutateProject(project, async () => {
    const reason = itemEditorSupportReason(project)
    if (reason) throw new Error(reason)
    const document = await readDocument(project)
    if (revision !== document.revision) throw new Error('物品列表刚被其他操作改过，请重新打开这条物品再删除')
    if (!document.items.some(item => item.id === id)) throw new Error('物品不存在')
    return applyItems(project, document, document.items.filter(item => item.id !== id))
  })
}

export async function importItemTexture(project: ProjectInfo, source: string): Promise<string> {
  const reason = itemEditorSupportReason(project)
  if (reason) throw new Error(reason)
  const name = path.basename(source).toLowerCase()
  if (!/^[a-z0-9_]+\.png$/.test(name)) throw new Error('贴图文件名只能包含小写字母、数字和下划线')
  const bytes = await fs.readFile(source)
  if (bytes.length > 4 * 1024 * 1024 || bytes.length < 8 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('请选择不超过 4 MB 的 PNG 图片')
  const metadata = await sharp(bytes).metadata().catch(() => { throw new Error('PNG 图片无法读取') })
  if (metadata.format !== 'png' || !metadata.width || !metadata.height || metadata.width > 1024 || metadata.height > 1024) throw new Error('贴图尺寸不能超过 1024 × 1024')
  const relative = `${itemEditorPaths(project).assets}/textures/item/${name}`
  await assertNoSymlinks(project, relative)
  const destination = target(project, relative)
  await fs.mkdir(path.dirname(destination), { recursive: true })
  await fs.copyFile(source, destination, constants.COPYFILE_EXCL)
  return `${project.namespace}:item/${name.slice(0, -4)}`
}
