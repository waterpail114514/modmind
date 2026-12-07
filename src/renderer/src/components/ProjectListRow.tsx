import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'

export function ProjectListRow({ name, className = '', disabled, children, renderMenu }: {
  name: string
  className?: string
  disabled?: boolean
  children: ReactNode
  renderMenu(): ReactNode
}) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const close = (restoreFocus = false) => {
    setPosition(null)
    if (restoreFocus) trigger.current?.focus()
  }
  const openAtButton = () => {
    const rect = trigger.current?.getBoundingClientRect()
    if (rect && !disabled) setPosition({ x: rect.right - 218, y: rect.bottom + 4 })
  }

  useLayoutEffect(() => {
    if (!position) return
    const menu = panel.current
    if (!menu || disabled) { setPosition(null); return }
    menu.style.left = Math.max(8, Math.min(position.x, window.innerWidth - menu.offsetWidth - 8)) + 'px'
    menu.style.top = Math.max(8, Math.min(position.y, window.innerHeight - menu.offsetHeight - 8)) + 'px'
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const dismiss = () => setPosition(null)
    const outside = (event: PointerEvent) => {
      if (!menu.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) dismiss()
    }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('blur', dismiss)
    window.addEventListener('resize', dismiss)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('blur', dismiss)
      window.removeEventListener('resize', dismiss)
    }
  }, [position, disabled])

  return <div className={`recent-project-row ${className}`.trimEnd()} onContextMenu={event => {
    event.preventDefault()
    if (disabled) return
    if (event.clientX || event.clientY) setPosition({ x: event.clientX, y: event.clientY })
    else openAtButton()
  }} onKeyDown={event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault()
      openAtButton()
    }
  }}>
    {children}
    <button ref={trigger} className="recent-project-remove recent-project-more" type="button" disabled={disabled}
      title="更多项目操作" aria-label={`更多项目操作 ${name}`} aria-haspopup="menu" aria-expanded={!!position}
      onClick={() => position ? close(true) : openAtButton()}><MoreHorizontal size={16} /></button>
    {position && !disabled && createPortal(<div ref={panel} className="project-context-menu" role="menu" aria-label={`${name} 项目操作`}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation() }}
      onClick={event => { if ((event.target as Element).closest('button[role="menuitem"]:not(:disabled)')) close(true) }}
      onKeyDown={event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          if (event.key === 'Escape') event.preventDefault()
          event.stopPropagation()
          close(true)
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
      }}>{renderMenu()}</div>, trigger.current?.closest('.app-shell') ?? document.body)}
  </div>
}
