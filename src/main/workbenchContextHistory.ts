import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { assertAgentWriteAllowed } from './agentProtection'
import type { CreationFeedbackService } from './creationFeedbackService'
import { SerialState } from './liveConfiguration'
import { withProjectMutation } from './projectMutation'

type RecordValue = Record<string, unknown>
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const readableTool = /^(?:(?:mcp__modmind|functions)(?:__|\.))?(?:exec_command|shell_command|read_file|modmind_project_search|modmind_project_files|modmind_read_project_file)$/
const MAX_DECISIONS = 512
const MAX_SELECT_BYTES = 8 * 1024 * 1024
const MIN_BATCH = 24 * 1024
type Range = [number, number]
type Decision = { key: string; receipt?: string; ranges: Range[] }
type Candidate = { key: string; action: string; index: number; raw: string; textPart: boolean }
type Offer = { id: string; choices: Candidate[]; anchor: string; index: number; prompt: string; frontier: string }

function candidates(items: unknown[]): Candidate[] {
  const calls = new Map<string, string>()
  const results: Candidate[] = []
  for (let index = 0; index < items.length; index++) {
    const item = items[index]
    if (!record(item) || typeof item.call_id !== 'string') continue
    if ((item.type === 'function_call' || item.type === 'custom_tool_call') && typeof item.name === 'string' &&
      (readableTool.test(item.name) || (item.name === 'functions.exec' || item.name === 'exec' && item.namespace === 'functions'))) calls.set(item.call_id, item.name)
    if (item.type !== 'function_call_output' && item.type !== 'custom_tool_call_output') continue
    const action = calls.get(item.call_id)
    if (!action) continue
    const output = item.output
    const textPart = Array.isArray(output) && output.length === 1 && record(output[0]) && output[0].type === 'input_text'
    const raw = textPart ? output[0].text : output
    if (typeof raw !== 'string' || raw.length < 2048 || raw.length > MAX_SELECT_BYTES || /data:(?:image|audio)\//i.test(raw)) continue
    if (raw.length > 100_000 && raw.split(lineBreak, 100_001).length > 100_000) continue
    const key = createHash('sha256').update(item.call_id).update('\0').update(action).update('\0').update(raw).digest('hex')
    results.push({ key, action, index, raw, textPart })
  }
  return results
}

const lineBreak = /\r\n|\n|\r/
function rangesFor(value: unknown, raw: string): Range[] {
  if (!Array.isArray(value) || value.length > 12) throw new Error('保留行范围无效')
  const count = raw.split(lineBreak).length
  let previous = 0
  return value.map(pair => {
    if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(Number.isSafeInteger) ||
      pair[0] <= previous || pair[1] < pair[0] || pair[1] > count) throw new Error('行号必须递增且位于原文内')
    previous = pair[1]
    return [pair[0], pair[1]]
  })
}

function replacement(c: Candidate, receipt: string, ranges: Range[]): string {
  const lines = c.raw.split(lineBreak)
  return JSON.stringify({ action: c.action, receiptId: receipt, length: c.raw.length, totalLines: lines.length,
    kept: ranges.map(([start, end]) => ({ start, end, text: lines.slice(start - 1, end).join('\n') })),
    readTool: 'modmind_workflow_receipt' })
}

/** Apply CREMATOR-style line selection on outbound requests using the project's receipt store.
 * The upstream DSH/OpenCode adapters own transcript rewind; Codex retains its native turns and recovery IDs here. */
export class WorkbenchContextHistory {
  private readonly file: string
  private readonly lane = new SerialState()
  private decisions?: Map<string, Decision>
  private offer?: Offer
  private lastOffer = ''
  private frontier?: string
  private lastApplied?: { id: string; archived: number }
  private inputTokens = 0
  private contextWindow = 120_000

  constructor(private readonly receipts: CreationFeedbackService, scope: string) {
    this.file = path.join(receipts.root, 'context-history', hash(scope) + '.json')
  }

  observe(tokens?: number, window?: number) {
    if (typeof tokens === 'number' && Number.isFinite(tokens) && tokens > 0) this.inputTokens = tokens
    if (typeof window === 'number' && Number.isFinite(window) && window > 0) this.contextWindow = window
  }

  private guardFile() {
    const root = this.receipts.project.path
    assertAgentWriteAllowed(root, path.relative(root, this.file))
  }

  private async state(refresh = false) {
    if (this.decisions && !refresh) return this.decisions
    this.guardFile()
    let saved: unknown = { entries: [] }
    try {
      if ((await fs.stat(this.file)).size > 512 * 1024) throw new Error('上下文索引过大')
      saved = JSON.parse(await fs.readFile(this.file, 'utf8'))
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    if (!record(saved) || !Array.isArray(saved.entries) || saved.entries.length > MAX_DECISIONS) throw new Error('上下文索引无效')
    this.frontier = validId(saved.frontier) ? saved.frontier : undefined
    const result = new Map<string, Decision>()
    for (const row of saved.entries) {
      if (!record(row) || !validId(row.key) || row.receipt !== undefined && !validId(row.receipt) ||
        !Array.isArray(row.ranges) || row.ranges.length > 12 || !row.ranges.every(r => Array.isArray(r) && r.length === 2 && r.every(Number.isSafeInteger) && r[0] >= 1 && r[1] >= r[0])) throw new Error('上下文索引无效')
      result.set(row.key, { key: row.key, receipt: row.receipt, ranges: row.ranges as Range[] })
    }
    this.decisions = result
    return result
  }

  project(items: unknown[], signal?: AbortSignal, purpose: 'inference' | 'compaction' = 'inference'): Promise<unknown[]> {
    return this.lane.run(async () => {
      if (!items.length || signal?.aborted) return items
      const outputs = candidates(items)
      if (!outputs.length) {
        if (purpose === 'inference') this.offer = undefined
        return items
      }
      const state = await this.state()
      let next = items
      for (const c of outputs) {
        const d = state.get(c.key)
        if (!d?.receipt) continue
        // Also repairs a removed receipt on resume; a full store or IO failure keeps this output verbatim.
        const id = await this.receipts.indexTool(c.action, c.raw).catch(() => undefined)
        if (id !== d.receipt) continue
        const item = items[c.index] as RecordValue
        const text = replacement(c, id, d.ranges)
        if (next === items) next = items.slice()
        next[c.index] = { ...item, output: c.textPart ? [{ ...(item.output as RecordValue[])[0], text }] : text }
      }
      if (signal?.aborted) return items
      // Compaction consumes the committed view. It cannot answer a review offer or supersede an in-flight one.
      if (purpose === 'compaction') return next
      const anchor = (i: number) => hash(JSON.stringify(items[i]) ?? '')
      const offer = this.offer
      if (offer && offer.index < items.length && items.length - offer.index <= 16 && anchor(offer.index) === offer.anchor &&
        offer.choices.every(choice => outputs.some(c => c.index === choice.index && c.key === choice.key))) {
        if (next === items) next = items.slice()
        next.splice(offer.index + 1, 0, this.notice(offer))
        return next
      }
      this.offer = undefined
      // A long prompt can remain above threshold for many steps. Re-arm only after substantial new tool work.
      const previous = outputs.findIndex(c => c.key === this.frontier)
      if (previous >= 0 && outputs.slice(previous + 1).reduce((n, c) => n + Buffer.byteLength(c.raw), 0) < 64 * 1024) return next
      // Leave the latest two large results for ongoing work. Wait for enough reclaimable history to justify a decision.
      const choices: Candidate[] = []
      let bytes = 0
      for (const c of outputs.slice(0, -2)) {
        if (state.has(c.key) || choices.length >= Math.min(12, MAX_DECISIONS - state.size)) continue
        const size = Buffer.byteLength(c.raw)
        if (bytes + size > MAX_SELECT_BYTES) continue
        choices.push(c); bytes += size
      }
      if (bytes < MIN_BATCH) return next
      const threshold = Math.min(60_000, Math.max(4096, this.contextWindow * 0.55))
      if (this.inputTokens < threshold && outputs.reduce((size, c) => size + (state.get(c.key)?.receipt ? 0 : Buffer.byteLength(c.raw)), 0) / 4 < threshold) return next
      const signature = choices.map(c => c.key).join(':')
      if (this.lastOffer === signature) return next
      this.lastOffer = signature
      const id = randomUUID()
      const table = choices.map((c, index) => {
        const lines = c.raw.split(lineBreak)
        const markedLines: number[] = []
        for (let i = 0; i < lines.length && markedLines.length < 16; i++) {
          if (/\b(?:error|failed|warning|exception|summary|result|decision)\b|错误|失败|结论/i.test(lines[i])) markedLines.push(i + 1)
        }
        const callId = (items[c.index] as RecordValue).call_id
        return { index, tool: c.action, callId: typeof callId === 'string' && /^[\w-]{1,160}$/.test(callId) ? callId : undefined,
          lines: lines.length, markedLines }
      })
      const prompt = 'Manage the long context for the current task. Review only the listed older tool outputs. Call modmind_review_tool_history once with batch and decisions. Use keep for evidence still needed, archive for finished work, or lines with sorted inclusive 1-based ranges to preserve exact evidence. Omitted candidates stay intact. Recover archived text via modmind_workflow_receipt. Continue the user task after the call.\n' + JSON.stringify({ batch: id, candidates: table })
      this.frontier = outputs[outputs.length - 1].key
      this.offer = { id, choices, index: items.length - 1, anchor: anchor(items.length - 1), prompt, frontier: this.frontier }
      return [...next, this.notice(this.offer)]
    }).catch(() => items)
  }

  private notice(offer: Offer) {
    return { type: 'message', role: 'developer', content: [{ type: 'input_text', text: offer.prompt }] }
  }

  review(input: RecordValue, signal?: AbortSignal) {
    return this.lane.run(() => withProjectMutation(this.file, async () => {
      signal?.throwIfAborted()
      if (this.lastApplied && input.batch === this.lastApplied.id) return this.lastApplied
      const offer = this.offer
      if (!offer || input.batch !== offer.id) throw new Error('当前对话的整理批次已失效')
      if (!Array.isArray(input.decisions) || input.decisions.length > offer.choices.length) throw new Error('整理决定无效')
      const decisions = new Map<string, Decision>(await this.state(true))
      const selected = new Set<number>()
      const plans = input.decisions.map(v => {
        if (!record(v) || typeof v.index !== 'number' || !Number.isSafeInteger(v.index) || !offer.choices[v.index] || selected.has(v.index) ||
          !['keep', 'lines', 'archive'].includes(String(v.action))) throw new Error('工具结果或整理动作无效')
        selected.add(v.index)
        const c = offer.choices[v.index]
        const ranges = rangesFor(v.ranges ?? [], c.raw)
        if ((v.action === 'lines') !== (ranges.length > 0)) throw new Error('按行保留需要提供行范围')
        return { c, action: v.action, ranges }
      })
      let archived = 0
      for (const { c, action, ranges } of plans) {
        if (decisions.has(c.key) || decisions.size >= MAX_DECISIONS) continue
        if (action === 'keep' || replacement(c, '0'.repeat(64), ranges).length >= c.raw.length) {
          decisions.set(c.key, { key: c.key, ranges: [] })
        } else {
          const receipt = await this.receipts.indexTool(c.action, c.raw)
          decisions.set(c.key, { key: c.key, receipt, ranges })
          archived++
        }
      }
      this.guardFile()
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const tmp = this.file + '.' + randomUUID() + '.tmp'
      try {
        await fs.writeFile(tmp, JSON.stringify({ frontier: offer.frontier, entries: [...decisions.values()] }), { flag: 'wx', mode: 0o600 })
        signal?.throwIfAborted()
        await fs.rename(tmp, this.file)
      } finally { await fs.rm(tmp, { force: true }).catch(() => undefined) }
      this.decisions = decisions
      this.frontier = offer.frontier
      this.offer = undefined
      this.lastApplied = { id: offer.id, archived }
      return this.lastApplied
    }))
  }
}
