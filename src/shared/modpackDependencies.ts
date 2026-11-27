export interface ModpackDependencyReport {
  dependencyScanId: string
  status: 'ready' | 'blocked' | 'complete'
  scanned: number
  identified: number
  missing: Array<{ name: string; parent?: string; fileName: string; provider: string; version: string }>
  unresolved: Array<{ fileName: string; reason: string }>
  conflicts: string[]
  warnings: string[]
  installed: string[]
  canInstall: boolean
}
