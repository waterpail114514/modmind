export const TRANSFER_CONCURRENCY = 8

/** A retried slot or a shared download may report the same bytes more than once. */
export function transferByteProgress<K>(sizes: Map<K, number>, report: (done: number, total: number) => void) {
  const total = [...sizes.values()].reduce((sum, bytes) => sum + bytes, 0)
  const offsets = new Map<K, number>()
  let done = 0
  report(done, total)
  return (key: K, offset: number) => {
    const previous = offsets.get(key) ?? 0
    const next = Math.min(offset, sizes.get(key) ?? 0)
    if (next <= previous) return
    offsets.set(key, next)
    done += next - previous
    report(done, total)
  }
}

/** Preserve manifest order, cancel siblings on failure, and drain all I/O before staging cleanup. */
export async function mapTransfers<T, R>(items: readonly T[], signal: AbortSignal, concurrency: number,
  work: (item: T, signal: AbortSignal) => Promise<R>): Promise<R[]> {
  signal.throwIfAborted()
  if (!items.length) return []
  if (items.length === 1) return [await work(items[0], signal)]
  const stop = new AbortController()
  const active = AbortSignal.any([signal, stop.signal])
  const result = new Array<R>(items.length)
  let next = 0
  async function worker() {
    try {
      while (next < items.length) {
        active.throwIfAborted()
        const index = next++
        result[index] = await work(items[index], active)
      }
    } catch (error) { stop.abort(error) }
  }
  await Promise.all(Array.from({ length: Math.min(items.length, concurrency) }, worker))
  active.throwIfAborted()
  return result
}
