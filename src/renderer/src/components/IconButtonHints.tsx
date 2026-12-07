import { useEffect, useRef } from 'react'

/** Shares one hint across dynamically mounted toolbars, menus and modal dialogs. */
export default function IconButtonHints() {
  const tipRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const tip = tipRef.current!
    tip.setAttribute('popover', 'manual')
    let current: HTMLElement | null = null
    let timer: number | undefined
    let warmUntil = 0
    function hide() {
      window.clearTimeout(timer)
      if (tip.matches(':popover-open')) {
        warmUntil = Date.now() + 350
        tip.hidePopover()
      }
      delete tip.dataset.instant
      current = null
    }
    function position() {
      if (!current?.isConnected) return hide()
      const loc = current.getBoundingClientRect()
      const left = loc.right + 8 + tip.offsetWidth < innerWidth ? loc.right + 8 : loc.left - tip.offsetWidth - 8
      tip.style.left = Math.max(4, left) + 'px'
      tip.style.top = Math.max(4, Math.min(innerHeight - tip.offsetHeight - 4, loc.top + (loc.height - tip.offsetHeight) / 2)) + 'px'
    }
    function layoutChanged() {
      if (!current?.matches(':hover, :focus')) return hide()
      if (tip.matches(':popover-open')) position()
    }
    function show(target: HTMLElement, name: string, instant: boolean) {
      if (!target.isConnected) return hide()
      if (instant) tip.dataset.instant = 'true'
      else delete tip.dataset.instant
      tip.textContent = name
      if (!tip.matches(':popover-open')) tip.showPopover()
      position()
    }
    function inspect(event: Event) {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('button, [role="button"]') : null
      if (current === target) return
      const instant = tip.matches(':popover-open') || Date.now() < warmUntil
      hide()
      if (!target || target.closest('.rail-button, .outline-marks, .session-tip') || target.innerText.trim()) return
      const name = target.getAttribute('aria-label') || target.title
      if (!name) return
      current = target
      if (instant) {
        show(target, name, true)
        return
      }
      timer = window.setTimeout(() => show(target, name, false), 270)
    }
    function leave(event: FocusEvent | PointerEvent) {
      if (current && (!(event.relatedTarget instanceof Node) || !current.contains(event.relatedTarget))) hide()
    }
    function key(event: KeyboardEvent) { if (event.key === 'Escape') hide() }
    document.addEventListener('pointerover', inspect)
    document.addEventListener('focusin', inspect)
    document.addEventListener('pointerout', leave)
    document.addEventListener('focusout', leave)
    document.addEventListener('pointerdown', hide)
    document.addEventListener('keydown', key)
    window.addEventListener('scroll', layoutChanged, true)
    window.addEventListener('resize', layoutChanged)
    return () => {
      hide()
      document.removeEventListener('pointerover', inspect)
      document.removeEventListener('focusin', inspect)
      document.removeEventListener('pointerout', leave)
      document.removeEventListener('focusout', leave)
      document.removeEventListener('pointerdown', hide)
      document.removeEventListener('keydown', key)
      window.removeEventListener('scroll', layoutChanged, true)
      window.removeEventListener('resize', layoutChanged)
    }
  }, [])
  return <div ref={tipRef} role="tooltip" className="icon-button-hint" />
}
