import { describe, expect, it } from 'vitest'
import { claimProjectStarInvite, recordProjectUse } from './projectStarInvite'

function localStorageFixture() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) }
  }
}

describe('project Star invite', () => {
  it('requires three distinct local days and only offers once on export', () => {
    const storage = localStorageFixture()
    const day = (date: number, hour = 10) => new Date(2026, 10, date, hour)

    recordProjectUse(storage, day(25))
    expect(claimProjectStarInvite(storage, day(25, 23))).toBe(false)
    recordProjectUse(storage, day(27))
    expect(claimProjectStarInvite(storage, day(27, 23))).toBe(false)
    expect(claimProjectStarInvite(storage, day(30, 0))).toBe(true)
    expect(claimProjectStarInvite(storage, day(30))).toBe(false)
    expect(claimProjectStarInvite(storage, new Date(2026, 11, 4))).toBe(false)
  })

  it('counts project use without consuming the offer', () => {
    const storage = localStorageFixture()
    for (const date of [25, 26, 27]) recordProjectUse(storage, new Date(2026, 10, date))
    expect(claimProjectStarInvite(storage, new Date(2026, 10, 30))).toBe(true)
  })

  it('skips the offer when usage cannot be saved', () => {
    const storage = localStorageFixture()
    for (const date of [25, 26, 27]) recordProjectUse(storage, new Date(2026, 10, date))
    expect(claimProjectStarInvite({ ...storage, setItem: () => { throw new Error('unavailable') } })).toBe(false)
    expect(claimProjectStarInvite(storage)).toBe(true)
  })
})
