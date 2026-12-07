import { expect, it } from 'vitest'
import { accountQuotaBalance, formatQuotaCredits, groupQuotaCredits } from './quotaCredits'

it('displays integer hundredths as ModMind credits with the credit symbol', () => {
  expect(formatQuotaCredits('500093')).toBe('◈5000.93')
  expect(formatQuotaCredits('3000')).toBe('◈30.00')
  expect(formatQuotaCredits('0')).toBe('◈0.00')
  expect(formatQuotaCredits('9007199254740993123')).toBe('◈90071992547409931.23')
  for (const value of [undefined, '', '-1', '3.5', 'NaN']) expect(formatQuotaCredits(value)).toBe('—')
})

it('reports the displayed wallet, preserves precision, and distinguishes a missing balance from zero', () => {
  const connected = { status: 'connected' as const, configured: true, balanceCents: '0', checkedAt: '2026-12-02T10:00:00Z' }
  const wallet = { ...connected, walletBalanceCents: '9007199254740993123', balanceCheckedAt: '2026-12-02T10:01:00Z' }
  expect(accountQuotaBalance(wallet)).toEqual({ status: 'available', credits: '90071992547409931.23', checkedAt: wallet.balanceCheckedAt })
  expect(groupQuotaCredits('90071992547409931.23')).toBe('90,071,992,547,409,931.23')
  expect(accountQuotaBalance(connected)).toEqual({ status: 'available', credits: '0.00', checkedAt: connected.checkedAt })
  expect(accountQuotaBalance({ ...wallet, status: 'disconnected' })).toEqual({ status: 'disconnected', credits: null, checkedAt: null })
  expect(accountQuotaBalance({ ...wallet, provider: 'custom' })).toEqual(accountQuotaBalance(wallet))
  expect(accountQuotaBalance({ ...connected, provider: 'custom' })).toEqual({ status: 'custom-provider', credits: null, checkedAt: null })
  expect(accountQuotaBalance({ ...connected, balanceCents: undefined })).toEqual({ status: 'unavailable', credits: null, checkedAt: null })
})
