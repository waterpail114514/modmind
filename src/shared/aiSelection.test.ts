import { describe, expect, it } from 'vitest'
import { defaultAiSelection, normalizeAiModelSelection, readSurfaceAiSelection, settingsForAiSelection } from './aiSelection'
import type { AgentSettings } from './types'

describe('independent surface AI choices', () => {
  it('uses saved defaults on reset and never overwrites another surface or provider', () => {
    const settings = { codingBackend: 'codex', externalAgents: { codex: { model: 'default-codex', reasoningEffort: 'high', apiKey: 'fixture', modelContextWindows: { 'default-codex': 524288 } } } } as unknown as AgentSettings
    const original = structuredClone(settings)
    const inspiration = settingsForAiSelection(settings, 'codex', { model: 'inspiration', reasoningLevel: 'ultra' })
    expect(inspiration.externalAgents?.codex).toMatchObject({ model: 'inspiration', reasoningEffort: 'ultra', apiKey: 'fixture' })
    expect(settings).toEqual(original)
    expect(settingsForAiSelection(settings, 'codex')).toBe(settings)
    expect(defaultAiSelection('codex', { model: 'quota', reasoningLevel: 'low', fastMode: false }, settings.externalAgents)).toEqual({ backend: 'codex', model: 'default-codex', reasoningLevel: 'high' })
    const legacy = normalizeAiModelSelection({ model: 'other', reasoningLevel: 'auto' })
    expect(settingsForAiSelection(settings, 'codex', legacy).externalAgents?.codex?.reasoningEffort).toBe('medium')
  })

  it('validates per-run choices and safely ignores invalid local preferences', () => {
    expect(normalizeAiModelSelection({ model: ' gpt-6-sol ', reasoningLevel: 'none' })).toEqual({ model: 'gpt-6-sol', reasoningLevel: 'none' })
    expect(() => normalizeAiModelSelection({ model: 'test', reasoningLevel: 'extreme' })).toThrow()
    expect(readSurfaceAiSelection('{bad')).toBeUndefined()
    expect(readSurfaceAiSelection(JSON.stringify({ backend: 'legacy-backend', model: 'obsolete', reasoningLevel: 'max' }))).toBeUndefined()
  })
  it('preserves native LS bindings and rejects unknown or mismatched account types', () => {
    const selection = { backend: 'quota', account: 'ls', group: '25', billing: 'quota', model: 'upstream-model', reasoningLevel: 'auto' }
    expect(readSurfaceAiSelection(JSON.stringify(selection))).toEqual({ ...selection, reasoningLevel: 'medium' })
    for (const route of [{ account: 'ls', billing: 'free' }, { account: 'trial:valid', billing: 'quota' }, { account: 'unknown', billing: 'quota' }]) {
      expect(() => normalizeAiModelSelection({ model: 'upstream-model', reasoningLevel: 'auto', ...route })).toThrow()
    }
  })
})
