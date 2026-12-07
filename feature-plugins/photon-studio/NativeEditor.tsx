import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, Download, FolderOpen, Layers, ListTree, Plus, RefreshCw, Save, Trash2 } from 'lucide-react'
import { useConfirmDialog, usePromptDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { FeaturePageContext } from '../sdk/renderer'
import { emitterNames, trackNames, boundTrackTypes, clipTrackTypes, maxPhotonProjectBytes, photonPresets, type PhotonPreset, type FieldsPage, type NativeObject, type NativeOverview, type NativeParameter, type TagPath } from '../../src/shared/photonProject'

type Selection={path:TagPath;label:string;object?:NativeObject;track?:number}
type Draft={path:TagPath;type:string;text:string}
const data=['data','fx','fxData']
const rootSelection:Selection={path:data,label:'工程数据'}
function objectSelection(o:NativeObject):Selection {return {path:[...data,'fxObjects',o.index,'data'],label:o.name,object:o}}
function label(path:TagPath) {return path.map(String).join(' › ')}
function tree(objects:NativeObject[]) {
  const byParent=new Map<string,NativeObject[]>(), uuids=new Set(objects.map(o=>o.uuid).filter(Boolean))
  for(const o of objects) {
    const parent=uuids.has(o.parent)?o.parent:''
    const group=byParent.get(parent)??[];group.push(o);byParent.set(parent,group)
  }
  const result:{o:NativeObject;depth:number}[]=[],seen=new Set<number>()
  function walk(start:NativeObject[],depth=0) {
    const queue=start.map(o=>({o,depth})).reverse()
    while(queue.length) {
      const entry=queue.pop()!
      if(seen.has(entry.o.index)) continue
      seen.add(entry.o.index);result.push(entry)
      if(entry.o.uuid) for(const child of [...byParent.get(entry.o.uuid)??[]].reverse()) queue.push({o:child,depth:entry.depth+1})
    }
  }
  walk(byParent.get('')??[]);for(const o of objects) if(!seen.has(o.index)) walk([o])
  return result
}
function friendlyError(e:unknown) {return e instanceof Error?e.message:String(e)}

export default function NativeEditor({context,onExport}: {context:FeaturePageContext;onExport:(command:string)=>void}) {
  const project=context.project!
  const [files,setFiles]=useState<string[]>([]),[doc,setDoc]=useState<NativeOverview|null>(null)
  const [selection,select]=useState<Selection>(rootSelection),[page,setPage]=useState<FieldsPage|null>(null),[offset,setOffset]=useState(0)
  const [drafts,setDrafts]=useState<Record<string,Draft>>({}),[filter,setFilter]=useState(''),[section,setSection]=useState<'objects'|'refs'>('objects')
  const [kind,setKind]=useState('particle_emitter'),[advanced,setAdvanced]=useState(false)
  const [trackKind,setTrackKind]=useState('activator')
  const boundObject=useRef('')
  const [busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[fieldError,setFieldError]=useState(''),[retry,setRetry]=useState(0)
  const picker=useRef<HTMLInputElement>(null),running=useRef(false)
  const {confirm,dialog}=useConfirmDialog(),{prompt,dialog:promptDialog}=usePromptDialog()
  const invoke=useCallback(<T,>(action:string,input:Record<string,unknown>)=>window.modmind.featurePlugins.invoke('photon-studio',action,{...input,projectPath:project.path}) as Promise<T>,[project.path])
  const query=<T,>(input:Record<string,unknown>)=>invoke<T>('projectQuery',input)
  const edit=<T,>(input:Record<string,unknown>)=>invoke<T>('projectEdit',input)
  const dirty=Object.keys(drafts).length>0, locked=busy||context.projectBusy, canEdit=!!doc && doc.version===5 && !locked
  const ordered=useMemo(()=>tree(doc?.objects??[]),[doc])
  function choose(s:Selection) {if(s.object) boundObject.current=s.object.uuid;select(s);setOffset(0);setAdvanced(false)}
  function load(d:NativeOverview) {
    boundObject.current=''
    setDoc(d);setDrafts({});setFieldError('');setFiles(old=>[...new Set([...old,d.file])].sort())
    choose(d.objects[0]?objectSelection(d.objects[0]):rootSelection)
  }
  async function run(fn:()=>Promise<void>) {
    if(running.current) return
    running.current=true;setBusy(true);setError('');setMessage('')
    try {await fn()}catch(e){setError(friendlyError(e))}finally{running.current=false;setBusy(false)}
  }
  async function discard() {return !dirty || await confirm({title:'放弃未保存的字段修改？',message:doc?.file??'',confirmLabel:'放弃修改'})}
  async function refresh(preferred?:string) {
    const inv=await query<{files:string[];truncated:boolean}>({operation:'list'})
    setFiles(inv.files)
    const file=preferred??inv.files[0]
    if(file) load(await query({operation:'overview',file}))
    if(inv.truncated) setMessage('目录较大，可从文件选择器打开其余工程')
  }
  useEffect(()=>{void run(()=>refresh())},[project.path])
  useEffect(()=>{
    let live=true
    setPage(null);setFieldError('')
    if(doc) void invoke<FieldsPage>('projectQuery',{operation:'fields',file:doc.file,path:selection.path,offset}).then(p=>{
      if(!live) return
      if(p.revision!==doc.revision) throw new Error('工程已在其他地方更新，请重新读取')
      setPage(p)
    }).catch(e=>{if(live) setFieldError(friendlyError(e))})
    return ()=>{live=false}
  },[doc,selection,offset,invoke,retry])
  useEffect(()=>window.modmind.featurePlugins.onEvent('photon-studio','projectChanged',value=>{
    const event=value as {projectPath:string;file:string}
    if(event.projectPath!==project.path) return
    setFiles(old=>[...new Set([...old,event.file])].sort())
    if((!doc || event.file===doc.file) && !dirty && !running.current) void run(()=>refresh(event.file))
    else if(doc?.file===event.file) setError('工作台已修改当前工程。你的草稿仍在，可重新读取项目版本。')
  }),[project.path,doc,dirty])
  function stage(path:TagPath,type:string,text:string,original:string|number) {
    const key=JSON.stringify(path)
    setDrafts(previous=>{const next={...previous};if(text===String(original)) delete next[key];else next[key]={path,type,text};return next})
    setMessage('')
  }
  async function save() {
    if(!doc) throw new Error('请先打开工程')
    if(!dirty) return doc
    const changes=Object.values(drafts).map(d=>{
      if(d.type==='string' || d.type==='long') return {path:d.path,value:d.text}
      if(!d.text.trim() || !Number.isFinite(Number(d.text))) throw new Error(label(d.path)+' 需要有效数值')
      return {path:d.path,value:Number(d.text)}
    })
    const next=await edit<NativeOverview>({operation:'set',file:doc.file,revision:doc.revision,changes})
    setDoc(next);setDrafts({});context.filesChanged();return next
  }
  async function add(operation:'addObject'|'addTrack'|'addClip'|'addSignal',args:Record<string,unknown>) {
    const base=await save()
    const next=await edit<NativeOverview>({operation,file:base.file,revision:base.revision,...args})
    setDoc(next);context.filesChanged()
    if(operation==='addObject') {choose(objectSelection(next.objects.at(-1)!));setSection('objects');setFilter('')}
    else {
      const i=operation==='addTrack'?next.tracks.findIndex(t=>!base.tracks.some(old=>JSON.stringify(old.path)===JSON.stringify(t.path))):selection.track!
      const t=next.tracks[i],item=t.signals.at(-1)??t.clips.at(-1)
      choose({path:item?.path??t.path,label:t.name,track:i})
    }
    setMessage('已保存')
  }
  async function exportFx() {
    const base=await save()
    const id=await prompt({title:'导出游戏资源',inputLabel:'资源标识',value:base.file.split('/').pop()!.replace(/\.fxproj$/i,'').replace(/[^a-z0-9_-]/g,'_'),confirmLabel:'导出'})
    if(!id) return
    const out=await query<{file:string;revision:string|null}>({operation:'output',file:base.file,id})
    if(out.revision && !await confirm({title:'替换已有游戏资源？',message:out.file,confirmLabel:'替换'})) return
    const result=await edit<{file:string;command:string}>({operation:'export',file:base.file,revision:base.revision,id,outputRevision:out.revision})
    context.filesChanged();onExport(result.command);setMessage('已导出 '+result.file)
  }
  async function remove() {
    if(!doc || !await confirm({title:'移除'+selection.label+'？',message:'移除选中的对象、轨道或片段，并保存当前修改。',tone:'danger',confirmLabel:'移除'})) return
    const base=await save()
    const next=await edit<NativeOverview>({operation:'remove',file:base.file,revision:base.revision,path:selection.path})
    load(next);context.filesChanged();setMessage('已移除')
  }
  async function create(file?:File,preset?:PhotonPreset) {
    if(!await discard()) return
    if(file && file.size>maxPhotonProjectBytes) throw new Error('请选择 4 MiB 内的 .fxproj 文件')
    const name=await prompt({title:file?'导入工程副本':preset?'新建'+photonPresets[preset]:'新建特效工程',inputLabel:'工程文件名',value:file?.name??(preset??'effect')+'.fxproj',confirmLabel:file?'导入':'新建'})
    if(!name) return
    if(name.includes('/') || name.includes('\\')) throw new Error('请输入文件名')
    const dest='photon/'+(/\.fxproj$/i.test(name)?name:name+'.fxproj')
    let base64:string|undefined
    if(file) base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=()=>reject(new Error('文件读取失败'));reader.readAsDataURL(file)})
    const next=await edit<NativeOverview>({operation:file?'import':'create',file:dest,...(file?{base64}:{}),...(preset?{preset}:{})})
    load(next);context.filesChanged();setMessage(file?'已导入副本 '+dest:'已创建 '+dest)
  }
  function input(p:NativeParameter) {
    const key=JSON.stringify(p.path), text=drafts[key]?.text??String(p.value)
    const arg=(text:string)=>stage(p.path,p.type,text,p.value)
    if(p.color) {
      const value=Number(text)>>>0,rgb=(value&0xffffff).toString(16).padStart(6,'0')
      return <label key={key}>{p.label}<input type="color" value={'#'+rgb} onChange={e=>arg(String((value&0xff000000)|parseInt(e.target.value.slice(1),16)))}/></label>
    }
    if(p.label==='循环') return <label key={key}>{p.label}<input type="checkbox" checked={Number(text)!==0} onChange={e=>arg(e.target.checked?'1':'0')}/></label>
    return <label key={key}>{p.label}<input type={['string','long'].includes(p.type)?'text':'number'} step="any" value={text} onChange={e=>arg(e.target.value)}/></label>
  }
  const selected=doc?.objects.find(o=>o.index===selection.object?.index)
  const currentTrack=selection.track===undefined?undefined:doc?.tracks[selection.track]
  const binding=doc?.objects.find(o=>o.uuid && o.uuid===boundObject.current)
  const totalTicks=Math.max(1,...(doc?.tracks??[]).flatMap(t=>[...t.clips.map(c=>c.start+c.duration),...t.signals.map(s=>s.time)]).filter(Number.isFinite))
  return <section className="photon-editor photon-native" aria-label="特效工程">
    {dialog}{promptDialog}<input ref={picker} hidden type="file" accept=".fxproj" aria-label="选择 Photon 工程文件" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file) void run(()=>create(file))}}/>
    <header className="photon-bar">
      <select aria-label="打开特效工程" disabled={busy} value={doc?.file??''} onChange={async e=>{const file=e.target.value;if(await discard()) void run(()=>refresh(file))}}>
        {!doc && <option value="">选择工程</option>}{files.map(f=><option key={f} value={f}>{f}</option>)}
      </select>
      <select aria-label="新建特效工程" value="" disabled={locked} onChange={e=>{
        const key=e.target.value
        if(key) void run(()=>create(undefined,key==='empty'?undefined:key as PhotonPreset))
      }}>
        <option value="" disabled>新建工程…</option><option value="empty">空白工程</option>
        {Object.entries(photonPresets).map(([id,label])=><option key={id} value={id}>{label}</option>)}
      </select>
      <button className="secondary-button compact" disabled={locked} onClick={()=>picker.current?.click()}><FolderOpen size={15}/>导入工程</button>
      <button className="icon-button" title="重新读取工程" disabled={busy} onClick={async()=>{if(await discard()) void run(()=>refresh(doc?.file))}}><RefreshCw size={15}/></button>
      <span className="photon-spacer"/>
      <button className="secondary-button compact" disabled={!canEdit||!dirty} onClick={()=>void run(async()=>{await save();setMessage('已保存 '+doc!.file)})}><Save size={15}/>保存修改</button>
      <button className="primary-button compact" title="导出 NeoForge 1.21.1 游戏资源" disabled={!canEdit||project.loader!=='neoforge'||project.minecraftVersion!=='1.21.1'} onClick={()=>void run(exportFx)}><Download size={15}/>导出 .fx</button>
    </header>
    {!doc?<div className="photon-empty"><Layers size={30}/><span>{busy?'正在读取特效工程…':'打开已有 .fxproj，或新建一个特效工程。'}</span><button className="secondary-button" disabled={locked} onClick={()=>void run(()=>create())}>新建工程</button></div>:<div className="photon-native-body">
      <aside className="photon-hierarchy">
        <div className="photon-switch">{(['objects','refs'] as const).map(s=><button key={s} aria-pressed={section===s} onClick={()=>setSection(s)}>{s==='objects'?'对象树':'资源引用'}</button>)}</div>
        <input type="search" placeholder="筛选名称" aria-label="筛选名称" value={filter} onChange={e=>setFilter(e.target.value)}/>
        <div className="photon-tree-list">{section==='objects'?ordered.filter(({o})=>(o.name+' '+o.type+' '+(emitterNames[o.type]??'')).toLowerCase().includes(filter.toLowerCase())).map(({o,depth})=><button key={o.index} aria-pressed={selected?.index===o.index} style={{paddingLeft:8+Math.min(6,depth)*12}} onClick={()=>choose(objectSelection(o))}><Layers size={13}/><span>{o.name}</span><small>{emitterNames[o.type]??o.type}</small></button>):
          doc.references.filter(r=>r.value.includes(filter)).map(r=><button key={r.value} title={label(r.path)} onClick={()=>{choose({path:r.path.slice(0,-1),label:r.value});setAdvanced(true)}}><span>{r.value}</span></button>)}
          {section==='refs'&&!doc.references.length&&<p>未识别到显式资源引用</p>}{section==='refs'&&doc.referencesTruncated&&<p>显示前 256 项</p>}
        </div>
        <div className="photon-add"><select aria-label="新对象类型" value={kind} onChange={e=>setKind(e.target.value)}>{Object.entries(emitterNames).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <button className="icon-button" title="添加对象" disabled={!canEdit} onClick={()=>void run(async()=>{
            const name=await prompt({title:'添加'+emitterNames[kind],inputLabel:'对象名称',value:emitterNames[kind],message:selected?'父对象 '+selected.name:'添加到工程根目录',confirmLabel:kind==='fx_instance'?'下一步':'添加'})
            if(!name) return
            const resource=kind==='fx_instance'?await prompt({title:'引用特效',inputLabel:'特效资源标识',value:project.namespace+':impact',confirmLabel:'添加'}):undefined
            if(kind!=='fx_instance'||resource) await add('addObject',{type:kind,name,parent:selected?.uuid||undefined,resource})
          })}><Plus size={16}/></button>
          <button className="icon-button" title="选择工程根目录" onClick={()=>choose(rootSelection)}><ListTree size={15}/></button>
        </div>
      </aside>
      <div className="photon-details">
        <header><h3>{selected?.name??selection.label}</h3>{selected&&<span>{emitterNames[selected.type]??selected.type}</span>}<span className="photon-spacer"/><button className="secondary-button compact" onClick={()=>{choose({path:['data'],label:'工程数据'});setAdvanced(true)}}>浏览工程字段</button>
          {(selected||selection.track!==undefined)&&<button className="icon-button" title="移除选中项" disabled={!canEdit} onClick={()=>void run(remove)}><Trash2 size={14}/></button>}
        </header>
        <div className="photon-detail-scroll">{fieldError?<p role="alert">{fieldError} <button onClick={()=>setRetry(n=>n+1)}>重试</button></p>:!page?<p>正在读取字段…</p>:<>
          {!!page.parameters?.length&&!advanced?<><fieldset className="photon-fields" disabled={!canEdit}>{page.parameters.map(input)}</fieldset><button className="text-button" onClick={()=>setAdvanced(true)}>查看所有字段 <ChevronRight size={13}/></button></>:<>
            <div className="photon-crumbs"><button onClick={()=>{choose({path:['data'],label:'工程数据'});setAdvanced(true)}}>工程</button>{selection.path.slice(1).map((k,i)=><button key={i} title={String(k)} onClick={()=>{choose({path:selection.path.slice(0,i+2),label:String(k)});setAdvanced(true)}}>› {String(k)}</button>)}</div>
            <fieldset className="photon-fields" disabled={locked}>{page.fields.map(f=>{const path=[...selection.path,f.key];return f.editable&&f.value!==undefined?<fieldset key={String(f.key)} disabled={!canEdit}>{input({label:({start:'起始 tick',duration:'持续 tick',speed:'速度',mute:'静音',name:'名称'} as Record<string,string>)[String(f.key)]??String(f.key),path,type:f.type,value:f.value})}</fieldset>:
              <button key={String(f.key)} className="photon-group" onClick={()=>{choose({path,label:String(f.key)});setAdvanced(true)}}>{String(f.key)} <span>{f.count} <ChevronRight size={12}/></span></button>})}</fieldset>
            {page.total>80&&<div className="photon-pages"><button disabled={!offset} onClick={()=>setOffset(n=>Math.max(0,n-80))}>上一页</button><span>{offset+1}–{Math.min(offset+80,page.total)} / {page.total}</span><button disabled={offset+80>=page.total} onClick={()=>setOffset(n=>n+80)}>下一页</button></div>}
          </>}
        </>}</div>
        <div className="photon-trackhead"><h3>时间线</h3><span>{doc.tracks.length} 轨 · {totalTicks} tick</span><span className="photon-spacer"/>
          <select aria-label="新轨道类型" value={trackKind} onChange={e=>setTrackKind(e.target.value)}>{Object.entries(trackNames).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <button className="secondary-button compact" title={boundTrackTypes.includes(trackKind)?'绑定对象 · '+(binding?.name??'请先选择对象'):trackNames[trackKind]} disabled={!canEdit||(boundTrackTypes.includes(trackKind)&&!binding)} onClick={()=>void run(()=>add('addTrack',{trackType:trackKind,target:binding?.uuid,path:currentTrack?.type==='group'?currentTrack.path:undefined,name:trackNames[trackKind]}))}>添加轨道</button>
          <button className="icon-button" title={currentTrack?.type==='signal'?'添加信号':'追加片段'} disabled={!canEdit||!currentTrack||(currentTrack.type!=='signal'&&!clipTrackTypes.includes(currentTrack.type)&&!currentTrack.clips.length)||(currentTrack.type==='control'&&!currentTrack.clips.length&&!binding)} onClick={()=>void run(async()=>{
            const track=currentTrack!
            if(track.type==='signal') {
              const name=await prompt({title:'添加信号',inputLabel:'信号名称',value:'impact',confirmLabel:'添加'})
              if(name) await add('addSignal',{path:track.path,name,start:Math.max(0,...track.signals.map(s=>s.time+1))})
              return
            }
            const templateIndex=Math.max(0,track.clips.findIndex(c=>JSON.stringify(c.path)===JSON.stringify(selection.path)))
            await add('addClip',{path:track.path,target:binding?.uuid,templateIndex,start:Math.max(0,...track.clips.map(c=>c.start+c.duration))})
          })}><Plus size={15}/></button>
        </div>
        <div className="photon-tracks">{!doc.tracks.length?<p>选择轨道类型，添加第一条轨道。</p>:doc.tracks.map((t,i)=><div className="photon-track" key={JSON.stringify(t.path)}>
          <button title={[t.parent,trackNames[t.type]??t.type,t.name].filter(Boolean).join(' / ')} onClick={()=>choose({path:t.path,label:t.name,track:i})}>{t.name}</button>
          <div>{t.clips.map((c,j)=><button key={j} title={t.name+' · '+c.start+'–'+(c.start+c.duration)+' tick'} style={{left:Math.min(99,100*c.start/totalTicks)+'%',width:Math.min(100,100*c.duration/totalTicks)+'%'}} onClick={()=>choose({path:c.path,label:t.name+' · 片段 '+(j+1),track:i})}>{c.start}–{c.start+c.duration}</button>)}{t.signals.map((s,j)=><button key={'s'+j} title={s.name+' · '+s.time+' tick'} style={{left:Math.min(95,100*s.time/totalTicks)+'%'}} onClick={()=>choose({path:s.path,label:s.name,track:i})}>◆</button>)}</div>
        </div>)}</div>
      </div>
    </div>}
    <footer role={error?'alert':'status'} className={error?'photon-error':''}>{error||(busy?'正在处理工程…':dirty?'有未保存修改':message||doc?.file||'')}{doc&&doc.version!==5&&<span>格式版本 {doc.version} · 只读</span>}</footer>
  </section>
}
