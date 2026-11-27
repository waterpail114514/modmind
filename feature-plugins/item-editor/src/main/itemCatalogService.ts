import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { VanillaItem, VanillaItemKind } from '../../../../src/shared/itemEditor'
import { fetchTextWithRetry } from '../../../../src/main/networkRequest'
import { bundledVanillaItems } from './itemCatalogBundled'
import { referenceDownloadSources } from '../../../../src/main/referenceDownloadSources'

const catalogs = new Map<string, { expires: number; items: Promise<VanillaItem[]> }>()
const maxCatalogs = 24
const freshFor = 24 * 60 * 60 * 1000
const retryAfter = 5 * 60 * 1000
const itemName = /^[a-z0-9_]+$/
const versionId = /^\d+\.\d+(?:\.\d+)?$/

async function readCachedCatalog(file: string): Promise<{ items: VanillaItem[]; fresh: boolean } | null> {
  try {
    const info = await fs.stat(file)
    if (info.size > 512 * 1024) return null
    const items = JSON.parse(await fs.readFile(file, 'utf8')) as unknown
    if (!Array.isArray(items) || !items.length || !items.every(item => item && typeof item.id === 'string' && itemName.test(item.id)
      && typeof item.name === 'string' && typeof item.englishName === 'string' && Number.isInteger(item.stackSize) && item.stackSize > 0)) return null
    return { items, fresh: Date.now() - info.mtimeMs < freshFor }
  } catch { return null }
}

async function cacheCatalog(file: string, items: VanillaItem[]): Promise<void> {
  const directory = path.dirname(file)
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    await fs.mkdir(directory, { recursive: true })
    await fs.writeFile(temporary, JSON.stringify(items), { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporary, file)
    const files = await fs.readdir(directory, { withFileTypes: true })
    const known = files.filter(entry => entry.isFile() && entry.name.endsWith('.json') && versionId.test(entry.name.slice(0, -5)))
    if (known.length <= maxCatalogs) return
    const dated = await Promise.all(known.map(async entry => {
      const candidate = path.join(directory, entry.name)
      return { candidate, mtime: (await fs.stat(candidate).catch(() => undefined))?.mtimeMs ?? 0 }
    }))
    dated.sort((a, b) => Number(b.candidate === file) - Number(a.candidate === file) || b.mtime - a.mtime)
    await Promise.allSettled(dated.slice(maxCatalogs).map(({ candidate }) => fs.unlink(candidate)))
  } catch { /* The fetched catalog remains available if the disk cache is unwritable. */ }
  finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
}

async function catalogJson(url: string): Promise<unknown> {
  let lastError: unknown
  for (const source of referenceDownloadSources(url)) {
    try { return JSON.parse(await fetchTextWithRetry(source, { attempts: 1, timeoutMs: 12000 })) as unknown }
    catch (error) { lastError = error }
  }
  throw lastError
}

function kindOf(id: string, blocks: Set<string>): VanillaItemKind {
  if (blocks.has(id)) return 'block'
  for (const kind of ['sword', 'pickaxe', 'axe', 'shovel', 'hoe'] as const) {
    if (id.endsWith(`_${kind}`)) return kind
  }
  return /_(helmet|chestplate|leggings|boots)$/.test(id) ? 'armor' : 'item'
}

export async function listVanillaItems(version: string, getJson: (url: string) => Promise<unknown> = catalogJson, cacheDirectory?: string): Promise<VanillaItem[]> {
  if (version.length > 32 || !versionId.test(version)) throw new Error('当前 Minecraft 版本没有可用的原版物品目录')
  const bundled = bundledVanillaItems(version)
  if (bundled) return bundled
  const cacheFile = cacheDirectory ? path.resolve(cacheDirectory, 'item-catalog', `${version}.json`) : null
  const key = cacheFile ?? version
  const cached = catalogs.get(key)
  catalogs.delete(key)
  if (cached && cached.expires > Date.now()) {
    catalogs.set(key, cached)
    return cached.items
  }
  const entry = { expires: Infinity, items: Promise.resolve().then(async () => {
    const saved = cacheFile ? await readCachedCatalog(cacheFile) : null
    try {
      const items = saved?.fresh ? saved.items : await downloadVanillaItems(version, getJson)
      entry.expires = Date.now() + freshFor
      if (cacheFile && !saved?.fresh) await cacheCatalog(cacheFile, items)
      return items
    } catch (error) {
      if (!saved) {
        if (catalogs.get(key) === entry) catalogs.delete(key)
        throw error
      }
      entry.expires = Date.now() + retryAfter
      return saved.items
    }
  }) }
  catalogs.set(key, entry)
  if (catalogs.size > maxCatalogs) catalogs.delete(catalogs.keys().next().value!)
  return entry.items
}

async function downloadVanillaItems(version: string, getJson: (url: string) => Promise<unknown>): Promise<VanillaItem[]> {
  const dataRoot = 'https://cdn.jsdelivr.net/gh/PrismarineJS/minecraft-data@master/data'
  const paths = await getJson(`${dataRoot}/dataPaths.json`).catch(() => null)
  const pc = paths && typeof paths === 'object' && !Array.isArray(paths) ? (paths as Record<string, unknown>).pc : null
  const versionPaths = pc && typeof pc === 'object' && !Array.isArray(pc) ? (pc as Record<string, unknown>)[version] : null
  const mapped = versionPaths && typeof versionPaths === 'object' && !Array.isArray(versionPaths) ? (versionPaths as Record<string, unknown>).items : null
  const mappedBlocks = versionPaths && typeof versionPaths === 'object' && !Array.isArray(versionPaths) ? (versionPaths as Record<string, unknown>).blocks : null
  if (paths && (typeof mapped !== 'string' || !/^pc\/\d+\.\d+(?:\.\d+)?$/.test(mapped))) throw new Error('此 Minecraft 版本暂无原版物品目录')
  const itemsUrl = `${dataRoot}/${mapped ?? `pc/${version}`}/items.json`
  const blocksUrl = typeof mappedBlocks === 'string' && /^pc\/\d+\.\d+(?:\.\d+)?$/.test(mappedBlocks) ? `${dataRoot}/${mappedBlocks}/blocks.json` : ''
  const languageUrl = `https://cdn.jsdelivr.net/gh/misode/mcmeta@${version}-assets/assets/minecraft/lang/zh_cn.json`
  const [rawItems, rawLanguage, rawBlocks] = await Promise.all([
    getJson(itemsUrl).catch(error => { throw new Error(/HTTP 404/.test(String(error)) ? '此 Minecraft 版本暂无原版物品目录' : '原版物品加载失败，请检查网络后重试', { cause: error }) }),
    getJson(languageUrl).catch(() => ({})),
    blocksUrl ? getJson(blocksUrl).catch(() => []) : Promise.resolve([])
  ])
  if (!Array.isArray(rawItems)) throw new Error('原版物品目录无法读取')
  const language = rawLanguage && typeof rawLanguage === 'object' && !Array.isArray(rawLanguage) ? rawLanguage as Record<string, unknown> : {}
  const blocks = new Set(Array.isArray(rawBlocks) ? rawBlocks.map(value => value && typeof value === 'object' ? (value as Record<string, unknown>).name : null).filter((name): name is string => typeof name === 'string') : [])
  const items: VanillaItem[] = []
  for (const value of rawItems) {
    if (!value || typeof value !== 'object') continue
    const row = value as Record<string, unknown>
    if (typeof row.name !== 'string' || !itemName.test(row.name) || row.name === 'air'
      || typeof row.displayName !== 'string' || !Number.isInteger(row.stackSize)) continue
    const translated = language[`item.minecraft.${row.name}`] ?? language[`block.minecraft.${row.name}`]
    items.push({
      id: row.name,
      name: typeof translated === 'string' ? translated : row.displayName,
      englishName: row.displayName,
      kind: kindOf(row.name, blocks),
      stackSize: row.stackSize as number,
      ...(Number.isInteger(row.maxDurability) && (row.maxDurability as number) > 0 ? { maxDurability: row.maxDurability as number } : {})
    })
  }
  if (!items.length) throw new Error('原版物品目录为空')
  return items
}
