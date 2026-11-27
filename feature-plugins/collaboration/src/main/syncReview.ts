import { LinkError, sha256 } from '../../../../src/main/linkApi'
import { PROJECT_MANIFEST, type LinkFile, type ProjectVersion } from '../../../../src/main/linkProjectFiles'
import type { FilePreview, SyncChoice, SyncFilePreview, SyncRow } from '../../components/syncReviewTypes'
import { diff3Merge, diffIndices } from '../../vendor/node-diff3/diff3.mjs'

export const syncTextLimit = 64 * 1024
const hasSameBytes = (a?: LinkFile, b?: LinkFile) => a?.sha256 === b?.sha256 && a?.sizeBytes === b?.sizeBytes

export function syncRows(base: ProjectVersion | undefined, local: ProjectVersion, cloud: ProjectVersion): SyncRow[] {
  const original = new Map(base?.files.map(file => [file.path, file]))
  const ours = new Map(local.files.map(file => [file.path, file]))
  const theirs = new Map(cloud.files.map(file => [file.path, file]))
  const rows: SyncRow[] = []
  for (const name of [...new Set([...ours.keys(), ...theirs.keys(), ...original.keys()])].sort()) {
    const before = original.get(name), left = ours.get(name), right = theirs.get(name)
    if ((base && hasSameBytes(left, before) && hasSameBytes(right, before)) || (!base && hasSameBytes(left, right))) continue
    let kind: SyncRow['kind'] = 'conflict'
    if (hasSameBytes(left, right)) kind = 'same'
    else if (base && hasSameBytes(right, before)) kind = 'local'
    else if (base && hasSameBytes(left, before)) kind = 'cloud'
    rows.push({ path: name, kind, base: Boolean(before), local: left?.sizeBytes ?? null, cloud: right?.sizeBytes ?? null })
  }
  return rows
}

export function decodeSyncPreview(bytes: Buffer): FilePreview {
  if (bytes.includes(0)) return { kind: 'unsupported' }
  try { return { kind: 'text', text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) } }
  catch { return { kind: 'unsupported' } }
}

const lines = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? []
const comparable = (a: string[], b: string[]) => a.length <= 1600 && b.length <= 1600 && a.length * b.length <= 640_000

export function syncFilePreview(name: string, base: FilePreview | undefined, local: FilePreview, cloud: FilePreview): SyncFilePreview {
  const editable = name !== PROJECT_MANIFEST && local.kind !== 'unsupported' && cloud.kind !== 'unsupported'
  const result: SyncFilePreview = { base, local, cloud, editable }
  const original = base?.kind === 'text' ? lines(base.text) : base?.kind === 'missing' ? [] : undefined
  const ours = local.kind === 'text' ? lines(local.text) : undefined
  const theirs = cloud.kind === 'text' ? lines(cloud.text) : undefined
  const removed = new Set<number>()
  for (const [preview, next, reference] of [[local, ours, original ?? theirs], [cloud, theirs, original ?? ours]] as const) {
    if (!next || !reference || !comparable(reference, next)) continue
    const changes = diffIndices(reference, next)
    if (preview.kind === 'text') preview.changedLines = changes.flatMap(({ buffer2: [start, count] }) => Array.from({ length: count }, (_, index) => start + index))
    if (original) for (const { buffer1: [start, count] } of changes) for (let index = start; index < start + count; index++) removed.add(index)
  }
  if (base?.kind === 'text') result.base = { ...base, changedLines: [...removed] }
  if (editable && base?.kind === 'text' && original && ours && theirs && comparable(original, ours) && comparable(original, theirs)) {
    const changes = diff3Merge(ours, original, theirs)
    if (changes.every(change => change.ok)) {
      const merged = changes.flatMap(change => change.ok ?? []).join('')
      if (Buffer.byteLength(merged) <= syncTextLimit) result.merged = merged
    }
  }
  return result
}

export function syncSelections(rows: SyncRow[], value: unknown, conflictFallback?: unknown) {
  if (!Array.isArray(value) || value.length > rows.length) throw new LinkError('INVALID_INPUT', '审查选择无效')
  if (conflictFallback !== undefined && conflictFallback !== 'local' && conflictFallback !== 'cloud') throw new LinkError('INVALID_INPUT', '批量冲突选择无效')
  const available = new Map(rows.map(row => [row.path, row]))
  const selected = new Map<string, SyncChoice>()
  let textBytes = 0
  for (const choice of value as SyncChoice[]) {
    if (!choice || !available.has(choice.path) || selected.has(choice.path) || !['local', 'cloud', 'text'].includes(choice.source)) throw new LinkError('INVALID_INPUT', '审查选择无效')
    if (choice.source === 'text') {
      const row = available.get(choice.path)!
      if (typeof choice.text !== 'string' || choice.path === PROJECT_MANIFEST || (row.local ?? 0) > syncTextLimit || (row.cloud ?? 0) > syncTextLimit || choice.text.includes('\0')) throw new LinkError('INVALID_INPUT', '合并稿仅支持小型 UTF-8 文件')
      const bytes = Buffer.byteLength(choice.text)
      if (bytes > syncTextLimit || (textBytes += bytes) > 2 * 1024 ** 2) throw new LinkError('INVALID_INPUT', '合并稿超出文本体积限制')
    }
    selected.set(choice.path, choice)
  }
  for (const row of rows) {
    if (row.kind !== 'conflict' || selected.has(row.path)) continue
    if (!conflictFallback) throw new LinkError('SYNC_CHOICES_REQUIRED', '请先处理所有冲突文件')
    selected.set(row.path, { path: row.path, source: conflictFallback })
  }
  return selected
}

export function mergedFile(name: string, text: string): LinkFile {
  return { path: name, sizeBytes: Buffer.byteLength(text), sha256: sha256(text) }
}
