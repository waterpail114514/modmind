import { dataPackVersion } from './dataPack'
import { createPackMetadata, minecraftPackFormat } from './minecraftPackFormats'

export function dataPackStarterMetadata(minecraftVersion: string, name: string): string {
  const format = minecraftPackFormat(minecraftVersion, 'data')
  if (!format) throw new Error(`Minecraft ${minecraftVersion} 没有可用的数据包格式，可导入已有数据包。`)
  const pack = createPackMetadata('data', format, `${name} data pack`)
  return `${JSON.stringify({ pack }, null, 2)}\n`
}

export function dataPackStarterPath(minecraftVersion: string, path: string): string {
  return dataPackVersion(minecraftVersion, '1.21') ? path.replace(/(^|\/)data\/([^/]+)\/functions\//, '$1data/$2/function/') : path
}
