import { expect, it } from 'vitest'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { Byte, Int, decode, encode } from 'ftbq-nbt'
import { FeaturePluginService, prepareFeaturePlugin } from './featurePluginService'
import { ModMindBridge, type ExternalAgentBridgeHandlers } from './externalAgents'
import * as projectMutation from './projectMutation'
import type { ProjectInfo } from '../shared/types'
import type { FeaturePluginInvocationContext, FeaturePluginSurface } from '../shared/featurePlugins'

it('edits and exports the same timed Photon beams over workbench MCP with revision and project guards', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'photon-mcp-'))
  const project: ProjectInfo = { path: root, name: 'Photon QA', kind:'mod', namespace:'photonlab', loader:'neoforge', minecraftVersion:'1.21.1', createdAt:'' }
  const updated: unknown[] = []
  const manager = new FeaturePluginService(path.join(root,'features'),{
    requireFrom:path.resolve('package.json'), capabilities:{runtime:{projectMutation}},
    options:() => ({host:{requireProject:() => project,assertProjectMutationAllowed:() => {}}}),
    changed:() => {}, event:(_id,name,value) => { if (name === 'saved') updated.push(value) },
    busy:() => false,projectRoot:() => project.path, project:() => project
  })
  const handlers = { projectInfo:project, featureCatalog:async () => manager.catalog(), featureTools: async (s:FeaturePluginSurface) => manager.tools(s,project),
    featureInvoke:(id:string, action:string, input:Record<string,unknown>, context:FeaturePluginInvocationContext) => manager.invoke(id,action,input,{...context,windowId:1}),
    reviewAction:async () => ({approved:true,complete:true,risk:'low',dangerousOperations:[],feedback:''})
  } as unknown as ExternalAgentBridgeHandlers
  const bridges: ModMindBridge[] = [], children: ChildProcessWithoutNullStreams[] = []
  async function client(readOnly = false) {
    const bridge = new ModMindBridge(project,handlers,'test',undefined,readOnly,readOnly?'reader':'writer')
    bridges.push(bridge)
    const {mcpConfigPath} = await bridge.start()
    await bridge.writeMcpConfig(mcpConfigPath)
    const config = JSON.parse(await fs.readFile(mcpConfigPath,'utf8')).mcpServers.modmind
    const child = spawn(config.command,config.args,{env:{...process.env,...config.env},stdio:['pipe','pipe','pipe'],windowsHide:true})
    children.push(child)
    const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]()
    let sequence = 0
    return async (method:string, params?:object) => {
      child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++sequence,method,params})+'\n')
      const line = await lines.next()
      if (line.done) throw Error('MCP transport closed')
      return JSON.parse(line.value).result
    }
  }
  try {
    await manager.initialize()
    await manager.install(await prepareFeaturePlugin(path.resolve('feature-plugin-dist/photon-studio.mmfeature')))
    const rpc = await client()
    const call = (name:string,args:object) => rpc('tools/call',{name:'modmind_photon_'+name,arguments:args})
    const result = async (name:string,args:object) => {
      const response = await call(name,args)
      expect(response.isError,response.content[0].text).not.toBe(true)
      return JSON.parse(response.content[0].text)
    }
    expect((await rpc('tools/list')).tools.filter((t:{name:string}) => t.name.startsWith('modmind_photon_'))).toHaveLength(5)
    const list = await result('query',{operation:'list'})
    expect(list).toMatchObject({ids:[],runtimeCompatible:true})
    const id = 'slash'
    const first = await result('save',{id,trail:list.template,revision:null})
    const trail = {...first.trail,color:'#18d5e7',persistence:16}
    const doc = await result('save',{id,trail,revision:first.revision})
    expect(updated.at(-1)).toMatchObject({projectPath:root,document:{id,revision:doc.revision}})
    expect((await call('save',{id,trail:first.trail,revision:first.revision})).isError).toBe(true)
    expect((await result('query',{operation:'read',id})).trail).toEqual(trail)
    const preview = await result('query',{operation:'preview',id})
    expect(preview.segments).toHaveLength(18)
    for (const format of ['fx','fxproj']) {
      const args = {id,format,revision:doc.revision,outputRevision:null}
      const out = await result('export',args)
      const bytes = await fs.readFile(path.join(root,out.file))
      const nbt = decode(format === 'fx' ? gunzipSync(bytes) : bytes).value as any
      const objects = (format === 'fx' ? nbt : nbt.data.fx).fxData.fxObjects
      expect(objects).toHaveLength(preview.segments.length)
      expect(objects.every((o:any) => o.type === 'beam_emitter' && Number(o.data.config.duration) === 16)).toBe(true)
      expect(Number(objects.at(-1).data.config.startDelay)).toBe(preview.segments.at(-1).delay)
      const config = objects[0].data.config
      expect(Number(config.width.data.number) * 2).toBeCloseTo(preview.segments[0].width)
      expect(Array.from(config.uvAnimation.tiles)).toEqual([9,1])
      expect(Number(config.uvAnimation.startFrame.data.number)).toBe(4)
      expect((await call('export',args)).isError).toBe(true)
      expect((await result('query',{operation:'read',id})).outputs[format]).toBe(out.revision)
    }
    expect((await call('save',{id:'../outside',trail,revision:null})).isError).toBe(true)
    expect((await call('query',{operation:'read',id,projectPath:path.dirname(root)})).isError).toBe(true)
    const reader = await client(true)
    expect((await reader('tools/call',{name:'modmind_photon_save',arguments:{id,trail,revision:doc.revision}})).isError).toBe(true)
    const presetList=await result('project_query',{operation:'list'})
    expect(Object.keys(presetList.presets).sort()).toEqual(['crescent-trail','crystal-seal','sky-pillar'])
    for(const preset of Object.keys(presetList.presets)) {
      const file='photon/'+preset+'.fxproj'
      const created=await result('project_edit',{operation:'create',file,preset})
      const {revision}=created
      const exported=await result('project_edit',{operation:'export',file,revision,id:preset,outputRevision:null})
      const projectData=decode(await fs.readFile(path.join(root,file))).value as any
      const gameData=decode(gunzipSync(await fs.readFile(path.join(root,exported.file)))).value as any
      expect(gameData.fxData).toEqual(projectData.data.fx.fxData)
      const objects=gameData.fxData.fxObjects as Array<{type:string;data:any}>
      const layers=objects.filter(o=>o.type==='empty').map(o=>o.data.transform.id)
      const beams=objects.filter(o=>o.type==='beam_emitter')
      expect(layers.length).toBeGreaterThanOrEqual(2)
      expect(beams.every(b=>layers.includes(b.data.transform._parentId) && Number(b.data.config.duration)>0 && !Number(b.data.config.looping))).toBe(true)
      expect(new Set(beams.map(b=>Number(b.data.config.startDelay))).size).toBeGreaterThan(1)
      expect((await call('project_edit',{operation:'create',file,preset})).isError).toBe(true)
    }
    expect((await call('project_edit',{operation:'create',file:'photon/wrong.fxproj',preset:'typo'})).isError).toBe(true)
    expect((await reader('tools/call',{name:'modmind_photon_project_edit',arguments:{operation:'create',file:'photon/readonly.fxproj',preset:'crystal-seal'}})).isError).toBe(true)
    const file='photon/mixed.fxproj'
    const original=encode('',{meta:{name:'fx_project',version_num:new Int(5)},data:{fx:{fxData:{fxObjects:[
      {type:'unknown_emitter',data:{name:'Original',unknown:{seed:9223372036854775806n,bytes:Buffer.from([9,0,255]),texture:'sample:textures/star.png',other:new Byte(-4)}}}
    ],timeline:{markers:[]}}}},opaque:new BigInt64Array([-12n,9223372036854775800n])})
    let native=await result('project_edit',{operation:'import',file,base64:original.toString('base64')})
    const mutate=async(operation:string,args:object)=>native=await result('project_edit',{operation,file,revision:native.revision,...args})
    const nodePath=['data','fx','fxData','fxObjects',0,'data','name']
    expect(native.references.some((r:{value:string})=>r.value==='sample:textures/star.png')).toBe(true)
    await mutate('set',{changes:[{path:nodePath,value:'火花✨🚀'}]})
    expect(native.objects[0].name).toBe('火花✨🚀')
    await mutate('set',{changes:[{path:nodePath,value:'Original'}]})
    expect(await fs.readFile(path.join(root,file))).toEqual(original)
    await mutate('addObject',{type:'particle_emitter',name:'烟雾🚀'})
    const particle=native.objects[1].uuid
    await mutate('addObject',{type:'beam_emitter',name:'Light',parent:particle})
    expect(native.objects[2].parent).toBe(particle)
    await mutate('addTrack',{name:'Burst',target:particle,start:2,duration:10})
    await mutate('addClip',{path:native.tracks[0].path,start:18,duration:6})
    const clip=native.tracks[0].clips[1].path, objPath=['data','fx','fxData','fxObjects',1,'data']
    const fields=await result('project_query',{operation:'fields',file,path:objPath})
    const delay=fields.parameters.find((p:{label:string})=>p.label==='起始延迟')
    const before=native.revision
    await mutate('set',{changes:[{path:delay.path,value:4},{path:[...clip,'start'],value:22}]})
    expect(native.tracks[0].clips[1].start).toBe(22)
    expect((await call('project_edit',{operation:'set',file,revision:before,changes:[{path:delay.path,value:10}]})).isError).toBe(true)
    expect((await call('project_edit',{operation:'remove',file,revision:native.revision,path:objPath})).isError).toBe(true)
    const exported=await result('project_edit',{operation:'export',id:'mixed',file,revision:native.revision,outputRevision:null})
    const runtime=decode(gunzipSync(await fs.readFile(path.join(root,exported.file)))).value as any
    expect(runtime.fxData.fxObjects[0].data.unknown.seed).toBe(9223372036854775806n)
    expect(Number(runtime.fxData.timeline.tracks[0].data.clips[1].start)).toBe(22)
    await mutate('remove',{path:clip})
    expect(native.tracks[0].clips).toHaveLength(1)
    const customFile='photon/extension.fxproj'
    const custom=encode('',{meta:{name:'fx_project',version_num:new Int(5)},data:{fx:{fxData:{
      fxObjects:Array.from({length:70},(_,i)=>({type:'extension',data:{name:'Node '+i}})),
      timeline:{tracks:[{type:'extension',data:{clips:[{start:0,duration:4,curve:new BigInt64Array([123n,9223372036854775806n])}]}}]}
    }}}})
    const overview=await result('project_edit',{operation:'import',file:customFile,base64:custom.toString('base64')})
    expect(overview.objects).toHaveLength(60)
    const nextPage=await result('project_query',{operation:'overview',file:customFile,offset:60})
    expect(nextPage.objects[0].index).toBe(60)
    expect(nextPage.pagination.objects).toBe(70)
    const copy=await result('project_edit',{operation:'addClip',file:customFile,revision:overview.revision,path:overview.tracks[0].path,templateIndex:0,start:20})
    expect(copy.tracks[0].clips[1]).toMatchObject({start:20,duration:4})
    const cloned=decode(await fs.readFile(path.join(root,customFile))).value as any
    expect(cloned.data.fx.fxData.timeline.tracks[0].data.clips[1].curve).toEqual(new BigInt64Array([123n,9223372036854775806n]))
    const libraryFile='photon/catalog.fxproj'
    let catalog=await result('project_edit',{operation:'create',file:libraryFile})
    const changeCatalog=async(operation:string,args:object)=>catalog=await result('project_edit',{operation,file:libraryFile,revision:catalog.revision,...args})
    for(const type of ['empty','particle_emitter','beam_emitter','ara_trail_emitter','trail_emitter','fx_instance']) {
      await changeCatalog('addObject',{type,name:type,...(catalog.objects[0]?{parent:catalog.objects[0].uuid}:{}),...(type==='fx_instance'?{resource:'photonlab:mixed'}:{})})
    }
    const rootPath=['data','fx','fxData','fxObjects',0,'data']
    const childrenPath=[...rootPath,'transform','_childrenId']
    expect((await result('project_query',{operation:'fields',file:libraryFile,path:childrenPath})).total).toBe(5)
    const particleConfig=await result('project_query',{operation:'fields',file:libraryFile,path:['data','fx','fxData','fxObjects',1,'data','config']})
    expect(particleConfig.total).toBeGreaterThan(30)
    await changeCatalog('addTrack',{trackType:'group'})
    const groupPath=catalog.tracks[0].path
    for(const trackType of ['control','activator','audio','post_process','signal','speed','animation']) {
      await changeCatalog('addTrack',{trackType,path:groupPath,target:catalog.objects[1].uuid})
    }
    expect(catalog.tracks).toHaveLength(8)
    const signal=catalog.tracks.find((t:{type:string})=>t.type==='signal')
    await changeCatalog('addSignal',{path:signal.path,start:12,name:'contact'})
    const lastSignal=catalog.tracks.find((t:{type:string})=>t.type==='signal').signals.at(-1)
    expect(lastSignal).toMatchObject({time:12,name:'contact'})
    await changeCatalog('remove',{path:lastSignal.path})
    expect((await call('project_edit',{operation:'export',id:'mixed',file:libraryFile,revision:catalog.revision,outputRevision:exported.revision})).isError).toBe(true)
    await changeCatalog('remove',{path:['data','fx','fxData','fxObjects',5,'data']})
    expect((await result('project_query',{operation:'fields',file:libraryFile,path:childrenPath})).total).toBe(4)
    expect((await call('project_edit',{operation:'create',file:'../outside.fxproj'})).isError).toBe(true)
    expect((await call('project_edit',{operation:'import',file:'photon/bad.fxproj',base64:'CgAA/w=='})).isError).toBe(true)
    expect((await reader('tools/call',{name:'modmind_photon_project_edit',arguments:{operation:'create',file:'photon/readonly.fxproj'}})).isError).toBe(true)
    project.loader = 'fabric'
    expect((await result('query',{operation:'list'})).runtimeCompatible).toBe(false)
    expect((await call('export',{id,format:'fx',revision:doc.revision,outputRevision:null})).content[0].text).toContain('NeoForge')
  } finally {
    await Promise.all(children.map(async child => { if (child.exitCode === null) { const closed=once(child,'close'); child.kill(); await closed } }))
    for (const bridge of bridges) await bridge.stop()
    await fs.rm(root,{recursive:true,force:true})
  }
},30000)
