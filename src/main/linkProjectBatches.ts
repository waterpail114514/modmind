import { hkdfSync } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { LinkApi, LinkError } from './linkApi'
import { LINK_BLOCK_BYTES, LINK_OBJECT_OVERHEAD, TRANSFER_LIMIT } from './linkObjects'

export const PROJECT_BATCH_FORMAT = 'modmind.project-batches.v1'
export const PROJECT_ARCHIVE_LIMIT = 1024 ** 3
export const PROJECT_TRANSFER_TIMEOUT = 28 * 60_000
const HEADER_BYTES = 20
const MAGIC = Buffer.from('MMB1')
const BATCH_BYTES = 4 * LINK_BLOCK_BYTES - HEADER_BYTES

export function projectBatchLength(total: number, offset: number): number {
  return Math.min(total - offset, BATCH_BYTES)
}

export function projectBatchCipherBytes(length: number): number {
  const bytes = length + HEADER_BYTES
  return bytes + Math.ceil(bytes / LINK_BLOCK_BYTES) * LINK_OBJECT_OVERHEAD
}

export function projectCipherBytes(total: number): number {
  if (!Number.isSafeInteger(total) || total <= 0 || total > PROJECT_ARCHIVE_LIMIT) throw new LinkError('INVALID_PROJECT_SIZE', '工程压缩包超过 1 GiB 或为空')
  const full = Math.floor(total / BATCH_BYTES)
  const tail = total % BATCH_BYTES
  return full * TRANSFER_LIMIT + (tail ? projectBatchCipherBytes(tail) : 0)
}

export function projectBatchKey(key: Buffer, offset: number): Buffer {
  return Buffer.from(hkdfSync('sha256', key, 'modmind-project-batch-v1', String(offset), 32))
}

export function projectBatchHeader(total: number, offset: number): Buffer {
  const header = Buffer.alloc(HEADER_BYTES)
  MAGIC.copy(header)
  header.writeBigUInt64BE(BigInt(total), 4)
  header.writeBigUInt64BE(BigInt(offset), 12)
  return header
}

export async function checkProjectDownloadBudget(api: LinkApi, archiveBytes: number, signal: AbortSignal): Promise<void> {
  const bytes = projectCipherBytes(archiveBytes)
  const limits = (await api.policy(signal)).ros?.limits
  const account = Number(limits?.accountDownloadBytesPerDay)
  const site = Number(limits?.siteDownloadBytesPerDay)
  if (!Number.isSafeInteger(account) || account < 0) return
  const copies = Math.max(1, limits?.downloadsPerObjectBudget ?? 1)
  const full = Math.floor(archiveBytes / BATCH_BYTES)
  const last = bytes - full * TRANSFER_LIMIT
  // The service reserves retry downloads for the entire current batch.
  const required = Math.max(full ? (full - 1 + copies) * TRANSFER_LIMIT : 0, full * TRANSFER_LIMIT + copies * last)
  const usage = await api.request<{ downloadGrantedBytes?: number | string }>('/transfers/usage', { signal })
  const used = Number(usage.downloadGrantedBytes ?? 0)
  if (required > Math.min(account - used, Number.isSafeInteger(site) ? site : Infinity)) {
    throw new LinkError('DOWNLOAD_QUOTA_EXCEEDED', '今日云端传输额度不足，无法传输这个项目')
  }
}

export async function appendProjectBatch(batch: string, archive: fs.FileHandle, expectedTotal: number, offset: number,
  signal: AbortSignal): Promise<{ length: number; total: number }> {
  let total: number, length: number
  const input = await fs.open(batch, 'r')
  try {
    const header = Buffer.alloc(HEADER_BYTES)
    const size = (await input.stat()).size
    if ((await input.read(header)).bytesRead !== HEADER_BYTES) throw new LinkError('INVALID_BATCH', '分批工程包缺少文件头')
    total = Number(header.readBigUInt64BE(4))
    length = projectBatchLength(total, offset)
    if (total <= offset || total > PROJECT_ARCHIVE_LIMIT || (expectedTotal && total !== expectedTotal) ||
      !header.equals(projectBatchHeader(total, offset)) ||
      size !== HEADER_BYTES + length) throw new LinkError('INVALID_BATCH', '分批工程包的大小或顺序不一致')
  } finally { await input.close() }
  let position = offset
  for await (const chunk of createReadStream(batch, { start: HEADER_BYTES, signal })) {
    await archive.writeFile(chunk)
    position += chunk.length
  }
  if (position !== offset + length) throw new LinkError('INVALID_BATCH', '分批工程包已变化')
  await archive.sync()
  return { length, total }
}

export async function retryProjectBatch<T>(run: () => Promise<T>, signal: AbortSignal, reserving = false): Promise<T> {
  const deadline = Date.now() + (reserving ? 8 * 60_000 : 90_000)
  for (;;) {
    signal.throwIfAborted()
    try { return await run() }
    catch (error) {
      if (!(error instanceof LinkError) || Date.now() >= deadline ||
        !(error.retryable || reserving && ['STORAGE_QUOTA_EXCEEDED', 'DOWNLOAD_QUOTA_EXCEEDED'].includes(error.code))) throw error
      await delay(Math.min(15_000, Math.max(reserving ? 5000 : 2000, error.retryAfterMs)), undefined, { signal })
    }
  }
}

