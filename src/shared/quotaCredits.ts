import type { DeviceConnectionState } from './types'

/** Device amounts are integer hundredths of a ModMind credit. */
export const QUOTA_CREDIT_SCALE = 100n
export const ACCOUNT_BALANCE_REFRESH_MS = 30_000

/** One ring represents 1,000 displayed credits, stored as hundredths. */
export function quotaRing(value?: string) {
  if (!value || !/^\d+$/.test(value)) return undefined
  const unit = 1000n * QUOTA_CREDIT_SCALE
  const amount = BigInt(value)
  const layer = amount ? (amount - 1n) / unit + 1n : 0n
  const fraction = amount ? Number((amount - 1n) % unit + 1n) / Number(unit) : 0
  return { layer, fraction }
}

function decimalCredits(value?: string): string | null {
  if (!value || !/^\d+$/.test(value)) return null
  const amount = BigInt(value)
  return `${amount / QUOTA_CREDIT_SCALE}.${String(amount % QUOTA_CREDIT_SCALE).padStart(2, '0')}`
}

export function formatQuotaCredits(value?: string): string {
  const credits = decimalCredits(value)
  return credits === null ? '—' : `◈${credits}`
}

export function groupQuotaCredits(credits: string): string {
  const [whole, fraction] = credits.split('.')
  return `${BigInt(whole).toLocaleString('en-US')}.${fraction}`
}

export function accountQuotaCents(state: DeviceConnectionState): string | undefined {
  if (state.status === 'connected') return state.walletBalanceCents ?? (state.provider === 'custom' ? undefined : state.balanceCents)
}

export function accountQuotaBalance(state: DeviceConnectionState) {
  if (state.status !== 'connected') return { status: state.status, credits: null, checkedAt: null }
  const credits = decimalCredits(accountQuotaCents(state))
  if (state.provider === 'custom' && credits === null) return { status: 'custom-provider' as const, credits, checkedAt: null }
  return credits === null ? { status: 'unavailable' as const, credits, checkedAt: null }
    : { status: 'available' as const, credits, checkedAt: state.balanceCheckedAt ?? state.checkedAt ?? null }
}
