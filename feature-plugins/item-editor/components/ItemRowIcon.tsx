import { useEffect, useRef, useState } from 'react'
import { Box, Package } from 'lucide-react'
import type { createAppearanceLoader } from './itemAppearance'

const listeners = new WeakMap<Element, (visible: boolean) => void>()
let observer: IntersectionObserver | undefined

export default function ItemRowIcon({ id, block, selectedIcon, load }: {
  id: string; block: boolean; selectedIcon?: string; load: ReturnType<typeof createAppearanceLoader>
}) {
  const host = useRef<HTMLSpanElement>(null)
  const [icon, setIcon] = useState('')
  useEffect(() => {
    const element = host.current!
    let visible = false
    setIcon('')
    listeners.set(element, show => {
      visible = show
      if (!show) { setIcon(''); return }
      void load(id, false).then(value => { if (visible) setIcon(value.dataUrl) }).catch(() => {})
    })
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting)
    })
    observer.observe(element)
    return () => { visible = false; observer?.unobserve(element); listeners.delete(element) }
  }, [id, load])
  const url = selectedIcon || icon
  return <span className="item-editor-row-icon" ref={host} aria-hidden="true">{url ? <img alt="" src={url} /> : block ? <Box size={16} /> : <Package size={16} />}</span>
}
