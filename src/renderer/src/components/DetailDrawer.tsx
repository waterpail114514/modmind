import { useEffect, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from 'react'
import { X } from 'lucide-react'
import './detail-drawer.css'

interface DetailDrawerProps extends ComponentPropsWithoutRef<'dialog'> {
  open: boolean
  itemId?: string
  onDismiss: () => void
  closeOnboardingId?: string
}

export function DetailDrawer({ open, itemId, onDismiss, closeOnboardingId, className, children, ...props }: DetailDrawerProps): React.JSX.Element {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.show()
      dialog.scrollTop = 0
    } else if (dialog.open) dialog.close()
  }, [open, itemId])

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog:modal,[aria-modal="true"]')) return
      event.preventDefault()
      onDismiss()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [open, onDismiss])

  return <dialog {...props} ref={dialogRef} className={`detail-drawer ${className ?? ''}`}
    onCancel={event => { event.preventDefault(); onDismiss() }}>
    <div className="detail-drawer-controls">
      <button type="button" data-onboarding={closeOnboardingId} className="icon-button" title="关闭详情" aria-label="关闭详情" onClick={onDismiss}><X size={18} /></button>
    </div>
    {children}
  </dialog>
}
