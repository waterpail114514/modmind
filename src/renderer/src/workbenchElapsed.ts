import { useSyncExternalStore } from 'react'
import type { LiveRunElapsed } from '../../shared/aiRunTiming'

let latest: LiveRunElapsed[] = []
const listeners = new Set<() => void>()
let connected = false

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Keep the latest host snapshot across virtualized row and conversation remounts.
  if (!connected && window.modmind?.ai?.onRunElapsed) {
    connected = true
    window.modmind.ai.onRunElapsed(values => {
      latest = values
      for (const notify of listeners) notify()
    })
  }
  return () => { listeners.delete(listener) }
}

const idle = () => () => {}
export function useRunSeconds(id: string | undefined, startMs = 0): number | undefined {
  return useSyncExternalStore(id ? subscribe : idle, () => {
    if (!id) return undefined
    const run = latest.find(value => value.runId === id || value.sessionId === id)
    if (run) return Math.floor(Math.max(0, run.elapsedMs - startMs) / 1000)
  }, () => undefined)
}

export function formatRunSeconds(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return minutes ? `${minutes} 分钟 ${seconds % 60} 秒` : `${seconds} 秒`
}
