import { createInterface } from 'node:readline'
import { conversationMemoryTight } from './conversationMemory'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import type { Stats } from 'node:fs'
import type { ConversationEventRecord } from '../shared/types'
import { expandJournalLine } from './conversationJournalCodec'
import { isMissingFileError } from './fileLockRetry'

// Derived data only. The JSONL files remain the source of truth, including events
// before a view checkpoint. A fingerprint change rebuilds this index by streaming.
const BLOCK_LINES = 256
const BLOCK_BYTES = 1024 * 1024
const RANGE_BYTES = 4 * 1024 * 1024
const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MAX_SIDECAR_BYTES = 8 * 1024 * 1024
type Block = { start: number; end: number; lines: number; min: number; max: number; generation: number | null; conversationId: string | null }
type Recency = { sequence: number; time: string }
type Offsets = { signature: string; size: number; contentChecksum?: string; blocks: Block[]; tails: Record<string, number>; recencies: Record<string, Recency>; bytes: number; versionChecksum: string; overlay: Map<string, number> }
type Entry = Offsets & { versions: Buffer }

export function journalSignature(stat: Stats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}

export function journalEvent(line: string): ConversationEventRecord | null {
  try {
    const value = JSON.parse(line) as Partial<ConversationEventRecord>
    return typeof value.eventId === 'string' && typeof value.conversationId === 'string'
      && typeof value.turnId === 'string' && Number.isSafeInteger(value.sequence) && Number(value.sequence) >= 0
      && Number.isSafeInteger(value.generation) && Number(value.generation) >= 0
      && (value.kind === 'user' || value.kind === 'progress' || value.kind === 'output' || value.kind === 'system')
      && typeof value.time === 'string' ? value as ConversationEventRecord : null
  } catch { return null }
}

function streamKey(conversationId: string, generation: number): string { return JSON.stringify([conversationId, generation]) }
function checksum(value: string): string { return createHash('sha256').update(value).digest('hex') }
export function conversationEventVersionKey(eventId: string, conversationId: string, generation: number): string { return createHash('sha256').update(JSON.stringify([conversationId, generation, eventId])).digest('hex') }
const eventKey = conversationEventVersionKey
export type JournalVersionReader = { table: Buffer; lookup: (key: string, buffered: Buffer, includeTable: boolean) => number }
const VERSION_BYTES = 40
function isRecency(event: ConversationEventRecord): boolean {
  const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {}
  return event.kind === 'user' || (event.kind === 'output' && payload.kind !== 'delta')
    || (event.kind === 'progress' && (payload.stage === 'complete' || payload.stage === 'error'))
}

async function versionTable(entries: Iterable<[string, number]>): Promise<Buffer> {
  let sorted = [...entries]
  const compare = ([a]: [string, number], [b]: [string, number]): number => a < b ? -1 : a > b ? 1 : 0
  for (let start = 0; start < sorted.length; start += 4096) {
    const chunk = sorted.slice(start, start + 4096).sort(compare)
    for (let index = 0; index < chunk.length; index += 1) sorted[start + index] = chunk[index]
    await new Promise<void>(resolve => setImmediate(resolve))
  }
  for (let width = 4096; width < sorted.length; width *= 2) {
    const merged: Array<[string, number]> = new Array(sorted.length)
    for (let start = 0; start < sorted.length; start += width * 2) {
      let left = start, right = Math.min(start + width, sorted.length), end = Math.min(start + width * 2, sorted.length), offset = start
      const middle = right
      while (offset < end) {
        merged[offset++] = right >= end || (left < middle && compare(sorted[left], sorted[right]) <= 0) ? sorted[left++] : sorted[right++]
        if (offset % 4096 === 0) await new Promise<void>(resolve => setImmediate(resolve))
      }
    }
    sorted = merged
  }
  const buffer = Buffer.allocUnsafe(sorted.length * VERSION_BYTES)
  for (let index = 0; index < sorted.length; index += 1) {
    const [hash, sequence] = sorted[index]
    Buffer.from(hash, 'hex').copy(buffer, index * VERSION_BYTES); buffer.writeDoubleBE(sequence, index * VERSION_BYTES + 32)
    if (index % 4096 === 0) await new Promise<void>(resolve => setImmediate(resolve))
  }
  return buffer
}

async function mergeVersionTable(base: Buffer, overlay: Map<string, number>): Promise<Buffer> {
  const changes = await versionTable(overlay)
  const result = Buffer.allocUnsafe(base.length + changes.length)
  let left = 0, right = 0, dest = 0
  while (left < base.length && right < changes.length) {
    const order = base.compare(changes, right, right + 32, left, left + 32)
    if (order === 0) {
      base.copy(result, dest, left, left + VERSION_BYTES)
      result.writeDoubleBE(Math.max(base.readDoubleBE(left + 32), changes.readDoubleBE(right + 32)), dest + 32)
      left += VERSION_BYTES
      right += VERSION_BYTES
    } else if (order < 0) {
      base.copy(result, dest, left, left + VERSION_BYTES)
      left += VERSION_BYTES
    } else {
      changes.copy(result, dest, right, right + VERSION_BYTES)
      right += VERSION_BYTES
    }
    dest += VERSION_BYTES
    if (dest % (4096 * VERSION_BYTES) === 0) await new Promise<void>(resolve => setImmediate(resolve))
  }
  dest += base.copy(result, dest, left)
  dest += changes.copy(result, dest, right)
  return result.subarray(0, dest)
}

function lookupVersionKey(entry: Entry, key: string, buffered: Buffer, includeTable = true): number {
  let maximum = entry.overlay.get(key) ?? 0, low = 0, high = entry.versions.length / VERSION_BYTES - 1
  if (!includeTable) return maximum
  while (low <= high) {
    const index = Math.floor((low + high) / 2), offset = index * VERSION_BYTES
    const comparison = entry.versions.compare(buffered, 0, 32, offset, offset + 32)
    if (!comparison) return Math.max(maximum, entry.versions.readDoubleBE(index * VERSION_BYTES + 32))
    if (comparison < 0) low = index + 1; else high = index - 1
  }
  return maximum
}

export interface DiskJournalVersions {
  add(hash: string, sequence: number): void
  table(): Promise<Buffer>
  close(): void
}

export class ConversationJournalIndex {
  constructor(
    private readonly rebuildExternally?: (target: string) => Promise<void>,
    private readonly createDiskVersions?: () => DiskJournalVersions
  ) {}

  private readonly entries = new Map<string, Entry>()
  private readonly offsets = new Map<string, Offsets>()
  private readonly versionBuffers = new Map<string, { buffer: Buffer; references: number }>()
  private readonly tableBuilds = new Map<string, Promise<{ versions: Buffer; versionChecksum: string }>>()
  private readonly contentVersions = new Map<string, string>()
  private readonly coldBuilds = new Map<number, Promise<Entry>>()
  private bytes = 0
  private offsetBytes = 0

  clear(target?: string): void {
    if (target) {
      this.forgetEntry(target)
      this.forgetOffsets(target)
    } else {
      this.entries.clear(); this.versionBuffers.clear(); this.bytes = 0
      this.offsets.clear(); this.offsetBytes = 0
    }
  }

  private forgetEntry(target: string): void {
    const prior = this.entries.get(target)
    if (!prior) return
    this.bytes -= prior.bytes
    const version = this.versionBuffers.get(prior.versionChecksum)
    if (version && --version.references === 0) {
      this.bytes -= version.buffer.length; this.versionBuffers.delete(prior.versionChecksum)
    }
    this.entries.delete(target)
  }

  private forgetOffsets(target: string): void {
    const prior = this.offsets.get(target)
    if (!prior) return
    this.offsetBytes -= prior.bytes
    this.offsets.delete(target)
  }

  private rememberOffsets(target: string, offsets: Offsets): void {
    this.forgetOffsets(target)
    if (offsets.bytes > MAX_SIDECAR_BYTES) return
    this.offsets.set(target, offsets)
    this.offsetBytes += offsets.bytes
    while (this.offsetBytes > MAX_SIDECAR_BYTES) this.forgetOffsets(this.offsets.keys().next().value!)
  }

  private remember(target: string, offsets: Offsets, versions: Buffer): Entry {
    this.rememberOffsets(target, offsets)
    this.forgetEntry(target)
    let entry: Entry = { ...offsets, versions }
    if (entry.bytes + entry.versions.length <= MAX_CACHE_BYTES) {
      // Replicas normally have identical event versions. Charge their shared
      // checksummed table once, so a large active journal does not thrash its
      // own three replicas out of the bounded cache.
      let version = this.versionBuffers.get(entry.versionChecksum)
      if (!version) {
        version = { buffer: entry.versions, references: 0 }; this.versionBuffers.set(entry.versionChecksum, version)
        this.bytes += version.buffer.length
      }
      version.references += 1
      entry = { ...entry, versions: version.buffer }
      this.entries.set(target, entry); this.bytes += entry.bytes
      while (this.bytes > MAX_CACHE_BYTES && this.entries.size) this.forgetEntry(this.entries.keys().next().value!)
    }
    return entry
  }

  private async persist(target: string, entry: Offsets): Promise<void> {
    const { signature, size, contentChecksum, tails, recencies, versionChecksum } = entry
    const metadata = { schemaVersion: 4, signature, size, contentChecksum, tails, recencies, versionChecksum, overlay: [...entry.overlay] }
    let blocks = entry.blocks
    let payload = JSON.stringify({ ...metadata, blocks })
    // Keep very dense histories reopenable through the same bounded sidecar.
    // Coarser ranges trade extra scanning for a smaller persisted index.
    while (Buffer.byteLength(payload) > MAX_SIDECAR_BYTES && blocks.length > 1) {
      const paired: Block[] = []
      for (let i = 0; i < blocks.length; i += 2) {
        const first = blocks[i], second = blocks[i + 1]
        paired.push(second ? { start: first.start, end: second.end, lines: first.lines + second.lines,
          min: Math.min(first.min, second.min), max: Math.max(first.max, second.max),
          generation: first.generation === second.generation ? first.generation : null,
          conversationId: first.conversationId === second.conversationId ? first.conversationId : null } : first)
      }
      blocks = paired
      payload = JSON.stringify({ ...metadata, blocks })
    }
    if (Buffer.byteLength(payload) > MAX_SIDECAR_BYTES) return
    const temporary = `${target}.offsets.${process.pid}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(temporary, JSON.stringify({ checksum: checksum(payload), payload }), { flag: 'wx', mode: 0o600 })
      await fs.rename(temporary, `${target}.offsets.json`)
    } catch { /* Losing an index never loses an event; rebuild on the next read. */ }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
  }

  // Caller holds the same file lock as append/delete. In-memory fingerprints are
  // never reused after an unobserved external append, truncate, or replacement.
  async get(target: string): Promise<Entry | null> {
    const stat = await this.stat(target)
    if (!stat) return null
    const signature = journalSignature(stat)
    const cached = this.entries.get(target)
    if (cached?.signature === signature) { this.entries.delete(target); this.entries.set(target, cached); return cached }
    const offsets = await this.readOffsets(target, stat)
    if (offsets) {
      const versions = await this.readVersions(target, offsets)
      if (versions) return this.remember(target, offsets, versions)
    }
    return this.buildShared(target, stat, signature)
  }

  private async stat(target: string): Promise<Stats | null> {
    try { return await fs.stat(target) } catch (error) {
      if (!isMissingFileError(error)) throw error
      this.clear(target)
      return null
    }
  }

  private async getOffsets(target: string): Promise<Offsets | null> {
    const stat = await this.stat(target)
    if (!stat) return null
    return await this.readOffsets(target, stat) ?? this.buildShared(target, stat, journalSignature(stat))
  }

  // The offsets carry their own checksum and file fingerprint. State queries
  // and incremental appends can validate them without reading event versions.
  private async readOffsets(target: string, stat: Stats): Promise<Offsets | null> {
    const signature = journalSignature(stat)
    const full = this.entries.get(target)
    if (full?.signature === signature) return full
    const cached = this.offsets.get(target)
    if (cached?.signature === signature) {
      this.offsets.delete(target); this.offsets.set(target, cached)
      return cached
    }
    try {
      const sidecar = `${target}.offsets.json`
      if ((await fs.stat(sidecar)).size <= MAX_SIDECAR_BYTES * 2) {
        const stored = JSON.parse(await fs.readFile(sidecar, 'utf8')) as { checksum?: string; payload?: string }
        if (typeof stored.payload === 'string' && stored.checksum === checksum(stored.payload)) {
          const parsed = JSON.parse(stored.payload) as Omit<Offsets, 'overlay'> & { schemaVersion?: number; overlay: Array<[string, number]> }
          let end = 0
          if (parsed.schemaVersion === 4 && parsed.signature === signature && parsed.size === stat.size
            && typeof parsed.versionChecksum === 'string' && /^[a-f0-9]{64}$/u.test(parsed.versionChecksum)
            && Array.isArray(parsed.blocks) && parsed.tails && typeof parsed.tails === 'object'
            && parsed.recencies && typeof parsed.recencies === 'object'
            && Object.values(parsed.recencies).every(value => Number.isSafeInteger(value.sequence) && typeof value.time === 'string')
            && Array.isArray(parsed.overlay) && parsed.overlay.every(item => Array.isArray(item) && /^[a-f0-9]{64}$/u.test(item[0]) && Number.isSafeInteger(item[1]) && item[1] >= 0)
            && Object.values(parsed.tails).every(value => Number.isSafeInteger(value) && value >= 0)
            && parsed.blocks.every(block => {
              const valid = Number.isSafeInteger(block.start) && block.start === end && Number.isSafeInteger(block.end)
                && block.end > block.start && block.end <= stat.size
                && Number.isSafeInteger(block.lines) && block.lines > 0 && block.lines <= (block.end - block.start) * 128 * 32
                && Number.isSafeInteger(block.min) && Number.isSafeInteger(block.max) && block.min >= 0 && block.max >= block.min
                && (block.generation === null || Number.isSafeInteger(block.generation))
                && (block.conversationId === null || typeof block.conversationId === 'string')
              end = block.end; return valid
            }) && (end === stat.size || (!parsed.blocks.length && !stat.size))) {
            const offsets = { ...parsed, overlay: new Map(parsed.overlay), bytes: Buffer.byteLength(stored.payload) * 2 }
            this.rememberOffsets(target, offsets)
            return offsets
          }
        }
      }
    } catch { /* A missing, torn, old, or malformed sidecar is disposable. */ }
    return null
  }

  private async readVersions(target: string, offsets: Offsets): Promise<Buffer | null> {
    const shared = this.versionBuffers.get(offsets.versionChecksum)
    if (shared) return shared.buffer
    const versionsPath = `${target}.offsets.bin`
    try {
      const { size } = await fs.stat(versionsPath)
      const maxVersions = offsets.blocks.reduce((lines, block) => lines + block.lines, 0)
      if (size % VERSION_BYTES !== 0 || size / VERSION_BYTES > maxVersions) return null
      const versions = await fs.readFile(versionsPath)
      return createHash('sha256').update(versions).digest('hex') === offsets.versionChecksum ? versions : null
    } catch { return null }
  }

  private async buildShared(target: string, stat: Stats, signature: string): Promise<Entry> {
    // Replica bytes are still read and hashed independently. Only after an exact
    // content match may another replica reuse the parsed offsets/version table.
    const previous = this.coldBuilds.get(stat.size)
    if (previous) {
      const shared = await previous.catch(() => null)
      if (shared?.contentChecksum) {
        const hash = createHash('sha256')
        for await (const chunk of createReadStream(target)) hash.update(chunk as Buffer)
        if (journalSignature(await fs.stat(target)) !== signature) throw new Error('Conversation journal changed during index validation')
        if (hash.digest('hex') === shared.contentChecksum) {
          const { versions, ...sharedOffsets } = shared
          const offsets = { ...sharedOffsets, signature }
          const temporary = `${target}.offsets.${process.pid}.${randomUUID()}.tmp`
          try { await fs.writeFile(temporary, versions); await fs.rename(temporary, `${target}.offsets.bin`) }
          catch { /* A missing derived file is rebuilt on the next read. */ }
          finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
          await this.persist(target, offsets)
          return this.remember(target, offsets, versions)
        }
      }
    }
    const build = this.rebuildExternally && stat.size >= 32 * 1024 * 1024
      ? this.readExternalBuild(target, stat)
      : this.build(target, stat, signature)
    this.coldBuilds.set(stat.size, build)
    try { return await build }
    finally { if (this.coldBuilds.get(stat.size) === build) this.coldBuilds.delete(stat.size) }
  }

  private async readExternalBuild(target: string, stat: Stats): Promise<Entry> {
    await this.rebuildExternally!(target)
    if (journalSignature(await fs.stat(target)) !== journalSignature(stat)) throw new Error('历史日志已变化，请重试')
    const offsets = await this.readOffsets(target, stat)
    const versions = offsets && await this.readVersions(target, offsets)
    if (!offsets || !versions) throw new Error('历史索引未能完整保存，请检查磁盘空间并重试')
    return this.remember(target, offsets, versions)
  }

  private async build(target: string, stat: Stats, signature: string): Promise<Entry> {
    const disk = this.createDiskVersions?.()
    try { return await this.buildIndex(target, stat, signature, disk) }
    finally { disk?.close() }
  }

  private async buildIndex(target: string, stat: Stats, signature: string, disk?: DiskJournalVersions): Promise<Entry> {
    const blocks: Block[] = [], tails: Record<string, number> = Object.create(null), recencies: Record<string, Recency> = Object.create(null), seen = new Map<string, number>()
    const contentHash = createHash('sha256')
    let start = 0, position = 0, lines = 0, block: Block | undefined
    let fragments: Buffer[] = [], fragmentBytes = 0
    const consume = (raw: Buffer, end: number): void => {
      const events = expandJournalLine(raw.toString('utf8')).map(journalEvent)
      if (!events.length) events.push(null)
      if (!block) block = { start, end, lines: 0, min: Number.MAX_SAFE_INTEGER, max: 0, generation: events[0]?.generation ?? null, conversationId: events[0]?.conversationId ?? null }
      block.end = end; block.lines += events.length
      for (const event of events) if (event) {
        block.min = Math.min(block.min, event.sequence); block.max = Math.max(block.max, event.sequence)
        if (block.generation !== event.generation) block.generation = null
        if (block.conversationId !== event.conversationId) block.conversationId = null
        const key = streamKey(event.conversationId, event.generation)
        tails[key] = Math.max(tails[key] ?? 0, event.sequence)
        if (isRecency(event) && event.sequence >= (recencies[key]?.sequence ?? 0)) recencies[key] = { sequence: event.sequence, time: event.time }
        const hash = eventKey(event.eventId, event.conversationId, event.generation)
        if (disk) disk.add(hash, event.sequence)
        else seen.set(hash, Math.max(seen.get(hash) ?? 0, event.sequence))
      }
      lines += events.length
      if (lines >= BLOCK_LINES || end - start >= BLOCK_BYTES) {
        // Invalid-only blocks must still cover the file, but never match a query.
        if (block.min === Number.MAX_SAFE_INTEGER) block.min = block.max = 0
        blocks.push(block); start = end; lines = 0; block = undefined
      }
    }
    const finishLine = (last: Buffer, newlineBytes: number): void => {
      const length = fragmentBytes + last.length
      const raw = fragments.length ? Buffer.concat([...fragments, last], length) : last
      position += length + newlineBytes
      consume(raw, position)
      fragments = []
      fragmentBytes = 0
    }
    for await (const chunk of createReadStream(target)) {
      const buffer = chunk as Buffer
      contentHash.update(buffer)
      let offset = 0, newline: number
      while ((newline = buffer.indexOf(10, offset)) >= 0) {
        finishLine(buffer.subarray(offset, newline), 1)
        offset = newline + 1
      }
      if (offset < buffer.length) {
        const fragment = buffer.subarray(offset)
        fragments.push(fragment)
        fragmentBytes += fragment.length
      }
    }
    if (fragmentBytes) finishLine(Buffer.alloc(0), 0)
    if (block) { if (block.min === Number.MAX_SAFE_INTEGER) block.min = block.max = 0; blocks.push(block) }
    const contentChecksum = contentHash.digest('hex'), priorChecksum = this.contentVersions.get(contentChecksum)
    const shared = priorChecksum ? this.versionBuffers.get(priorChecksum) : undefined
    let build = this.tableBuilds.get(contentChecksum)
    const ownsBuild = !build && !shared
    if (!build && !shared) {
      build = (disk ? disk.table() : versionTable(seen)).then(versions => ({ versions, versionChecksum: createHash('sha256').update(versions).digest('hex') }))
      this.tableBuilds.set(contentChecksum, build)
    }
    const { versions, versionChecksum } = shared ? { versions: shared.buffer, versionChecksum: priorChecksum! } : await build!
    const offsets: Offsets = { signature, size: stat.size, contentChecksum, blocks, tails, recencies, versionChecksum, overlay: new Map(), bytes: blocks.length * 160 + Object.keys(tails).length * 320 }
    const temporary = `${target}.offsets.${process.pid}.${randomUUID()}.tmp`
    try { await fs.writeFile(temporary, versions); await fs.rename(temporary, `${target}.offsets.bin`) }
    catch { /* Derived version tables can always be rebuilt. */ }
    finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    await this.persist(target, offsets)
    const remembered = this.remember(target, offsets, versions)
    this.contentVersions.set(contentChecksum, versionChecksum)
    while (this.contentVersions.size > 256) this.contentVersions.delete(this.contentVersions.keys().next().value!)
    if (ownsBuild) this.tableBuilds.delete(contentChecksum)
    return remembered
  }

  async tail(target: string, conversationId: string, generation: number): Promise<number> {
    return (await this.getOffsets(target))?.tails[streamKey(conversationId, generation)] ?? 0
  }

  async state(target: string, conversationId: string, generation: number): Promise<{ lastSequence: number; recency?: Recency }> {
    const entry = await this.getOffsets(target), key = streamKey(conversationId, generation)
    return { lastSequence: entry?.tails[key] ?? 0, recency: entry?.recencies[key] }
  }

  async versions(target: string, conversationId: string, generation: number, afterSequence: number): Promise<JournalVersionReader | null> {
    // Versions at or below the requested boundary cannot supersede a page record.
    if (await this.tail(target, conversationId, generation) <= afterSequence) return null
    const entry = await this.get(target)
    return entry && (entry.versions.length || entry.overlay.size)
      ? { table: entry.versions, lookup: (key, buffered, includeTable) => lookupVersionKey(entry, key, buffered, includeTable) } : null
  }

  async appended(target: string, content: string, before: Stats, after: Stats): Promise<void> {
    const entry = await this.readOffsets(target, before)
    if (!entry) { this.clear(target); return }
    // Reuse full blocks and rebuild at most the final 255 lines. A stream of
    // one-event batches must not produce one offset block per token forever.
    const blocks = [...entry.blocks], tails = { ...entry.tails }, recencies = { ...entry.recencies }, overlay = new Map(entry.overlay)
    let buffer = Buffer.from(content, 'utf8'), baseOffset = before.size
    const tail = blocks.at(-1)
    if (tail && tail.lines < BLOCK_LINES && before.size - tail.start < BLOCK_BYTES) {
      blocks.pop(); baseOffset = tail.start
      const prefix = Buffer.allocUnsafe(before.size - baseOffset), handle = await fs.open(target, 'r')
      try { await handle.read(prefix, 0, prefix.length, baseOffset) } finally { await handle.close() }
      buffer = Buffer.concat([prefix, buffer])
    }
    let start = baseOffset, offset = 0, count = 0, block: Block | undefined
    while (offset < buffer.length) {
      const newline = buffer.indexOf(10, offset), end = newline < 0 ? buffer.length : newline + 1
      const events = expandJournalLine(buffer.subarray(offset, newline < 0 ? end : newline).toString('utf8')).map(journalEvent)
      if (!events.length) events.push(null)
      if (!block) block = { start, end: baseOffset + end, lines: 0, min: Number.MAX_SAFE_INTEGER, max: 0, generation: events[0]?.generation ?? null, conversationId: events[0]?.conversationId ?? null }
      block.end = baseOffset + end; block.lines += events.length
      for (const event of events) if (event) {
        block.min = Math.min(block.min, event.sequence); block.max = Math.max(block.max, event.sequence)
        if (block.generation !== event.generation) block.generation = null
        if (block.conversationId !== event.conversationId) block.conversationId = null
        const key = streamKey(event.conversationId, event.generation)
        tails[key] = Math.max(tails[key] ?? 0, event.sequence)
        if (isRecency(event) && event.sequence >= (recencies[key]?.sequence ?? 0)) recencies[key] = { sequence: event.sequence, time: event.time }
        const hash = eventKey(event.eventId, event.conversationId, event.generation)
        overlay.set(hash, Math.max(overlay.get(hash) ?? 0, event.sequence))
      }
      offset = end
      count += events.length
      if (count >= BLOCK_LINES || block.end - start >= BLOCK_BYTES) {
        if (block.min === Number.MAX_SAFE_INTEGER) block.min = block.max = 0
        blocks.push(block); start = block.end; count = 0; block = undefined
      }
    }
    if (block) { if (block.min === Number.MAX_SAFE_INTEGER) block.min = block.max = 0; blocks.push(block) }
    // Bound overlay cost. A derived-table merge is occasional, never per token.
    let versions = this.versionBuffers.get(entry.versionChecksum)?.buffer, versionChecksum = entry.versionChecksum
    if (overlay.size >= 2_048) {
      versions ??= await this.readVersions(target, entry) ?? undefined
      if (!versions) { this.clear(target); return }
      versions = await mergeVersionTable(versions, overlay)
      overlay.clear()
      versionChecksum = createHash('sha256').update(versions).digest('hex')
      const temporary = `${target}.offsets.${process.pid}.${randomUUID()}.tmp`
      try { await fs.writeFile(temporary, versions); await fs.rename(temporary, `${target}.offsets.bin`) }
      catch { /* An old table/sidecar pair will fail validation and be rebuilt. */ }
      finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    }
    const next: Offsets = { signature: journalSignature(after), size: after.size, blocks, tails, recencies, versionChecksum, overlay, bytes: blocks.length * 160 + Object.keys(tails).length * 320 + overlay.size * 160 }
    if (versions) this.remember(target, next, versions)
    else {
      this.forgetEntry(target)
      this.rememberOffsets(target, next)
    }
    await this.persist(target, next)
  }

  async page(target: string, conversationId: string, generation: number, afterSequence: number, limit: number, latest?: (eventId: string) => number, onLimit?: (count: number) => void): Promise<ConversationEventRecord[]> {
    const versions = latest ? null : await this.get(target)
    const entry = latest ? await this.getOffsets(target) : versions
    if (!entry) return []
    const latestVersion = latest ?? ((eventId: string) => {
      const key = eventKey(eventId, conversationId, generation)
      return versions ? lookupVersionKey(versions, key, Buffer.from(key, 'hex')) : 0
    })
    const blocks = entry.blocks.filter(block => block.max > afterSequence
      && (block.generation === null || block.generation === generation)
      && (block.conversationId === null || block.conversationId === conversationId))
      .sort((a, b) => a.min - b.min || a.start - b.start)
    const records = new Map<string, ConversationEventRecord>()
    // All replicas must use the smallest effective count when merging this page.
    const budget = conversationMemoryTight() ? BLOCK_BYTES : 8 * BLOCK_BYTES
    const sizes = new Map<string, number>()
    let retained = 0
    const accept = (raw: string): void => {
      for (const line of expandJournalLine(raw)) {
        const event = journalEvent(line)
        if (!event || event.conversationId !== conversationId || event.generation !== generation || event.sequence <= afterSequence) continue
        if (event.sequence < latestVersion(event.eventId)) continue
        const prior = records.get(event.eventId)
        if (prior && event.sequence < prior.sequence) continue
        const bytes = 256 + line.length * 2
        retained += bytes - (sizes.get(event.eventId) ?? 0)
        records.set(event.eventId, event)
        sizes.set(event.eventId, bytes)
        if (retained <= budget || records.size < 2) continue
        const ordered = [...records.values()].sort((a, b) => a.sequence - b.sequence || a.eventId.localeCompare(b.eventId))
        while (retained > budget && ordered.length > 2) {
          const tail = ordered.pop()!
          retained -= sizes.get(tail.eventId)!
          sizes.delete(tail.eventId)
          records.delete(tail.eventId)
        }
        limit = Math.min(limit, ordered.length - 1)
      }
    }
    const handle = await fs.open(target, 'r')
    try {
      let threshold = Number.POSITIVE_INFINITY
      for (let index = 0; index < blocks.length;) {
        const block = blocks[index++]
        if (records.size > limit && block.min > threshold) break
        let end = block.end, lines = block.lines
        while (index < blocks.length && blocks[index].start === end && blocks[index].end - block.start <= RANGE_BYTES && lines + blocks[index].lines <= limit + BLOCK_LINES) {
          lines += blocks[index].lines; end = blocks[index++].end
        }
        if (end - block.start > RANGE_BYTES) {
          // Old sidecars can describe hundreds of MiB as a single block.
          const stream = createReadStream(target, { start: block.start, end: end - 1, encoding: 'utf8' })
          const reader = createInterface({ input: stream, crlfDelay: Infinity })
          try { for await (const line of reader) accept(line) }
          finally { reader.close(); stream.destroy() }
          if (stream.bytesRead !== end - block.start) throw new Error('Conversation journal changed during a page read')
        } else {
          const buffer = Buffer.allocUnsafe(end - block.start)
          let offset = 0
          while (offset < buffer.length) {
            const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, block.start + offset)
            if (!bytesRead) throw new Error('Conversation journal changed during a page read')
            offset += bytesRead
          }
          for (const line of buffer.toString('utf8').split('\n')) accept(line)
        }
        if (records.size > limit) threshold = [...records.values()].sort((a, b) => a.sequence - b.sequence || a.eventId.localeCompare(b.eventId))[limit].sequence
      }
    } finally { await handle.close() }
    onLimit?.(limit)
    return [...records.values()].sort((a, b) => a.sequence - b.sequence || a.eventId.localeCompare(b.eventId)).slice(0, limit + 1)
  }
}
