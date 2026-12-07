/// <reference lib="es2022.intl" />
import { useMemo } from 'react'
import { PanelLeft } from 'lucide-react'

const titleSegmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const titleLimit = 20

export function ConversationPageTitle({ title, as: Tag = 'h1' }: {
  title: string
  as?: 'h1' | 'span'
}): React.JSX.Element {
  const shortTitle = useMemo(() => {
    let length = 0
    for (const { index } of titleSegmenter.segment(title)) {
      if (length === titleLimit) return title.slice(0, index)
      length++
    }
    return title
  }, [title])

  return <Tag className="agent-conversation-title" title={title} aria-label={Tag === 'h1' ? title : undefined}>
    <span dir="auto" data-truncated={shortTitle !== title || undefined}>{shortTitle}</span>
  </Tag>
}

export type ConversationRailControl = { expanded: boolean; onToggle: () => void }

export function ConversationRailToggle({ expanded, onToggle }: ConversationRailControl): React.JSX.Element {
  const label = expanded ? '收起工作台侧栏' : '展开工作台侧栏'
  return <button
    type="button"
    className="agent-icon-button agent-conversation-rail-toggle"
    title={label}
    aria-label={label}
    aria-expanded={expanded}
    aria-controls={expanded ? 'workbench-panel' : undefined}
    onClick={onToggle}
  ><PanelLeft size={15} /></button>
}
