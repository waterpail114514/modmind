import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Box3, Vector3 } from 'three'
import { Maximize } from 'lucide-react'
import { segments, type Point, type Trail } from '../../src/shared/photonTrail'

function frame(points: Point[]) {
  const box = new Box3().setFromPoints(points.map(p => new Vector3(...p)))
  return { center: box.getCenter(new Vector3()), span: Math.max(1.5, box.getSize(new Vector3()).length()) }
}

export default function TrailViewport({ trail, tick, selected, onSelect, onMove, disabled, dark }: {
  trail: Trail; tick: number; selected: number; onSelect: (index: number) => void
  onMove: (index: number, point: Point) => void; disabled: boolean; dark: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({w: 1, h: 1})
  const [view, setView] = useState(() => ({ ...frame(trail.points), yaw: -.30, pitch: .28, zoom: 1 }))
  const drag = useRef<{x: number; y: number; index: number; point?: Point} | null>(null)
  const beams = useMemo(() => segments(trail), [trail])
  useLayoutEffect(() => {
    const el = canvas.current!
    const observer = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    observer.observe(el)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    const el = canvas.current!
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      setView(v => ({ ...v, zoom: Math.max(.2, Math.min(8, v.zoom * Math.exp(-event.deltaY * .001))) }))
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  const { w,h } = size
  const scale = Math.min(w * .79, h * .88) / view.span * view.zoom
  const right = new Vector3(Math.cos(view.yaw), 0, -Math.sin(view.yaw))
  const up = new Vector3(-Math.sin(view.yaw)*Math.sin(view.pitch), Math.cos(view.pitch), -Math.cos(view.yaw)*Math.sin(view.pitch))
  function project(p: Point) {
    const v = new Vector3(...p).sub(view.center)
    return { x: w / 2 + v.dot(right) * scale, y: h / 2 - v.dot(up) * scale }
  }
  useLayoutEffect(() => {
    const el = canvas.current!, ctx = el.getContext('2d')
    if (!ctx || w < 2 || h < 2) return
    const density = Math.min(2, window.devicePixelRatio || 1)
    el.width = Math.round(w*density); el.height = Math.round(h*density)
    ctx.scale(density,density)
    const css = getComputedStyle(el)
    const ink = css.getPropertyValue('--theme-text').trim() || '#d7dce3'
    const background = css.getPropertyValue('--theme-surface').trim() || '#222830'
    ctx.lineCap = 'round'
    function line(a: Point, b: Point) {
      const start = project(a), end = project(b)
      ctx!.beginPath(); ctx!.moveTo(start.x,start.y); ctx!.lineTo(end.x,end.y); ctx!.stroke()
    }
    ctx.strokeStyle = ink; ctx.lineWidth = 1; ctx.globalAlpha = dark ? .10 : .12
    for (let g = -20; g <= 20; g++) {
      line([g,0,-20],[g,0,20]); line([-20,0,g],[20,0,g])
    }
    ctx.globalAlpha = .32
    line([-20,0,0],[20,0,0]); line([0,0,-20],[0,0,20])
    ctx.globalAlpha = .45; ctx.setLineDash([3,4])
    for (const beam of beams) line(beam.start,beam.end)
    ctx.setLineDash([])
    const live = beams.filter(beam => tick >= beam.delay && tick < beam.delay + trail.persistence)
    if (live.length) {
      const points = [project(live[0].start), ...live.map(b => project(b.end))]
      const edges = points.map((pos,i) => {
        const prev = points[Math.max(0,i-1)], next = points[Math.min(points.length-1,i+1)]
        const dx = next.x-prev.x, dy = next.y-prev.y
        const length = Math.hypot(dx,dy) || 1
        const radius = Math.max(.75,live[Math.min(i,live.length-1)].width*scale/2)
        return {pos, nx:-dy/length*radius, ny:dx/length*radius}
      })
      // Approximate the soft cross-section of Photon's built-in laser texture.
      // One continuous strip per pass keeps overlaps from brightening the joints.
      ctx.fillStyle = trail.color
      for (let layer = 8; layer > 0; layer--) {
        const fraction = layer / 8
        ctx.globalAlpha = .08 + (1-fraction)*.52
        ctx.beginPath()
        edges.forEach(({pos,nx,ny},i) => {
          const x = pos.x+nx*fraction, y = pos.y+ny*fraction
          if (i === 0) ctx.moveTo(x,y)
          else ctx.lineTo(x,y)
        })
        for (let i=edges.length-1;i>=0;i--) {
          const {pos,nx,ny} = edges[i]
          ctx.lineTo(pos.x-nx*fraction,pos.y-ny*fraction)
        }
        ctx.closePath(); ctx.fill()
      }
    }
    ctx.globalAlpha = 1
    trail.points.forEach((point,i) => {
      const {x,y} = project(point)
      ctx.fillStyle = background; ctx.strokeStyle = ink; ctx.lineWidth = i === selected ? 2 : 1
      ctx.beginPath(); ctx.arc(x,y,i === selected ? 6 : 4,0,2*Math.PI); ctx.fill(); ctx.stroke()
      if (i === selected) {
        ctx.fillStyle = ink; ctx.font = '12px system-ui'; ctx.fillText(String(i+1),x+10,y-8)
      }
    })
  })
  return <div className="photon-viewport">
    <canvas ref={canvas} title="拖动控制点调整轨迹，拖动空白处旋转，滚轮缩放" aria-label="刀轨三维预览，拖动控制点，拖动空白处旋转，滚轮缩放"
      onPointerDown={e => {
        if (e.button !== 0) return
        const {left,top} = e.currentTarget.getBoundingClientRect()
        const nearest = trail.points.map((p,index) => { const pos = project(p); return {index, d: Math.hypot(pos.x-e.clientX+left,pos.y-e.clientY+top)} }).sort((a,b) => a.d-b.d)[0]
        const index = !disabled && nearest.d < 12 ? nearest.index : -1
        drag.current = { x:e.clientX, y:e.clientY, index, point:trail.points[index] }
        if (index >= 0) onSelect(index)
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={e => {
        const d = drag.current
        if (!d) return
        const dx = e.clientX-d.x, dy = e.clientY-d.y
        if (d.index < 0) {
          d.x=e.clientX; d.y=e.clientY
          setView(v => ({ ...v, yaw: v.yaw-dx*.008, pitch: Math.max(-1.4,Math.min(1.4,v.pitch+dy*.008)) }))
        } else if (!disabled && d.point) {
          const point = new Vector3(...d.point).addScaledVector(right,dx/scale).addScaledVector(up,-dy/scale)
          onMove(d.index, point.toArray().map(n => Math.max(-16,Math.min(16,Math.round(n*100)/100))) as Point)
        }
      }}
      onLostPointerCapture={() => { drag.current = null }} />
    <button className="icon-button photon-fit" title="适配视图" onClick={() => setView(v => ({...v,...frame(trail.points),zoom:1}))}><Maximize size={15}/></button>
    <span className="photon-grid-label">网格 1 格</span>
  </div>
}
