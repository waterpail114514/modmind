import { useState } from 'react'
import { Package } from 'lucide-react'
import type { ModpackSearchHit } from '../../../src/shared/types'

// Local editorial aliases from Moko Launcher, src/shared/modNames.ts (AGPL-3.0-only).
// The external MC 百科 dataset is queried separately through ModMind's existing client.
const aliases = [
  ['sodium', '钠', 'Sodium', 'sodium'],
  ['lithium', '锂', 'Lithium', 'lithium'],
  ['iris', 'Iris 光影', 'Iris Shaders', 'iris'],
  ['indium', '铟', 'Indium', 'indium'],
  ['ferrite-core', '铁氧体磁芯', 'FerriteCore', 'ferritecore'],
  ['modernfix', '现代化修复', 'ModernFix', 'modernfix'],
  ['entityculling', '实体渲染剔除', 'Entity Culling', 'entityculling'],
  ['immediatelyfast', '即时优化', 'ImmediatelyFast', 'immediatelyfast'],
  ['moreculling', '更多渲染剔除', 'More Culling', 'moreculling'],
  ['dynamic-fps', '动态帧率', 'Dynamic FPS', 'dynamic_fps'],
  ['jei', 'JEI 物品管理器', 'Just Enough Items', 'jei'],
  ['rei', 'REI 物品管理器', 'Roughly Enough Items', 'roughlyenoughitems'],
  ['emi', 'EMI 物品管理器', 'EMI', 'emi'],
  ['appleskin', '苹果皮', 'AppleSkin', 'appleskin'],
  ['jade', '玉', 'Jade', 'jade'],
  ['wthit', '这是什么', 'WTHIT', 'wthit'],
  ['the-one-probe', '探测器', 'The One Probe', 'theoneprobe'],
  ['mouse-tweaks', '鼠标手势', 'Mouse Tweaks', 'mousetweaks'],
  ['inventory-profiles-next', '背包整理', 'Inventory Profiles Next', 'inventoryprofilesnext'],
  ['controlling', '按键冲突显示', 'Controlling', 'controlling'],
  ['cloth-config', '布料配置', 'Cloth Config', 'cloth-config,cloth_config'],
  ['modmenu', '模组菜单', 'Mod Menu', 'modmenu'],
  ['architectury-api', 'Architectury 架构 API', 'Architectury API', 'architectury'],
  ['curios', 'Curios 饰品栏', 'Curios API', 'curios'],
  ['trinkets', 'Trinkets 饰品栏', 'Trinkets', 'trinkets'],
  ['geckolib', 'GeckoLib 动画库', 'GeckoLib', 'geckolib,geckolib3'],
  ['create', '机械动力', 'Create', 'create'],
  ['waystones', '传送石碑', 'Waystones', 'waystones'],
  ['xaeros-minimap', 'Xaero 的小地图', 'Xaero’s Minimap', 'xaerominimap'],
  ['xaeros-world-map', 'Xaero 的世界地图', 'Xaero’s World Map', 'xaeroworldmap'],
  ['journeymap', '旅行地图', 'JourneyMap', 'journeymap'],
  ['ftb-quests', 'FTB 任务', 'FTB Quests', 'ftbquests'],
  ['ftb-teams', 'FTB 队伍', 'FTB Teams', 'ftbteams'],
  ['ftb-library', 'FTB 库', 'FTB Library', 'ftblibrary'],
  ['patchouli', '帕秋莉手册', 'Patchouli', 'patchouli'],
  ['sophisticated-backpacks', '精妙背包', 'Sophisticated Backpacks', 'sophisticatedbackpacks'],
  ['sophisticated-core', '精妙核心', 'Sophisticated Core', 'sophisticatedcore'],
  ['ae2', '应用能源 2', 'Applied Energistics 2', 'ae2,appliedenergistics2'],
  ['mekanism', '通用机械', 'Mekanism', 'mekanism'],
  ['terrablender', '地形混合器', 'TerraBlender', 'terrablender'],
  ['biomes-o-plenty', '超多生物群系', 'Biomes O’ Plenty', 'biomesoplenty'],
  ['farmers-delight', '农夫乐事', 'Farmer’s Delight', 'farmersdelight'],
  ['botania', '植物魔法', 'Botania', 'botania'],
  ['twilightforest', '暮色森林', 'The Twilight Forest', 'twilightforest'],
  ['cloth-api', 'Cloth API', 'Cloth API', 'cloth'],
  ['fabric-api', 'Fabric API', 'Fabric API', 'fabric-api'],
  ['fabric-language-kotlin', 'Fabric Kotlin 语言支持', 'Fabric Language Kotlin', 'fabric-language-kotlin'],
] as const

const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
const keys = new Map<string, (typeof aliases)[number] | null>()
for (const entry of aliases) {
  for (const name of [...entry.slice(0, 3), ...entry[3].split(',')]) {
    const key = normalize(name)
    const previous = keys.get(key)
    keys.set(key, previous === undefined || previous === entry ? entry : null)
  }
}

export function catalogAlias(...names: string[]) {
  for (const name of names) {
    const match = keys.get(normalize(name))
    if (match) return { title: match[1], original: match[2] }
  }
  return undefined
}

export const providerLabels = { all: '全部平台', modrinth: 'Modrinth', curseforge: 'CurseForge', mcmod: 'MC 百科' }
export type CatalogHit = ModpackSearchHit & { original?: string; localized?: string }
export const hitKey = (item: Pick<CatalogHit, 'provider' | 'projectId'>) => item.provider + ':' + item.projectId

export function CatalogIcon({ hit }: { hit: CatalogHit }): React.JSX.Element {
  const [failed, setFailed] = useState('')
  return <span className="catalog-icon">
    {hit.iconUrl && failed !== hit.iconUrl ? <img loading="lazy" src={hit.iconUrl} alt="" onError={() => setFailed(hit.iconUrl!)} /> : <Package size={20} />}
  </span>
}
