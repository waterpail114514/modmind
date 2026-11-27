import { describe, expect, it, vi } from 'vitest'
import { resolveRecoveryAiSelection } from './aiRecoverySelection'
import { settingsForAiSelection, type SurfaceAiSelection } from './aiSelection'
import type { AgentSettings } from './types'

const saved = { model: 'old-a', reasoningLevel: 'max' as const }
const current = { model: 'new-b', reasoningLevel: 'auto' as const }

describe('user-initiated task recovery selection', () => {
  it('freezes the clicked model and effort without reading defaults or changing user settings', async () => {
    const read = vi.fn(async () => saved)
    const requested = { backend: 'codex' as const, ...current }
    const pending = resolveRecoveryAiSelection('codex', requested, read, saved)
    requested.model = 'later-c'
    const selection = await pending
    expect(selection).toEqual(current)
    expect(read).not.toHaveBeenCalled()
    const settings = { externalAgents: { codex: { model: 'default-d', reasoningEffort: 'max', apiKey: 'fixture' } } } as AgentSettings
    expect(settingsForAiSelection(settings, 'codex', selection).externalAgents?.codex).toMatchObject({ model: 'new-b', reasoningEffort: undefined, apiKey: 'fixture' })
    expect(settings.externalAgents?.codex?.model).toBe('default-d')
  })
  it('uses current defaults for old callers and only falls back when they are absent', async () => {
    expect(await resolveRecoveryAiSelection('codex', undefined, async () => current, saved)).toEqual(current)
    expect(await resolveRecoveryAiSelection('codex', undefined, async () => undefined, saved)).toEqual(saved)
    expect(await resolveRecoveryAiSelection('codex', undefined, async () => current)).toEqual(current)
    expect(await resolveRecoveryAiSelection('codex', undefined, async () => undefined)).toBeUndefined()
  })
  it('preserves the selected quota route and replaces the whole previous route', async () => {
    const selection = { ...current, account: 'trial:recovery', billing: 'free' as const }
    const old = { ...saved, account: 'ls', billing: 'quota' as const, group: '25' }
    expect(await resolveRecoveryAiSelection('quota', { backend: 'quota', ...selection }, async () => old, old)).toEqual(selection)
    expect(await resolveRecoveryAiSelection('quota', undefined, async () => selection, old)).toEqual(selection)
  })
  it('keeps the new selection through repeated checkpoints and accepts another explicit switch', async () => {
    const first = await resolveRecoveryAiSelection('codex', { backend: 'codex', ...current }, async () => saved, saved)
    expect(await resolveRecoveryAiSelection('codex', undefined, async () => current, first)).toEqual(current)
    expect(await resolveRecoveryAiSelection('codex', { backend: 'codex', ...saved }, async () => current, first)).toEqual(saved)
  })
  it('rejects mismatched engines and invalid selections without reviving a saved model', async () => {
    const read = vi.fn(async () => current)
    for (const value of [{ backend: 'quota', ...current }, { ...current }, null, { backend: 'codex', model: '', reasoningLevel: 'auto' }, { backend: 'codex', model: 'b', reasoningLevel: 'invalid' }]) {
      await expect(resolveRecoveryAiSelection('codex', value as SurfaceAiSelection, read, saved)).rejects.toThrow()
    }
    expect(read).not.toHaveBeenCalled()
    await expect(resolveRecoveryAiSelection('codex', undefined, async () => { throw new Error('settings unavailable') }, saved)).rejects.toThrow('settings unavailable')
  })
})
