import { useEffect, useRef, useState } from 'react'
import { readSurfaceAiSelection, type SurfaceAiSelection } from '../../shared/aiSelection'

export function useSurfaceAiSelection(surface: 'workspace' | 'inspiration', project?: string, id?: string): [SurfaceAiSelection | undefined, (value: SurfaceAiSelection | undefined) => void] {
  const base = 'modmind-ai-selection:' + surface
  const key = project && id ? base + ':' + JSON.stringify([project, id]) : base
  const read = (name: string): SurfaceAiSelection | undefined => {
    try { return readSurfaceAiSelection(localStorage.getItem(name)) } catch { return undefined }
  }
  const [snapshot, setSnapshot] = useState(() => ({ key, value: read(key) ?? read(base) }))
  const current = useRef(key)
  current.current = key
  const store = (value: SurfaceAiSelection | undefined): void => {
    try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key) } catch { /* The mounted conversation retains its choice. */ }
    if (current.current === key) setSnapshot({ key, value: value ?? read(base) })
  }
  useEffect(() => {
    let disposed = false
    const reload = (): void => { if (!disposed) setSnapshot({ key, value: read(key) ?? read(base) }) }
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
  return [snapshot.key === key ? snapshot.value : read(key) ?? read(base), store]
}

export function resetSurfaceAiSelections(): void {
  try { Object.keys(localStorage).filter(key => key.startsWith('modmind-ai-selection:')).forEach(key => localStorage.removeItem(key)) } catch { /* Notify mounted surfaces as well. */ }
  window.dispatchEvent(new Event('modmind-ai-defaults-applied'))
}
