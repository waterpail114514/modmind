import { createHash } from 'node:crypto'
import { promises as fs, type Stats } from 'node:fs'
import path from 'node:path'

export function fileStamp(stat: Stats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/')
}

const verifiedText = new Map<string, { digest: string; stamp: string }>()
const writing = new Map<string, Promise<boolean>>()

/** Compare generated configuration against the current disk file, even after an external edit. */
export async function syncPreparedText(file: string, desired: string): Promise<boolean> {
  const previous = writing.get(file)
  const update = (async () => {
    if (previous) await previous.catch(() => undefined)
    const digest = createHash('sha256').update(desired).digest('hex')
    const stat = await fs.stat(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    const cached = verifiedText.get(file)
    if (stat && cached?.digest === digest && cached.stamp === fileStamp(stat)) return false
    const changed = !stat || await fs.readFile(file, 'utf8') !== desired
    if (changed) {
      await fs.mkdir(path.dirname(file), { recursive: true })
      await fs.writeFile(file, desired, 'utf8')
    }
    if (verifiedText.size >= 96) verifiedText.delete(verifiedText.keys().next().value!)
    verifiedText.set(file, { digest, stamp: fileStamp(changed ? await fs.stat(file) : stat!) })
    return changed
  })()
  writing.set(file, update)
  try { return await update } finally { if (writing.get(file) === update) writing.delete(file) }
}
