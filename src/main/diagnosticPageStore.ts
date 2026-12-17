import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { DiagnosticPageSnapshot } from '../shared/types'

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
        await fs.writeFile(temporary, JSON.stringify(snapshot), { encoding: 'utf8', mode: 0o600 })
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
      yield JSON.parse(await fs.readFile(path.join(directory, name), 'utf8')) as DiagnosticPageSnapshot
    }
  }
}
