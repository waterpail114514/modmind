import { expandJournalLine } from './conversationJournalCodec'
import { formatJournalExcerpt } from './readableWorkbenchJournal'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { redactDiagnosticText } from './diagnosticLog'
import { readFileSnapshot } from './diagnosticLogFile'

export interface DiagnosticArchiveEntry {
  name: string
  data: Buffer
}

export interface DiagnosticCollectionItem {
  archiveName: string
  status: 'collected' | 'missing' | 'skipped' | 'error'
  size?: number
  modifiedAt?: string
  reason?: string
  duplicateOf?: string
  capturedAt?: string
  startOffset?: number
  endOffset?: number
  truncated?: boolean
}

interface DiagnosticArchiveCollectorOptions {
  maxFileBytes?: number
  maxFiles?: number
  excludeFiles?: string[]
  /** Record byte-identical evidence by reference instead of archiving another copy. */
  dedupeContent?: boolean
}

interface AddDirectoryOptions {
  include?: (relativePath: string) => boolean
  includePartialMetadata?: boolean
  descend?: (relativePath: string) => boolean
  maxEntries?: number
  maxDepth?: number
  /** Explicit raw crash evidence may be larger than ordinary text logs. */
  maxBinaryBytes?: number
}

export interface DiagnosticDirectorySummary {
  exists: boolean
  files: number
  directories: number
  bytes: number
  newestModifiedAt?: string
  partialFiles: Array<{ path: string; size: number; modifiedAt: string }>
  truncated: boolean
  error?: string
}

const DEFAULT_MAX_FILE_BYTES = 32 * 1024 * 1024
const DEFAULT_MAX_FILES = 2_000

function filePathKey(filePath: string): string {
  const absolute = path.resolve(filePath)
  return process.platform === 'win32' ? absolute.toLowerCase() : absolute
}

export async function summarizeDiagnosticDirectory(root: string, maxEntries = 50_000): Promise<DiagnosticDirectorySummary> {
  const summary: DiagnosticDirectorySummary = { exists: false, files: 0, directories: 0, bytes: 0, partialFiles: [], truncated: false }
  const queue: Array<{ directory: string; relative: string }> = [{ directory: root, relative: '' }]
  let visited = 0
  try {
    const rootStat = await fs.stat(root)
    if (!rootStat.isDirectory()) return { ...summary, error: 'path is not a directory' }
    summary.exists = true
    while (queue.length && visited < maxEntries) {
      const current = queue.shift()!
      const entries = await fs.readdir(current.directory, { withFileTypes: true }).catch((error) => {
        summary.error = redactDiagnosticText(`Unable to read ${current.relative || '.'}: ${String(error)}`)
        return []
      })
      for (const entry of entries) {
        visited += 1
        if (visited > maxEntries) break
        if (entry.isSymbolicLink()) continue
        const relative = path.posix.join(current.relative, entry.name)
        const target = path.join(current.directory, entry.name)
        if (entry.isDirectory()) {
          summary.directories += 1
          queue.push({ directory: target, relative })
          continue
        }
        if (!entry.isFile()) continue
        const stat = await fs.stat(target).catch((error) => {
          summary.error = redactDiagnosticText(`Unable to stat ${relative}: ${String(error)}`)
          return null
        })
        if (!stat) continue
        summary.files += 1
        summary.bytes += stat.size
        if (!summary.newestModifiedAt || stat.mtime.toISOString() > summary.newestModifiedAt) summary.newestModifiedAt = stat.mtime.toISOString()
        if ((/\.partial(?:-|$)/i.test(entry.name) || entry.name.endsWith('.download')) && summary.partialFiles.length < 100) {
          summary.partialFiles.push({ path: relative, size: stat.size, modifiedAt: stat.mtime.toISOString() })
        }
      }
    }
    summary.truncated = Boolean(queue.length || visited >= maxEntries)
    return summary
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
    return { ...summary, error: code === 'ENOENT' ? 'directory does not exist' : redactDiagnosticText(error instanceof Error ? error.message : String(error)) }
  }
}

function isBinaryDiagnostic(filePath: string, archiveName: string): boolean {
  return /\.(?:gz|dmp|png|jpe?g|webp)$/i.test(filePath) || /\.(?:gz|dmp|png|jpe?g|webp)$/i.test(archiveName)
}

function looksLikeUnknownBinary(data: Buffer): boolean {
  const sample = data.subarray(0, Math.min(data.byteLength, 8 * 1024))
  if (sample.includes(0)) return true
  let controlBytes = 0
  for (const byte of sample) {
    if (byte < 7 || (byte > 13 && byte < 32)) controlBytes += 1
  }
  return sample.byteLength > 0 && controlBytes / sample.byteLength > 0.1
}

function archivePath(value: string): string {
  const normalized = value.replaceAll('\\', '/').replace(/^\/+/, '')
  if (!normalized || normalized.split('/').some((part) => !part || part === '.' || part === '..')) throw new Error(`Invalid diagnostic archive path: ${value}`)
  return normalized
}

export class DiagnosticArchiveCollector {
  private readonly maxFileBytes: number
  private readonly maxFiles: number
  private readonly dedupeContent: boolean
  private readonly archiveEntries: DiagnosticArchiveEntry[] = []
  private readonly excludedFiles: Set<string>
  private readonly names = new Set<string>()
  private readonly archivedContent = new Map<string, string>()
  private readonly collectionItems: DiagnosticCollectionItem[] = []
  private totalBytes = 0
  private readonly collectionStartedAt = new Date().toISOString()

  constructor(options: DiagnosticArchiveCollectorOptions = {}, private readonly writeEntry?: (entry: DiagnosticArchiveEntry) => Promise<void>) {
    this.maxFileBytes = Math.max(64 * 1024, options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES)
    this.maxFiles = Math.max(10, options.maxFiles ?? DEFAULT_MAX_FILES)
    this.dedupeContent = options.dedupeContent === true
    this.excludedFiles = new Set(options.excludeFiles?.map(filePathKey))
  }

  /** Complete evidence is still redacted and streamed, without dropping it at a size/count budget. */
  async addBuffer(name: string, data: Buffer, redact = false, complete = false): Promise<void> {
    const safeName = archivePath(name)
    if (this.names.has(safeName)) {
      this.collectionItems.push({ archiveName: safeName, status: 'skipped', reason: 'duplicate archive name' })
      return
    }
    const output = redact ? Buffer.from(redactDiagnosticText(data.toString('utf8')), 'utf8') : data
    if (!complete && output.byteLength > this.maxFileBytes) {
      this.collectionItems.push({ archiveName: safeName, status: 'skipped', size: output.byteLength, reason: 'generated item exceeds per-file limit' })
      return
    }
    if (!complete && !this.canAdd(safeName, output.byteLength)) return
    await this.store(safeName, output)
    this.collectionItems.push({ archiveName: safeName, status: 'collected', size: output.byteLength })
  }

  async addJson(name: string, value: unknown, complete = false): Promise<void> {
    await this.addBuffer(name, Buffer.from(`${JSON.stringify(value, null, 2)}\n`, 'utf8'), true, complete)
  }

  async addFile(filePath: string, name: string, maxBytes = this.maxFileBytes): Promise<void> {
    if (this.excludedFiles.has(filePathKey(filePath))) return
    const safeName = archivePath(name)
    if (this.names.has(safeName)) {
      this.collectionItems.push({ archiveName: safeName, status: 'skipped', reason: 'duplicate archive name' })
      return
    }
    let stat
    try {
      stat = await fs.lstat(filePath)
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
      this.collectionItems.push({ archiveName: safeName, status: code === 'ENOENT' ? 'missing' : 'error', reason: code === 'ENOENT' ? 'file does not exist' : redactDiagnosticText(error instanceof Error ? error.message : String(error)) })
      return
    }
    if (!stat.isFile()) {
      this.collectionItems.push({ archiveName: safeName, status: 'skipped', reason: 'not a regular file' })
      return
    }
    if (!stat.size) {
      this.collectionItems.push({ archiveName: safeName, status: 'skipped', size: 0, modifiedAt: stat.mtime.toISOString(), reason: 'empty file' })
      return
    }
    const binary = isBinaryDiagnostic(filePath, safeName)
    const byteLimit = Math.min(binary ? 128 * 1024 * 1024 : this.maxFileBytes, Math.max(1, maxBytes))
    let snapshot: Awaited<ReturnType<typeof readFileSnapshot>>
    let output: Buffer
    let readingCopy = ''
    let incompleteReading = false
    try {
      if (!this.canAdd(safeName, stat.size)) return
      snapshot = await readFileSnapshot(filePath, byteLimit, binary)
      if (!binary && looksLikeUnknownBinary(snapshot.data)) {
        this.collectionItems.push({ archiveName: safeName, status: 'skipped', size: snapshot.originalSize, modifiedAt: stat.mtime.toISOString(), reason: 'unknown binary content omitted' })
        return
      }
      if (binary) output = snapshot.data
      else {
        const source = snapshot.data.toString('utf8')
        const isJournal = /(?:^|[/\\])(?:workbench-journal|conversations-v3)[/\\]/i.test(filePath) && filePath.endsWith('.jsonl')
        let readable = source
        if (isJournal) {
          const rows: string[] = []
          let bytes = 0
          for (const line of source.split('\n')) {
            // A truncated physical block contains no readable event and must not bypass redaction.
            if (line.startsWith('{"replay":') && !line.endsWith('}')) continue
            for (const row of expandJournalLine(line)) {
              if (row.startsWith('{"replay":')) continue
              bytes += Buffer.byteLength(row) + 1
              if (bytes > byteLimit) break
              rows.push(row)
            }
            if (bytes > byteLimit) { rows.push('…'); incompleteReading = true; break }
          }
          readable = rows.join('\n')
        }
        const specialist = /^project\/evidence\/specialists\/sessions\/[a-f\d]{64}\.jsonl$/i.test(safeName)
        if (specialist || isJournal) readingCopy = formatJournalExcerpt(readable.split('\n'), specialist)
        if (readingCopy && (snapshot.truncated || incompleteReading)) readingCopy = '仅包含本次导出范围内的完整事件。\n\n' + readingCopy
        if (specialist) {
          if (readingCopy) await this.addBuffer(safeName.replace(/\.jsonl$/, '.txt'), Buffer.from(readingCopy))
          else this.collectionItems.push({ archiveName: safeName, status: 'skipped', reason: 'no complete readable specialist events in snapshot' })
          return
        }
        output = Buffer.from(redactDiagnosticText(readable), 'utf8')
      }
    } catch (error) {
      this.collectionItems.push({ archiveName: safeName, status: 'error', size: stat.size, modifiedAt: stat.mtime.toISOString(), reason: redactDiagnosticText(error instanceof Error ? error.message : String(error)) })
      return
    }
    let digest = ''
    if (this.dedupeContent) {
      digest = createHash('sha256').update(output).digest('hex')
      const original = this.archivedContent.get(digest)
      if (original) {
        this.collectionItems.push({
          archiveName: safeName, status: 'skipped', size: snapshot.originalSize, modifiedAt: stat.mtime.toISOString(),
          reason: `identical content already archived as ${original}`, duplicateOf: original
        })
        return
      }
    }
    await this.store(safeName, output)
    if (digest) this.archivedContent.set(digest, safeName)
    if (readingCopy) await this.addBuffer(safeName.replace(/\.jsonl$/i, '.readable.txt'), Buffer.from(readingCopy))
    this.collectionItems.push({
      archiveName: safeName,
      status: 'collected',
      size: snapshot.originalSize,
      modifiedAt: stat.mtime.toISOString(),
      capturedAt: snapshot.capturedAt,
      startOffset: snapshot.startOffset,
      endOffset: snapshot.endOffset,
      truncated: snapshot.truncated,
      ...(snapshot.truncated ? { reason: `included complete records within ${byteLimit} bytes; omitted bytes are described by startOffset/endOffset` } : {})
    })
  }

  async addDirectory(directory: string, prefix: string, options: AddDirectoryOptions = {}): Promise<void> {
    const rootStat = await fs.lstat(directory).catch(() => null)
    if (rootStat?.isSymbolicLink()) {
      this.collectionItems.push({ archiveName: archivePath(prefix), status: 'skipped', reason: 'symbolic link directory omitted' })
      return
    }
    const queue: Array<{ directory: string; relative: string }> = [{ directory, relative: '' }]
    let rootSeen = false
    let visited = 0
    while (queue.length) {
      if (visited >= (options.maxEntries ?? 10_000)) {
        this.collectionItems.push({ archiveName: archivePath(prefix), status: 'skipped', reason: 'directory traversal limit reached; collection is incomplete' })
        break
      }
      const current = queue.shift()!
      let children
      try {
        children = await fs.readdir(current.directory, { withFileTypes: true })
        rootSeen = true
      } catch (error) {
        {
          const code = error && typeof error === 'object' && 'code' in error ? String((error as NodeJS.ErrnoException).code) : ''
          this.collectionItems.push({ archiveName: archivePath(path.posix.join(prefix, current.relative)), status: code === 'ENOENT' ? 'missing' : 'error', reason: code === 'ENOENT' ? 'directory does not exist' : redactDiagnosticText(error instanceof Error ? error.message : String(error)) })
        }
        continue
      }
      for (const child of children) {
        if (++visited > (options.maxEntries ?? 10_000)) {
          this.collectionItems.push({ archiveName: archivePath(prefix), status: 'skipped', reason: 'directory traversal limit reached; collection is incomplete' })
          break
        }
        if (child.isSymbolicLink()) continue
        const relative = path.posix.join(current.relative, child.name)
        const childPath = path.join(current.directory, child.name)
        if (child.isDirectory()) {
          if (relative.split('/').length > (options.maxDepth ?? 16)) this.collectionItems.push({ archiveName: archivePath(path.posix.join(prefix, relative)), status: 'skipped', reason: 'directory depth limit reached' })
          else if (options.descend?.(relative) !== false) queue.push({ directory: childPath, relative })
          continue
        }
        if (!child.isFile() || options.include?.(relative) === false) continue
        if (/\.partial(?:-|$)/i.test(child.name) || child.name.endsWith('.download')) {
          if (options.includePartialMetadata !== false) {
            const stat = await fs.stat(childPath).catch(() => null)
            this.collectionItems.push({ archiveName: archivePath(path.posix.join(prefix, relative)), status: 'skipped', ...(stat ? { size: stat.size, modifiedAt: stat.mtime.toISOString() } : {}), reason: 'partial download content omitted; metadata retained' })
          }
          continue
        }
        await this.addFile(childPath, path.posix.join(prefix, relative), isBinaryDiagnostic(childPath, relative) ? options.maxBinaryBytes ?? this.maxFileBytes : this.maxFileBytes)
      }
    }
    if (!rootSeen && !this.collectionItems.some((item) => item.archiveName === archivePath(prefix))) {
      this.collectionItems.push({ archiveName: archivePath(prefix), status: 'missing', reason: 'directory does not exist' })
    }
  }

  finalize(metadata: Record<string, unknown> = {}): DiagnosticArchiveEntry[] {
    const report = {
      generatedAt: new Date().toISOString(),
      collectionStartedAt: this.collectionStartedAt,
      consistency: 'per-file snapshots; timestamps may differ; offsets refer to source bytes before redaction',
      limits: { maxFileBytes: this.maxFileBytes, maxTotalBytes: null, maxFiles: this.maxFiles },
      totals: {
        collected: this.collectionItems.filter((item) => item.status === 'collected').length,
        missing: this.collectionItems.filter((item) => item.status === 'missing').length,
        skipped: this.collectionItems.filter((item) => item.status === 'skipped').length,
        errors: this.collectionItems.filter((item) => item.status === 'error').length,
        archiveBytes: this.totalBytes
      },
      ...metadata,
      items: this.collectionItems
    }
    const reportData = Buffer.from(`${JSON.stringify(report, null, 2)}\n`, 'utf8')
    if (!this.names.has('collection-report.json')) {
      this.names.add('collection-report.json')
      this.archiveEntries.push({ name: 'collection-report.json', data: reportData })
    }
    return [...this.archiveEntries].sort((left, right) => left.name.localeCompare(right.name))
  }

  private canAdd(name: string, bytes: number): boolean {
    if (this.names.size >= this.maxFiles) {
      this.collectionItems.push({ archiveName: name, status: 'skipped', size: bytes, reason: 'archive file-count limit reached' })
      return false
    }
    return true
  }

  private async store(name: string, data: Buffer): Promise<void> {
    const entry = { name, data }
    this.names.add(name)
    if (this.writeEntry) await this.writeEntry(entry)
    else this.archiveEntries.push(entry)
    this.totalBytes += data.byteLength
  }
}
