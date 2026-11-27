/** Bounded snapshots shared by live output and durable conversation replay. */
export interface AiActivity {
  kind: 'command' | 'file' | 'tool' | 'build' | 'test' | 'approval' | 'search'
  title: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'interrupted'
  startedAt: string
  completedAt?: string
  tool?: string
  /** `taskId` is the durable receipt id, so a specialist row can open its own trajectory. */
  specialist?: { taskId?: string; request: string; skill: string; phase: 'queued' | 'running' | 'ready' | 'draft' | 'completed' | 'failed' | 'interrupted'; peer?: 'A' | 'B'; sealed: boolean }
  command?: string
  exitCode?: number
  detail?: string
  output?: string
  files?: Array<{ path: string; operation: 'create' | 'edit' | 'delete'; added?: number; removed?: number }>
  progress?: { current: number; total: number }
}
