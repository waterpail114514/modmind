import { forwardRef, useCallback, useLayoutEffect, useMemo, useRef, useState, type TextareaHTMLAttributes } from 'react'

/** Offsets are into the original draft. Punctuation and line endings remain editable. */
export function draftWebLinks(text: string) {
  const ranges: { start: number; end: number }[] = []
  for (const match of text.matchAll(/https?:\/\/[^\s<>"\x60，。；！？、【】（）《》“”‘’]+/giu)) {
    let candidate = match[0].replace(/[.,;:!?'…]+$/u, '')
    for (const [left, right] of [['(', ')'], ['[', ']']]) {
      let excess = candidate.split(right).length - candidate.split(left).length
      while (excess-- > 0 && candidate.endsWith(right)) candidate = candidate.slice(0, -1)
    }
    try {
      const url = new URL(candidate)
      if (url.hostname && !url.username && !url.password) ranges.push({ start: match.index!, end: match.index! + candidate.length })
    } catch { /* A partial URL is still ordinary editable text. */ }
  }
  return ranges
}

type Props = TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }
export const ComposerTextarea = forwardRef<HTMLTextAreaElement, Props>(function ComposerTextarea(
  { value, onScroll, onCompositionStart, onCompositionEnd, ...props }, forwarded
) {
  const field = useRef<HTMLTextAreaElement | null>(null)
  const mirror = useRef<HTMLDivElement>(null)
  const [composing, setComposing] = useState(false)
  const ranges = useMemo(() => draftWebLinks(value), [value])
  const active = !composing && ranges.length > 0
  const ref = useCallback((node: HTMLTextAreaElement | null) => {
    field.current = node
    if (typeof forwarded === 'function') forwarded(node)
    else if (forwarded) forwarded.current = node
  }, [forwarded])
  const align = useCallback(() => {
    const input = field.current, view = mirror.current
    if (!input || !view) return
    view.style.width = input.clientWidth + 'px'
    view.style.height = input.clientHeight + 'px'
    view.scrollTop = input.scrollTop
    view.scrollLeft = input.scrollLeft
  }, [])
  useLayoutEffect(() => {
    if (!active || !field.current) return
    const observer = new ResizeObserver(align)
    observer.observe(field.current)
    return () => observer.disconnect()
  }, [active, align])
  useLayoutEffect(align, [align, active, value])
  let offset = 0
  return <div className="composer-text-field" data-links={active || undefined}>
    {active && <div className="composer-link-mirror" aria-hidden="true" ref={mirror}>{ranges.map(({ start, end }) => {
      const prefix = value.slice(offset, start)
      offset = end
      return <span key={start}>{prefix}<span className="draft-web-link">{value.slice(start, end)}</span></span>
    })}{value.slice(offset)}{'\u200b'}</div>}
    <textarea {...props} ref={ref} value={value} onScroll={event => { align(); onScroll?.(event) }}
      onCompositionStart={event => { setComposing(true); onCompositionStart?.(event) }}
      onCompositionEnd={event => { setComposing(false); onCompositionEnd?.(event) }} />
  </div>
})
