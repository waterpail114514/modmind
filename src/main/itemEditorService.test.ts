import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import type { ProjectInfo } from '../shared/types'
import type { ManagedItem } from '../shared/itemEditor'
import { importItemTexture, listManagedItems, removeManagedItem, saveManagedItem } from "../../feature-plugins/item-editor/src/main/itemEditorService"

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }))) })

async function fixture(version = '1.21.1', loader: ProjectInfo['loader'] = 'fabric'): Promise<ProjectInfo> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-items-'))
  roots.push(root)
  if (loader === 'fabric' || loader === 'quilt') {
    const file = path.join(root, `src/main/resources/${loader}.mod.json`)
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, loader === 'quilt'
      ? JSON.stringify({ quilt_loader: { id: 'sample', entrypoints: { init: ['dev.modmind.sample.ModMindEntry'] } } })
      : JSON.stringify({ id: 'sample', entrypoints: { main: ['dev.modmind.sample.ModMindEntry'] } }))
  }
  return { kind: 'mod', name: 'Sample', namespace: 'sample', path: root, loader, minecraftVersion: version, createdAt: '' }
}

const item: ManagedItem = { id: 'copper_hammer', name: '铜锤', englishName: 'Copper Hammer', kind: 'item', stackSize: 1, durability: 256, texture: 'minecraft:item/iron_ingot' }

describe('managed item editor', () => {
  it('creates, edits and removes item registrations and resources without replacing other entries', async () => {
    const project = await fixture()
    const langPath = path.join(project.path, 'src/main/resources/assets/sample/lang/zh_cn.json')
    await fs.mkdir(path.dirname(langPath), { recursive: true })
    await fs.writeFile(langPath, JSON.stringify({ 'item.sample.existing': '保留' }))
    const created = await saveManagedItem(project, { revision: 0, item })
    expect(created.revision).toBe(1)
    const descriptor = JSON.parse(await fs.readFile(path.join(project.path, 'src/main/resources/fabric.mod.json'), 'utf8'))
    expect(descriptor.entrypoints.main).toEqual(['dev.modmind.sample.ModMindEntry', 'dev.modmind.sample.generated.ModMindItems'])
    const javaPath = path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java')
    expect(await fs.readFile(javaPath, 'utf8')).toContain('new Item.Properties().stacksTo(1).durability(256)')
    expect(await fs.readFile(javaPath, 'utf8')).toContain('ResourceLocation.fromNamespaceAndPath(MOD_ID, id)')
    expect(JSON.parse(await fs.readFile(langPath, 'utf8'))).toMatchObject({ 'item.sample.existing': '保留', 'item.sample.copper_hammer': '铜锤' })

    const updated = await saveManagedItem(project, { revision: 1, item: { ...item, name: '铜制锤' } })
    expect(updated.revision).toBe(2)
    expect(JSON.parse(await fs.readFile(langPath, 'utf8'))['item.sample.copper_hammer']).toBe('铜制锤')
    const removed = await removeManagedItem(project, item.id, 2)
    expect(removed.items).toEqual([])
    expect(await fs.readFile(javaPath, 'utf8')).not.toContain('register("copper_hammer"')
    expect(JSON.parse(await fs.readFile(langPath, 'utf8'))).toEqual({ 'item.sample.existing': '保留' })
    await expect(fs.access(path.join(project.path, 'src/main/resources/assets/sample/models/item/copper_hammer.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('rejects stale saves and hand-edited generated files', async () => {
    const project = await fixture('1.20.1')
    await saveManagedItem(project, { revision: 0, item })
    await expect(saveManagedItem(project, { revision: 0, item })).rejects.toThrow('物品列表刚被其他操作改过')
    const javaPath = path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java')
    expect(await fs.readFile(javaPath, 'utf8')).toContain('new ResourceLocation(MOD_ID, id)')
    await fs.appendFile(javaPath, '// hand edit\n')
    await expect(saveManagedItem(project, { revision: 1, item: { ...item, name: '新名字' } })).rejects.toThrow('手动修改')
    expect((await listManagedItems(project)).revision).toBe(1)
  })

  it('discovers literal Java registrations, edits source in place and protects stale inputs', async () => {
    const project = await fixture()
    const relative = 'src/main/java/example/Objects.java', file = path.join(project.path, relative)
    const java = 'class Objects { void init(){ Registry.register(BuiltInRegistries.ITEM, ResourceLocation.fromNamespaceAndPath("sample", "coin"), new Item(new Item.Properties())); /* registerItem("comment", new Item()); */ } }'
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.writeFile(file, java)
    const state = await listManagedItems(project)
    expect(state.sourceItems?.map(row => row.id)).toEqual(['coin'])
    const source = state.sourceItems![0]
    const definition = { ...item, id: 'coin', kind: 'item' as const, stackSize: 16, durability: 0, name: '铜币' }
    await expect(saveManagedItem(project, { revision: 0, item: definition })).rejects.toThrow('已注册')
    const updated = await saveManagedItem(project, { revision: 0, item: definition, source: { path: source.path, baseline: source.baseline } })
    expect(updated.sourceItems?.[0]).toMatchObject({ name: '铜币', stackSize: 16 })
    expect(updated.items).toEqual([])
    expect(await fs.readFile(file, 'utf8')).toBe(java.replace('Properties()', 'Properties().stacksTo(16)'))
    await expect(saveManagedItem(project, { revision: updated.revision, item: definition, source })).rejects.toThrow('这条物品的源码在编辑期间被改动')
  })

  it('resolves literal mod ID constants and excludes registrations in other namespaces', async () => {
    const project = await fixture()
    const dir = path.join(project.path, 'src/main/java/demo')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, 'Mod.java'), 'class Mod { static final String MOD_ID = "sample"; }')
    await fs.writeFile(path.join(dir, 'Entries.java'), 'class Entries { static final String MOD_ID = "other"; void init() { Registry.register(BuiltInRegistries.ITEM, new ResourceLocation(Mod.MOD_ID,"own"), new Item(new Item.Properties())); Registry.register(BuiltInRegistries.ITEM, new ResourceLocation(MOD_ID,"foreign"), new Item(new Item.Properties())); } }')
    expect((await listManagedItems(project)).sourceItems?.map(row => row.id)).toEqual(['own'])
  })

  it('keeps registered items visible while a language file is being edited', async () => {
    const project = await fixture()
    await saveManagedItem(project, { revision: 0, item })
    const langPath = path.join(project.path, 'src/main/resources/assets/sample/lang/zh_cn.json')
    await fs.writeFile(langPath, '{')
    const state = await listManagedItems(project)
    expect(state.items[0].id).toBe(item.id)
    expect(state.sourceWarning).toContain('语言文件读取失败')
  })

  it.each(['1.20.1','1.21.1'])('writes, revises and removes a placeable block and its self drop on Fabric %s', async version => {
    const project = await fixture(version)
    const block: ManagedItem = { ...item, id: 'copper_bricks', kind: 'block', texture: 'minecraft:block/bricks', hardness: 2, durability: 0, stackSize: 64 }
    const created = await saveManagedItem(project, { revision: 0, item: block })
    expect(created.items[0]).toMatchObject(block)
    const descriptor = JSON.parse(await fs.readFile(path.join(project.path, 'src/main/resources/fabric.mod.json'), 'utf8'))
    expect(descriptor.depends['fabric-registry-sync-v0']).toBe('*')
    const loot = path.join(project.path, 'src/main/resources/data/sample', version === '1.21.1' ? 'loot_table' : 'loot_tables', 'blocks/copper_bricks.json')
    expect(JSON.parse(await fs.readFile(loot, 'utf8')).pools[0].entries[0].name).toBe('sample:copper_bricks')
    const java = path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java')
    expect(await fs.readFile(java, 'utf8')).toContain('new BlockItem(block')
    await saveManagedItem(project, { revision: 1, item: { ...block, hardness: 4 } })
    expect(await fs.readFile(java, 'utf8')).toContain('strength(4F)')
    await removeManagedItem(project, block.id, 2)
    await expect(fs.stat(loot)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await fs.readFile(java, 'utf8')).not.toContain('copper_bricks')
  })

  it('does not overwrite existing item models and rejects unsupported versions', async () => {
    const project = await fixture()
    const model = path.join(project.path, 'src/main/resources/assets/sample/models/item/copper_hammer.json')
    await fs.mkdir(path.dirname(model), { recursive: true })
    await fs.writeFile(model, '{"parent":"custom"}')
    await expect(saveManagedItem(project, { revision: 0, item })).rejects.toThrow('已存在')
    expect(JSON.parse(await fs.readFile(path.join(project.path, 'src/main/resources/fabric.mod.json'), 'utf8')).entrypoints.main).toHaveLength(1)
    expect((await listManagedItems({ ...project, minecraftVersion: '1.21.4' })).supported).toBe(false)
  })

  it('imports a PNG once and makes it selectable', async () => {
    const project = await fixture()
    const source = path.join(project.path, 'hammer.png')
    await fs.writeFile(source, await sharp({ create: { width: 16, height: 16, channels: 4, background: '#c28143' } }).png().toBuffer())
    expect(await importItemTexture(project, source)).toBe('sample:item/hammer')
    expect((await listManagedItems(project)).textures).toContain('sample:item/hammer')
    await expect(importItemTexture(project, source)).rejects.toMatchObject({ code: 'EEXIST' })
  })

  it.each([['quilt', '1.20.1'], ['forge', '1.20.1'], ['neoforge', '1.21.1']] as const)('writes managed items for %s %s', async (loader, version) => {
    const project = await fixture(version, loader)
    const sword: ManagedItem = { ...item, kind: 'sword', tier: 'iron', attackDamage: 3, attackSpeed: -2.4 }
    const state = await saveManagedItem(project, { revision: 0, item: sword })
    expect(state.items).toHaveLength(1)
    const source = await fs.readFile(path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java'), 'utf8')
    expect(source).toContain('new SwordItem(')
    if (loader === 'quilt') {
      const descriptor = JSON.parse(await fs.readFile(path.join(project.path, 'src/main/resources/quilt.mod.json'), 'utf8'))
      expect(descriptor.quilt_loader.entrypoints.init).toHaveLength(2)
    } else expect(source).toContain('RegisterEvent')
  })

  it('reads records created before equipment types were added', async () => {
    const project = await fixture()
    const metadata = path.join(project.path, '.modmind/item-editor.json')
    await fs.mkdir(path.dirname(metadata), { recursive: true })
    const { kind: _kind, ...legacy } = item
    await fs.writeFile(metadata, JSON.stringify({ revision: 4, items: [legacy] }))
    expect((await listManagedItems(project)).items[0].kind).toBe('item')
    await expect(saveManagedItem(project, { revision: 4, item: { ...item, id: 'another' } })).resolves.toMatchObject({ revision: 5 })
    await expect(saveManagedItem(project, { revision: 5, item: { ...item, id: 'bad', kind: undefined as never } })).rejects.toThrow('字段无效')
  })

  it.each(['fabric', 'quilt', 'forge'] as const)('uses the 1.18.2 equipment and registration APIs on %s', async loader => {
    const project = await fixture('1.18.2', loader)
    await saveManagedItem(project, { revision: 0, item: { ...item, kind: 'armor', armorSlot: 'helmet', armorMaterial: 'chain' } })
    const source = await fs.readFile(path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java'), 'utf8')
    expect(source).toContain('ArmorMaterials.CHAIN, EquipmentSlot.HEAD')
    expect(source).toContain(loader === 'forge' ? 'RegistryEvent.Register<Item>' : 'Registry.ITEM')
  })

  it.each(['fabric', 'forge', 'neoforge'] as const)('publishes and removes the 26.3 item definition on %s', async loader => {
    const project = await fixture('26.3', loader)
    const definition = path.join(project.path, 'src/main/resources/assets/sample/items/copper_hammer.json')
    await saveManagedItem(project, { revision: 0, item })
    const source = await fs.readFile(path.join(project.path, 'src/main/java/dev/modmind/sample/generated/ModMindItems.java'), 'utf8')
    expect(source).toContain('new Item.Properties().setId(key("copper_hammer"))')
    expect(JSON.parse(await fs.readFile(definition, 'utf8'))).toEqual({ model: { type: 'minecraft:model', model: 'sample:item/copper_hammer' } })
    await removeManagedItem(project, item.id, 1)
    await expect(fs.access(definition)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('serializes concurrent saves for the same project', async () => {
    const project = await fixture()
    const results = await Promise.allSettled([
      saveManagedItem(project, { revision: 0, item }),
      saveManagedItem(project, { revision: 0, item: { ...item, id: 'second' } })
    ])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((await listManagedItems(project)).items).toHaveLength(1)
  })
})
