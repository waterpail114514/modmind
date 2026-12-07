import { useSyncExternalStore } from 'react'
import { modelPolicy, setModelPolicy, type ModelPolicy } from '../../shared/modelPolicy'

const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function applyRendererModelPolicy(policy: ModelPolicy) {
  setModelPolicy(policy)
  for (const listener of listeners) listener()
}

export function useModelPolicy() {
  return useSyncExternalStore(subscribe, modelPolicy, modelPolicy)
}
