import { createHash, randomUUID } from 'node:crypto'

export interface RequirementRecallCheckpoint {
  seen: string[]
  pending?: string
}

/** One instance belongs to a logical workbench task, across native turn retries. */
export class WorkbenchRequirementRecall {
  private page?: { id: string; receipt: string; text: string }
  private offset = 0

  constructor(
    private readonly checkpoint: RequirementRecallCheckpoint,
    private readonly load: () => Promise<string>,
    private readonly save: () => Promise<void>
  ) {}

  get instruction(): string | undefined {
    const id = this.checkpoint.pending
    return id && `上下文已压缩。继续操作或回答前，先调用 modmind_creation_context，参数 ${JSON.stringify({ operation: 'recall', id, offset: this.offset })}。按 nextOffset 续读到末页，将各页 text 拼成完整记录，按用户最新修改继续当前任务。`
  }

  mark(thread: string, turn: string, item: string): boolean {
    const id = createHash('sha256').update(JSON.stringify([thread, turn, item])).digest('hex').slice(0, 32)
    if (this.checkpoint.seen.includes(id)) return false
    this.checkpoint.seen = [...this.checkpoint.seen.slice(-63), id]
    this.checkpoint.pending = id
    this.page = undefined
    this.offset = 0
    return true
  }

  flush(): Promise<void> { return this.save() }

  async read(input: Record<string, unknown>) {
    const id = this.checkpoint.pending
    const offset = input.offset ?? 0
    if (!id || input.id !== id || offset !== this.offset || Object.keys(input).some(key => !['operation', 'id', 'offset'].includes(key))) {
      throw new Error(this.instruction ?? '当前任务没有待回读的压缩记录')
    }
    if (!this.page) {
      const text = await this.load()
      if (this.checkpoint.pending !== id || offset !== this.offset) throw new Error('回读请求已更新')
      this.page ??= { id, receipt: randomUUID(), text }
    }
    const text = this.page.text.slice(offset, offset + 6000)
    const end = offset + text.length
    return { recallId: id, receipt: this.page.receipt, offset, text, nextOffset: end < this.page.text.length ? end : null }
  }

  /** The bridge has served the page AND Codex reports receiving that same successful tool result. */
  acknowledge(item: Record<string, unknown>): boolean {
    const page = this.page
    if (!page || item.type !== 'mcpToolCall' || item.server !== 'modmind' || item.tool !== 'modmind_creation_context' || item.status !== 'completed' || item.error) return false
    const result = item.result as { content?: { type?: string; text?: string }[]; isError?: boolean } | undefined
    if (result?.isError || !Array.isArray(result?.content)) return false
    for (const part of result.content) {
      if (part?.type !== 'text' || !part.text) continue
      let value
      try { value = JSON.parse(part.text) } catch { continue }
      const expected = page.text.slice(this.offset, this.offset + 6000)
      if (value?.recallId !== page.id || value.receipt !== page.receipt || value.offset !== this.offset || value.text !== expected) continue
      this.offset += expected.length
      if (this.offset === page.text.length) {
        delete this.checkpoint.pending
        this.page = undefined
        this.offset = 0
      }
      return true
    }
    return false
  }
}
