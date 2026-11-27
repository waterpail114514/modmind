import { useEffect, useRef, useState } from 'react'
import type { AccountProfile } from '../../shared/accountProfile'
import type { DeviceConnectionState } from '../../shared/types'

/** Refresh independently from paid model usage, including free/custom connections. */
export function useAccountProfile(device: DeviceConnectionState, open: boolean): AccountProfile | null {
  const [profile, setProfile] = useState<AccountProfile | null>(null)
  const generation = useRef(0)
  useEffect(() => {
    const scope = ++generation.current
    setProfile(null)
    if (!window.modmind.device.getProfile) return
    let disposed = false, running = false, lastRefresh = 0, requestAgain = false
    const refresh = async (force = false): Promise<void> => {
      if (running) { requestAgain ||= force; return }
      if (!force && Date.now() - lastRefresh < 5000) return
      running = true; lastRefresh = Date.now()
      try {
        const next = await window.modmind.device.getProfile(force)
        if (!disposed && generation.current === scope) setProfile(next)
      } catch { /* Retain the last readable avatar during a network interruption. */ }
      finally { running = false; if (requestAgain && !disposed) { requestAgain = false; void refresh(true) } }
    }
    void refresh(open)
    const foreground = () => { if (document.visibilityState === 'visible') void refresh(true) }
    let nativeDevice: string | undefined
    const unsubscribe = window.modmind.remote?.onState(state => {
      if (nativeDevice !== state.deviceId) { nativeDevice = state.deviceId; setProfile(null); void refresh(true) }
    })
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 60_000)
    window.addEventListener('focus', foreground)
    document.addEventListener('visibilitychange', foreground)
    return () => { disposed = true; unsubscribe?.(); clearInterval(timer); window.removeEventListener('focus', foreground); document.removeEventListener('visibilitychange', foreground) }
  }, [device.username, device.status, device.avatarUrl, device.avatarFrameUrl, device.helperExpiresAt, open])
  return profile
}
