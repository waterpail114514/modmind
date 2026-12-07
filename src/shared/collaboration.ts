import type { AccountAppearance } from './accountProfile'
export type CollaborationRole = 'reader' | 'contributor' | 'manager'
export type CollaborationTaskStatus = 'todo' | 'doing' | 'review' | 'done'
export const collaborationSubmissionLabels = { plan: '任务计划', result: '任务结果', knowledge: '知识提议', files: '代码提交' } as const
export type CollaborationSubmissionKind = keyof typeof collaborationSubmissionLabels
export interface CollaborationPlanTask {
  title: string
  goal: string
  acceptance: string
  assigneeId?: string
  knowledgeIds?: string[]
}
export interface CollaborationSubmissionDraft {
  kind: CollaborationSubmissionKind
  title: string
  tasks?: CollaborationPlanTask[]
  body?: string
  verification?: string
  taskId?: string
  knowledgeId?: string
  knowledgeVersion?: number
}
export interface CollaborationSavedDraft extends CollaborationSubmissionDraft { requestId: string }
export function collaborationSubmissionKind(contentType: string): CollaborationSubmissionKind {
  if (contentType.includes('task-plan')) return 'plan'
  if (contentType.includes('task-result')) return 'result'
  return contentType.includes('knowledge-proposal') ? 'knowledge' : 'files'
}
export interface CollaborationProject {
  projectId: string; ownerId: string; spaceId: string; name: string; role: CollaborationRole
  currentVersionId: string | null; pointerVersion: number; formatVersion: number
  permissions?: { read: boolean; submit: boolean; manage: boolean }; createdAt?: string; updatedAt?: string
}
export interface CollaborationMember extends AccountAppearance { memberId: string; accountId: string; username: string; role: CollaborationRole }
export interface CollaborationRecord {
  recordId: string; scope: 'shared' | 'submission'; ownerId: string; version: number
  contentType: string; state: Record<string, string | number | boolean | null>; objectIds: string[]
  modifiedById: string; deleted?: boolean; createdAt: string; updatedAt: string
}
export interface CollaborationEntry extends CollaborationRecord { content?: Record<string, unknown>; contentError?: string }
export interface CollaborationTask extends CollaborationEntry {
  title: string; status: CollaborationTaskStatus; assigneeId: string; goal: string; acceptance: string; knowledgeIds: string[]
}
export interface CollaborationSpace {
  ownerId?: string; spaceId?: string; state?: string; kind?: string; expiresAt?: string; retrieveUntil?: string
  storageLimitBytes?: string; reservedBytes?: string; confirmedStoredBytes?: string; pendingBytes?: string
  storageRemainingBytes?: string; downloadLimitBytes?: string; downloadGrantedBytes?: string; downloadRemainingBytes?: string
}
export interface CollaborationCapabilities {
  shortInvites?: boolean
  enabled: boolean; protocolVersion: number; reviewedProjectName?: boolean; independentTransfers?: boolean; formatVersions?: number[]; objectTypes?: string[]
  maxObjectBytes?: number; batchSize?: number; dependenciesPerObject?: number; stateBytes?: number
}
export interface CollaborationTransfer {
  id: string; operation: string; status: 'running' | 'succeeded' | 'failed' | 'cancelled'
  phase: string; done: number; total: number; progressUnit?: 'bytes'; error?: string; errorCode?: string; result?: Record<string, unknown>
}
export interface CollaborationSyncStatus {
  projectId: string; currentVersionId: string | null; baseVersionId: string | null
}
export interface CollaborationOverview {
  independentTransfers?: boolean; peerReview?: boolean; autoSync?: boolean
  accountId?: string; connected: boolean; enabled: boolean; keyReady: boolean; offline: boolean; error?: string; updatedAt?: string
  project?: CollaborationProject; projects: CollaborationProject[]; members: CollaborationMember[]
  tasks: CollaborationTask[]; knowledge: CollaborationEntry[]; submissions: CollaborationEntry[]
  decisions: CollaborationEntry[]; space?: CollaborationSpace; invitations?: Array<Record<string, unknown>>
  localRevision?: string; baseVersionId?: string | null; transfer?: CollaborationTransfer
  spaces?: Array<{ spaceId: string; kind: string; state: string; storageLimitBytes?: string }>
  recoveryAvailable?: boolean
  initializing?: boolean
}
export const collaborationLabels: Record<CollaborationTaskStatus, string> = { todo: '待处理', doing: '进行中', review: '待审查', done: '已完成' }
export const collaborationRoleLabels: Record<CollaborationRole, string> = { reader: '只读成员', contributor: '协作成员', manager: '项目管理者' }
export function collaborationBytes(input?: string | number): string {
  const value = Number(input)
  if (!Number.isFinite(value) || value < 0) return '—'
  const scale = value >= 1024 ** 3 ? 1024 ** 3 : value >= 1024 ** 2 ? 1024 ** 2 : value >= 1024 ? 1024 : 1
  return `${(value / scale).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} ${scale === 1024 ** 3 ? 'GiB' : scale === 1024 ** 2 ? 'MiB' : scale === 1024 ? 'KiB' : 'B'}`
}
