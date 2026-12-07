import { useEffect, useRef, useState } from 'react'
import { readSurfaceAiSelection, type SurfaceAiSelection } from '../../shared/aiSelection'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort, reasoningSelectionEffort, selectedReasoningEfforts } from '../../shared/modelReasoning'
import type { BeginnerReasoningLevel, ReasoningEffort } from '../../shared/types'


function readEffort(key: string): BeginnerReasoningLevel | undefined {
  try {
    const value = localStorage.getItem(key)
    return value === 'auto' ? DEFAULT_REASONING_EFFORT : isReasoningEffort(value) ? value : undefined
  } catch { return undefined }
}

export function applyConversationEffort(selection: SurfaceAiSelection, effort?: BeginnerReasoningLevel, options?: Record<string, ReasoningEffort[]>): SurfaceAiSelection {
  const reasoningLevel = reasoningSelectionEffort(effort ?? selection.reasoningLevel, undefined, selectedReasoningEfforts(selection.model, options))
  return reasoningLevel === selection.reasoningLevel ? selection : { ...selection, reasoningLevel }
}

export function useSurfaceAiSelection(surface: 'workspace' | 'inspiration', project?: string, id?: string) {
  const base = 'modmind-ai-selection:' + surface
  const key = project && id ? base + ':' + JSON.stringify([project, id]) : base
  const read = (name: string): SurfaceAiSelection | undefined => {
    try { return readSurfaceAiSelection(localStorage.getItem(name)) } catch { return undefined }
  }
  const effortKey = 'modmind-reasoning-effort:' + JSON.stringify([surface, project, id])
  const loadSelection = () => {
    const pinned = read(key)
    let inherited: BeginnerReasoningLevel | undefined
    if (!pinned && key !== base) {
      try {
        inherited = readEffort(effortKey)
      } catch { /* The normal settings remain usable. */ }
    }
    return { key, value: pinned ?? read(base), inherited, pinned: Boolean(pinned) }
  }
  const [snapshot, setSnapshot] = useState(loadSelection)
  const current = useRef(key)
  current.current = key
  const store = (value: SurfaceAiSelection | undefined): void => {
    try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key) } catch { /* The mounted conversation retains its choice. */ }
    if (!value) {
      try { localStorage.setItem(effortKey, 'settings') } catch { /* Storage may be unavailable. */ }
    }
    if (current.current === key) setSnapshot({ key, value: value ?? read(base), inherited: undefined, pinned: Boolean(value) })
  }
  useEffect(() => {
    let disposed = false
    const reload = (): void => {
      if (disposed) return
      const next = loadSelection()
      // Snapshot the inherited level once. A choice in another chat must not change this one.
      if (key !== base) {
        try { if (localStorage.getItem(effortKey) === null) localStorage.setItem(effortKey, next.inherited ?? 'settings') } catch { /* Optional local preference. */ }
      }
      setSnapshot(next)
    }
    reload()
    const defaults = (selection?: SurfaceAiSelection): void => {
      if (disposed) return
      try { if (selection) localStorage.setItem(base, JSON.stringify(selection)); else localStorage.removeItem(base) } catch { /* The next catalog load can recover defaults. */ }
      reload()
    }
    const off = window.modmind.device.onAiSelection?.(event => { if (event.surface === surface) defaults(event.selection && { ...event.selection, backend: 'quota' }) })
    if (!read(key)) void window.modmind.device.getModelCatalog().then(catalog => {
      if (!disposed && catalog.protocolVersion === 2 && catalog.bindings?.[surface]) defaults({ ...catalog.bindings[surface]!, backend: 'quota' })
    }).catch(() => undefined)
    window.addEventListener('modmind-ai-defaults-applied', reload)
    window.addEventListener('storage', reload)
    return () => { disposed = true; off?.(); window.removeEventListener('modmind-ai-defaults-applied', reload); window.removeEventListener('storage', reload) }
  }, [key, base])
  const chooseEffort = (selection: SurfaceAiSelection, level: BeginnerReasoningLevel): void => {
    try { localStorage.setItem(effortKey, level) } catch { /* Keep the in-memory selection. */ }
    store({ ...selection, reasoningLevel: level })
  }
  const active = snapshot.key === key ? snapshot : loadSelection()
  return [active.value, store, active.inherited, chooseEffort, active.pinned] as const
}

export function resetSurfaceAiSelections(accountChanged = false): void {
  try { Object.keys(localStorage).filter(key => {
    if (!key.startsWith('modmind-ai-selection:')) return false
    const pinned = key.includes(':[')
    return !pinned || (accountChanged && readSurfaceAiSelection(localStorage.getItem(key))?.backend === 'quota')
  }).forEach(key => localStorage.removeItem(key)) } catch { /* Notify mounted surfaces as well. */ }
  window.dispatchEvent(new Event('modmind-ai-defaults-applied'))
}
