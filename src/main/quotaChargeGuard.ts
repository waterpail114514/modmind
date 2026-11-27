import { createHash } from 'node:crypto'
import type { DeviceUsage } from '../shared/types'
import { QUOTA_CREDIT_SCALE } from '../shared/quotaCredits'
import { awaitWithAbort } from './asyncControl'

const BURST_WINDOW_MS = 60_000
const SUSTAINED_WINDOW_MS = 10 * 60_000
const CHARGE_THRESHOLD = 30n * QUOTA_CREDIT_SCALE
// The device usage endpoint recommends 30–60 seconds between reads per key.
export const QUOTA_CHARGE_POLL_MS = 30_000
type ChargeRule = 'burst' | 'sustained'

export class QuotaChargeAnomalyError extends Error {
  constructor(readonly rule: ChargeRule = 'burst') {
    const reason = rule === 'burst' ? '一分钟内出现两次各超过 ◈30 的扣费'
      : '十分钟内至少三次扣费各超过 ◈30，且占该时段扣费的 70% 以上'
    super(`检测到异常扣费：${reason}，当前任务已暂停。已保留当前修改，请停止此任务或换个对话后再试。`)
    this.name = 'QuotaChargeAnomalyError'
  }
}

interface ChargeCredentials {
  siteUrl: string
  username: string
  baseUrl: string
  apiKey: string
  provider?: 'custom'
  account?: string
  sync?: { connections: Array<{ apiKey: string; kind: 'paid' | 'free'; account: string }> }
}

export interface QuotaChargeTarget { scope: string; siteUrl: string; apiKey: string }

/** Match the key actually given to the runtime, including a paid route under a free default. */
export function quotaChargeTarget(credentials: ChargeCredentials | null, runtimeKey?: string): QuotaChargeTarget | undefined {
  if (!credentials || credentials.provider === 'custom' || !runtimeKey) return undefined
  const connection = credentials.sync?.connections.find(item => item.apiKey === runtimeKey)
  if (credentials.sync ? connection?.kind !== 'paid'
    : credentials.apiKey !== runtimeKey || credentials.account?.startsWith('trial:')
      || new URL(credentials.baseUrl).pathname.replace(/\/$/, '') === '/api/trial/v1') return undefined
  const scope = createHash('sha256').update(JSON.stringify([
    credentials.siteUrl, credentials.username, connection?.account ?? credentials.account, runtimeKey
  ])).digest('hex')
  return { scope, siteUrl: credentials.siteUrl, apiKey: runtimeKey }
}

/** Observe settled billing increments, never balance changes (recharge, purchases, refunds). */
export class QuotaChargeGuard {
  private previous?: { total: bigint; checkedAt: number; observedAt: number }
  private charges: Array<{ time: number; amount: bigint }> = []
  private triggered = false
  rule: ChargeRule = 'burst'

  reset(): void {
    this.previous = undefined
    this.charges = []
    this.triggered = false
  }

  baseline(): void { this.previous = undefined }

  observe(usage: Pick<DeviceUsage, 'billedCentsTotal' | 'checkedAt'>, now = Date.now()): boolean {
    if (this.triggered) return false
    const checkedAt = Date.parse(usage.checkedAt)
    if (!/^\d+$/.test(usage.billedCentsTotal) || !Number.isFinite(checkedAt)) { this.baseline(); return false }
    const total = BigInt(usage.billedCentsTotal)
    const previous = this.previous
    // Cached and out-of-order snapshots must not move the billing baseline backwards.
    if (previous && checkedAt <= previous.checkedAt) return false
    this.previous = { total, checkedAt, observedAt: now }
    this.charges = this.charges.filter(item => now >= item.time && now - item.time <= SUSTAINED_WINDOW_MS)
    if (!previous || now < previous.observedAt || now - previous.observedAt > BURST_WINDOW_MS) return false
    if (total < previous.total) { this.charges = []; return false }
    const amount = total - previous.total
    if (amount <= 0n) return false
    this.charges.push({ time: now, amount })
    const large = this.charges.filter(item => item.amount > CHARGE_THRESHOLD)
    if (large.filter(item => now - item.time <= BURST_WINDOW_MS).length >= 2) this.rule = 'burst'
    else {
      const largeTotal = large.reduce((sum, item) => sum + item.amount, 0n)
      const total = this.charges.reduce((sum, item) => sum + item.amount, 0n)
      if (large.length < 3 || largeTotal * 10n < total * 7n) return false
      this.rule = 'sustained'
    }
    this.triggered = true
    return true
  }
}

/** Shared per-key history spans turns and pauses every active task consuming that same key. */
export class QuotaChargeHistory {
  private readonly scopes = new Map<string, {
    guard: QuotaChargeGuard; lastSeen: number; listeners: Set<(error: QuotaChargeAnomalyError) => void>; triggered: boolean
    request?: { at: number; controller: AbortController; result: Promise<DeviceUsage> }
    checkedAt?: string; freshBaseline?: boolean
  }>()

  subscribe(scope: string, listener: (error: QuotaChargeAnomalyError) => void): () => void {
    const now = Date.now()
    for (const [key, value] of this.scopes) if (!value.listeners.size && now - value.lastSeen > SUSTAINED_WINDOW_MS) this.scopes.delete(key)
    let entry = this.scopes.get(scope)
    if (!entry) {
      // Only active or recent paid keys need history; discard oldest idle scopes first.
      if (this.scopes.size >= 64) {
        const idle = [...this.scopes].filter(([, value]) => !value.listeners.size).sort((a, b) => a[1].lastSeen - b[1].lastSeen)[0]
        if (idle) this.scopes.delete(idle[0])
      }
      entry = { guard: new QuotaChargeGuard(), lastSeen: now, listeners: new Set(), triggered: false }
      this.scopes.set(scope, entry)
    }
    entry.lastSeen = now
    entry.listeners.add(listener)
    const current = entry
    return () => {
      current.listeners.delete(listener)
      if (!current.listeners.size) {
        current.request?.controller.abort()
        if (current.triggered) { current.guard.reset(); current.triggered = false }
        else current.guard.baseline() // Exclude consumption while no local task was running.
        current.freshBaseline = true
      }
    }
  }

  baseline(scope: string): void { this.scopes.get(scope)?.guard.baseline() }

  read(target: QuotaChargeTarget, reader: (target: QuotaChargeTarget, signal: AbortSignal) => Promise<DeviceUsage>, signal: AbortSignal): Promise<DeviceUsage> {
    const entry = this.scopes.get(target.scope)
    if (!entry) throw new Error('扣费检测尚未绑定任务')
    if (!entry.request || Date.now() - entry.request.at >= QUOTA_CHARGE_POLL_MS) {
      const controller = new AbortController()
      const requestSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
      entry.request = { at: Date.now(), controller, result: reader(target, requestSignal) }
    }
    return awaitWithAbort(entry.request.result, signal)
  }

  observe(scope: string, usage: DeviceUsage): void {
    const entry = this.scopes.get(scope)
    if (!entry || entry.triggered) return
    entry.lastSeen = Date.now()
    if (entry.freshBaseline) {
      if (usage.checkedAt === entry.checkedAt) return
      entry.guard.baseline()
      entry.freshBaseline = false
    }
    entry.checkedAt = usage.checkedAt
    if (!entry.guard.observe(usage)) return
    entry.triggered = true
    const error = new QuotaChargeAnomalyError(entry.guard.rule)
    for (const listener of [...entry.listeners]) listener(error)
  }
}

/** One serial poller per task; targets are revalidated after every asynchronous read. */
export class QuotaChargeMonitor {
  private readonly controller = new AbortController()
  private readonly history: QuotaChargeHistory
  private scope?: string
  private unsubscribe?: () => void
  private timer?: ReturnType<typeof setTimeout>
  error?: QuotaChargeAnomalyError

  constructor(private readonly options: {
    target: () => Promise<QuotaChargeTarget | undefined>
    readUsage: (target: QuotaChargeTarget, signal: AbortSignal) => Promise<DeviceUsage>
    onAnomaly: (error: QuotaChargeAnomalyError) => void
    signal: AbortSignal
    history?: QuotaChargeHistory
  }) { this.history = options.history ?? new QuotaChargeHistory() }

  async start(): Promise<void> {
    this.options.signal.addEventListener('abort', this.stop, { once: true })
    if (this.options.signal.aborted) { this.stop(); return }
    await this.poll()
  }

  stop = (): void => {
    clearTimeout(this.timer)
    this.controller.abort()
    this.unsubscribe?.()
    this.unsubscribe = undefined
    this.options.signal.removeEventListener('abort', this.stop)
  }

  private async poll(): Promise<void> {
    const signal = AbortSignal.any([this.controller.signal, this.options.signal, AbortSignal.timeout(10_000)])
    try {
      const target = await awaitWithAbort(this.options.target(), signal)
      if (this.scope !== target?.scope) {
        this.unsubscribe?.()
        this.scope = target?.scope
        this.unsubscribe = target ? this.history.subscribe(target.scope, error => {
          this.error = error
          this.stop()
          this.options.onAnomaly(error)
        }) : undefined
      }
      if (!target) return
      const usage = await this.history.read(target, this.options.readUsage, signal)
      const current = await awaitWithAbort(this.options.target(), signal)
      if (current?.scope !== target.scope) { this.unsubscribe?.(); this.unsubscribe = undefined; this.scope = undefined; return }
      this.history.observe(target.scope, usage)
    } catch {
      // A gap in observations establishes a fresh baseline when usage becomes available.
      if (this.scope && !this.controller.signal.aborted) this.history.baseline(this.scope)
    } finally {
      if (!this.controller.signal.aborted && !this.options.signal.aborted) {
        this.timer = setTimeout(() => { void this.poll() }, QUOTA_CHARGE_POLL_MS)
        this.timer.unref?.()
      }
    }
  }
}
