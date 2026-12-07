import { expect, it } from 'vitest'
import { quotaRing } from './quotaCredits'

it('uses 1000 displayed credits per layer and rolls back correctly after a debit', () => {
  expect(quotaRing('25000')).toEqual({ layer: 1n, fraction: .25 })
  expect(quotaRing('125000')).toEqual({ layer: 2n, fraction: .25 })
  expect(quotaRing('200000')).toEqual({ layer: 2n, fraction: 1 })
  expect(quotaRing('100001')).toEqual({ layer: 2n, fraction: .00001 })
  expect(quotaRing('100000')).toEqual({ layer: 1n, fraction: 1 })
  expect(quotaRing('99999')).toEqual({ layer: 1n, fraction: .99999 })
  expect(quotaRing('0')).toEqual({ layer: 0n, fraction: 0 })
  expect(quotaRing('100000000000000000000025000')).toEqual({ layer: 1000000000000000000001n, fraction: .25 })
  for (const invalid of [undefined, '', '-1', '12.00']) expect(quotaRing(invalid)).toBeUndefined()
})
