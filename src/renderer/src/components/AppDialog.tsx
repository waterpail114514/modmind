import { useEffect, useId, useMemo, useRef } from 'react'
import { CircleAlert, Info, X } from 'lucide-react'
import type { AppDialogRequest } from '../../../shared/types'
import { appDialogItems } from '../lib/appDialogItems'
import './app-dialog.css'

/**
 * Host-driven confirmation for main-process workflows. It reuses the shared
 * interaction dialog surface so a submission confirmation looks like every
 * other confirmation, and it renders a structured list when the caller supplies
 * one instead of dumping numbered plain text into a detail paragraph.
 */
export default function AppDialog({ request, onResolve }: { request: AppDialogRequest; onResolve: (confirmed: boolean) => void }): React.JSX.Element {
  const id = useId().replaceAll(':', '')
  const cancelRef = useRef<HTMLButtonElement | null>(null)
  const confirmRef = useRef<HTMLButtonElement | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const items = useMemo(() => appDialogItems(request.items), [request.items])
  const confirm = request.kind === 'confirm'
  const Icon = confirm ? CircleAlert : Info
  // Older callers fold the closing sentence into detail; do not print it twice.
  const note = request.note && !(request.detail ?? '').includes(request.note) ? request.note : undefined

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    // Cancel is the safe default for a confirmation; a notice has only one action.
    const frame = window.requestAnimationFrame(() => (confirm ? cancelRef.current : confirmRef.current)?.focus({ preventScroll: true }))
    return () => {
      window.cancelAnimationFrame(frame)
      if (previous?.isConnected && (panelRef.current?.contains(document.activeElement) || document.activeElement === document.body)) previous.focus({ preventScroll: true })
    }
  }, [confirm])

  useEffect(() => {
    // The dialog owns Escape so a nested surface cannot also close its parent.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      onResolve(false)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onResolve])

  const trapTab = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab') return
    const focusable = panelRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')
    if (!focusable?.length) return
    const first = focusable[0], last = focusable[focusable.length - 1]
    if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus() }
  }

  return <div className="modal-backdrop interaction-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onResolve(false) }}>
    <div ref={panelRef} className="dialog interaction-dialog app-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} aria-describedby={request.message ? `${id}-message` : undefined} onMouseDown={event => event.stopPropagation()} onKeyDown={trapTab}>
      <div className="interaction-dialog-heading">
        <span className="interaction-dialog-icon" aria-hidden="true"><Icon size={18} /></span>
        <div>
          <h2 id={`${id}-title`}>{request.title}</h2>
          {request.message ? <p id={`${id}-message`}>{request.message}</p> : null}
        </div>
        <button type="button" className="icon-button" aria-label={confirm ? '取消并关闭' : '关闭'} title={confirm ? '取消（Esc）' : '关闭（Esc）'} onClick={() => onResolve(false)}><X size={16} /></button>
      </div>
      {request.subjectLabel ? <p className="app-dialog-subject-label">{request.subjectLabel}</p> : null}
      {request.subject ? <p className="app-dialog-subject">{request.subject}</p> : null}
      {items.rows.length ? <ol className="app-dialog-items" aria-label="提交内容">
        {items.rows.map((row, index) => <li key={`${index}-${row}`}><span className="app-dialog-item-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span>{row}</span></li>)}
      </ol> : request.detail ? <p className="interaction-dialog-detail">{request.detail}</p> : null}
      {items.more ? <p className="app-dialog-more">另有 {items.more} 项未显示，确认前可在工作台查看完整内容。</p> : null}
      {note ? <p className="app-dialog-note">{note}</p> : null}
      <div className="dialog-footer interaction-dialog-footer">
        {confirm ? <button ref={cancelRef} type="button" className="secondary-button" onClick={() => onResolve(false)}>{request.cancelLabel ?? '取消'}</button> : null}
        <button ref={confirmRef} type="button" className="primary-button" onClick={() => onResolve(true)}>{request.confirmLabel ?? (confirm ? '确认' : '知道了')}</button>
      </div>
    </div>
  </div>
}
