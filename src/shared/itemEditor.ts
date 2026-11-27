export type ManagedItemKind = 'item' | 'sword' | 'pickaxe' | 'axe' | 'shovel' | 'hoe' | 'armor' | 'block'
export type VanillaItemKind = ManagedItemKind
export type ManagedItemTier = 'wood' | 'stone' | 'iron' | 'gold' | 'diamond' | 'netherite'
export type ManagedArmorSlot = 'helmet' | 'chestplate' | 'leggings' | 'boots'
export type ManagedArmorMaterial = 'leather' | 'chain' | 'iron' | 'gold' | 'diamond' | 'netherite'

export function createItemSearch(query: string) {
  const term = query.trim().toLowerCase()
  return (id: string, name: string, englishName = '') =>
    !term || `${name} ${englishName} ${id}`.toLowerCase().includes(term)
}

export function itemAttackDamageIsInteger(version: string, kind: ManagedItemKind): boolean {
  return kind === 'sword' || (version === '1.18.2' || version === '1.20.1') && (kind === 'pickaxe' || kind === 'hoe')
}

export interface ManagedItem {
  id: string
  name: string
  englishName: string
  kind: ManagedItemKind
  stackSize: number
  durability: number
  texture: string
  tier?: ManagedItemTier
  attackDamage?: number
  attackSpeed?: number
  hardness?: number
  armorSlot?: ManagedArmorSlot
  armorMaterial?: ManagedArmorMaterial
}

export interface ProjectSourceItem {
  id: string
  kind: 'item' | 'block'
  name: string
  englishName: string
  path: string
  baseline: string
  stackSize?: number
}

export function sourceItemDefinition(item: ProjectSourceItem): ManagedItem {
  return { id: item.id, name: item.name, englishName: item.englishName, kind: item.kind, stackSize: item.stackSize ?? 64,
    durability: 0, texture: item.kind === 'block' ? 'minecraft:block/bricks' : 'minecraft:item/iron_ingot',
    ...(item.kind === 'block' ? { hardness: 2 } : {}) }
}

export interface ItemEditorChange {
  projectPath: string
  revision: number
  id: string
}

export interface ItemEditorState {
  supported: boolean
  reason?: string
  revision: number
  items: ManagedItem[]
  textures: string[]
  sourceItems?: ProjectSourceItem[]
  sourceWarning?: string
  supportedKinds?: ManagedItemKind[]
  supportsBlocks?: boolean
}

export interface VanillaItem {
  id: string
  name: string
  englishName: string
  kind: VanillaItemKind
  stackSize: number
  maxDurability?: number
}

export interface ItemEditorSaveInput {
  revision: number
  item: ManagedItem
  source?: { path: string; baseline: string }
}

export interface ItemEditorApi {
  onChanged?: (listener: (change: ItemEditorChange) => void) => () => void
  list: (projectPath: string) => Promise<ItemEditorState>
  catalog: (projectPath: string) => Promise<VanillaItem[]>
  save: (projectPath: string, input: ItemEditorSaveInput) => Promise<ItemEditorState>
  remove: (projectPath: string, id: string, revision: number) => Promise<ItemEditorState>
  importTexture: (projectPath: string) => Promise<string | null>
}
