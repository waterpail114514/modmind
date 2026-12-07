import { describe, expect, it } from 'vitest'
import { DEFAULT_CODEX_REASONING_EFFORTS, normalizeReasoningEffortOptions, reasoningOptions, reasoningSelectionEffort, selectedReasoningEfforts } from './modelReasoning'

describe('configured Codex reasoning choices', () => {
  it('offers concrete levels and keeps medium available with old model overrides', () => {
    expect(DEFAULT_CODEX_REASONING_EFFORTS).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    expect(reasoningOptions()).toEqual(DEFAULT_CODEX_REASONING_EFFORTS)
    expect(selectedReasoningEfforts('private', { private: ['low', 'high'] })).toEqual(['low', 'medium', 'high'])
    expect(reasoningSelectionEffort('auto', { source: 'provider', efforts: ['low', 'high'], controls: ['effort'], defaultEffort: 'high' })).toBe('medium')
    const configured = normalizeReasoningEffortOptions({ 'deepseek-v4.1-flash': ['ultra', 'high', 'medium', 'low', 'none'] })
    const efforts = selectedReasoningEfforts('deepseek-v4.1-flash', configured)
    expect(efforts).toEqual(['none', 'low', 'medium', 'high', 'ultra'])
    expect(reasoningSelectionEffort('ultra', { source: 'registry', controls: ['effort'], efforts: ['high'] }, efforts)).toBe('ultra')
    expect(reasoningSelectionEffort('xhigh', undefined, efforts)).toBe('medium')
    expect(selectedReasoningEfforts('another', configured)).toEqual(DEFAULT_CODEX_REASONING_EFFORTS)
  })

  it('rejects duplicate, empty, unknown, and sixth choices', () => {
    expect(normalizeReasoningEffortOptions({ duplicate: ['high', 'high'], empty: [], unknown: ['fast'], six: ['none', 'low', 'medium', 'high', 'xhigh', 'ultra'] })).toBeUndefined()
    expect(normalizeReasoningEffortOptions({ valid: ['low'], invalid: ['low', 'low'] })).toEqual({ valid: ['low'] })
  })
})
