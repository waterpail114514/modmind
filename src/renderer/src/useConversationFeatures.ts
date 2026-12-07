import { useEffect, useState } from 'react'

/** Existing surface preferences seed conversations that have no saved choice yet. */
export function useConversationFeatures<T>(legacyKey: string, project: string | undefined, id: string, parse: (value: string | null) => T): [T, (next: T) => void] {
  const key = project && id ? project + ':chat-features:' + JSON.stringify([legacyKey, id]) : ''
  const read = (): T => {
    try { return parse((key && localStorage.getItem(key)) || localStorage.getItem(legacyKey)) }
    catch { return parse(null) }
  }
  const [snapshot, setSnapshot] = useState(() => ({ key, value: read() }))
  useEffect(() => {
    setSnapshot({ key, value: read() })
    const changed = (event: StorageEvent): void => {
      if (!event.key || event.key === key || event.key === legacyKey) setSnapshot({ key, value: read() })
    }
    window.addEventListener('storage', changed)
    return () => window.removeEventListener('storage', changed)
  }, [key, legacyKey])
  return [snapshot.key === key ? snapshot.value : read(), value => {
    if (!key) return
    setSnapshot({ key, value })
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* Keep the in-memory choice. */ }
  }]
}
