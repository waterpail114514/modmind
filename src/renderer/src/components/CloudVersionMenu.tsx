import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis, Trash2 } from 'lucide-react'
import type { LinkStorageVersionView } from '../../../shared/deviceLink'
import { useConfirmDialog } from './InteractionDialogs'

export function useCloudVersionDelete() {
  const { confirm, dialog } = useConfirmDialog()
  const requestDelete = (version: LinkStorageVersionView, latest = false) => confirm({
    title: `删除${latest ? '最新' : '此'}备份？`,
    message: '这个云端版本将永久删除。本机文件和其他云端版本会保留。',
    detail: [version.label, version.createdAt ? new Date(version.createdAt).toLocaleString() : ''].filter(Boolean).join(' · '),
    confirmLabel: '删除备份', tone: 'danger'
  })
  return { requestDelete, dialog }
}

export default function CloudVersionMenu({ children, label, className, disabled, deleteLabel = '删除此备份…', onDelete, actions }: {
  children: ReactNode
  label: string
  className: string
  disabled?: boolean
  deleteLabel?: string
  onDelete: () => void
  actions?: { label: string; icon: ReactNode; run: () => void; disabled?: boolean }[]
}) {
  const [position, setPosition] = useState<{ x: number; y: number }>()
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const open = (x: number, y: number) => { if (!disabled) setPosition({ x, y }) }
  const openFromButton = () => {
    const rect = trigger.current?.getBoundingClientRect()
    if (rect) open(rect.right - 218, rect.bottom + 4)
  }
  const close = (focus = false) => {
    setPosition(undefined)
    if (focus) trigger.current?.focus()
  }
  useEffect(() => { if (disabled) setPosition(undefined) }, [disabled])
  useLayoutEffect(() => {
    if (!position) return
    const items = menu.current
    if (!items) return
    const rect = items.getBoundingClientRect()
    items.style.left = Math.max(8, Math.min(position.x, window.innerWidth - rect.width - 8)) + 'px'
    items.style.top = Math.max(8, Math.min(position.y, window.innerHeight - rect.height - 8)) + 'px'
    items.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const onPointer = (event: PointerEvent) => {
      if (!items.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close()
    }
    const onResize = () => close()
    document.addEventListener('pointerdown', onPointer)
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    return () => {
      document.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
    }
  }, [position])

  return <div className={className} onContextMenu={event => {
    if ((event.target as HTMLElement).closest('input,select,textarea')) return
    event.preventDefault()
    open(event.clientX, event.clientY)
  }} onKeyDown={event => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); openFromButton() }
  }}>
    {children}
    <button ref={trigger} type="button" className="icon-button cloud-version-menu-trigger" aria-label={`${label} 的备份操作`} aria-haspopup="menu" aria-expanded={!!position} disabled={disabled} onClick={() => position ? close(true) : openFromButton()}><Ellipsis size={17} /></button>
    {position && !disabled ? createPortal(<div ref={menu} className="project-context-menu" role="menu" aria-label={`${label} 的备份操作`} style={{ left: position.x, top: position.y }} onContextMenu={event => { event.preventDefault(); event.stopPropagation() }} onKeyDown={event => {
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      const index = items.findIndex(item => item === document.activeElement)
      if (event.key === 'Escape' || event.key === 'Tab') { event.preventDefault(); event.stopPropagation(); close(true); return }
      if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }}>
      {actions?.map(action => <button key={action.label} type="button" role="menuitem" disabled={action.disabled} onClick={() => { close(true); action.run() }}>{action.icon}{action.label}</button>)}
      {actions?.length ? <div className="project-menu-separator" role="separator" /> : null}
      <button type="button" className="project-menu-delete" role="menuitem" onClick={() => { close(true); onDelete() }}><Trash2 size={14} />{deleteLabel}</button>
    </div>, trigger.current?.closest('.app-shell') ?? document.body) : null}
  </div>
}
