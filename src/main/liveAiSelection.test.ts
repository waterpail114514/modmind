import { describe, expect, it } from 'vitest'
import { LiveAiSelection } from './liveAiSelection'
import { LiveConfiguration } from './liveConfiguration'

const a = { model: 'model-a', reasoningLevel: 'medium' as const }
const b = { model: 'model-b', reasoningLevel: 'high' as const }

describe('live task selections', () => {
  it('keeps a choice made during startup instead of the initial saved snapshot', () => {
    const live = new LiveAiSelection()
    live.update(b)
    live.initialize(a)
    expect(live.selection).toEqual(b)
  })

  it('coalesces quick choices and leaves other tasks untouched', async () => {
    const one = new LiveAiSelection(), two = new LiveAiSelection()
    one.initialize(a); two.initialize(a)
    one.update(b); one.update({ ...a, reasoningLevel: 'low' })
    const revision = await one.configuration.acquire(new AbortController().signal)
    expect(revision.sequence).toBe(2)
    expect(one.selection).toEqual({ ...a, reasoningLevel: 'low' })
    expect(two.selection).toEqual(a)
    expect(two.configuration.current().signal.aborted).toBe(false)
  })

  it('holds all replacement selections until a shared route mutation commits', async () => {
    const global = new LiveConfiguration(), live = new LiveAiSelection()
    live.initialize(a)
    const remove = global.subscribe(revision => live.refresh(revision.ready))
    const route = global.begin()
    live.update(b)
    let resumed = false
    const acquired = live.configuration.acquire(new AbortController().signal).then(() => { resumed = true })
    await Promise.resolve(); await Promise.resolve()
    expect(resumed).toBe(false)
    global.finish(route)
    await acquired
    expect(live.selection).toEqual(b)
    remove()
  })

  it('waits for tools to drain before allowing a shared credential mutation', async () => {
    const live = new LiveConfiguration()
    const leave = live.enter(live.current())
    const revision = live.begin()
    let idle = false
    const drained = live.waitForIdle(new AbortController().signal).then(() => { idle = true })
    await Promise.resolve()
    expect(idle).toBe(false)
    expect(live.busy).toBe(true)
    leave(); await drained
    expect(live.busy).toBe(false)
    live.finish(revision)
  })

  it('lets stop interrupt a route wait and does not restart an unchanged selection', async () => {
    const live = new LiveAiSelection()
    live.initialize(a); live.update(a)
    expect(live.configuration.current().sequence).toBe(0)
    live.refresh(new Promise(() => {}))
    const stop = new AbortController()
    const waiting = live.configuration.acquire(stop.signal)
    stop.abort()
    await expect(waiting).rejects.toMatchObject({ name: 'AbortError' })
  })
})
