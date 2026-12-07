import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Crosshair, Maximize2, RotateCcw } from 'lucide-react'
import { fittingViews, identity, isWearableSlot, limits, placementSlots, wearableSlots, slotNames, slotPose, type FittingView, type PlacementEdit, type PreviewSlot, type PlacementState, type Pose, type Triple } from '../placement'
import { createPlacementScene } from './placementScene'
import type { ItemAppearance } from './itemAppearance'
import './placement.css'

type Props = { projectPath: string; id: string; revision: number; appearance?: ItemAppearance; busy: boolean
  edit: PlacementEdit | null; onEdit: (edit: PlacementEdit | null) => void; children: ReactNode }

const fieldNames = { translation: '位置', rotation: '旋转', scale: '缩放' }

function AxisInput({axis,field,value,change}: {axis:string;field:keyof Pose;value:number;change:(value:number)=>void}) {
  const [text,setText] = useState(String(value))
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) setText(String(value)) }, [value])
  return <label>{axis}<input type="number" step={field === 'scale' ? .05 : field === 'rotation' ? 1 : .25}
    min={limits[field][0]} max={limits[field][1]} aria-label={axis + ' ' + fieldNames[field]} value={text}
    onFocus={() => { focused.current=true }} onBlur={() => { focused.current=false; setText(String(value)) }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
    onChange={e => { setText(e.target.value); const n=e.target.valueAsNumber
      if (Number.isFinite(n) && n>=limits[field][0] && n<=limits[field][1] && n!==value) change(n) }}/></label>
}

export default function PlacementPreview({ projectPath, id, revision, appearance, busy, edit, onEdit, children }: Props) {
  const [slot, setSlot] = useState<PreviewSlot | 'body'>('body')
  const [loaded, setLoaded] = useState<PlacementState & {skinDataUrl: string; key: string}>()
  const wearing = isWearableSlot(slot)
  const [view,setView] = useState<FittingView | 'free'>('oblique'), [guides,setGuides] = useState(false)
  const [error, setError] = useState(''), [renderError,setRenderError] = useState(''), [retry,setRetry] = useState(0)
  const [picking, setPicking] = useState(false), [hint, setHint] = useState('')
  const [field, setField] = useState<keyof Pose>('translation')
  const host = useRef<HTMLDivElement>(null), live = useRef<Awaited<ReturnType<typeof createPlacementScene>> | undefined>(undefined)
  const pointerDown = useRef<{x:number;y:number} | null>(null)
  const [ready,setReady] = useState(false)
  const group = slot === 'body' ? 'body' : wearing ? 'wearable' : 'display'
  const key = JSON.stringify([projectPath,id,revision,retry,group])
  const record = loaded?.key === key ? loaded : undefined
  const savedSlots = wearing ? record?.slots ?? {} : { ...appearance?.model?.display, ...record?.slots }
  const pose = slot === 'body' ? undefined : edit?.slots[slot] ?? slotPose(savedSlots, slot)
  const poseRef = useRef(pose); poseRef.current = pose
  useEffect(() => {
    if (group === 'body') return
    let active = true
    setError('')
    void window.modmind.featurePlugins.invoke('item-editor','query',{ operation: 'placement',id, ...(group === 'wearable' ? {slot:'back'} : {}) },projectPath)
      .then(data => { if (active) setLoaded({ ...(data as PlacementState & {skinDataUrl:string}), key }) }).catch(e => { if (active) setError(String(e.message || e)) })
    return () => { active = false }
  }, [projectPath,id,group,key])
  useEffect(() => {
    setPicking(false); setHint(''); setReady(false); setRenderError('')
    if (slot === 'body' || !appearance || !host.current || !record || !(appearance.model || appearance.dataUrl)) return
    let active = true
    void createPlacementScene(host.current, appearance, slot, record.skinDataUrl, () => { if (active && wearing) setView('free') }).then(scene => {
      if (!active) { scene.dispose(); return }
      live.current = scene; scene.update(poseRef.current!); setView('oblique'); setReady(true)
    }).catch(e => { if (active) setRenderError(String(e.message || e)) })
    return () => { active = false; live.current?.dispose(); live.current = undefined }
  }, [slot,appearance,record,retry])
  useEffect(() => { if (pose) live.current?.update(pose) }, [pose])
  useEffect(() => { if (ready) live.current?.setFittingAids(guides,picking) }, [guides,picking,ready])
  function change(value: Pose) {
    if (!record || !pose || slot === 'body' || busy) return
    const slots = { ...edit?.slots, [slot]: value }
    if (JSON.stringify(value) === JSON.stringify(slotPose(savedSlots, slot))) delete slots[slot]
    const changed = Object.keys(slots)
    if (!changed.length) { onEdit(null); return }
    // Keep the first-read baseline of each file when a draft contains both kinds of edit.
    const hadDisplayEdits = Object.keys(edit?.slots ?? {}).some(s => !isWearableSlot(s))
    const displayBaseline = hadDisplayEdits ? edit!.baseline : record.baseline
    const wearableBaseline = edit?.wearableBaseline ?? record.baseline
    onEdit({ baseline: changed.every(isWearableSlot) ? wearableBaseline : displayBaseline, slots,
      ...(changed.some(isWearableSlot) ? {wearableBaseline} : {}) })
  }
  const axes = ['X','Y','Z']
  const failure = error || renderError
  return <div className="ie-placement">
    <div className="ie-placement-toolbar">
      <select aria-label="预览场景" value={slot} onChange={e => setSlot(e.target.value as typeof slot)}>
        <option value="body">模型本体</option>{[...wearableSlots,...placementSlots].map(key => <option value={key} key={key}>{slotNames[key]}</option>)}
      </select>
      {wearing && <select aria-label="试戴视角" disabled={!ready} value={view} onChange={e => {
        const next = e.target.value as FittingView; live.current?.setView(next); setView(next)
      }}>{view === 'free' && <option value="free">自由视角</option>}{Object.entries(fittingViews).map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select>}
      {slot.startsWith('third') || slot.startsWith('first') || wearing ? <button type="button" className="secondary-button" disabled={!ready || busy} aria-pressed={picking} onClick={() => { setPicking(!picking); setHint('') }}><Crosshair size={14}/>{picking ? '取消选点' : wearing ? '贴合点' : '握这里'}</button> : null}
      {wearing && <label className="ie-fitting-guides" title="显示肩线、腰线和躯干挂点"><input type="checkbox" checked={guides} onChange={e => setGuides(e.target.checked)} />参考线</label>}
      {slot === 'gui' ? <button type="button" className="secondary-button" disabled={!ready || busy} onClick={() => { if (pose && live.current) change(live.current.fit(pose)) }}><Maximize2 size={14}/>居中放大</button> : null}
      {slot !== 'body' && <button type="button" className="icon-button" disabled={!ready} title="重置视角" aria-label="重置视角" onClick={() => { live.current?.reset(); setView('oblique') }}><RotateCcw size={14}/></button>}
    </div>
    <div className="ie-placement-stage">
      {slot === 'body' || !appearance?.model && !appearance?.dataUrl && !failure ? children : <>
        <div className={'ie-placement-canvas' + (picking ? ' picking' : '')} ref={host} aria-label="摆放场景预览"
          onPointerDown={e => { pointerDown.current = {x:e.clientX,y:e.clientY} }} onClick={e => {
          if (!picking || !pose || !live.current) return
          const start = pointerDown.current
          if (start && Math.hypot(e.clientX-start.x,e.clientY-start.y) > 4) return
          const translation = live.current.grip(e.clientX,e.clientY)
          if (!translation) { setHint('请点在模型上'); return }
          change({ ...pose, translation }); setPicking(false); setHint('')
        }} />
        {slot.startsWith('first') && ready ? <span className="ie-placement-cross" aria-hidden="true">+</span> : null}
        {picking ? <span role="status" className="ie-placement-hint">{hint || (wearing ? '点选模型上贴住躯干的位置' : '点选模型上的握点')}</span> : null}
        {failure ? <div className="ie-placement-status" role="status">{failure}<button type="button" onClick={() => setRetry(n => n+1)}>重试</button></div>
          : !ready ? <div role="status" className="ie-placement-status">正在载入场景…</div> : null}
      </>}
    </div>
    {slot !== 'body' && pose && record && !failure ? <fieldset className="ie-placement-fields" disabled={busy || !ready}>
      <select value={field} aria-label="调整项目" title={wearing ? '试戴参数随物品保存在项目中' : undefined} onChange={e => setField(e.target.value as keyof Pose)}><option value="translation">{wearing ? '试戴位置' : '位置'}</option><option value="rotation">旋转 °</option><option value="scale">缩放</option></select>
      {axes.map((axis,i) => <AxisInput key={[slot,field,axis].join(':')} axis={axis} field={field} value={pose[field][i]}
        change={n => { const v: Triple=[...pose[field]]; v[i]=n; change({ ...pose,[field]:v }) }}/>)}
      <button type="button" className="secondary-button" aria-label={'重置' + fieldNames[field]}
        title={'将当前场景的' + fieldNames[field] + '重置为 ' + identity[field].join('、')}
        disabled={pose[field].every((n, i) => n === identity[field][i])}
        onClick={() => change({ ...pose, [field]: [...identity[field]] })}>重置</button>
    </fieldset> : slot !== 'body' ? <div className="ie-placement-fields-placeholder" aria-hidden="true" /> : null}
  </div>
}
