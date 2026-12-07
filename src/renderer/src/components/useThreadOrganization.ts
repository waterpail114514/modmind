import { useState } from 'react'
import type { ChatEntry } from '../chatMenuActions'

type ThreadFlags = { unread?: boolean; section?: string }
const storageKey = 'modmind.thread-organization.v1'
const keyFor = ({ project, row }: ChatEntry) => JSON.stringify([project.path, row.surface, row.id])
function load(): Record<string, ThreadFlags> {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    const result: Record<string, ThreadFlags> = {}
    for (const [key, value] of Object.entries(data)) {
      if (!value || typeof value !== 'object') continue
      result[key] = { unread: 'unread' in value && value.unread === true,
        section: 'section' in value && typeof value.section === 'string' ? value.section : undefined }
    }
    return result
  } catch { return {} }
}
export function useThreadOrganization() {
  const [data, setData] = useState(load)
  function update(entry: ChatEntry, flags: ThreadFlags) {
    const next = load(), key = keyFor(entry)
    const value = { ...next[key], ...flags }
    if (value.unread || value.section) next[key] = value
    else delete next[key]
    localStorage.setItem(storageKey, JSON.stringify(next))
    setData(next)
  }
  return {
    flags: (entry: ChatEntry) => data[keyFor(entry)] ?? {},
    sections: [...new Set(Object.values(data).map(item => item.section).filter((s): s is string => !!s))].sort((a,b) => a.localeCompare(b)),
    update
  }
}
