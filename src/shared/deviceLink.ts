export const LINK_OPERATIONS = [
  'list_projects', 'create_project', 'list_conversations', 'get_history', 'create_conversation',
  'continue_conversation', 'edit', 'build', 'test'
] as const

export type LinkOperation = typeof LINK_OPERATIONS[number]
export type LinkPurpose = 'workbench' | 'handoff'

export interface LinkProjectTransfer {
  id: string
  direction: 'send' | 'receive'
  project?: string
}

export interface LinkDevice {
  id: string
  name: string
  platform: string
  publicKey: string
  online: boolean
  revokedAt?: string | null
}

export interface LinkPairing {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
  purpose: LinkPurpose
  status: string
  signingInput?: string
}

export interface LinkJobSummary {
  id: string
  sourceDeviceId: string
  status: 'claiming' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'needs_confirmation'
  message?: string
}

export interface LinkDeviceOverview {
  deviceId?: string
  accountId?: string
  enrollment?: { userCode: string; expiresAt?: string }
  devices: Omit<LinkDevice, 'publicKey'>[]
  pairings: Omit<LinkPairing, 'signingInput'>[]
  error?: string
}

export interface LinkSessionView {
  id: string
  sourceDeviceId: string
  targetDeviceId: string
  projectId: string
  status: string
  expiresAt?: string
  transport?: string
  transferId?: string
  sizeBytes?: number
}

export interface LinkStorageVersionView {
  warning?: string
  id: string
  kind: 'backup' | 'private'
  projectId: string
  revision: string
  label?: string
  status: string
  sizeBytes: number
  expiresAt?: string
  createdAt?: string
  managedRecovery?: boolean
  recoveryPending?: boolean
}

export type LinkCloudProjectOpen = { state: 'ready'; project: import('./types').ProjectInfo } | { state: 'key-required' }
export type LinkCloudProjectUpload = { state: 'uploaded' | 'current'; version: LinkStorageVersionView }

export interface LinkSpaceView {
  id?: string
  kind: 'backup' | 'private'
  totalBytes?: number
  usedBytes?: number
  reservedBytes?: number
  remainingDownloadBytes?: number
  expiresAt?: string
  retrieveUntil?: string
}

export interface LinkExchangeView {
  ros: boolean
  storage: boolean
  sessions: LinkSessionView[]
  versions: LinkStorageVersionView[]
  spaces: LinkSpaceView[]
  packages: LinkPackagePreview[]
  received: { id: string; name: string; projectId?: string }[]
  progress?: { done: number; total: number }
}

export interface LinkPackagePreview {
  id: string
  projectId?: string
  name: string
  sizeBytes: number
  fileCount: number
  revision: string
  conversationCount: number
  sessionId?: string
  targetDeviceId?: string
  transferId?: string
  storageVersionId?: string
  managed?: boolean
  action?: 'handoff' | 'private' | 'backup'
}

export interface LinkReceivedPreview {
  id: string
  name: string
  fileCount: number
  sizeBytes: number
  revision: string
  localRevision?: string
  canApply: boolean
  changes: { path: string; before?: string; after?: string }[]
  totalChanges: number
}
