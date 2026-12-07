import { useEffect, useRef, useState } from 'react'
import type { AiAttachment, WorkbenchQueuedTurn } from '../../../shared/types'

export type QueuedTurn = WorkbenchQueuedTurn
export interface FollowupDispatch { (turn: QueuedTurn, accepted: () => void): Promise<void> }

export function useWorkbenchFollowups(project: string, id: string, generation: number | undefined, enabled: boolean, onError?: (message: string) => void) {
  const scope = JSON.stringify([project, id, generation])
  const currentScope = useRef(scope)
  currentScope.current = scope
  const [snapshot, setSnapshot] = useState<{ scope: string; rows: QueuedTurn[] }>({ scope, rows: [] })
  const report = useRef(onError)
  report.current = onError
  useEffect(() => {
    if (!enabled || generation === undefined) return
    let disposed = false, sequence = 0
    const api = window.modmind.ai.followups
    const read = async (): Promise<void> => {
      const ticket = ++sequence
      const rows = await api(project, id, generation, 'list')
      if (!disposed && ticket === sequence) setSnapshot({ scope, rows })
    }
    const storageKey = 'modmind.workbench.followups.v1.' + scope
    const load = async (): Promise<void> => {
      const legacy = localStorage.getItem(storageKey)
      if (legacy) {
        const rows = JSON.parse(legacy) as QueuedTurn[]
        for (const row of rows) await api(project, id, generation, 'add', row)
        if (localStorage.getItem(storageKey) === legacy) localStorage.removeItem(storageKey)
      }
      await read()
    }
    void load().catch(error => { if (!disposed) report.current?.(String(error)) })
    const off = window.modmind.ai.onTaskStateChanged?.((path, _revision, owner) => { if (path === project && (!owner || owner === id)) void read().catch(() => undefined) })
    return () => { disposed = true; off?.() }
  }, [enabled, scope])
  const change = async (action: 'add' | 'remove' | 'send', value: QueuedTurn | string): Promise<void> => {
    if (generation === undefined) throw new Error('对话历史尚未加载')
    const rows = await window.modmind.ai.followups(project, id, generation, action, value)
    if (currentScope.current === scope) setSnapshot({ scope, rows })
  }
  const entries = snapshot.scope === scope ? snapshot.rows : []
  return {
    entries,
    enqueue: (text: string, attachments: AiAttachment[]) => change('add', { id: 'queued-' + crypto.randomUUID(), text, attachments }),
    remove: (target: string) => { void change('remove', target).catch(error => report.current?.(String(error))) },
    retry: () => { if (entries[0]) void change('send', entries[0].id).catch(error => report.current?.(String(error))) }
  }
}
