import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceUsage } from '../shared/types'
import { QuotaChargeAnomalyError, QuotaChargeGuard, QuotaChargeHistory, QuotaChargeMonitor, quotaChargeTarget, QUOTA_CHARGE_POLL_MS } from './quotaChargeGuard'

const epoch = Date.parse('2026-11-17T00:00:00Z')
const usage = (total: string, time: number): DeviceUsage => ({
  keyStatus: 'ACTIVE', frozenReason: null, balanceCents: '500093', usedQuota: '0', remainQuota: '0',
  billedCentsTotal: total, lastSeenUsedQuota: '0', quotaSyncedAt: null, checkedAt: new Date(epoch + time).toISOString()
})
const credentials = { siteUrl: 'https://account.example', username: 'user', baseUrl: 'https://relay.example/v1', apiKey: 'fixture-paid' }
const paid = quotaChargeTarget(credentials, credentials.apiKey)!

describe('ModMind charge scope', () => {
  it('excludes custom, free, absent and superseded keys', () => {
    expect(quotaChargeTarget(null, 'key')).toBeUndefined()
    expect(quotaChargeTarget(credentials)).toBeUndefined()
    expect(quotaChargeTarget(credentials, 'old-key')).toBeUndefined()
    expect(quotaChargeTarget({ ...credentials, provider: 'custom' }, credentials.apiKey)).toBeUndefined()
    expect(quotaChargeTarget({ ...credentials, account: 'trial:one' }, credentials.apiKey)).toBeUndefined()
    expect(quotaChargeTarget({ ...credentials, baseUrl: 'https://site.example/api/trial/v1/' }, credentials.apiKey)).toBeUndefined()
  })

  it('matches the runtime key, even when the default credential is free', () => {
    const owner = { ...credentials, apiKey: 'fixture-free', account: 'trial:one', sync: { connections: [
      { account: 'paid', kind: 'paid' as const, apiKey: credentials.apiKey },
      { account: 'trial:one', kind: 'free' as const, apiKey: 'fixture-free' }
    ] } }
    expect(quotaChargeTarget(owner, credentials.apiKey)).toMatchObject({ apiKey: credentials.apiKey })
    expect(quotaChargeTarget(owner, 'fixture-free')).toBeUndefined()
    expect(quotaChargeTarget(owner, 'removed-key')).toBeUndefined()
    expect(quotaChargeTarget({ ...credentials, username: 'other-user' }, credentials.apiKey)?.scope).not.toBe(paid.scope)
    expect(paid.scope).not.toContain(credentials.apiKey)
  })
})

describe('settled charge window', () => {
  it('pauses on two charges strictly above 30 credits, keeping ordinary intervening charges', () => {
    const guard = new QuotaChargeGuard()
    expect(guard.observe(usage('9000', 0), 0)).toBe(false)
    expect(guard.observe(usage('12001', 5000), 5000)).toBe(false)
    expect(guard.observe(usage('12050', 10000), 10000)).toBe(false)
    expect(guard.observe(usage('15100', 15000), 15000)).toBe(true)
    expect(guard.observe(usage('20000', 20000), 20000)).toBe(false)
  })

  it('ignores exactly 30, small charges and unchanged billing despite balance changes', () => {
    const guard = new QuotaChargeGuard()
    guard.observe(usage('0', 0), 0)
    for (let i = 1; i <= 5; i++) {
      const sample = { ...usage(String(3000 * i), i * 5000), balanceCents: String(i) }
      expect(guard.observe(sample, i * 5000)).toBe(false)
    }
    expect(guard.observe(usage('15000', 30000), 30000)).toBe(false)
  })

  it.each([60_000, 60_001])('uses a sliding, inclusive one minute window at %s ms', span => {
    const guard = new QuotaChargeGuard()
    guard.observe(usage('0', 0), 0)
    guard.observe(usage('3001', 5000), 5000)
    guard.observe(usage('3001', 35000), 35000)
    expect(guard.observe(usage('6002', 5000 + span), 5000 + span)).toBe(span === 60_000)
  })

  it('rejects duplicate or older snapshots without corrupting the baseline', () => {
    const guard = new QuotaChargeGuard()
    guard.observe(usage('0', 0), 0)
    guard.observe(usage('4000', 5000), 5000)
    expect(guard.observe(usage('4000', 5000), 6000)).toBe(false)
    expect(guard.observe(usage('0', 0), 7000)).toBe(false)
    expect(guard.observe(usage('4001', 10000), 10000)).toBe(false)
    expect(guard.observe(usage('8000', 15000), 15000)).toBe(true)
  })

  it('resets on a counter decrease or route switch, and rebaselines after missing observations', () => {
    const guard = new QuotaChargeGuard()
    guard.observe(usage('0', 0), 0)
    guard.observe(usage('4000', 5000), 5000)
    guard.observe(usage('0', 10000), 10000)
    expect(guard.observe(usage('4000', 15000), 15000)).toBe(false)
    guard.reset()
    expect(guard.observe(usage('900000', 20000), 20000)).toBe(false)
    guard.baseline()
    expect(guard.observe(usage('999999', 25000), 25000)).toBe(false)
    expect(guard.observe(usage('999999999', 100000), 100000)).toBe(false)
  })

  it('uses integer arithmetic for totals above Number.MAX_SAFE_INTEGER', () => {
    const guard = new QuotaChargeGuard()
    guard.observe(usage('9007199254740993000', 0), 0)
    guard.observe(usage('9007199254740996001', 5000), 5000)
    expect(guard.observe(usage('9007199254740999002', 10000), 10000)).toBe(true)
  })

  function replay(charges: Array<[number, number]>) {
    const guard = new QuotaChargeGuard()
    let total = 0, previousAt = 0
    guard.observe(usage('0', 0), 0)
    for (const [time, credits] of charges) {
      for (let at = previousAt + 5000; at < time; at += 5000) guard.observe(usage(String(total), at), at)
      total += Math.round(credits * 100)
      if (guard.observe(usage(String(total), time), time)) return { paused: true, rule: guard.rule, time }
      previousAt = time
    }
    return { paused: false }
  }

  it('recognizes the sustained abnormal charges from screenshot 1', () => {
    const minute = 60_000
    expect(replay([[minute, 15.39], [3 * minute, 3.94], [10 * minute, 23.06], [13 * minute, 51.99], [15 * minute, 59.18], [19 * minute, 102.56]]))
      .toEqual({ paused: true, rule: 'sustained', time: 19 * minute })
  })

  it('recognizes screenshot 3 with ordinary charges between the large ones', () => {
    const minute = 60_000
    expect(replay([[minute, 10.50], [3 * minute, 25.01], [6 * minute, 24.97], [6 * minute + 5000, 6.07],
      [9 * minute, 22.21], [11 * minute, 42.60], [14 * minute, 44.94], [15 * minute, 19.97], [19 * minute, 57.12]]))
      .toEqual({ paused: true, rule: 'sustained', time: 19 * minute })
  })

  it('accepts the small normal charges from screenshot 2', () => {
    expect(replay([0.60, 0.07, 1.22, 1.85, 0.62, 9.12, 1.81, 3.54, 0.07, 1.04, 0.08].map((amount, i) => [(i + 1) * 60_000, amount])))
      .toEqual({ paused: false })
  })

  it('accepts the complete normal personal billing sample from 22:11 to 22:33 (115.16 credits total)', () => {
    const minute = 60_000
    const charges: Array<[number, number]> = [
      [minute, 11.71], [3 * minute, 12.65], [5 * minute, 9.12], [6 * minute, 1.81],
      [12 * minute, 21.42], [15 * minute, 24.44], [18 * minute, 8.67], [20 * minute, 14.19], [23 * minute, 11.15]
    ]
    expect(charges.reduce((sum, [, amount]) => sum + Math.round(amount * 100), 0)).toBe(11516)
    expect(replay(charges)).toEqual({ paused: false })
  })

  it('allows occasional large requests when normal consumption dominates', () => {
    expect(replay([[60_000, 30], [120_000, 31], [180_000, 30], [240_000, 31], [300_000, 30], [360_000, 31]]))
      .toEqual({ paused: false })
  })

  it.each([27, 27.01])('applies the sustained 70 percent boundary with intervening charges of %s', small => {
    expect(replay([[120_000, 42], [180_000, small], [240_000, 42], [300_000, 27], [360_000, 42]]).paused).toBe(small === 27)
  })

  it('expires large charges outside ten minutes', () => {
    expect(replay([[60_000, 40], [360_000, 40], [660_001, 40]])).toEqual({ paused: false })
  })
})

describe('shared paid-key history', () => {
  afterEach(() => vi.useRealTimers())

  it('retains recent charges across turns while excluding idle-time settlement', () => {
    vi.useFakeTimers(); vi.setSystemTime(epoch)
    const history = new QuotaChargeHistory(), first = vi.fn(), next = vi.fn()
    const release = history.subscribe('paid-key', first)
    history.observe('paid-key', usage('0', 0))
    vi.setSystemTime(epoch + 5000); history.observe('paid-key', usage('3100', 5000))
    release()
    vi.setSystemTime(epoch + 10000)
    const unsubscribe = history.subscribe('paid-key', next)
    history.observe('paid-key', usage('100000', 10000))
    expect(next).not.toHaveBeenCalled()
    vi.setSystemTime(epoch + 15000); history.observe('paid-key', usage('103100', 15000))
    expect(first).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledExactlyOnceWith(expect.any(QuotaChargeAnomalyError))
    unsubscribe()
  })

  it('pauses all tasks sharing the affected key and keeps other keys independent', () => {
    vi.useFakeTimers(); vi.setSystemTime(epoch)
    const history = new QuotaChargeHistory(), one = vi.fn(), two = vi.fn(), other = vi.fn()
    const releases = [history.subscribe('same', one), history.subscribe('same', two), history.subscribe('other', other)]
    history.observe('same', usage('0', 0))
    history.observe('other', usage('0', 0))
    vi.setSystemTime(epoch + 5000); history.observe('same', usage('3100', 5000))
    // Another poller reading the same settlement never creates a second charge.
    history.observe('same', usage('3100', 5000))
    expect(one).not.toHaveBeenCalled()
    vi.setSystemTime(epoch + 10000); history.observe('same', usage('6200', 10000))
    history.observe('same', usage('6200', 10000))
    expect(one).toHaveBeenCalledOnce(); expect(two).toHaveBeenCalledOnce(); expect(other).not.toHaveBeenCalled()
    releases.forEach(release => release())
    const resumed = vi.fn(), release = history.subscribe('same', resumed)
    vi.setSystemTime(epoch + 15000); history.observe('same', usage('6200', 15000))
    expect(resumed).not.toHaveBeenCalled()
    release()
  })

  it('coalesces parallel reads and limits a paid key to one request per thirty seconds', async () => {
    vi.useFakeTimers(); vi.setSystemTime(epoch)
    const history = new QuotaChargeHistory()
    const one = history.subscribe(paid.scope, vi.fn()), two = history.subscribe(paid.scope, vi.fn())
    const reader = vi.fn(async () => usage('0', Date.now() - epoch))
    const signal = new AbortController().signal
    await Promise.all([history.read(paid, reader, signal), history.read(paid, reader, signal)])
    expect(reader).toHaveBeenCalledOnce()
    vi.setSystemTime(epoch + 29999)
    await history.read(paid, reader, signal)
    expect(reader).toHaveBeenCalledOnce()
    vi.setSystemTime(epoch + 30000)
    await history.read(paid, reader, signal)
    expect(reader).toHaveBeenCalledTimes(2)
    one(); two()
  })
})

describe('task billing monitor', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

  function monitor(target: () => Promise<typeof paid | undefined> = async () => paid) {
    vi.useFakeTimers()
    vi.setSystemTime(epoch)
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms)
      return controller.signal
    })
    const stop = new AbortController()
    const onAnomaly = vi.fn((error: QuotaChargeAnomalyError) => stop.abort(error))
    const readUsage = vi.fn(async (_target: typeof paid, _signal: AbortSignal) => usage('0', Date.now() - epoch))
    const value = new QuotaChargeMonitor({ target, readUsage, onAnomaly, signal: stop.signal })
    return { value, stop, readUsage, onAnomaly }
  }

  it('aborts the task once, preserving the actionable reason and clearing polling', async () => {
    const h = monitor()
    await h.value.start()
    h.readUsage.mockImplementation(async () => usage(String(3100 * (h.readUsage.mock.calls.length - 1)), Date.now() - epoch))
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS * 2)
    expect(h.onAnomaly).toHaveBeenCalledTimes(1)
    expect(h.stop.signal.aborted).toBe(true)
    expect(h.stop.signal.reason).toBeInstanceOf(QuotaChargeAnomalyError)
    expect(h.stop.signal.reason.message).toContain('停止此任务或换个对话')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.readUsage).toHaveBeenCalledTimes(3)
  })

  it('never queries usage for free or custom routes', async () => {
    const h = monitor(async () => undefined)
    await h.value.start()
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS * 4)
    expect(h.readUsage).not.toHaveBeenCalled()
    h.value.stop()
  })

  it('isolates an in-flight result from account or route changes', async () => {
    let selected = paid
    const h = monitor(async () => selected)
    await h.value.start()
    h.readUsage.mockImplementationOnce(async () => { selected = { ...paid, scope: 'replacement', apiKey: 'new-key' }; return usage('999999', 5000) })
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS)
    h.readUsage.mockResolvedValueOnce(usage('999999', 10000))
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS)
    expect(h.onAnomaly).not.toHaveBeenCalled()
    h.value.stop()
  })

  it('retries usage failures using a fresh baseline', async () => {
    const h = monitor()
    await h.value.start()
    h.readUsage.mockResolvedValueOnce(usage('4000', 5000)).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(usage('90000', 15000)).mockResolvedValueOnce(usage('90001', 20000))
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS * 4)
    expect(h.onAnomaly).not.toHaveBeenCalled()
    expect(h.readUsage).toHaveBeenCalledTimes(5)
    h.value.stop()
  })

  it('cancels an in-flight usage read on user stop and discards its late result', async () => {
    const h = monitor()
    let finish!: (value: DeviceUsage) => void
    h.readUsage.mockImplementationOnce(async () => new Promise(resolve => { finish = resolve }))
    const started = h.value.start()
    await vi.advanceTimersByTimeAsync(0)
    const signal = h.readUsage.mock.calls[0][1]
    h.stop.abort()
    expect(signal.aborted).toBe(true)
    finish(usage('999999', 5000))
    await started
    await vi.advanceTimersByTimeAsync(60000)
    expect(h.onAnomaly).not.toHaveBeenCalled()
    expect(h.readUsage).toHaveBeenCalledTimes(1)
  })

  it('bounds usage requests that never settle and stops scheduling after completion', async () => {
    const h = monitor()
    h.readUsage.mockImplementationOnce(async () => new Promise(() => {}))
    const started = h.value.start()
    await vi.advanceTimersByTimeAsync(10_000)
    await started
    expect(h.readUsage.mock.calls[0][1].aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(QUOTA_CHARGE_POLL_MS)
    expect(h.readUsage).toHaveBeenCalledTimes(2)
    h.value.stop()
    await vi.advanceTimersByTimeAsync(60000)
    expect(h.readUsage).toHaveBeenCalledTimes(2)
  })
})
