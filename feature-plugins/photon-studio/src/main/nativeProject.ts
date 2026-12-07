import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { gzipSync, gunzipSync } from 'node:zlib'
import { Int, decode, encode, type Tag, type TagObject } from 'ftbq-nbt'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { maxPhotonProjectBytes, emitterNames, trackNames, clipTrackTypes, boundTrackTypes, type NativeOverview, type NativeParameter, type NativeTrack, type TagPath } from '../../../../src/shared/photonProject'
import defaults from './builtinDefaults.json'
import { photonPresets, type PhotonPreset } from '../../../../src/shared/photonProject'
import { presetLayers } from './presets'
import { beamObject } from './photon'
import type { ProjectInfo } from '../../../../src/shared/types'
import { bytesAt, digest, identifier, location, outputPath, playbackCommand, revisionAt, write } from './files'
import { TagIndex, encodeProjectTag, type Node, type Replacement } from './tagIndex'

const fxPath=['data','fx']
const dataPath=[...fxPath,'fxData']
const objectsPath=[...dataPath,'fxObjects']
const timelinePath=[...dataPath,'timeline']
const rootParent='_NULL_'
const uuidPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
type Input=Record<string,unknown>

function projectFile(value:unknown) {
  if(typeof value!=='string' || value.length>512 || !/\.fxproj$/i.test(value) ||
    value.split('/').some(part=>!part || part.startsWith('.') || /[<>:"\\|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error('请选择项目中的 .fxproj 相对路径')
  return value
}
function tagPath(value:unknown):TagPath {
  if(!Array.isArray(value) || value.length>65 || !value.every(k=>typeof k==='string' || (Number.isSafeInteger(k) && k>=0))) throw new Error('NBT 字段路径无效')
  return value
}
function displayName(value:unknown,fallback:string) {
  if(value===undefined) return fallback
  if(typeof value!=='string' || !value.trim() || value.length>128 || /[\x00-\x1f\ud800-\udfff]/u.test(value)) throw new Error('新对象名称需为 1 至 128 个可显示字符')
  return value.trim()
}
function integer(value:number) { return new Int(value) }
function builtin(section:'objects'|'tracks',type:string):TagObject {
  const table:Record<string,string>=defaults[section]
  if(!Object.hasOwn(table,type)) throw new Error('未知 Photon 类型')
  return decode(gunzipSync(Buffer.from(table[type],'base64'))).value as TagObject
}
function emitter(type:string,name:string,parent:string,resource:unknown):TagObject {
  const data=builtin('objects',type==='fx_instance'?'empty':type)
  data.name=name
  Object.assign(data.transform as TagObject,{id:randomUUID(),_parentId:parent})
  if(type==='fx_instance') {
    if(typeof resource!=='string' || !/^[a-z0-9_.-]+:[a-z0-9_./-]+$/.test(resource) || resource.split(/[:/]/).some(s=>!s||s==='.'||s==='..')) throw new Error('请输入有效的特效资源标识，例如 example:impact')
    data.fx=resource
    data.overrides={}
  }
  return {type,data}
}
function newProject(preset:unknown) {
  const fxObjects:TagObject[]=[]
  if(preset!==undefined) {
    if(typeof preset!=='string' || !Object.hasOwn(photonPresets,preset)) throw new Error('未知特效模板')
    for(const layer of presetLayers(preset as PhotonPreset)) {
      const group=emitter('empty',layer.name,rootParent,undefined)
      const parent=String(((group.data as TagObject).transform as TagObject).id)
      fxObjects.push(group,...layer.beams.map((segment,i)=>beamObject(layer.name+' '+(i+1),randomUUID(),parent,segment,layer.duration,layer.color)))
    }
  }
  return encode('',{meta:{name:'fx_project',suffix:'.fxproj',version:'5.0',version_num:integer(5)},data:{fx:{fxData:{fxObjects,timeline:{tracks:[],markers:[]}}}}})
}
async function getProject(project:ProjectInfo,file:string) {
  const bytes=await bytesAt(project.path,file,maxPhotonProjectBytes)
  if(!bytes) throw new Error('找不到特效工程')
  return parse(bytes)
}
function parse(bytes:Buffer) {
  const index=new TagIndex(bytes)
  if(index.value(index.at(['meta','name']))!=='fx_project' || index.at(objectsPath)?.type!==9) throw new Error('文件缺少 Photon FX 工程的元数据或对象列表')
  return index
}
function version(index:TagIndex) { return Number(index.value(index.at(['meta','version_num']))??1) }
function readSummary(index:TagIndex,file:string,parameterIndex?:number):NativeOverview {
  const objects=index.at(objectsPath)!.children!
  const val=(node:Node|undefined,key:string)=>index.value(index.child(node,key))
  const rows=objects.map((entry,i)=>{
    const data=index.child(entry,'data'), transform=index.child(data,'transform')
    const base=[...objectsPath,i,'data'], parameters:NativeParameter[]=[]
    function parameter(node:Node|undefined,path:TagPath,label:string,isColor=false) {
      if(!node) return
      if(node.type===10) {
        if(!['constant','color'].includes(String(val(node,'type')))) return
        node=index.child(index.child(node,'data'),'number');path=[...path,'data','number']
      }
      if(!node) return
      const field=index.field(node)
      if(field.value!==undefined) parameters.push({label,path:[...base,...path],type:field.type,value:field.value,color:isColor && field.type==='int'})
    }
    if(i===parameterIndex) {
      parameter(index.child(data,'name'),['name'],'名称')
      parameter(index.child(data,'fx'),['fx'],'引用特效')
      const config=index.child(data,'config')
      for(const [key,label] of Object.entries({duration:'持续时间',startDelay:'起始延迟',looping:'循环',width:'宽度',color:'颜色',startColor:'初始颜色',initialColor:'初始颜色',startLifetime:'粒子寿命',startSpeed:'初速度'}))
        parameter(index.child(config,key),['config',key],label,/color/i.test(key))
      for(const [axis,label] of ['X','Y','Z'].entries()) parameter(index.child(index.child(transform,'localPosition'),axis),['transform','localPosition',axis],'位置 '+label)
    }
    return {index:i,name:String(val(data,'name')||val(entry,'type')||'未命名'),type:String(val(entry,'type')??''),uuid:String(val(transform,'id')??''),parent:String(val(transform,'_parentId')??''),parameters}
  })
  const tracks:NativeTrack[]=[]
  function walkTracks(list:Node|undefined,path:TagPath,parent:string) {
    for(const [i,entry] of (list?.children??[]).entries()) {
      const data=index.child(entry,'data'), base=[...path,i,'data']
      const name=String(val(data,'name')||val(entry,'type')||'未命名')
      const clips=(index.child(data,'clips')?.children??[]).map((c,j)=>({path:[...base,'clips',j],start:Number(val(c,'start')??0),duration:Number(val(c,'duration')??0)}))
      const signals=(index.child(data,'signals')?.children??[]).map((s,j)=>({path:[...base,'signals',j],time:Number(val(s,'time')??0),name:String(val(s,'name')??'')}))
      tracks.push({name,type:String(val(entry,'type')??''),path:base,parent,clips,signals})
      walkTracks(index.child(data,'children'),[...base,'children'],name)
    }
  }
  walkTracks(index.at([...timelinePath,'tracks']),[...timelinePath,'tracks'],'')
  const references:NativeOverview['references']=[]
  const seen=new Set<string>()
  let referencesTruncated=false
  function walk(node:Node,path:TagPath) {
    if(node.type===8) {
      const text=String(index.value(node))
      const isPath=/^(?:[a-z0-9_.-]+:[a-z0-9_./-]+|(?:builtin|assets?)[:/].+)$/i.test(text)
      const key=String(node.key)
      if((isPath || /^(texture|sound|material|mesh|shader|assetPath|resourcePath)$/i.test(key)) && text && !seen.has(text)) {
        if(references.length>=256) { referencesTruncated=true;return }
        seen.add(text);references.push({value:text,path})
      }
    } else for(const child of node.children??[]) walk(child,[...path,child.key])
  }
  walk(index.at(['data'])!,['data'])
  if(rows.length>4096 || tracks.length>2048 || tracks.reduce((n,t)=>n+t.clips.length+t.signals.length,0)>8192) throw new Error('对象、轨道或时间线条目数量超出工作台范围')
  return {file,revision:digest(index.bytes),version:version(index),objects:rows,tracks,references,referencesTruncated,
    markerCount:index.at([...timelinePath,'markers'])?.count??0,sectionCount:index.at([...timelinePath,'sections'])?.count??0}
}
async function list(project:ProjectInfo) {
  const files:string[]=[]
  let dirs=0,truncated=false
  async function visit(relative:string,depth:number) {
    if(depth>12 || ++dirs>1024 || files.length>=1024) {truncated=true;return}
    const dir=await location(project.path,relative)
    const entries=await fs.readdir(dir,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e})
    for(const e of entries) {
      if(e.name.startsWith('.') || e.isSymbolicLink()) continue
      const next=relative+'/'+e.name
      if(e.isDirectory()) await visit(next,depth+1)
      else if(e.isFile() && /\.fxproj$/i.test(e.name)) files.push(next)
      if(files.length>=1024) { truncated=true;break }
    }
  }
  await visit('photon',0); await visit('ldlib2/projects',0)
  return {files:files.sort(),truncated,presets:photonPresets}
}
export async function nativeQuery(project:ProjectInfo,input:Input) {
  if(input.operation==='list') return list(project)
  const file=projectFile(input.file), index=await getProject(project,file)
  const revision=digest(index.bytes)
  if(input.operation==='overview') return readSummary(index,file)
  if(input.operation==='output') {
    const id=identifier(input.id), output=outputPath(project,id,'fx')
    return {file:output,revision:await revisionAt(project.path,output)}
  }
  if(input.operation!=='fields') throw new Error('未知工程查询')
  const path=tagPath(input.path), node=index.at(path)
  if(!node) throw new Error('字段已变化，请重新读取')
  const offset=Number(input.offset??0)
  if(!Number.isSafeInteger(offset) || offset<0) throw new Error('分页偏移无效')
  const fields=[]
  for(let i=offset;i<Math.min(node.count,offset+80);i++) fields.push(index.field(node.children?.[i]??index.child(node,i)!))
  const objectIndex=path.length===objectsPath.length+2 && objectsPath.every((k,i)=>path[i]===k) && path.at(-1)==='data' ? path.at(-2) : undefined
  const parameters=typeof objectIndex==='number' ? readSummary(index,file,objectIndex).objects[objectIndex]?.parameters : undefined
  return {file,revision,path,offset,total:node.count,fields,field:index.field(node),parameters}
}
export function mcpOverview(doc:NativeOverview,offset=0) {
  const limit=60
  return {...doc,objects:doc.objects.slice(offset,offset+limit),references:doc.references.slice(offset,offset+limit),
    tracks:doc.tracks.slice(offset,offset+limit).map(t=>({...t,clips:t.clips.slice(0,16),clipCount:t.clips.length,signals:t.signals.slice(0,16),signalCount:t.signals.length})),
    pagination:{offset,limit,objects:doc.objects.length,references:doc.references.length,tracks:doc.tracks.length}}
}
function insert(index:TagIndex,parent:Node,key:string,tag:Tag):Replacement {
  if(parent.type!==10 || index.child(parent,key)) throw new Error('目标字段已存在或类型不符')
  return {start:parent.end-1,end:parent.end-1,bytes:encodeProjectTag(key,tag)}
}
function removeEntry(index:TagIndex,input:Input) {
  const path=tagPath(input.path), overview=readSummary(index,'')
  const same=(p:TagPath)=>JSON.stringify(p)===JSON.stringify(path)
  const object=overview.objects.find(o=>same([...objectsPath,o.index,'data']))
  const track=overview.tracks.find(t=>same(t.path))
  if(!object && !track && !overview.tracks.some(t=>[...t.clips,...t.signals].some(c=>same(c.path)))) throw new Error('请选择对象、轨道、片段或信号')
  const elementPath=object||track?path.slice(0,-1):path
  const node=index.at(elementPath)!, list=index.at(elementPath.slice(0,-1))!
  const edits=index.remove(list,node)
  if(object && uuidPattern.test(object.uuid)) {
    const hex=object.uuid.replaceAll('-','')
    const target=Buffer.from(hex,'hex')
    const parent=overview.objects.find(o=>o.uuid===object.parent)
    const children=parent && index.at([...objectsPath,parent.index,'data','transform','_childrenId'])
    const backlink=children?.children?.find(c=>index.value(c)===object.uuid)
    if(children && backlink) edits.push(...index.remove(children,backlink))
    function referenced(n:Node):boolean {
      if(n===node || n===backlink) return false
      if(n.type===8 && index.value(n)===object!.uuid) return true
      if(n.type===11 && n.count===4 && index.bytes.subarray(n.start+4,n.end).equals(target)) return true
      return n.children?.some(referenced)??false
    }
    if(referenced(index.root)) throw new Error('该对象仍被子对象或轨道引用，请先处理引用')
  }
  return edits
}
function additions(index:TagIndex,input:Input) {
  if(input.operation==='addObject') {
    const type=String(input.type)
    if(!Object.hasOwn(emitterNames,type)) throw new Error('请选择支持的新对象类型')
    const parent=String(input.parent??rootParent)
    const owner=readSummary(index,'').objects.find(o=>o.uuid===parent)
    if(parent!==rootParent && parent!=='00000000-0000-0000-0000-000000000000' && !owner) throw new Error('父对象已变化')
    const object=emitter(type,displayName(input.name,emitterNames[type]),parent,input.resource)
    const edits=index.append(index.at(objectsPath)!,object)
    const children=owner && index.at([...objectsPath,owner.index,'data','transform','_childrenId'])
    if(children) edits.push(...index.append(children,((object.data as TagObject).transform as TagObject).id as string))
    return edits
  }
  const start=Number(input.start??0), duration=Number(input.duration??20)
  if(!Number.isFinite(start) || start<0 || !Number.isFinite(duration) || duration<=0 || start+duration>10000000) throw new Error('起始 tick 和持续时长无效')
  if(input.operation==='addClip' || input.operation==='addSignal') {
    const path=tagPath(input.path)
    const track=readSummary(index,'').tracks.find(t=>JSON.stringify(t.path)===JSON.stringify(path))
    if(!track) throw new Error('请选择一条时间线轨道')
    if(input.operation==='addSignal') {
      if(track.type!=='signal') throw new Error('请选择信号轨道')
      const signal={time:start,name:displayName(input.name,'impact'),data:{}}
      const list=index.at([...path,'signals'])
      return list?index.append(list,signal):[insert(index,index.at(path)!,'signals',[signal])]
    }
    if(Object.hasOwn(trackNames,track.type) && !clipTrackTypes.includes(track.type)) throw new Error('此轨道使用信号、子轨道或属性曲线')
    const clips=index.at([...path,'clips'])
    if(track.type!=='activator' && (clips?.count || !clipTrackTypes.includes(track.type))) {
      const source=index.child(clips,Number(input.templateIndex??0))
      if(!clips || !source || source.type!==10) throw new Error('请选择已有片段作为模板')
      // Copy the original native clip including its curves, resource bindings and extension fields.
      const draft=new TagIndex(Buffer.concat([Buffer.from([10,0,0]),index.bytes.subarray(source.start,source.end)]))
      const first=draft.child(draft.root,'start'),length=draft.child(draft.root,'duration')
      if(!first || !length) throw new Error('模板片段缺少时间字段')
      return index.appendPayload(clips,10,draft.apply([draft.replace(first,start),draft.replace(length,input.duration??draft.value(length))]).subarray(3))
    }
    const clip=(builtin('tracks',track.type).clips as TagObject[])[0]
    Object.assign(clip,{start,duration})
    if(track.type==='post_process') clip.effect=''
    if(track.type==='control') clip.clipTarget=targetId(index,input.target)
    return clips?index.append(clips,clip):[insert(index,index.at(path)!,'clips',[clip])]
  }
  if(input.operation!=='addTrack') throw new Error('未知工程编辑操作')
  const type=String(input.trackType??'activator'), data=builtin('tracks',type)
  data.name=displayName(input.name,trackNames[type])
  const first=(data.clips as TagObject[])[0]
  if(first) Object.assign(first,{start,duration})
  if(type==='post_process') first.effect=''
  if(type==='signal') (data.signals as TagObject[])[0].time=start
  if(boundTrackTypes.includes(type)) {
    const id=targetId(index,input.target)
    if(type==='control') first.clipTarget=id
    else data.target=id
  }
  const track={type,data}
  if(input.path!==undefined) {
    const path=tagPath(input.path)
    if(!readSummary(index,'').tracks.some(t=>t.type==='group' && JSON.stringify(t.path)===JSON.stringify(path))) throw new Error('请选择父轨道组')
    const list=index.at([...path,'children'])
    return list?index.append(list,track):[insert(index,index.at(path)!,'children',[track])]
  }
  const timeline=index.at(timelinePath), tracks=index.child(timeline,'tracks')
  if(!timeline) return [insert(index,index.at(dataPath)!,'timeline',{tracks:[track],markers:[]})]
  return tracks?index.append(tracks,track):[insert(index,timeline,'tracks',[track])]
}
function targetId(index:TagIndex,value:unknown) {
  const uuid=String(value)
  if(!uuidPattern.test(uuid) || !readSummary(index,'').objects.some(o=>o.uuid===uuid)) throw new Error('请选择带有有效 ID 的对象')
  const hex=uuid.replaceAll('-','')
  return Int32Array.from([0,8,16,24].map(i=>parseInt(hex.slice(i,i+8),16)))
}
export async function nativeEdit(project:ProjectInfo,input:Input) {
  const file=projectFile(input.file)
  if(input.preset!==undefined && input.operation!=='create') throw new Error('模板仅用于新建工程')
  return withProjectMutation(project.path,async()=>{
    if(input.operation==='create' || input.operation==='import') {
      let bytes:Buffer
      if(input.operation==='create') bytes=newProject(input.preset)
      else {
        if(typeof input.base64!=='string' || input.base64.length>Math.ceil(maxPhotonProjectBytes/3)*4) throw new Error('导入的工程超过 4 MiB')
        bytes=Buffer.from(input.base64,'base64')
        if(bytes.toString('base64')!==input.base64) throw new Error('工程编码不完整')
      }
      const overview=readSummary(parse(bytes),file)
      await write(project,file,bytes,null)
      return overview
    }
    const index=await getProject(project,file)
    if(digest(index.bytes)!==input.revision) throw new Error('工程已变化，请重新读取后再修改')
    if(version(index)!==5) throw new Error('此工程可浏览。请先用 Photon 将工程另存为格式版本 5')
    if(input.operation==='export') {
      if(project.loader!=='neoforge' || project.minecraftVersion!=='1.21.1') throw new Error('游戏资源导出目标为 NeoForge 1.21.1')
      const id=identifier(input.id), output=outputPath(project,id,'fx'), fx=index.at(fxPath)!
      if(fx.type!==10 || index.child(fx,'version')) throw new Error('FX 根节点格式异常')
      const resourceId=project.namespace+':'+id
      const instances=index.at(objectsPath)!.children!.filter(o=>index.value(index.child(o,'type'))==='fx_instance')
      if(instances.some(o=>index.value(index.child(index.child(o,'data'),'fx'))===resourceId)) throw new Error('特效实例引用了同名效果，请选择其他导出标识')
      const bytes=gzipSync(Buffer.concat([Buffer.from([10,0,0]),index.bytes.subarray(fx.start,fx.end-1),encode('version',integer(5)),Buffer.from([0])]))
      await write(project,output,bytes,input.outputRevision)
      return {file:output,revision:digest(bytes),resourceId,command:playbackCommand(resourceId)}
    }
    let edits:Replacement[]
    if(input.operation==='set') {
      if(!Array.isArray(input.changes) || !input.changes.length || input.changes.length>256) throw new Error('每批可修改 1 至 256 个字段')
      edits=input.changes.map(change=>{
        const path=tagPath(change.path), node=index.at(path)
        if(path[0]!=='data' || !node) throw new Error('请选择工程数据中现有的字段')
        if(path.includes('clips') && ((node.key==='start' && Number(change.value)<0) || (node.key==='duration' && Number(change.value)<=0))) throw new Error('片段起点须非负且持续时长须大于零')
        return index.replace(node,change.value)
      })
    } else edits=input.operation==='remove'?removeEntry(index,input):additions(index,input)
    const bytes=index.apply(edits), overview=readSummary(parse(bytes),file)
    await write(project,file,bytes,input.revision)
    return overview
  })
}
