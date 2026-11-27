import { expect, it, vi } from 'vitest'
import { LiveAiSelection } from './liveAiSelection'
import { deferOwnModelSwitch } from './deferOwnModelSwitch'

it('returns the calling tool receipt before mutating its shared route', async () => {
  const live = new LiveAiSelection(), changed = vi.fn(), settled = vi.fn()
  const leaveToolAttempt = live.configuration.enter(live.configuration.current())
  const result = deferOwnModelSwitch(async () => {
    const revision = live.configuration.begin()
    await live.configuration.waitForIdle(AbortSignal.timeout(1000))
    changed()
    live.configuration.finish(revision)
    return { status: 'ok' }
  }, settled)
  expect(result.status).toBe('pending')
  expect(changed).not.toHaveBeenCalled()
  leaveToolAttempt()
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith({ status: 'ok' }))
  expect(changed).toHaveBeenCalledOnce()
})

it('reports a failed queued selection', async () => {
  const error = new Error('route unavailable'), settled = vi.fn()
  deferOwnModelSwitch(async () => { throw error }, settled)
  await vi.waitFor(() => expect(settled).toHaveBeenCalledWith(undefined, error))
})
