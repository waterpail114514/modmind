import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Check, Compass, MousePointerClick, X } from 'lucide-react'
import { findNextSkipIndex, findPrevStepIndex, type ChangelogTourStep } from '../changelogTour'
import './app-changelog-tour.css'

export interface TargetRect {
  top: number
  left: number
  right: number
  bottom: number
  width: number
  height: number
}

const TITLEBAR_HEIGHT = 42
const VIEWPORT_MARGIN = 14
const POPOVER_GAP = 14
const SPOTLIGHT_PAD = 6

function targetElementOf(target: EventTarget | null): Element | null {
  if (target instanceof Element) return target
  if (target instanceof Node) return target.parentElement
  return null
}

function isDisabledControl(element: Element | null): boolean {
  if (!element) return false
  const button = element.closest('button, input, select, textarea, [aria-disabled="true"]')
  if (!button) return false
  return button.hasAttribute('disabled') || button.getAttribute('aria-disabled') === 'true'
}

function isElementVisible(element: HTMLElement | null): element is HTMLElement {
  if (!element || !element.isConnected) return false
  if (element.closest('[hidden]')) return false
  const style = window.getComputedStyle(element)
  // Do not reject opacity: 0 here because popovers like .composer-ai-panel mount with @starting-style { opacity: 0 }.
  if (style.display === 'none' || style.visibility === 'hidden') return false
  const rect = element.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

function queryVisibleElement(selector: string): HTMLElement | null {
  try {
    const candidates = document.querySelectorAll<HTMLElement>(selector)
    for (const element of candidates) {
      if (isElementVisible(element)) return element
    }
  } catch {
    return null
  }
  return null
}

function findTargetInfo(step: ChangelogTourStep): { element: HTMLElement | null; matchedPrimary: boolean } {
  const primary = queryVisibleElement(step.selector)
  if (primary) return { element: primary, matchedPrimary: true }
  for (const selector of step.fallbackSelectors ?? []) {
    const fallback = queryVisibleElement(selector)
    if (fallback) return { element: fallback, matchedPrimary: false }
  }
  return { element: null, matchedPrimary: false }
}

function toPaddedRect(box: DOMRect, vw: number, vh: number, allowTitlebar = false): TargetRect {
  const minTop = allowTitlebar ? 2 : TITLEBAR_HEIGHT
  const top = Math.max(minTop, Math.floor(box.top - SPOTLIGHT_PAD))
  const left = Math.max(0, Math.floor(box.left - SPOTLIGHT_PAD))
  const right = Math.min(vw, Math.ceil(box.right + SPOTLIGHT_PAD))
  const bottom = Math.min(vh, Math.ceil(box.bottom + SPOTLIGHT_PAD))
  return {
    top,
    left,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  }
}

export function unionRects(rects: readonly TargetRect[]): TargetRect | null {
  if (!rects.length) return null
  let top = Infinity
  let left = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const r of rects) {
    if (r.top < top) top = r.top
    if (r.left < left) left = r.left
    if (r.right > right) right = r.right
    if (r.bottom > bottom) bottom = r.bottom
  }
  return { top, left, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

export function computeShieldSegments(cutout: TargetRect, vw: number, vh: number): {
  top: { top: number; left: number; width: number; height: number }
  bottom: { top: number; left: number; width: number; height: number }
  left: { top: number; left: number; width: number; height: number }
  right: { top: number; left: number; width: number; height: number }
} {
  const topBound = TITLEBAR_HEIGHT
  const cTop = Math.max(topBound, Math.min(vh, cutout.top))
  const cBottom = Math.max(cTop, Math.min(vh, cutout.bottom))
  const cLeft = Math.max(0, Math.min(vw, cutout.left))
  const cRight = Math.max(cLeft, Math.min(vw, cutout.right))
  const midHeight = Math.max(0, cBottom - cTop)
  return {
    top: { top: topBound, left: 0, width: vw, height: Math.max(0, cTop - topBound) },
    bottom: { top: cBottom, left: 0, width: vw, height: Math.max(0, vh - cBottom) },
    left: { top: cTop, left: 0, width: cLeft, height: midHeight },
    right: { top: cTop, left: cRight, width: Math.max(0, vw - cRight), height: midHeight }
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

function placePopover(
  rect: TargetRect | null,
  width: number,
  height: number
): { top: number; left: number } {
  const vw = window.innerWidth
  const vh = window.innerHeight
  const topBound = TITLEBAR_HEIGHT + VIEWPORT_MARGIN
  if (!rect) {
    return {
      left: clamp(Math.round((vw - width) / 2), VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
      top: clamp(Math.round((vh - height) / 2), topBound, vh - height - VIEWPORT_MARGIN)
    }
  }
  const spaceRight = vw - rect.right - VIEWPORT_MARGIN
  const spaceLeft = rect.left - VIEWPORT_MARGIN
  const spaceBottom = vh - rect.bottom - VIEWPORT_MARGIN
  const spaceTop = rect.top - topBound

  if (spaceRight >= width + POPOVER_GAP) {
    return {
      left: Math.round(rect.right + POPOVER_GAP),
      top: clamp(Math.round(rect.top), topBound, vh - height - VIEWPORT_MARGIN)
    }
  }
  if (spaceLeft >= width + POPOVER_GAP) {
    return {
      left: Math.round(rect.left - width - POPOVER_GAP),
      top: clamp(Math.round(rect.top), topBound, vh - height - VIEWPORT_MARGIN)
    }
  }
  if (spaceBottom >= height + POPOVER_GAP) {
    return {
      left: clamp(Math.round(rect.left), VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
      top: Math.round(rect.bottom + POPOVER_GAP)
    }
  }
  if (spaceTop >= height + POPOVER_GAP) {
    return {
      left: clamp(Math.round(rect.left), VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
      top: Math.round(rect.top - height - POPOVER_GAP)
    }
  }
  return {
    left: clamp(vw - width - VIEWPORT_MARGIN - 8, VIEWPORT_MARGIN, vw - width - VIEWPORT_MARGIN),
    top: clamp(vh - height - VIEWPORT_MARGIN - 8, topBound, vh - height - VIEWPORT_MARGIN)
  }
}

export default function AppChangelogTour({
  steps,
  onNavigateStep,
  onClose
}: {
  steps: ChangelogTourStep[]
  /** Called ONLY when the user explicitly clicks "上一步" or "跳过此步" to ensure the target step's page is open. */
  onNavigateStep?: (step: ChangelogTourStep) => void
  onClose: () => void
}): React.JSX.Element | null {
  const [index, setIndex] = useState(0)
  const [rect, setRect] = useState<TargetRect | null>(null)
  const [shieldRect, setShieldRect] = useState<TargetRect | null>(null)
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1280,
    h: typeof window !== 'undefined' ? window.innerHeight : 800
  }))
  const [position, setPosition] = useState<{ top: number; left: number }>({ top: 96, left: 96 })
  const [positioned, setPositioned] = useState(false)
  const [motionReady, setMotionReady] = useState(false)
  const [skippedBridges, setSkippedBridges] = useState<Set<string>>(() => new Set())
  const [nudge, setNudge] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)
  const popoverPressedRef = useRef(false)
  const advancingRef = useRef(false)
  const nudgeTimerRef = useRef<ReturnType<typeof setTimeout>>()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const onNavigateStepRef = useRef(onNavigateStep)
  onNavigateStepRef.current = onNavigateStep
  const stepsRef = useRef(steps)
  stepsRef.current = steps
  const navigatedByButtonRef = useRef(false)

  const step = steps[index]
  const stepId = step?.id
  const isLast = index >= steps.length - 1
  const prevIndex = useMemo(() => findPrevStepIndex(steps, index), [index, steps])

  const triggerNudge = useCallback((): void => {
    setNudge(false)
    clearTimeout(nudgeTimerRef.current)
    requestAnimationFrame(() => {
      setNudge(true)
      nudgeTimerRef.current = setTimeout(() => setNudge(false), 480)
    })
  }, [])

  useEffect(() => () => clearTimeout(nudgeTimerRef.current), [])

  useEffect(() => {
    if (!positioned || motionReady) return
    const frame = requestAnimationFrame(() => setMotionReady(true))
    return () => cancelAnimationFrame(frame)
  }, [motionReady, positioned])

  const advance = useCallback((fromIndex: number): void => {
    const currentSteps = stepsRef.current
    if (fromIndex >= currentSteps.length - 1) {
      onCloseRef.current()
      return
    }
    navigatedByButtonRef.current = false
    setIndex(current => current === fromIndex ? fromIndex + 1 : current)
  }, [])

  const skipStep = useCallback((fromIndex: number): void => {
    const currentSteps = stepsRef.current
    const nextIndex = findNextSkipIndex(currentSteps, fromIndex)
    if (nextIndex === null) {
      onCloseRef.current()
      return
    }
    const targetStep = currentSteps[nextIndex]
    navigatedByButtonRef.current = true
    onNavigateStepRef.current?.(targetStep)
    setIndex(nextIndex)
  }, [])

  const goPrevious = useCallback((fromIndex: number): void => {
    const currentSteps = stepsRef.current
    const targetIndex = findPrevStepIndex(currentSteps, fromIndex)
    if (targetIndex === null) return
    const targetStep = currentSteps[targetIndex]
    navigatedByButtonRef.current = true
    onNavigateStepRef.current?.(targetStep)
    setIndex(targetIndex)
  }, [])

  const progress = useMemo(() => {
    let shownIndex = 0
    let total = 0
    for (let i = 0; i < steps.length; i += 1) {
      const item = steps[i]
      if (item.optionalBridge && skippedBridges.has(item.id)) continue
      if (item.optionalBridge && i > index) continue
      total += 1
      if (i <= index) shownIndex += 1
    }
    return { current: Math.max(1, shownIndex), total: Math.max(1, total) }
  }, [index, skippedBridges, steps])

  useLayoutEffect(() => {
    const step = stepsRef.current[index]
    if (!step) return
    advancingRef.current = false
    let active = true
    let targetClicked = false
    let pressedOnTarget = false
    let matchedPrimaryTarget = false
    let resizeObserver: ResizeObserver | undefined
    let boundTarget: HTMLElement | null = null
    let isolatedMenu: HTMLElement | null = null
    let isolatedFocusItem: HTMLElement | null = null
    let advanceTimer: ReturnType<typeof setTimeout> | undefined
    let waitPollTimer: ReturnType<typeof setInterval> | undefined

    const clearIsolation = (): void => {
      isolatedMenu?.removeAttribute('data-tour-isolated')
      isolatedFocusItem?.removeAttribute('data-tour-focus')
      isolatedMenu = null
      isolatedFocusItem = null
    }

    const syncIsolation = (target: HTMLElement | null, matchedPrimary: boolean): void => {
      if (!step.isolateMenu || !target || !matchedPrimary) {
        clearIsolation()
        return
      }
      const menu = target.closest<HTMLElement>('.workbench-feature-menu')
      if (!menu) {
        clearIsolation()
        return
      }
      if (isolatedMenu !== menu) {
        isolatedMenu?.removeAttribute('data-tour-isolated')
        menu.setAttribute('data-tour-isolated', 'true')
        isolatedMenu = menu
      }
      if (isolatedFocusItem !== target) {
        isolatedFocusItem?.removeAttribute('data-tour-focus')
        target.setAttribute('data-tour-focus', 'true')
        isolatedFocusItem = target
      }
    }

    const triggerAdvance = (delayMs: number): void => {
      if (!active || advancingRef.current) return
      advancingRef.current = true
      clearInterval(waitPollTimer)
      clearTimeout(advanceTimer)
      advanceTimer = setTimeout(() => {
        if (active) advance(index)
      }, delayMs)
    }

    // Immediately skip optional/conditional bridge steps whose destination is already visible
    // (only during natural forward progression, never right after an explicit "上一步"/"跳过此步" route switch).
    const enteredViaButton = navigatedByButtonRef.current
    navigatedByButtonRef.current = false
    if (!enteredViaButton && step.skipIfSelector && queryVisibleElement(step.skipIfSelector)) {
      if (step.optionalBridge) {
        setSkippedBridges(prev => prev.has(step.id) ? prev : new Set(prev).add(step.id))
      }
      advance(index)
      return () => { active = false }
    }

    const checkCompletion = (): boolean => {
      if (!step.completeWhenSelector) return false
      if (step.mode === 'reveal') {
        if (queryVisibleElement(step.completeWhenSelector)) {
          triggerAdvance(80)
          return true
        }
        return false
      }
      // For `click` steps, NEVER auto-advance until the user actually clicked the target!
      if (step.mode === 'click' && targetClicked) {
        if (queryVisibleElement(step.completeWhenSelector)) {
          triggerAdvance(100)
          return true
        }
      }
      return false
    }

    const bindTarget = (target: HTMLElement | null): void => {
      if (boundTarget === target) return
      resizeObserver?.disconnect()
      resizeObserver = undefined
      boundTarget = target
      if (target) {
        resizeObserver = new ResizeObserver(measure)
        resizeObserver.observe(target)
      }
    }

    const measure = (): void => {
      if (!active) return
      if (checkCompletion()) return
      const vw = window.innerWidth
      const vh = window.innerHeight
      setViewport(prev => (prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }))

      const { element: target, matchedPrimary } = findTargetInfo(step)
      matchedPrimaryTarget = matchedPrimary
      bindTarget(target)
      syncIsolation(target, matchedPrimary)
      if (!target) {
        setRect(null)
        setShieldRect(null)
        const card = popoverRef.current
        setPosition(placePopover(null, card?.offsetWidth || 356, card?.offsetHeight || 190))
        setPositioned(true)
        return
      }
      const inTitlebar = Boolean(target.closest('.titlebar'))
      const targetRect = toPaddedRect(target.getBoundingClientRect(), vw, vh, inTitlebar)
      setRect(targetRect)

      if (inTitlebar) {
        // Target sits in the titlebar above 42px: dim the full body below the titlebar cleanly.
        setShieldRect(null)
      } else {
        const unionBoxes: TargetRect[] = [targetRect]
        for (const extraSelector of step.shieldUnionSelectors ?? []) {
          const extra = queryVisibleElement(extraSelector)
          if (extra) unionBoxes.push(toPaddedRect(extra.getBoundingClientRect(), vw, vh))
        }
        const nextShield = unionRects(unionBoxes) ?? targetRect
        setShieldRect(nextShield)
      }

      const card = popoverRef.current
      if (!popoverPressedRef.current) {
        const anchorRect = inTitlebar ? targetRect : (unionRects([targetRect, ...(step.shieldUnionSelectors ?? []).map(sel => queryVisibleElement(sel)).filter((el): el is HTMLElement => Boolean(el)).map(el => toPaddedRect(el.getBoundingClientRect(), vw, vh))]) ?? targetRect)
        setPosition(placePopover(anchorRect, card?.offsetWidth || 356, card?.offsetHeight || 190))
      }
      setPositioned(true)
    }

    const matchesSelector = (element: Element | null, selector: string): boolean => {
      if (!element) return false
      try {
        return Boolean(element.closest(selector))
      } catch {
        return false
      }
    }

    const isAllowedInteraction = (element: Element | null): boolean => {
      if (!element) return false
      if (popoverRef.current?.contains(element)) return true
      if (element.closest('.titlebar')) return true
      if (step.mode === 'inspect') {
        const area = step.interactSelector ?? step.selector
        if (matchesSelector(element, area)) return true
        if (!matchedPrimaryTarget) {
          for (const fb of step.fallbackSelectors ?? []) {
            if (matchesSelector(element, fb)) return true
          }
        }
        return false
      }
      if (step.mode === 'reveal') {
        if (matchesSelector(element, step.selector)) return true
        for (const fb of step.fallbackSelectors ?? []) {
          if (matchesSelector(element, fb)) return true
        }
        return false
      }
      // step.mode === 'click'
      const clickTarget = step.clickSelector ?? step.selector
      if (matchesSelector(element, clickTarget)) return true
      // If a hover menu closed before clicking its child, allow interacting with the fallback trigger to re-open it.
      if (!matchedPrimaryTarget) {
        for (const fb of step.fallbackSelectors ?? []) {
          if (matchesSelector(element, fb)) return true
        }
      }
      return false
    }

    const blockDisallowed = (event: Event): boolean => {
      const element = targetElementOf(event.target)
      if (isAllowedInteraction(element)) return false
      event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
      if (event.type === 'pointerdown' || event.type === 'mousedown') {
        triggerNudge()
      }
      return true
    }

    const onPointerDown = (event: PointerEvent): void => {
      if (!active) return
      const targetEl = targetElementOf(event.target)
      if (targetEl && popoverRef.current?.contains(targetEl)) {
        popoverPressedRef.current = true
        return
      }
      if (blockDisallowed(event)) {
        pressedOnTarget = false
        return
      }
      if (step.mode !== 'click' || event.button !== 0) return
      const clickTarget = step.clickSelector ?? step.selector
      pressedOnTarget = Boolean(
        targetEl &&
        matchesSelector(targetEl, clickTarget) &&
        !isDisabledControl(targetEl)
      )
    }

    const onPointerUp = (): void => {
      popoverPressedRef.current = false
    }

    const onMouseDown = (event: MouseEvent): void => {
      if (!active) return
      blockDisallowed(event)
    }

    const onContextMenu = (event: MouseEvent): void => {
      if (!active) return
      // Allow context menu inside inspect areas (e.g. trying right-click in conversation panel).
      const element = targetElementOf(event.target)
      if (step.mode === 'inspect' && isAllowedInteraction(element)) return
      if (popoverRef.current?.contains(element)) return
      event.preventDefault()
      event.stopPropagation()
    }

    const onClick = (event: MouseEvent): void => {
      if (!active) return
      if (blockDisallowed(event)) {
        pressedOnTarget = false
        return
      }
      if (advancingRef.current || step.mode !== 'click') return
      const element = targetElementOf(event.target)
      if (!element || popoverRef.current?.contains(element)) return
      const clickTarget = step.clickSelector ?? step.selector
      const matched = (matchesSelector(element, clickTarget) || pressedOnTarget) && !isDisabledControl(element)
      pressedOnTarget = false
      if (!matched) return

      targetClicked = true
      if (step.completeWhenSelector) {
        // Wait for destination (lazy page / async project open) to appear, polling briefly so nothing is ever missed.
        if (!checkCompletion()) {
          clearInterval(waitPollTimer)
          waitPollTimer = setInterval(() => {
            if (!active) { clearInterval(waitPollTimer); return }
            checkCompletion()
          }, 80)
        }
        return
      }
      triggerAdvance(160)
    }

    const onWheel = (event: WheelEvent): void => {
      if (!active || !step.isolateMenu) return
      event.preventDefault()
      event.stopPropagation()
    }

    const onTouchMove = (event: TouchEvent): void => {
      if (!active || !step.isolateMenu) return
      event.preventDefault()
      event.stopPropagation()
    }

    const frame = requestAnimationFrame(measure)
    const settle1 = window.setTimeout(measure, 120)
    const settle2 = window.setTimeout(measure, 340)
    if (step.mode === 'reveal' && step.completeWhenSelector) {
      waitPollTimer = setInterval(() => {
        if (!active) { clearInterval(waitPollTimer); return }
        checkCompletion()
      }, 120)
    }
    const domObserver = new MutationObserver(() => measure())
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden', 'class', 'style', 'aria-selected', 'aria-expanded', 'aria-current', 'disabled']
    })
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('pointerup', onPointerUp, true)
    window.addEventListener('pointercancel', onPointerUp, true)
    window.addEventListener('mousedown', onMouseDown, true)
    window.addEventListener('click', onClick, true)
    window.addEventListener('contextmenu', onContextMenu, true)
    window.addEventListener('wheel', onWheel, { capture: true, passive: false })
    window.addEventListener('touchmove', onTouchMove, { capture: true, passive: false })
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      active = false
      popoverPressedRef.current = false
      clearIsolation()
      cancelAnimationFrame(frame)
      clearTimeout(settle1)
      clearTimeout(settle2)
      clearTimeout(advanceTimer)
      clearInterval(waitPollTimer)
      domObserver.disconnect()
      bindTarget(null)
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('pointerup', onPointerUp, true)
      window.removeEventListener('pointercancel', onPointerUp, true)
      window.removeEventListener('mousedown', onMouseDown, true)
      window.removeEventListener('click', onClick, true)
      window.removeEventListener('contextmenu', onContextMenu, true)
      window.removeEventListener('wheel', onWheel, true)
      window.removeEventListener('touchmove', onTouchMove, true)
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [advance, index, stepId, triggerNudge])

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        if (document.querySelector(':popover-open')) return
        event.preventDefault()
        event.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [])

  if (!step) return null

  const shields = shieldRect ? computeShieldSegments(shieldRect, viewport.w, viewport.h) : null

  return createPortal(
    <div className="app-changelog-tour-layer" data-mode={step.mode} role="presentation">
      {shields && shieldRect ? (
        <>
          <div className="app-changelog-tour-scrim-clip" aria-hidden="true">
            <div
              className="app-changelog-tour-cutout"
              style={{
                top: Math.max(0, shieldRect.top - TITLEBAR_HEIGHT + 1),
                left: shieldRect.left + 1,
                width: Math.max(0, shieldRect.width - 2),
                height: Math.max(0, shieldRect.height - 2)
              }}
            />
          </div>
          <div className="app-changelog-tour-shield" aria-hidden="true" style={shields.top} />
          <div className="app-changelog-tour-shield" aria-hidden="true" style={shields.bottom} />
          <div className="app-changelog-tour-shield" aria-hidden="true" style={shields.left} />
          <div className="app-changelog-tour-shield" aria-hidden="true" style={shields.right} />
        </>
      ) : (
        <div className="app-changelog-tour-scrim" aria-hidden="true" />
      )}
      {rect ? (
        <div
          className={`app-changelog-tour-spotlight interactive${step.mode === 'inspect' ? ' inspect' : ''}`}
          data-nudge={nudge ? 'true' : undefined}
          aria-hidden="true"
          style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }}
        />
      ) : null}
      <div
        ref={popoverRef}
        className="app-changelog-tour-popover"
        data-positioned={positioned ? 'true' : undefined}
        data-animate={motionReady ? 'true' : undefined}
        role="dialog"
        aria-modal="false"
        aria-label={`新版导览：${step.title}`}
        style={{ transform: `translate3d(${position.left}px, ${position.top}px, 0)` }}
      >
        <div className="app-changelog-tour-head">
          <span className="app-changelog-tour-step"><Compass size={14} aria-hidden="true" />2.0 引导导览 · {progress.current} / {progress.total}</span>
          <button className="icon-button" type="button" aria-label="退出导览" title="退出导览" onClick={onClose}><X size={16} /></button>
        </div>
        <div key={step.id} className="app-changelog-tour-copy">
          <h3>{step.title}</h3>
          <p>{step.body}</p>
          {step.hint ? (
            <div className="app-changelog-tour-hint">
              <MousePointerClick size={13} aria-hidden="true" />
              <span>{step.hint}</span>
            </div>
          ) : null}
        </div>
        <div className="app-changelog-tour-footer">
          {prevIndex !== null ? (
            <button className="app-changelog-tour-prev" type="button" onClick={() => goPrevious(index)}>
              <ArrowLeft size={14} aria-hidden="true" />上一步
            </button>
          ) : (
            <span />
          )}
          <div className="app-changelog-tour-nav">
            {step.mode === 'inspect' ? (
              <button
                className="primary-button compact"
                type="button"
                onClick={() => advance(index)}
              >
                <Check size={14} aria-hidden="true" />{step.confirmLabel ?? (isLast ? '完成导览' : '看好了，继续')}
              </button>
            ) : (
              <button
                className="app-changelog-tour-skip"
                type="button"
                onClick={() => skipStep(index)}
              >
                {step.stopIfSkipped ? '暂不打开，结束导览' : '跳过此步'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
