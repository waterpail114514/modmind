import { expect, it, vi } from 'vitest'
import { ProjectFileTreeState } from './projectFileTreeState'

it('shares pending and settled directories across visits and retries a new revision', async () => {
  const state = new ProjectFileTreeState()
  const nodes = [{ name: 'src', path: 'src', type: 'directory' as const }]
  const read = vi.fn(async () => nodes)
  const first = state.load('', 1, read)
  expect(state.load('', 1, read)).toBe(first)
  await first
  expect(await state.load('', 1, read)).toBe(nodes)
  expect(read).toHaveBeenCalledTimes(1)
  state.expanded.add('assets')
  await expect(state.load('', 2, async () => { throw new Error('locked') })).rejects.toThrow('locked')
  expect(state.cached('', 2)).toBeUndefined()
  expect(await state.load('', 2, read)).toBe(nodes)
  expect(read).toHaveBeenCalledTimes(2)
  expect(state.expanded.has('assets')).toBe(true)
  const other = new ProjectFileTreeState()
  expect(other.expanded.has('assets')).toBe(false)
  expect(other.cached('', 1)).toBeUndefined()
})
