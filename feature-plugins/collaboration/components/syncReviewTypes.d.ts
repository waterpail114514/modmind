export interface SyncRow {
  path: string
  kind: 'local' | 'cloud' | 'same' | 'conflict'
  base: boolean
  local: number | null
  cloud: number | null
}

export interface SyncPage {
  reviewId: string
  baseKnown: boolean
  files: SyncRow[]
  total: number
  matching: number
  conflicts: number
  conflictCloudBytes: number
  suggestedCloudBytes: number
  offset: number
  limit: number
}

export type FilePreview = { kind: 'missing' | 'unsupported' } | { kind: 'text'; text: string; changedLines?: number[] }

export interface SyncFilePreview {
  base?: FilePreview
  local: FilePreview
  cloud: FilePreview
  merged?: string
  editable: boolean
}

export type SyncSide = 'local' | 'cloud'
export type SyncChoice = { path: string; source: SyncSide } | { path: string; source: 'text'; text: string }
