import { useLayoutEffect, useRef, useState } from 'react'

export interface TabIndicatorState<T extends HTMLElement = HTMLElement> {
  containerRef: React.RefObject<T>
  indicatorRef: React.RefObject<HTMLSpanElement>
  ready: boolean
}

/**
 * Positions a GPU-composited sliding indicator beneath the active tab button.
 * Measures on layout and container resize without forcing per-frame reflow.
 */
export function useTabIndicator<T extends HTMLElement = HTMLDivElement>(
  activeKey: string | number | null | undefined,
  selector = '[aria-selected="true"], [aria-current="page"], .active'
): TabIndicatorState<T> {
  const containerRef = useRef<T>(null)
  const indicatorRef = useRef<HTMLSpanElement>(null)
  const [ready, setReady] = useState(false)
  const animatedRef = useRef(false)

  useLayoutEffect(() => {
    const container = containerRef.current
    const indicator = indicatorRef.current
    if (!container || !indicator) return

    let frame = 0
    const sync = (animate: boolean): void => {
      const target = container.querySelector<HTMLElement>(selector)
      if (!target || !target.offsetWidth) {
        indicator.style.opacity = '0'
        return
      }
      const left = target.offsetLeft
      const bottom = target.offsetTop + target.offsetHeight
      const width = target.offsetWidth
      if (!animate) {
        indicator.dataset.instant = 'true'
      } else {
        delete indicator.dataset.instant
      }
      indicator.style.transform = `translate3d(${left}px, ${bottom}px, 0) scaleX(${width})`
      indicator.style.opacity = '1'
      if (!animate) {
        frame = window.requestAnimationFrame(() => {
          delete indicator.dataset.instant
          animatedRef.current = true
          setReady(true)
        })
      } else {
        animatedRef.current = true
        setReady(true)
      }
    }

    sync(animatedRef.current)

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => sync(false))
      : null
    observer?.observe(container)
    const activeTarget = container.querySelector<HTMLElement>(selector)
    if (activeTarget) observer?.observe(activeTarget)

    return () => {
      window.cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [activeKey, selector])

  return { containerRef, indicatorRef, ready }
}
