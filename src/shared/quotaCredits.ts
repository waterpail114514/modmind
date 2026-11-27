/** Device amounts are integer hundredths of a ModMind credit. */
export const QUOTA_CREDIT_SCALE = 100n

export function formatQuotaCredits(value?: string): string {
  if (!value || !/^\d+$/.test(value)) return '—'
  const amount = BigInt(value)
  return `◈${amount / QUOTA_CREDIT_SCALE}.${String(amount % QUOTA_CREDIT_SCALE).padStart(2, '0')}`
}
