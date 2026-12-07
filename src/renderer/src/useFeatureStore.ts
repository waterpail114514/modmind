import { useSyncExternalStore } from 'react'
import type { FeatureStoreSnapshot } from '../../shared/featureStore'
import { isSupportEntry } from './featureInstallPlan'

const seenKey = 'modmind-feature-store-seen:v1'
type StoreView = FeatureStoreSnapshot & { newIds: ReadonlySet<string> }
let snapshot: StoreView = { entries: [], checking: false, cached: false, newIds: new Set() }
interface FeatureNotice { newCount: number; updateIds: ReadonlySet<string> }
const emptyNotice: FeatureNotice = { newCount: 0, updateIds: new Set() }
let notice = emptyNotice
let seen: Set<string> | undefined
const listeners = new Set<() => void>()
let disconnect: (() => void) | undefined

function readSeen(): Set<string> | undefined {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(seenKey) ?? 'null')
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) return new Set(ids)
  } catch { /* Use the first available catalogue as the baseline. */ }
}

function saveSeen(ids: Set<string>): void {
  seen = ids
  try { localStorage.setItem(seenKey, JSON.stringify([...ids])) } catch { /* Keep this session's history. */ }
}

function publish(value: FeatureStoreSnapshot): void {
  const newIds = new Set<string>()
  if (value.checkedAt || value.cached) {
    const listed = value.entries.filter(entry => entry.release && !entry.incompatible && !entry.withdrawn && !isSupportEntry(entry)).map(entry => entry.id)
    const known = seen ?? readSeen()
    if (!known) saveSeen(new Set(listed))
    else {
      seen = known
      const retained = new Set(listed.filter(id => known.has(id)))
      if (retained.size !== known.size) saveSeen(retained)
      for (const id of listed) if (!known.has(id)) newIds.add(id)
    }
  }
  const updates = value.entries.filter(entry => entry.installed && entry.updateAvailable)
  if (notice.newCount !== newIds.size || notice.updateIds.size !== updates.length || updates.some(entry => !notice.updateIds.has(entry.id))) {
    notice = { newCount: newIds.size, updateIds: new Set(updates.map(entry => entry.id)) }
  }
  snapshot = { ...value, newIds }
  listeners.forEach(listener => listener())
}

export function markFeaturesSeen(ids: string[]): void {
  if (!seen || !ids.some(id => snapshot.newIds.has(id))) return
  saveSeen(new Set([...seen, ...ids.filter(id => snapshot.newIds.has(id))]))
  publish(snapshot)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1) {
    const api = window.modmind.featurePlugins
    let active = true
    const beforeRequest = snapshot
    const off = api.onStoreChanged(publish)
    void api.store().then(value => {
      if (active && beforeRequest === snapshot) publish(value)
    }).catch(error => {
      if (active && beforeRequest === snapshot) publish({ ...snapshot, error: String(error) })
    })
    const timer = setInterval(() => { void api.refreshStore().catch(() => undefined) }, 30 * 60 * 1000)
    disconnect = () => { active = false; off(); clearInterval(timer) }
  }
  return () => {
    listeners.delete(listener)
    if (!listeners.size) disconnect?.()
  }
}

export function useFeatureStore(): StoreView {
  return useSyncExternalStore(subscribe, () => snapshot, () => snapshot)
}

export function useFeatureNotice(): FeatureNotice {
  return useSyncExternalStore(subscribe, () => notice, () => emptyNotice)
}
