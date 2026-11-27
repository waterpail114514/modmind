import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { WorkbenchQueuedTurn } from '../shared/types'

interface Inbox { entries: WorkbenchQueuedTurn[]; accepted: string[] }
export class WorkbenchInbox {
  private readonly pending = new Map<string, Promise<void>>()

  async update<T>(directory: string, id: string, generation: number, change: (state: Inbox) => T): Promise<T> {
    const file = path.join(directory, 'followups', createHash('sha256').update(JSON.stringify([id, generation])).digest('hex') + '.json')
    const previous = this.pending.get(file) ?? Promise.resolve()
    const operation = previous.then(async () => {
      const content = await fs.readFile(file, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return ''
        throw error
      })
      const state: Inbox = content ? JSON.parse(content) : { entries: [], accepted: [] }
      const before = JSON.stringify(state)
      const result = change(state)
      const after = JSON.stringify(state)
      if (before === after) return result
      await fs.mkdir(path.dirname(file), { recursive: true })
      const tmp = file + '.' + randomUUID()
      try { await fs.writeFile(tmp, after, 'utf8'); await fs.rename(tmp, file) }
      finally { await fs.rm(tmp, { force: true }).catch(() => undefined) }
      return result
    })
    const settled = operation.then(() => undefined, () => undefined)
    this.pending.set(file, settled)
    try { return await operation }
    finally { if (this.pending.get(file) === settled) this.pending.delete(file) }
  }
}
