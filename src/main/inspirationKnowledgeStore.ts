import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { InspirationNote, InspirationKnowledgeChange, InspirationKnowledgeUpdate } from '../shared/inspirationKnowledge'
import { knowledgeInConversation } from '../shared/inspirationKnowledge'
import { copyProjectData, projectDataPath, type ProjectDataEndpoint } from './projectStorage'

/** User-owned notes live in app data, separate from the project's source tree. */
export class InspirationKnowledgeStore {
  private queues = new Map<string, Promise<unknown>>()
  constructor(private readonly root: string, private readonly onChanged?: (projectPath: string, notes: InspirationNote[]) => void) {}
  private key(projectPath: string): string {
    const resolved = path.resolve(projectPath)
    return createHash('sha256').update(process.platform === 'win32' ? resolved.toLowerCase() : resolved).digest('hex')
  }
  async read(projectPath: string): Promise<InspirationNote[]> {
    const file = path.join(this.root, `${this.key(projectPath)}.json`)
    try {
      const items: unknown = JSON.parse(await fs.readFile(file, 'utf8'))
      if (!Array.isArray(items)) throw new Error('项目知识文件损坏')
      return items.filter((item): item is InspirationNote => Boolean(item && typeof item.id === 'string' && typeof item.title === 'string' && typeof item.content === 'string' && typeof item.updatedAt === 'string'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }
  async clearProject(projectPath: string): Promise<void> {
    const key = this.key(projectPath)
    const task = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      await fs.rm(path.join(this.root, `${key}.json`), { force: true })
      this.onChanged?.(projectPath, [])
    })
    this.queues.set(key, task)
    try { await task }
    finally { if (this.queues.get(key) === task) this.queues.delete(key) }
  }
  async copyProject(source: ProjectDataEndpoint, target: ProjectDataEndpoint, rollback: string[]): Promise<void> {
    if (typeof source === 'string') await this.queues.get(this.key(source))
    const local = (projectPath: string) => path.join(this.root, `${this.key(projectPath)}.json`)
    await copyProjectData(projectDataPath(source, 'knowledge.json', local), projectDataPath(target, 'knowledge.json', local), rollback)
  }
  async update(projectPath: string, input: InspirationKnowledgeUpdate): Promise<InspirationNote[]> {
    return this.write(projectPath, input, false)
  }
  /** Batch changes and undo share the same project queue as manual/MCP writes. */
  async applyChanges(projectPath: string, changes: InspirationKnowledgeChange[], receipt: string, undo = false): Promise<InspirationNote[]> {
    const key = this.key(projectPath)
    const task = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const items = await this.read(projectPath)
      if (!changes.length || new Set(changes.map(c => c.id)).size !== changes.length
        || new Set(changes.map(c => `${c.scope}:${c.title}`)).size !== changes.length) throw new Error('知识变更数量或条目无效')
      if (!undo && changes.every(change => {
        const note = items.find(item => item.id === change.id)
        return note?.workflowReceipt === receipt && note.content === change.content && note.title === change.title
      })) return items
      for (const change of changes) {
        if (!change.title.trim() || change.title.length > 120 || !change.content.trim() || change.content.length > 20000) throw new Error('知识内容无效')
        const current = items.find(item => item.id === change.id)
        if (undo ? current?.workflowReceipt !== receipt : change.before
          ? current?.updatedAt !== change.before.updatedAt || current.content !== change.before.content || current.title !== change.before.title
            || current.workflowReceipt !== change.before.workflowReceipt || current.scope !== change.before.scope
          : Boolean(current) || items.some(item => item.title === change.title && (!item.scope || item.scope === change.scope)
            && knowledgeInConversation(item, change.taskConversationId))) {
          throw new Error('项目知识已被其他操作更新，请重新整理后保存')
        }
      }
      const ids = new Set(changes.map(c => c.id))
      const next = items.filter(note => !ids.has(note.id))
      const updatedAt = new Date().toISOString()
      for (const change of changes) {
        if (undo) { if (change.before) next.unshift(change.before) }
        else next.unshift({ id: change.id, title: change.title.trim(), content: change.content.trim(), updatedAt,
          scope: change.scope, ...(change.taskConversationId && { taskConversationId: change.taskConversationId }),
          sourceMessageIds: [...new Set([...(change.before?.sourceMessageIds ?? []), ...change.sourceMessageIds])], workflowReceipt: receipt })
      }
      if (next.length > 100) throw new Error('最多保存 100 条项目知识，请先整理已有条目')
      await this.persist(key, next)
      this.onChanged?.(projectPath, next)
      return next
    })
    this.queues.set(key, task)
    try { return await task }
    finally { if (this.queues.get(key) === task) this.queues.delete(key) }
  }
  private async persist(key: string, notes: InspirationNote[]): Promise<void> {
    await fs.mkdir(this.root, { recursive: true })
    const file = path.join(this.root, `${key}.json`)
    const temporary = `${file}.${randomUUID()}.tmp`
    try { await fs.writeFile(temporary, JSON.stringify(notes), 'utf8'); await fs.rename(temporary, file) }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }
  /** Agent saves cannot delete notes or select another project's storage. */
  async save(projectPath: string, input: Record<string, unknown>): Promise<InspirationNote> {
    if (Object.keys(input).some(key => !['id', 'title', 'content'].includes(key))
      || input.id !== undefined && (typeof input.id !== 'string' || !input.id.trim())) throw new Error('知识保存参数无效')
    const notes = await this.write(projectPath, input as { id?: string; title?: string; content?: string }, true)
    return notes[0]
  }
  private async write(projectPath: string, input: InspirationKnowledgeUpdate, agentSave: boolean): Promise<InspirationNote[]> {
    const key = this.key(projectPath)
    const task = (this.queues.get(key) ?? Promise.resolve()).catch(() => undefined).then(async () => {
      const items = await this.read(projectPath)
      if (input.remove) {
        if (typeof input.id !== 'string') throw new Error('缺少知识条目 ID')
      } else if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 120 || typeof input.content !== 'string' || !input.content.trim() || input.content.length > 20000) {
        throw new Error('标题需为 1–120 字符，内容需为 1–20000 字符')
      }
      if (agentSave && input.id && !items.some(item => item.id === input.id)) throw new Error('知识条目不存在，请重新读取项目知识')
      const matches = agentSave && !input.id ? items.filter(item => item.title === input.title!.trim()) : []
      if (matches.length > 1) throw new Error('存在多个同名知识条目，请读取后指定条目 ID')
      const id = typeof input.id === 'string' ? input.id : matches[0]?.id ?? randomUUID()
      const before = items.find(item => item.id === id)
      if (input.expectedUpdatedAt !== undefined && (!before || before.updatedAt !== input.expectedUpdatedAt)) {
        throw new Error('这条知识已更新或删除，请查看最新版本后再保存')
      }
      const next = items.filter(item => item.id !== id)
      if (!input.remove) {
        next.unshift({ id, title: input.title!.trim(), content: input.content!.trim(), updatedAt: new Date().toISOString(),
          ...(before?.scope && { scope: before.scope }), ...(before?.taskConversationId && { taskConversationId: before.taskConversationId }),
          ...(before?.sourceMessageIds && { sourceMessageIds: before.sourceMessageIds }) })
      }
      if (next.length > 100) throw new Error('最多保存 100 条项目知识，请先整理已有条目')
      await this.persist(key, next)
      this.onChanged?.(projectPath, next)
      return next
    })
    this.queues.set(key, task)
    try { return await task }
    finally { if (this.queues.get(key) === task) this.queues.delete(key) }
  }
}
