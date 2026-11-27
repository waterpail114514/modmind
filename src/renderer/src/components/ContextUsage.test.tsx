import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AiTokenUsage } from '../../../shared/types'
import ContextUsage from './ContextUsage'

const markup = (usage?: AiTokenUsage): string => renderToStaticMarkup(createElement(ContextUsage, { usage }))

describe('context usage control', () => {
  it('waits quietly until a measurement arrives', () => {
    expect(markup(undefined)).toContain('上下文等待统计')
    expect(markup({})).toContain('上下文等待统计')
  })

  it('names the window when a capacity is known but nothing was measured yet', () => {
    expect(markup({ contextWindow: 1_000_000 })).toContain('上下文窗口 1,000,000 tokens')
  })

  it('counts the reply into the ring because the next request re-sends it', () => {
    // 900k measured + a 100k reply is a full window on the next turn, so the
    // ring must already read 100%, even though the label reports 90%.
    const closed = markup({ contextTokens: 900_000, outputTokens: 100_000, contextWindow: 1_000_000 })
    expect(closed).toContain('--context-progress:100%')
    expect(closed).toContain('上下文 90%')
    expect(closed).toContain('critical')
  })

  it('stays calm while the measured and projected levels are both low', () => {
    const open = markup({ contextTokens: 200_000, outputTokens: 10_000, contextWindow: 1_000_000 })
    expect(open).toContain('--context-progress:21%')
    expect(open).toContain('上下文 20%')
    expect(open).not.toContain('critical')
  })
})
