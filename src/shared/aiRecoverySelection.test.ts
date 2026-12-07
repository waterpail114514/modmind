import { describe, expect, it } from 'vitest'
import { resolveRecoveryAiSelection } from './aiRecoverySelection'
import { LOCAL_CODEX_ACCOUNT, type SurfaceAiSelection } from './aiSelection'

const model = { model: 'same-model', reasoningLevel: 'high' as const }
const paid = { ...model, backend: 'quota' as const, account: 'ls', billing: 'quota' as const, group: '25' }
const local = { ...model, backend: 'codex' as const, codexProfileId: LOCAL_CODEX_ACCOUNT }
const custom = { ...local, codexProfileId: 'custom-api' }
const tier = { backend: 'quota' as const, model: 'balanced', reasoningLevel: 'medium' as const, managedTier: 'balanced' as const }

describe('workbench recovery route', () => {
  it.each([[paid, local], [local, paid], [paid, custom], [custom, paid], [local, custom], [custom, local]])(
    'uses the selected connection even when both routes offer the same model', (saved, requested) => {
      const { backend, ...modelSelection } = requested
      expect(resolveRecoveryAiSelection(saved.backend, requested)).toEqual({ backend, modelSelection })
    })

  it('copies the clicked model and reasoning level for this attempt', () => {
    const requested = { ...local }
    const route = resolveRecoveryAiSelection('quota', requested)
    requested.model = 'later'
    expect(route.modelSelection).toEqual({ ...model, codexProfileId: LOCAL_CODEX_ACCOUNT })
  })

  it('passes a managed tier to paid routing without using its display label as a model', () => {
    expect(resolveRecoveryAiSelection('codex', tier)).toEqual({ backend: 'quota', managedTier: 'balanced' })
  })

  it.each([[local, paid], [paid, local], [custom, local], [local, tier]])(
    'restores the checkpoint on automatic retry even with an unrelated picker selection', (saved, picker) => {
      expect(resolveRecoveryAiSelection(saved.backend, picker, true)).toEqual({ backend: saved.backend })
    })

  it('handles older callers and checkpoints without a backend', () => {
    expect(resolveRecoveryAiSelection('quota', undefined)).toEqual({ backend: 'quota' })
    expect(resolveRecoveryAiSelection(undefined, undefined)).toEqual({ backend: 'codex' })
    expect(resolveRecoveryAiSelection(undefined, paid).modelSelection?.account).toBe('ls')
  })

  it.each([null, { ...model }, { ...local, model: '' }, { ...local, reasoningLevel: 'invalid' },
    { ...local, managedTier: 'balanced' }, { ...tier, managedTier: 'invalid' }, { ...paid, codexProfileId: 'other' }])(
    'rejects malformed explicit selections', value => {
      expect(() => resolveRecoveryAiSelection('codex', value as SurfaceAiSelection)).toThrow()
    })
})
