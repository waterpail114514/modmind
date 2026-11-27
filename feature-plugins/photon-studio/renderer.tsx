import { useEffect, useRef, useState } from 'react'
import { Download, Minus, Pause, Play, Plus, RefreshCw, Save, Spline } from 'lucide-react'
import { javaMod, registerFeature, type FeaturePageContext } from '../sdk/renderer'
import { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import { defaultTrail, type OutputFormat, type Point, type Trail, type TrailFile } from '../../src/shared/photonTrail'
import TrailViewport from './TrailViewport'
import './studio.css'
import NativeEditor from './NativeEditor'
import WorkspaceTabs from '../../src/renderer/src/components/WorkspaceTabs'
import BackgroundGamePanel from '../testing/components/BackgroundGamePanel'

type Inventory = { ids: string[]; runtimeCompatible: boolean }
const template = defaultTrail()

function NumberField({ label, value, min, max, step, change }: {
  label: string; value: number; min: number; max: number; step: number; change: (n:number) => void
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => { setText(String(value)) }, [value])
  return <label>{label}<input type="number" min={min} max={max} step={step} value={text}
    onChange={e => {
      setText(e.target.value)
      const n = e.target.valueAsNumber
      if (e.target.value !== '' && Number.isFinite(n) && n >= min && n <= max && (step !== 1 || Number.isInteger(n))) change(n)
    }} onBlur={() => setText(String(value))}/></label>
}

function Editor({ context,onExport }: {context: FeaturePageContext;onExport:(command:string)=>void}) {
  const projectPath = context.project!.path
  const [ids,setIds] = useState<string[]>([]), [id,setId] = useState('slash')
  const [saved,setSaved] = useState<TrailFile|null>(null), [trail,setTrail] = useState<Trail>(template)
  const [format,setFormat] = useState<OutputFormat>('fxproj'), [compatible,setCompatible] = useState(false)
  const [selected,setSelected] = useState(0), [tick,setTick] = useState(8), [playing,setPlaying] = useState(false)
  const [loadKey,setLoadKey] = useState(0), [busy,setBusy] = useState(true), [error,setError] = useState(''), [status,setStatus] = useState('')
  const {confirm,dialog} = useConfirmDialog()
  const active = useRef(true)
  const dirty = JSON.stringify(trail) !== JSON.stringify(saved?.trail ?? template) || (!saved && id !== 'slash')
  const end = trail.duration + trail.persistence - 1
  const locked = busy || context.projectBusy
  const invoke = <T,>(action: string, input: Record<string,unknown>) => window.modmind.featurePlugins.invoke('photon-studio',action,{...input, projectPath}) as Promise<T>
  function show(doc: TrailFile|null, name = 'slash') {
    setSaved(doc); setTrail(doc?.trail ?? template); setId(doc?.id ?? name); setSelected(0)
    setPlaying(false); setTick(Math.floor((doc?.trail ?? template).duration * .7)); setLoadKey(k => k+1)
  }
  async function run(operation: () => Promise<void>) {
    setBusy(true); setError(''); setStatus('')
    try { await operation() }
    catch (err) { if (active.current) setError(err instanceof Error ? err.message : String(err)) }
    finally { if (active.current) setBusy(false) }
  }
  async function refresh(preferred?: string) {
    const inventory = await invoke<Inventory>('query',{operation:'list'})
    const name = preferred && inventory.ids.includes(preferred) ? preferred : inventory.ids[0]
    const doc = name ? await invoke<TrailFile>('query',{operation:'read',id:name}) : null
    if (!active.current) return
    setIds(inventory.ids); setCompatible(inventory.runtimeCompatible); show(doc)
  }
  useEffect(() => {
    active.current = true; void run(() => refresh())
    return () => { active.current = false }
  }, [projectPath])
  useEffect(() => window.modmind.featurePlugins.onEvent('photon-studio','saved',value => {
    const update = value as { projectPath: string; document: TrailFile }
    if (update.projectPath !== projectPath) return
    const doc = update.document
    setIds(list => [...new Set([...list,doc.id])].sort())
    if (!busy && !dirty && (id === doc.id || (!saved && ids.length === 0))) {
      show(doc); setError(''); setStatus('工作台已更新 ' + doc.id)
    } else if (id === doc.id && dirty) {
      setError('工作台已更新此刀轨。当前修改仍在，可重新读取项目版本。')
    } else if (id === doc.id) {
      setStatus('工作台已更新此刀轨，可重新读取查看')
    }
  }), [projectPath, id, saved, ids.length, dirty, busy])
  useEffect(() => {
    if (!playing || !context.visible) return
    let handle = 0
    const started = performance.now()
    function frame(now:number) {
      const next = Math.floor((now-started)/50)
      setTick(Math.min(next,end))
      if (next >= end) setPlaying(false)
      else handle = requestAnimationFrame(frame)
    }
    handle = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(handle)
  }, [playing, end, context.visible])
  async function discard() {
    return !dirty || await confirm({title:'放弃当前刀轨修改？',message:'当前编辑内容尚未保存。',confirmLabel:'放弃修改'})
  }
  async function save() {
    const doc = await invoke<TrailFile>('save',{id,trail,revision:saved?.revision ?? null})
    setSaved(doc); setTrail(doc.trail); setIds(list => [...new Set([...list,id])].sort()); context.filesChanged()
    return doc
  }
  function move(index:number, point:Point) { setTrail(t => ({...t,points:t.points.map((p,i) => i === index ? point : p)})) }
  function addPoint() {
    const i = Math.min(selected,trail.points.length-2)
    const a = trail.points[i], b = trail.points[i+1]
    const p = a.map((n,j) => (n+b[j])/2) as Point
    setTrail(t => ({...t,points:[...t.points.slice(0,i+1),p,...t.points.slice(i+1)]})); setSelected(i+1)
  }
  return <section className="photon-editor" aria-label="特效">
    {dialog}
    <header className="photon-bar">
      <select aria-label="打开刀轨" value={saved?.id ?? ''} disabled={busy} onChange={async e => {
        const next = e.target.value
        if (await discard()) void run(() => refresh(next))
      }}>
        {!saved && <option value="">新刀轨</option>}{ids.map(name => <option key={name}>{name}</option>)}
      </select>
      <button className="icon-button" title="新建刀轨" disabled={locked} onClick={async () => {
        if (!await discard()) return
        let suffix = 1, name = 'slash'
        while (ids.includes(name)) name = 'slash_' + ++suffix
        show(null,name); setError(''); setStatus('')
      }}><Plus size={16}/></button>
      <button className="icon-button" title="从项目重新读取" disabled={busy} onClick={async () => { if (await discard()) void run(() => refresh(id)) }}><RefreshCw size={15}/></button>
      <span className="photon-spacer"/>
      <button className="secondary-button compact" disabled={locked} onClick={() => void run(async () => { await save(); setStatus('已保存 ' + id) })}><Save size={15}/>保存</button>
      <select aria-label="导出格式" disabled={locked} value={format} onChange={e => setFormat(e.target.value as OutputFormat)}>
        <option value="fxproj">编辑工程 .fxproj</option><option disabled={!compatible} value="fx">游戏资源 .fx</option>
      </select>
      <button className="primary-button compact" disabled={locked} onClick={() => void run(async () => {
        const doc = !saved || dirty ? await save() : saved
        if (doc.outputs[format] && !await confirm({title:'替换已有导出？',message:id + '.' + format,confirmLabel:'替换导出'})) return
        const result = await invoke<{file:string;revision:string;command?:string}>('export',{id,format,revision:doc.revision,outputRevision:doc.outputs[format]})
        if(result.command) onExport(result.command)
        setSaved({...doc,outputs:{...doc.outputs,[format]:result.revision}}); context.filesChanged(); setStatus('已导出 ' + result.file)
      })}><Download size={15}/>导出</button>
    </header>
    <div className="photon-body">
      <div className="photon-stage">
        <TrailViewport key={loadKey} trail={trail} selected={selected} tick={Math.min(tick,end)} onSelect={setSelected} onMove={move} disabled={locked} dark={context.darkMode}/>
        <div className="photon-timeline">
          <button className="icon-button" title={playing ? '暂停' : '播放刀轨'} onClick={() => { if (!playing) setTick(0); setPlaying(!playing) }}>{playing ? <Pause size={16}/> : <Play size={16}/>}</button>
          <input type="range" aria-label="时间线" min={0} max={end} value={Math.min(tick,end)} onChange={e => {setPlaying(false);setTick(Number(e.target.value))}}/>
          <output>{Math.min(tick,end)} / {end} tick</output>
        </div>
      </div>
      <fieldset className="photon-inspector" disabled={locked}>
        <label>刀轨标识<input value={id} disabled={!!saved} onChange={e => setId(e.target.value)} maxLength={48}/></label>
        <div className="photon-heading"><h3>控制点</h3>
          <button className="icon-button" title="插入控制点" disabled={trail.points.length >= 16} onClick={addPoint}><Plus size={14}/></button>
          <button className="icon-button" title="移除控制点" disabled={trail.points.length <= 2} onClick={() => {
            setTrail({...trail,points:trail.points.filter((_,i) => i !== selected)});setSelected(Math.max(0,selected-1))
          }}><Minus size={14}/></button>
        </div>
        <div className="photon-points">{trail.points.map((_,i) => <button key={i} aria-label={'控制点 '+(i+1)} aria-pressed={i===selected} onClick={() => setSelected(i)}>{i+1}</button>)}</div>
        <div className="photon-axes">{['X','Y','Z'].map((axis,i) => <NumberField key={axis} label={axis} value={trail.points[selected][i]} min={-16} max={16} step={.01} change={n => { const p:Point=[...trail.points[selected]];p[i]=n;move(selected,p) }}/>)}</div>
        <h3>外观</h3>
        <label className="photon-color">颜色<input type="color" value={trail.color} onChange={e => setTrail({...trail,color:e.target.value})}/></label>
        <div className="photon-pair">{([['startWidth','起始宽度'],['endWidth','末端宽度']] as const).map(([key,label]) => <NumberField key={key} label={label} value={trail[key]} min={.01} max={2} step={.01} change={n => setTrail({...trail,[key]:n})}/>)}</div>
        <h3>时间 · tick</h3>
        <div className="photon-pair">{([['duration','挥动',2,200],['persistence','残留',1,80]] as const).map(([key,label,min,max]) => <NumberField key={key} label={label} value={trail[key]} min={min} max={max} step={1} change={n => setTrail({...trail,[key]:n})}/>)}</div>
      </fieldset>
    </div>
    <footer role={error ? 'alert' : 'status'} className={error ? 'photon-error' : ''}>{error || (busy ? '正在读取或写入…' : dirty ? '有未保存修改' : status || (saved ? '已保存' : '尚未保存'))}<span>{!compatible && !busy ? '游戏资源导出需要 NeoForge 1.21.1' : ''}</span></footer>
  </section>
}

function Workspace({context}:{context:FeaturePageContext}) {
  const [command,setCommand]=useState('')
  return <WorkspaceTabs label="特效制作" sections={[
    {id:'project',label:'特效工程',render:()=> <NativeEditor context={context} onExport={setCommand}/>},
    {id:'trail',label:'刀轨',render:active=> <Editor context={{...context,visible:active && context.visible}} onExport={setCommand}/>},
    {id:'game',label:'实机预览',render:active=> active && context.visible ? context.hasPage('minecraft') ?
      <div className="photon-game"><p>{command && <>最近导出 <code>{command.split(' ')[2]}</code>。 </>}进入已加载 Photon、LDLib2 和项目资源的单人世界后，可播放特效或打开原生编辑器。</p><BackgroundGamePanel project={context.project!} photon={{effectCommand:command}}/></div> :
      <div className="photon-empty"><span>实机预览需要「游戏测试」功能。</span><button className="secondary-button" onClick={()=>context.navigate('features')}>打开功能页</button></div> : null}
  ]}/>
}
registerFeature('photon-studio',{apiVersion:2,pages:[{id:'photon-studio',label:'特效',group:'资源',icon:Spline,order:32,scope:'project',supports:javaMod,component:context => context.project ? <Workspace key={context.project.path} context={context}/> : null}]})
