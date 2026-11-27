import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * Short local memory of failed model switches.
 *
 * The list itself never pre-judges a route (the server owns availability), but once
 * a switch to a specific route has actually failed here, repeating it immediately
 * only produces the same error. This keeps a per-route cooldown so a user cannot
 * hammer a known-bad line, while the countdown stays visible and self-expires.
 */
export interface ModelSwitchCooldown { until: number; reason: string }

/** How long a route stays blocked after a failure, by failure family. */
export function cooldownSecondsFor(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error ?? '')
  // Repeating these fails identically: wait long enough to stop being a loop.
  if (/余额|额度|insufficient|quota|未被授权|没有权限|forbidden|unauthorized|401|402|403/i.test(message)) return 60
  if (/不存在|不支持|not found|404|请先连接|未同步/i.test(message)) return 60
  if (/过于频繁|限流|rate.?limit|429/i.test(message)) return 20
  // Network and switch conflicts usually clear on their own.
  return 8
}

export function useModelSwitchCooldowns(): {
  remember: (key: string, error: unknown) => void
  forget: (key: string) => void
  clear: () => void
  remaining: (key?: string) => number
  reasonFor: (key?: string) => string
} {
  const [entries, setEntries] = useState<Record<string, ModelSwitchCooldown>>({})
  const [now, setNow] = useState(() => Date.now())
  const timer = useRef<ReturnType<typeof setInterval>>()
  const active = Object.values(entries).some(entry => entry.until > now)

  useEffect(() => {
    if (!active) return
    timer.current = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer.current)
  }, [active])

  useEffect(() => {
    if (!active) return
    // Prune inside the tick so the expiry effect never depends on `entries`; keeping
    // it dependency-free avoids a render loop every second.
    setEntries(current => {
      const expired = Object.entries(current).filter(([, entry]) => entry.until <= Date.now())
      if (!expired.length) return current
      const next = { ...current }
      for (const [key] of expired) delete next[key]
      return next
    })
  }, [now, active])

  const remember = useCallback((key: string, error: unknown) => {
    const reason = error instanceof Error ? error.message : String(error ?? '')
    setEntries(current => ({ ...current, [key]: { until: Date.now() + cooldownSecondsFor(error) * 1000, reason } }))
  }, [])

  const forget = useCallback((key: string) => {
    setEntries(current => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }, [])

  /** Remaining whole seconds, or 0 when the route may be tried again. */
  const remaining = useCallback((key?: string): number => {
    if (!key) return 0
    const entry = entries[key]
    if (!entry) return 0
    return Math.max(0, Math.ceil((entry.until - now) / 1000))
  }, [entries, now])

  const reasonFor = useCallback((key?: string): string => (key && entries[key]?.reason) || '', [entries])

  /** An explicit refresh is the user's retry: forget every held route at once. */
  const clear = useCallback(() => setEntries({}), [])

  return { remember, forget, clear, remaining, reasonFor }
}
