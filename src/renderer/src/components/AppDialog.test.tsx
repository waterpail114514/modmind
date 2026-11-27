import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { AppDialogRequest } from '../../../shared/types'
import AppDialog from './AppDialog'

const markup = (request: Partial<AppDialogRequest>): string => renderToStaticMarkup(createElement(AppDialog, {
  request: { id: 'preview', kind: 'confirm', title: '允许 AI 提交审查？', message: '农业整合包 · 项目协作', confirmLabel: '提交审查', ...request },
  onResolve: () => undefined
}))

describe('host confirmation dialog', () => {
  it('renders a submitted task list as one numbered list instead of duplicated plain text', () => {
    const html = markup({ subjectLabel: '任务计划', subject: '农业整合包｜首轮 2 项协作任务', items: ['01 | 确定杂交入口', '02 | 跑通一轮作物杂交'], note: '提交后由项目管理者审查。' })
    expect(html.match(/<ol class="app-dialog-items"/g)).toHaveLength(1)
    expect(html.match(/<li>/g)).toHaveLength(2)
    expect(html.match(/app-dialog-item-index/g)).toHaveLength(2)
    expect(html).toContain('确定杂交入口')
    expect(html).not.toContain('01 | 确定杂交入口')
    expect(html.match(/提交后由项目管理者审查。/g)).toHaveLength(1)
    expect(html).toContain('提交审查')
    expect(html).toContain('取消')
  })

  it('falls back to detail text when no list is supplied and hides cancel for a notice', () => {
    const html = markup({ kind: 'info', items: undefined, detail: '旧配置已备份到 backup/1.0', subject: undefined, confirmLabel: '知道了' })
    expect(html).not.toContain('<ol')
    expect(html).toContain('旧配置已备份到 backup/1.0')
    expect(html).not.toContain('取消')
    expect(html).toContain('aria-modal="true"')
  })
})
