import path from 'node:path'
import type { ProjectInfo, RecentProjectEntry } from '../shared/types'
import { sameProjectPath } from './projectPath'

type RecoveryMetadata = Pick<ProjectInfo, 'name' | 'projectId' | 'loader' | 'namespace' | 'createdAt'> & { draft?: boolean }

export interface RecentProjectRecord {
  path: string
  pinned?: boolean
  previousPaths?: string[]
  recovery?: RecoveryMetadata
}

export function readRecentProjectRecords(value: unknown): RecentProjectRecord[] {
  if (!Array.isArray(value)) return []
  const records: RecentProjectRecord[] = []
  for (const item of value.slice(0, 100)) {
    const entry = typeof item === 'string' ? { path: item } : item as Partial<RecentProjectRecord> | null
    if (typeof entry?.path !== 'string' || !path.isAbsolute(entry.path)) continue
    if (records.some(record => sameProjectPath(record.path, entry.path!))) continue
    const projectPath = path.resolve(entry.path)
    const previousPaths = Array.isArray(entry.previousPaths)
      ? entry.previousPaths.slice(0, 5).filter(previous => typeof previous === 'string' && path.isAbsolute(previous)).map(previous => path.resolve(previous))
      : []
    records.push({
      path: projectPath,
      ...(entry.pinned === true ? { pinned: true } : {}),
      ...(previousPaths.length ? { previousPaths } : {}),
      ...(entry.recovery && typeof entry.recovery.name === 'string' ? { recovery: entry.recovery } : {})
    })
  }
  return records
}

export function rememberProjectRecord(project: ProjectInfo, previous?: RecentProjectRecord): RecentProjectRecord {
  const { name, projectId, namespace, loader, createdAt, draft } = project
  return { ...previous, path: project.path, recovery: { name, projectId: projectId ?? previous?.recovery?.projectId, namespace, loader, createdAt, ...(draft ? { draft: true } : {}) } }
}

export function relocateProjectRecord(record: RecentProjectRecord, project: ProjectInfo): RecentProjectRecord {
  const previousPaths = [record.path, ...(record.previousPaths ?? []).filter(previous => !sameProjectPath(record.path, previous))]
    .filter(previous => !sameProjectPath(project.path, previous)).slice(0, 5)
  return rememberProjectRecord(project, { ...record, previousPaths })
}

export function projectIdentityMatch(record: RecentProjectRecord, project: ProjectInfo): 'match' | 'mismatch' | 'unknown' {
  const stored = record.recovery
  if (stored?.projectId && project.projectId) return stored.projectId === project.projectId ? 'match' : 'mismatch'
  if (stored?.createdAt && project.createdAt && stored.namespace && project.namespace) {
    return stored.createdAt === project.createdAt && stored.namespace === project.namespace && stored.loader === project.loader ? 'match' : 'mismatch'
  }
  return 'unknown'
}

export function projectLibraryRows(records: RecentProjectRecord[], projects: Array<ProjectInfo | null>): RecentProjectEntry[] {
  return records.flatMap((record, index) => {
    const project = projects[index] ?? null
    if (project?.draft || (!project && record.recovery?.draft)) return []
    return [{ path: record.path, name: project?.name ?? record.recovery?.name ?? (path.basename(record.path) || record.path), pinned: record.pinned === true, project }]
  }).sort((left, right) => Number(right.pinned) - Number(left.pinned))
}

export function trimRecentProjectRecords(records: RecentProjectRecord[]): RecentProjectRecord[] {
  let regular = 0
  return records.filter(record => record.pinned || regular++ < 12).slice(0, 100)
}
