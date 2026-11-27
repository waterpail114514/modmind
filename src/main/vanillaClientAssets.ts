import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { archiveRead } from './archiveInspection'

/** Only use a client whose embedded version matches the project, including renamed client.jar files. */
export async function findVanillaClient(project: string, version: string, root = project, userData?: string, warnings?: string[]) {
  if (!/^[a-z0-9][a-z0-9_.-]{0,79}$/i.test(version)) return null
  const appData = process.env.APPDATA
  const launcher = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/minecraft')
    : path.join(appData || os.homedir(), '.minecraft')
  const roots = [path.join(project, '.minecraft'), path.join(project, '.modmind/minecraft')]
  if (userData) roots.push(path.join(userData, 'minecraft-runtime/game'))
  if (appData) roots.push(path.join(appData, 'modmind/minecraft-runtime/game'))
  roots.push(launcher)
  const versionJar = (dir: string) => path.join(dir, 'versions', version, version + '.jar')
  const files = [versionJar(root), versionJar(project), path.join(root, 'client.jar'), ...roots.map(versionJar)]
  for (const file of new Set(files)) {
    const stat = await fs.stat(file).catch(() => null)
    if (!stat?.isFile() || stat.size > 256 * 1024 * 1024) continue
    try {
      const meta = JSON.parse((await archiveRead(file, 'version.json')).toString('utf8'))
      if (meta.id === version) return { file, fingerprint: JSON.stringify([file, stat.size, stat.ctimeMs, stat.mtimeMs]) }
    } catch { warnings?.push(`Client jar version could not be verified: ${file}`) }
  }
  return null
}
