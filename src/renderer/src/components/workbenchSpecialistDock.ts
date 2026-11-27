/**
 * Sub-agent coordination affordance.
 *
 * While at least one sub-agent is still working, its panel is docked above the
 * composer so a long main-agent transcript cannot scroll the only live progress
 * out of view. When every sub-agent has settled the panel is an ordinary log
 * entry again and scrolls away with the rest of the transcript.
 */
export type SpecialistActivity = { tool?: string; status?: string }

const SETTLED_ACTIVITY_STATUS = new Set(['completed', 'failed', 'cancelled', 'interrupted'])

/** A sub-agent row that still belongs to an unfinished piece of work. */
export function isLiveSpecialist(item: { activity?: SpecialistActivity }): boolean {
  if (item.activity?.tool !== 'workbench_specialist') return false
  const status = item.activity.status
  return status !== undefined && !SETTLED_ACTIVITY_STATUS.has(status)
}

type AnyGroupRow = { kind: string; items: Array<{ activity?: SpecialistActivity }> }

function isGroupRow(row: { kind: string }): row is { kind: string } & AnyGroupRow {
  return row.kind === 'tool-group' && Array.isArray((row as { items?: unknown }).items)
}

/**
 * The docked panel renders the live rows itself, so they are removed from the
 * inline groups; a group left without rows disappears instead of leaving a gap.
 */
export function withoutDockedSpecialists<Row extends { kind: string }>(rows: Row[]): Row[] {
  return rows
    .map(row => isGroupRow(row) ? { ...row, items: row.items.filter(item => !isLiveSpecialist(item)) } : row)
    .filter(row => !isGroupRow(row) || row.items.length > 0)
}
