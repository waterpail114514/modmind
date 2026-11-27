import { expect, it } from 'vitest'
import { formatQuotaCredits } from './quotaCredits'

it('displays integer hundredths as ModMind credits with the credit symbol', () => {
  expect(formatQuotaCredits('500093')).toBe('◈5000.93')
  expect(formatQuotaCredits('3000')).toBe('◈30.00')
  expect(formatQuotaCredits('0')).toBe('◈0.00')
  expect(formatQuotaCredits('9007199254740993123')).toBe('◈90071992547409931.23')
  for (const value of [undefined, '', '-1', '3.5', 'NaN']) expect(formatQuotaCredits(value)).toBe('—')
})
