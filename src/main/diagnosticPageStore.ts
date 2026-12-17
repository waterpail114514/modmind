import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DiagnosticPageSnapshot } from '../shared/types'

const MEDIA_HEADER = /data:((?:image|audio|video)\/[a-z0-9.+-]+)(?:;[a-z0-9._-]+=[a-z0-9._+-]+)*;base64,/i
const MEDIA_URL = new RegExp(MEDIA_HEADER.source + '([a-z0-9+/]+={0,2})', 'gi')
const SINGLE_MEDIA_URL = new RegExp('^' + MEDIA_HEADER.source + '([a-z0-9+/\\s]+={0,2})$', 'i')
// Snapshots are serialized with outerHTML. Consume quoted values as a unit, including any literal ">".
const TAG_OR_STYLE = /<style\b[^>]*>[\s\S]*?<\/style>|<[a-z][^"'<>]*(?:"[^"]*"[^"'<>]*|'[^']*'[^"'<>]*)*>/gi
const ATTRIBUTE = /(\s([^\s"'<>/=]+)\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/g

function mediaMarker(_url: string, mime: string, data: string): string {
  const payload = data.replace(/\s+/g, '')
  const bytes = Buffer.byteLength(payload, 'base64')
  const digest = createHash('sha256').update(payload, 'base64').digest('hex').slice(0, 16)
  return 'modmind-omitted-media:' + mime + ';bytes=' + bytes + ';sha256=' + digest
}

/**
 * Inline media (usually a pasted screenshot) dominates diagnostic page captures.
 * Keep the rest of the DOM intact and record enough identity to correlate duplicates.
 */
export function omitDiagnosticMediaData(html: string): string {
  if (!MEDIA_HEADER.test(html)) return html
  return html.replace(TAG_OR_STYLE, tag => {
    if (!MEDIA_HEADER.test(tag)) return tag
    if (/^<style\b/i.test(tag)) return tag.replace(MEDIA_URL, mediaMarker)
    return tag.replace(ATTRIBUTE, (attribute, prefix: string, name: string, value: string) => {
      if (/^(?:style|srcset|imagesrcset)$/i.test(name)) return prefix + value.replace(MEDIA_URL, mediaMarker)
      if (!/^(?:src|href|xlink:href|poster|data|background)$/i.test(name)) return attribute
      const quote = /^["']/.test(value) ? value[0] : ''
      const url = (quote ? value.slice(1, -1) : value).trim()
      const media = SINGLE_MEDIA_URL.exec(url)
      return media ? prefix + quote + mediaMarker(media[0], media[1], media[2]) + quote : attribute
    })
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
