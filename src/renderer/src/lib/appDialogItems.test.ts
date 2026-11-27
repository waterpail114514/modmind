import { describe, expect, it } from 'vitest'
import { appDialogItems } from './appDialogItems'

describe('application dialog list', () => {
  it('drops only the number that repeats the row position', () => {
    expect(appDialogItems(['01 | 确定杂交入口', '02 | 跑通一轮作物杂交']).rows).toEqual(['确定杂交入口', '跑通一轮作物杂交'])
    expect(appDialogItems(['1、核对定价', '2、核对结算']).rows).toEqual(['核对定价', '核对结算'])
    // A title that starts with a number is not a positional marker.
    expect(appDialogItems(['1.5 倍速验证', '1.21.1 版本兼容']).rows).toEqual(['1.5 倍速验证', '1.21.1 版本兼容'])
  })

  it('keeps long lists bounded and reports the remainder', () => {
    const rows = Array.from({ length: 45 }, (_, index) => `任务 ${index + 1}`)
    const result = appDialogItems(rows)
    expect(result.rows).toHaveLength(40)
    expect(result.more).toBe(5)
    expect(appDialogItems(undefined)).toEqual({ rows: [], more: 0 })
  })
})
