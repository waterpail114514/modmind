import type { VanillaItem } from "../../../../src/shared/itemEditor"
import base from "./data/vanilla-items-1.20.1.json"
import patch from "./data/vanilla-items-1.21.1.patch.json"
import legacy from './data/vanilla-items-1.18.2.delta.json'
import modern from './data/vanilla-items-26.2.delta.json'
import current from './data/vanilla-items-26.3.delta.json'

// The bundled snapshots come from PrismarineJS minecraft-data and Mojang zh_cn assets.
const baseItems = base.items as VanillaItem[]
const removed = new Set(patch.remove)
const updates = new Map((patch.upsert as VanillaItem[]).map(item => [item.id, item]))
const updatedIds = new Set(baseItems.map(item => item.id))
const latestItems = [
  ...baseItems.filter(item => !removed.has(item.id)).map(item => updates.get(item.id) ?? item),
  ...(patch.upsert as VanillaItem[]).filter(item => !updatedIds.has(item.id))
]

// 1.18.2 uses PrismarineJS's shared 1.18 item data at 9b995542ab4a17837dee785439954e43d031b33e.
// 26.2 and 26.3 use the corresponding mcmeta summary and assets tags.
function applyDelta(items: VanillaItem[], delta: { remove: string[]; upsert: Array<Array<string | number>> }): VanillaItem[] {
  const rows = new Map(items.map(item => [item.id, item]))
  for (const id of delta.remove) rows.delete(id)
  for (const values of delta.upsert) {
    const [id, name, englishName, kind, stackSize, maxDurability] = values as [string, string, string, VanillaItem['kind'], number, number?]
    rows.set(id, { id, name, englishName, kind, stackSize, ...(maxDurability === undefined ? {} : { maxDurability }) })
  }
  return [...rows.values()]
}

const legacyItems = applyDelta(baseItems, legacy)
const modernItems = applyDelta(latestItems, modern)
const currentItems = applyDelta(modernItems, current)

export function bundledVanillaItems(version: string): VanillaItem[] | null {
  if (version === '1.20.1') return baseItems
  if (version === '1.21' || version === '1.21.1') return latestItems
  if (version === '1.18.2') return legacyItems
  if (version === '26.2') return modernItems
  if (version === '26.3') return currentItems
  return null
}
