import { useEffect, useRef } from 'react'
import type { SurfaceAiSelection } from '../../shared/aiSelection'

/** Only a choice change in the displayed conversation updates its running task. */
export function useLiveAiSelection(selection: SurfaceAiSelection, projectPath: string | undefined, surface: 'workspace' | 'inspiration', conversationId: string, onError: (message: string) => void, enabled = true): void {
  const key = JSON.stringify([projectPath, surface, conversationId])
  const value = JSON.stringify(selection)
  const previous = useRef({ key, value })
  const report = useRef(onError)
  report.current = onError
  useEffect(() => {
    const changed = previous.current.key === key && previous.current.value !== value
    previous.current = { key, value }
    if (!enabled || !changed || !projectPath || !conversationId || !selection.model.trim()) return
    let active = true
    void window.modmind.ai.updateModelSelection(selection, { projectPath, surface, conversationId }).catch(error => {
      if (active) report.current(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false }
  }, [enabled, key, value])
}
