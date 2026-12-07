import { freemem } from 'node:os'
import { getHeapStatistics } from 'node:v8'

const MiB = 1024 * 1024

/** V8 can exhaust its own heap while Windows still has free physical memory. */
export function conversationMemoryTight(): boolean {
  return getHeapStatistics().total_available_size < 384 * MiB || freemem() < 512 * MiB
}

export function requireFullHistoryHeadroom(): void {
  if (getHeapStatistics().total_available_size < 192 * MiB || freemem() < 128 * MiB) {
    throw new Error('内存紧张，已中止整段历史读取。可以继续分页浏览对话。')
  }
}
