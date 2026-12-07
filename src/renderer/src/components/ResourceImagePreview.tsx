import { useEffect, useRef, useState } from 'react'
import { TransformComponent, TransformWrapper, type ReactZoomPanPinchRef } from 'react-zoom-pan-pinch'
import { Minus, Plus, Maximize } from 'lucide-react'

const MIN_SCALE = .01
const MAX_SCALE = 32

/** Shared image viewer; editing continues to use the existing MiniPaint editor. */
export default function ResourceImagePreview({ src, name, imageOnly = false }: { src: string; name: string; imageOnly?: boolean }): React.JSX.Element {
  const transform = useRef<ReactZoomPanPinchRef>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [scale, setScale] = useState(1)
  const [error, setError] = useState(false)
  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const zoomAtPointer = (event: WheelEvent): void => {
      const view = transform.current
      if (!view || !event.deltaY) return
      event.preventDefault()
      event.stopPropagation()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1
      const { scale, positionX, positionY } = view.state
      // A 100px wheel tick changes magnification by 25% at every starting scale.
      const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * 1.25 ** (-event.deltaY * unit / 100)))
      if (next === scale) return
      const point = view.clientToContent(event.clientX, event.clientY)
      void view.setTransform(positionX + point.x * (scale - next), positionY + point.y * (scale - next), next, 0)
    }
    element.addEventListener('wheel', zoomAtPointer, { passive: false })
    return () => element.removeEventListener('wheel', zoomAtPointer)
  }, [])
  const fit = (width = size.width, height = size.height): void => {
    const bounds = viewport.current?.getBoundingClientRect()
    if (!bounds || !width || !height) return
    const inset = imageOnly ? Math.min(64, Math.min(bounds.width, bounds.height) * .06) : 20
    const maxFit = imageOnly ? Math.min(16, Math.max(1, 320 / Math.max(width, height))) : 16
    transform.current?.centerView(Math.min(maxFit, (bounds.width - 2 * inset) / width, (bounds.height - 2 * inset) / height), 0)
  }
  return <div className="resource-image-preview">
    {!imageOnly && <div className="resource-preview-controls">
      <span>{size.width ? `${size.width} × ${size.height} px` : '读取图片…'}</span>
      <button className="icon-button" title="缩小" onClick={() => transform.current?.zoomOut(.3, 0)}><Minus size={15} /></button>
      <button className="secondary-button" title="按原始像素大小显示" onClick={() => transform.current?.centerView(1, 0)}>{Math.round(scale * 100)}%</button>
      <button className="icon-button" title="放大" onClick={() => transform.current?.zoomIn(.3, 0)}><Plus size={15} /></button>
      <button className="secondary-button" onClick={() => fit()}><Maximize size={15} />适应窗口</button>
    </div>}
    {error ? <div className="resource-pack-notice" role="alert">无法解码此图片，请检查图片文件是否完整。</div> : null}
    <div className="resource-image-viewport" ref={viewport}>
      <TransformWrapper ref={transform} minScale={MIN_SCALE} maxScale={MAX_SCALE} centerOnInit limitToBounds={false} wheel={{ disabled: true }} onTransform={imageOnly ? undefined : (_, state) => setScale(state.scale)} autoAlignment={{ disabled: true }} velocityAnimation={{ disabled: true }} doubleClick={{ disabled: true }}>
        <TransformComponent wrapperStyle={{ width: '100%', height: '100%' }}>
          <img src={src} alt={name} draggable={false} data-small-texture={size.width > 0 && Math.max(size.width, size.height) <= 256 || undefined} onError={() => setError(true)} onLoad={event => {
            setError(false)
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget
            setSize({ width, height }); fit(width, height)
          }} />
        </TransformComponent>
      </TransformWrapper>
    </div>
  </div>
}
