import { promises as fs } from 'node:fs'
import { scopedFilePath } from './scopedFilePath'
import { LaunchPrecheck, MinecraftFolder, Version } from '@xmcl/core'

export async function resolveLocalLaunchVersion(root: string, id: string, minecraftVersion: string) {
  const folder = MinecraftFolder.from(root)
  const visited = new Set<string>()
  let inherited: unknown = id
  while (inherited !== undefined) {
    if (typeof inherited !== 'string' || !inherited || /[\\/:*?"<>|\u0000-\u001f]/.test(inherited) || /[. ]$/.test(inherited) || visited.has(inherited) || visited.size >= 16) throw new Error('无效的本机实例继承路径')
    visited.add(inherited)
    const file = await scopedFilePath(root, 'versions/' + inherited + '/' + inherited + '.json')
    if ((await fs.stat(file)).size > 8 * 1024 * 1024) throw new Error('本机实例配置过大')
    const manifest = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
    inherited = manifest.inheritsFrom
  }
  const version = await Version.parse(folder, id)
  if (version.minecraftVersion !== minecraftVersion || !version.downloads.client?.sha1) throw new Error('本机实例的游戏版本或客户端校验信息无效')
  const check = { gamePath: root, javaPath: '', version: id }
  try {
    await LaunchPrecheck.checkVersion(folder, version, check)
    return version
  } catch (error) {
    // PCL merged profiles often keep the original vanilla JAR under the profile's name.
    if (version.inheritances.length !== 1 || version.id !== id || version.minecraftVersion === id) throw error
    const renamed = { ...version, minecraftVersion: id }
    await LaunchPrecheck.checkVersion(folder, renamed, check)
    return renamed
  }
}
