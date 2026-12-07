import type { LinkSpaceView } from './deviceLink'

export const CLOUD_DOWNLOAD_STEPS_MAX = 10
export type CloudKind = 'private' | 'backup'
export interface CloudSpec { kind: CloudKind; basePeriods: number; storageSteps: number; downloadSteps: number }
export interface CloudPrices { basePeriods: number; storageSteps: number; downloadSteps: number }
export interface CloudOrder {
  id: string
  kind: CloudKind
  status: string
  totalCents: number
  storageLimitBytes?: number
  downloadLimitBytes?: number
  quoteExpiresAt?: string
  createdAt?: string
  paidAt?: string
}
export interface CloudOverview {
  managedRecovery?: boolean
  legacyMigration?: boolean
  accountId?: string
  deviceId?: string
  enrollment?: { userCode: string; expiresAt?: string }
  enabled: boolean
  ordersEnabled: boolean
  pendingOrder: boolean
  balanceCents?: number
  spaces?: LinkSpaceView[]
  errors: string[]
}

export function cloudUnits(value: unknown): number | undefined {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return undefined
  const number = Number(value)
  return Number.isSafeInteger(number) && number >= 0 ? number : undefined
}

export function cloudRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

export function cloudSpace(value: unknown): LinkSpaceView {
  const item = cloudRecord(value), usage = cloudRecord(item.usage)
  const totalBytes = cloudUnits(item.storageLimitBytes ?? usage.storageLimitBytes)
  const confirmedStoredBytes = cloudUnits(item.confirmedStoredBytes ?? usage.confirmedStoredBytes)
  const reportedReserved = cloudUnits(item.reservedBytes ?? usage.reservedBytes)
  // The current API's reservedBytes includes stored objects. The legacy field counted pending uploads only.
  const reservedBytes = cloudUnits(item.pendingBytes ?? usage.pendingBytes) ??
    (reportedReserved === undefined ? undefined : Math.max(0, reportedReserved - (confirmedStoredBytes ?? 0)))
  const remaining = cloudUnits(item.storageRemainingBytes ?? usage.storageRemainingBytes)
  const usedBytes = confirmedStoredBytes ?? cloudUnits(item.storageUsedBytes ?? item.usedBytes ?? item.confirmedBytes ?? usage.storageUsedBytes ?? usage.usedBytes) ??
    (totalBytes !== undefined && remaining !== undefined ? Math.max(0, totalBytes - remaining - (reservedBytes ?? 0)) : undefined)
  return {
    id: typeof (item.id ?? item.spaceId) === 'string' ? String(item.id ?? item.spaceId) : undefined,
    kind: item.kind === 'backup' ? 'backup' : 'private', totalBytes, usedBytes, reservedBytes,
    remainingDownloadBytes: cloudUnits(item.downloadRemainingBytes ?? item.remainingDownloadBytes ?? usage.downloadRemainingBytes ?? usage.remainingDownloadBytes),
    expiresAt: typeof item.expiresAt === 'string' ? item.expiresAt : undefined,
    retrieveUntil: typeof item.retrieveUntil === 'string' ? item.retrieveUntil : undefined
  }
}

export const CLOUD_BASE_PERIOD_REQUIRED = '请至少选择 1 份基础期'

export function cloudBasePeriodRequired(spaces: readonly LinkSpaceView[] | undefined, kind: CloudKind, storageSteps: number, now = Date.now()): boolean {
  if (!spaces) return false
  const space = spaces.find(space => space.kind === kind)
  return !space || Date.parse(space.retrieveUntil ?? '') <= now || (storageSteps > 0 && Date.parse(space.expiresAt ?? '') <= now)
}

export const cloudBytes = (value?: number): string => {
  if (value === undefined) return '—'
  const [scale, unit] = value >= 1024 ** 3 ? [1024 ** 3, 'GiB'] : value >= 1024 ** 2 ? [1024 ** 2, 'MiB'] : value >= 1024 ? [1024, 'KiB'] : [1, 'B']
  return (value / Number(scale)).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' ' + unit
}
export const cloudCredits = (cents?: number): string => cents === undefined ? '—' : '◈' + (cents / 100).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const cloudOrderPending = (order: CloudOrder): boolean => ['pending', 'quoted'].includes(order.status) && Date.parse(order.quoteExpiresAt ?? '') > Date.now()
