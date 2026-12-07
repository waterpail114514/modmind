import { createHash } from 'node:crypto'

export class ExternalAgentContextStallError extends Error {
  constructor() {
    super('一直在整理上下文、重复读同样的内容，没有新的进展，所以先停下。把任务范围缩小一点再发，或换个模型继续。')
    this.name = 'ExternalAgentContextStallError'
  }
}

const metadataTools = /^(?:modmind_)?(?:mcp_probe|project_info|project_files|list_project_directory|diagnostics|runtime_state|build_status)$/
const volatileKey = /^(?:timestamp|time|createdAt|updatedAt|startedAt|completedAt|lastSeenAt|durationMs|elapsedMs|requestId|eventId|runId|streamId|sequence|mtime|mtimeMs|lastWriteTime|journalBytes|logBytes)$/i

/** Keep source/results, removing transport clocks and log counters from progress evidence. */
function stableEvidence(value: unknown, depth = 0): unknown {
  if (depth > 20) return undefined
  if (typeof value === 'string') {
    const text = value.trim()
    if (depth < 10 && /^[\[{]/.test(text)) {
      try { return stableEvidence(JSON.parse(text), depth + 1) } catch { /* Ordinary source text. */ }
    }
    return text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, '<time>')
      .replace(/\b(?:journalBytes|logBytes|elapsedMs|durationMs)\s*[:=]\s*\d+/gi, '<counter>')
  }
  if (Array.isArray(value)) return value.map(entry => stableEvidence(entry, depth + 1))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !volatileKey.test(key)).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, entry]) => [key, stableEvidence(entry, depth + 1)]))
  return value
}

/** Native completions and repeated successful reads; warning text never drives this guard. */
export class AgentCompactionGuard {
  private compactions: number[] = []
  private readonly completed = new Set<string>()
  private readonly evidence = new Set<string>()
  private lastProgressAt?: number
  private callsWithoutProgress = 0
  private compactionsWithoutProgress = 0
  private loop = false

  get stalled(): boolean { return this.compactions.length >= 3 || this.loop }
  get reason(): string { return this.loop ? 'repeated-tools' : 'compaction' }

  private checkLoop(now: number): void {
    const elapsed = now - (this.lastProgressAt ?? now)
    this.loop = this.callsWithoutProgress >= 40 && elapsed >= 5 * 60_000 && this.compactionsWithoutProgress >= 3
      || this.callsWithoutProgress >= 120 && elapsed >= 15 * 60_000
  }

  observe(item: Record<string, unknown>, now = Date.now()): boolean {
    if (typeof item.id !== 'string' || this.completed.has(item.id)) return false
    this.completed.add(item.id)
    if (this.completed.size > 8192) this.completed.delete(this.completed.values().next().value!)
    this.lastProgressAt ??= now
    if (item.type === 'contextCompaction') {
      this.compactions = this.compactions.filter(time => now - time <= 5 * 60_000)
      this.compactions.push(now)
      this.compactionsWithoutProgress += 1
      this.checkLoop(now)
      return this.stalled
    }
    let result: unknown
    let operation: unknown
    let metadata = false
    if (item.type === 'commandExecution' && item.exitCode === 0) {
      operation = 'commandExecution'
      result = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput.trim() : undefined
      metadata = /Get-(?:ChildItem|Item|Date|Process)|Get-FileHash|\b(?:stat|date|ls|dir)\b/i.test(String(item.command))
        && !/Get-Content|Select-String|\b(?:rg|cat|sed|head|tail)\b/i.test(String(item.command))
    } else if (item.type === 'fileChange' && item.status === 'completed') {
      operation = 'fileChange'
      result = item.changes
    } else if (item.type === 'mcpToolCall' && item.status === 'completed' && !item.error) {
      if (/update_todo|set_intent/.test(String(item.tool))) return false
      if (item.tool === 'modmind_creation_context' && (item.arguments as { operation?: string } | undefined)?.operation === 'recall') return false
      const value = item.result as Record<string, unknown> | undefined
      if (value?.isError === true) return false
      operation = [item.server, item.tool, item.arguments]
      result = value
      metadata = metadataTools.test(String(item.tool))
      // Polling owned asynchronous work is legitimate waiting, not a source-read loop.
      if (/^(?:modmind_)?(?:modpack_module_task|build_project|test_matrix|test_minecraft|test_rendered)$/.test(String(item.tool))) return false
    } else if (item.type === 'dynamicToolCall' && item.success === true) {
      operation = [item.tool, item.arguments]
      result = item.contentItems
      metadata = metadataTools.test(String(item.tool))
    } else return false
    if (result === undefined || result === null || result === '') return false
    const fingerprint = createHash('sha256').update(JSON.stringify(stableEvidence([operation, result]))).digest('hex')
    if (!metadata && !this.evidence.has(fingerprint)) {
      this.evidence.add(fingerprint)
      if (this.evidence.size > 2048) this.evidence.delete(this.evidence.values().next().value!)
      this.compactions = []
      this.compactionsWithoutProgress = 0
      this.callsWithoutProgress = 0
      this.lastProgressAt = now
      this.loop = false
    } else {
      this.callsWithoutProgress += 1
      this.checkLoop(now)
    }
    return this.stalled
  }
}
