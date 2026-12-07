import { useEffect, useRef, useState } from 'react'
import { describeClientFailure } from '../../../shared/clientFailure'
import type { AiProjectRun, ConversationSummary } from '../../../shared/types'

interface ProjectRows {
  rows: ConversationSummary[]
  runs: AiProjectRun[]
  error?: string
}

export function useSidebarProjects(paths: string[], visible: boolean, revision: number) {
  const [groups, setGroups] = useState<Record<string, ProjectRows>>({})
  const [retry, refresh] = useState(0)
  const key = JSON.stringify(paths)
  const known = useRef(new Map<string, number>())
  useEffect(() => {
    if (!visible) return
    const projects: string[] = JSON.parse(key)
    const active = new Set(projects)
    let disposed = false
    setGroups((old) => Object.fromEntries(Object.entries(old).filter(([p]) => active.has(p))))
    known.current.clear()
    async function read(p: string) {
      const ticket = (known.current.get(p) ?? 0) + 1
      known.current.set(p, ticket)
      try {
        const [rows, state] = await Promise.all([
          window.modmind.conversations.list(p, undefined, true),
          window.modmind.ai.getProjectTaskState(p),
        ])
        if (!disposed && known.current.get(p) === ticket)
          setGroups((old) => ({ ...old, [p]: { rows, runs: state.runs ?? [] } }))
      } catch (error) {
        if (!disposed && known.current.get(p) === ticket)
          setGroups((old) => ({
            ...old,
            [p]: { rows: old[p]?.rows ?? [], runs: old[p]?.runs ?? [], error: describeClientFailure(error) },
          }))
      }
    }
    async function load() {
      const pending = projects.values()
      async function next() {
        for (const p of pending) {
          if (disposed) return
          await read(p)
        }
      }
      await Promise.all(Array.from({ length: Math.min(4, projects.length) }, next))
    }
    void load()
    const off = window.modmind.ai.onTaskStateChanged?.((changed) => {
      if (active.has(changed)) void read(changed)
    })
    const offTitle = window.modmind.conversations.onTitleUpdated?.(({ projectPath, conversationId, title, titleSource }) => {
      if (disposed) return
      const target = projects.find(p => p.toLowerCase() === projectPath.toLowerCase())
      if (!target) return
      setGroups((old) => {
        const entry = old[target]
        if (!entry) return old
        return {
          ...old,
          [target]: {
            ...entry,
            rows: entry.rows.map(row => row.id === conversationId && row.titleSource !== 'manual' ? { ...row, title, titleSource } : row)
          }
        }
      })
    })
    window.addEventListener('focus', load)
    return () => {
      disposed = true
      off?.()
      offTitle?.()
      window.removeEventListener('focus', load)
    }
  }, [key, visible, revision, retry])
  return { groups, refresh: () => refresh((n) => n + 1) }
}
