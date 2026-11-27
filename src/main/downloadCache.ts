import { promises as fs } from 'node:fs'
import path from 'node:path'
import { tryWithToolInstallLock } from './managedToolInstall'

/** Only manage files with an expected cache name. Each consumer holds the same lease while using a file. */
export async function pruneDownloadCache(root: string, artifactName: RegExp, maxBytes: number, maxAgeMs: number): Promise<void> {
  if (!(await fs.lstat(root)).isDirectory()) return
  const groups = new Map<string, { names: string[]; bytes: number; newest: number }>()
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = entry.name.replace(/\.partial-[a-f0-9]{24}(?:\.json(?:\.[a-f0-9-]+\.tmp)?)?$/, '')
    if (!artifactName.test(name)) continue
    const stat = await fs.lstat(path.join(root, entry.name)).catch(() => undefined)
    if (!stat?.isFile()) continue
    const group = groups.get(name) ?? { names: [], bytes: 0, newest: 0 }
    group.names.push(entry.name)
    group.bytes += stat.size
    group.newest = Math.max(group.newest, stat.mtimeMs)
    groups.set(name, group)
  }
  let total = [...groups.values()].reduce((sum, group) => sum + group.bytes, 0)
  const expires = Date.now() - maxAgeMs
  for (const [name, group] of [...groups].sort((a, b) => a[1].newest - b[1].newest)) {
    if (total <= maxBytes && group.newest >= expires) break
    await tryWithToolInstallLock(path.join(root, `${name}.lease`), async () => {
      for (const file of group.names) {
        const absolute = path.join(root, file)
        const stat = await fs.lstat(absolute).catch(() => undefined)
        if (stat?.isFile() && stat.mtimeMs <= group.newest) {
          await fs.unlink(absolute)
          total -= stat.size
        }
      }
    }).catch(() => undefined)
  }
}
