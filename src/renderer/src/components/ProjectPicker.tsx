import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Check, ChevronDown, FolderOpen, Search } from 'lucide-react'
import { useWorkbenchPopover } from '../useWorkbenchPopover'
import './project-picker.css'

/** The same top-layer pattern as workbench pickers, clear of scrolling containers. */
export default function ProjectPicker({ projects, value, disabled, onChange }: {
  projects: { id: string; name: string }[]; value: string; disabled?: boolean; onChange(value: string): void
}): React.JSX.Element {
  const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [active, setActive] = useState(0)
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null)
  const id = useId(), current = projects.find(item => item.id === value)
  const visible = projects.filter(item => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const index = Math.min(active, visible.length - 1)
  const close = () => { setOpen(false); trigger.current?.focus({ preventScroll: true }) }
  const choose = (next: string) => { if (!disabled) { onChange(next); close() } }
  const show = () => {
    setQuery(''); setActive(Math.max(0, projects.findIndex(item => item.id === value))); setOpen(true)
  }
  useWorkbenchPopover(root, open, setOpen, '.project-picker-popover', '.project-picker-trigger')
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  useLayoutEffect(() => {
    if (!open || !panel.current || !trigger.current) return
    const surface = panel.current
    surface.setAttribute('popover', 'manual'); surface.showPopover()
    const position = () => {
      const anchor = trigger.current!.getBoundingClientRect()
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1
      const below = (innerHeight - anchor.bottom) / zoom - 16, above = anchor.top / zoom - 16
      const upwards = below < 240 && above > below
      surface.style.maxHeight = `${Math.min(336, Math.max(96, upwards ? above : below))}px`
      surface.style.left = `${Math.max(12, Math.min(anchor.left / zoom, innerWidth / zoom - surface.offsetWidth - 12))}px`
      surface.style.top = upwards ? 'auto' : `${anchor.bottom / zoom + 6}px`
      surface.style.bottom = upwards ? `${(innerHeight - anchor.top) / zoom + 6}px` : 'auto'
    }
    position(); search.current?.focus({ preventScroll: true })
    const resize = new ResizeObserver(position); resize.observe(surface)
    window.addEventListener('resize', position); window.addEventListener('scroll', position, true)
    return () => { resize.disconnect(); window.removeEventListener('resize', position); window.removeEventListener('scroll', position, true); surface.hidePopover() }
  }, [open])
  useEffect(() => {
    if (open && index >= 0) panel.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, index])
  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (visible.length) setActive((Math.max(0, index) + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length)
    } else if (event.key === 'Enter' && index >= 0) { event.preventDefault(); choose(visible[index].id) }
  }
  return <div ref={root} className="project-picker">
    <button ref={trigger} type="button" className="project-picker-trigger" aria-label="备份工程" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled} title={current?.name}
      onClick={() => open ? close() : show()} onKeyDown={event => { if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); show() } }}>
      <FolderOpen size={15}/><span>{current?.name ?? '选择工程'}</span><ChevronDown size={13}/>
    </button>
    {open ? <div ref={panel} id={id} role="dialog" aria-label="选择备份工程" className="project-picker-popover">
      <div className="project-picker-search"><Search size={15}/><input ref={search} type="search" role="combobox" aria-label="搜索工程" aria-autocomplete="list" aria-expanded="true" aria-controls={`${id}-list`} aria-activedescendant={index >= 0 ? `${id}-${index}` : undefined}
        placeholder="搜索工程…" value={query} onChange={event => { setQuery(event.target.value); setActive(0) }} onKeyDown={navigate}/></div>
      <div id={`${id}-list`} role="listbox" aria-label="工程" className="project-picker-options">
        {visible.map((item, itemIndex) => <button type="button" id={`${id}-${itemIndex}`} key={item.id} role="option" aria-selected={item.id === value} tabIndex={-1} title={item.name} data-index={itemIndex} data-active={itemIndex === index}
          onPointerMove={() => setActive(itemIndex)} onPointerDown={event => event.preventDefault()} onClick={() => choose(item.id)}>
          <FolderOpen size={15}/><span>{item.name}</span><span className="project-picker-check">{item.id === value ? <Check size={15}/> : null}</span>
        </button>)}
        {!visible.length ? <p className="project-picker-empty" role="status">{projects.length ? '没有匹配的工程' : '暂无本地工程'}</p> : null}
      </div>
      {value ? <button type="button" className="project-picker-clear" onClick={() => choose('')}>清除选择</button> : null}
    </div> : null}
  </div>
}
