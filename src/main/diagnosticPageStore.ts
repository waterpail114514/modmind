import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DiagnosticPageSnapshot } from '../shared/types'

const INLINE_MEDIA_DATA = /data:(?:image|audio|video)\/[a-z0-9.+-]+;base64,[a-z0-9+/=\s]+/gi

/**
 * Inline media (usually a pasted screenshot) dominates diagnostic page captures.
 * Keep the rest of the DOM intact and record enough identity to correlate duplicates.
 */
export function omitDiagnosticMediaData(html: string): string {
  return html.replace(INLINE_MEDIA_DATA, (match) => {
    const headerEnd = match.indexOf(',')
    const mime = match.slice('data:'.length, match.indexOf(';'))
    const payload = match.slice(headerEnd + 1).replace(/\s+/g, '')
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    const bytes = Math.max(0, Math.floor(payload.length * 3 / 4) - padding)
    const digest = createHash('sha256').update(payload).digest('hex').slice(0, 16)
    return `modmind-omitted-media:${mime};bytes=${bytes};sha256=${digest}`
  })
}

/** Keep the latest snapshot of every visited page on disk, rather than in the renderer heap. */
export class DiagnosticPageStore {
  private readonly pending = new Map<string, Promise<void>>()
  constructor(private readonly root: string) {}

  private directory(owner: number, projectPath: string): string {
    const scope = createHash('sha256').update(projectPath).digest('hex')
    return path.join(this.root, String(owner), scope)
  }

  async save(owner: number, snapshot: DiagnosticPageSnapshot): Promise<void> {
    if (!snapshot || typeof snapshot !== 'object' || typeof snapshot.view !== 'string' || !/^[a-z0-9_-]{1,100}$/i.test(snapshot.view)
      || typeof snapshot.html !== 'string' || typeof snapshot.capturedAt !== 'string' || typeof snapshot.title !== 'string' || typeof snapshot.url !== 'string') throw new Error('无效的诊断页面快照')
    const projectPath = typeof snapshot.state?.projectPath === 'string' ? snapshot.state.projectPath : ''
    const directory = this.directory(owner, projectPath)
    const target = path.join(directory, `${snapshot.view}.json`)
    const previous = this.pending.get(target)
    const task = (previous ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await fs.mkdir(directory, { recursive: true })
      const temporary = `${target}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, JSON.stringify({ ...snapshot, html: omitDiagnosticMediaData(snapshot.html) }), { encoding: 'utf8', mode: 0o600 })
        await fs.rename(temporary, target)
      } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    })
    this.pending.set(target, task)
    try { await task } finally { if (this.pending.get(target) === task) this.pending.delete(target) }
  }

  async *read(owner: number, projectPath: string): AsyncGenerator<DiagnosticPageSnapshot> {
    const directory = this.directory(owner, projectPath)
    await Promise.all([...this.pending].filter(([file]) => path.dirname(file) === directory).map(([, task]) => task))
    let names: string[]
    try { names = await fs.readdir(directory) }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
    for (const name of names.sort()) {
      if (!/^[a-z0-9_-]+\.json$/i.test(name)) continue
      const snapshot = JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')) as DiagnosticPageSnapshot
      // Snapshots written by earlier versions may still carry inline media data.
      yield typeof snapshot.html === 'string' ? { ...snapshot, html: omitDiagnosticMediaData(snapshot.html) } : snapshot
    }
  }
}
