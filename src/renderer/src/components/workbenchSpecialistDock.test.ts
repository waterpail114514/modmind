import { describe, expect, it } from 'vitest'
import { isLiveSpecialist, withoutDockedSpecialists } from './workbenchSpecialistDock'

const subAgent = (id: string, status: string) => ({
  id, kind: 'tool' as const, content: id,
  activity: { tool: 'workbench_specialist', status }
})
const step = (id: string) => ({ id, kind: 'tool' as const, content: id, activity: { tool: 'shell', status: 'completed' } })

describe('sub-agent dock', () => {
  it('treats only unfinished sub-agent rows as live', () => {
    expect(isLiveSpecialist({ activity: { tool: 'workbench_specialist', status: 'running' } })).toBe(true)
    expect(isLiveSpecialist({ activity: { tool: 'workbench_specialist', status: 'draft' } })).toBe(true)
    expect(isLiveSpecialist({ activity: { tool: 'workbench_specialist', status: 'completed' } })).toBe(false)
    expect(isLiveSpecialist({ activity: { tool: 'workbench_specialist', status: 'failed' } })).toBe(false)
    expect(isLiveSpecialist({ activity: { tool: 'workbench_specialist', status: 'interrupted' } })).toBe(false)
    expect(isLiveSpecialist({ activity: { tool: 'shell', status: 'running' } })).toBe(false)
    expect(isLiveSpecialist({})).toBe(false)
  })

  it('removes the live rows from inline groups and drops the empty group', () => {
    const rows = [
      { id: 'g1', kind: 'tool-group', items: [step('s1'), subAgent('a', 'running')] },
      { id: 'u', kind: 'user', content: 'hi' },
      { id: 'g2', kind: 'tool-group', items: [subAgent('b', 'running')] },
      { id: 'g3', kind: 'tool-group', items: [subAgent('c', 'completed')] }
    ]
    expect(withoutDockedSpecialists(rows)).toEqual([
      { id: 'g1', kind: 'tool-group', items: [step('s1')] },
      { id: 'u', kind: 'user', content: 'hi' },
      { id: 'g3', kind: 'tool-group', items: [subAgent('c', 'completed')] }
    ])
  })

  it('leaves settled sub-agents in place so the log keeps its history', () => {
    const rows = [{ id: 'g', kind: 'tool-group', items: [subAgent('a', 'completed'), step('s')] }]
    expect(withoutDockedSpecialists(rows)).toEqual(rows)
  })
})
