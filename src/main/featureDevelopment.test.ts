import {afterEach,describe,expect,it,vi} from 'vitest'
import {promises as fs} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import {FeaturePluginService,prepareFeaturePlugin} from './featurePluginService'
import {FeatureDevelopmentLoader} from './featureDevelopment'
import {FEATURE_PLUGIN_HOST} from '../shared/featurePlugins'
import shaderManifest from '../../feature-plugins/studio-shader/manifest.json'

const require=createRequire(import.meta.url),zip=require('yazl'),roots:string[]=[]
afterEach(async()=>{for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100})})
async function fixture(source:'index'|'archives'='index') {
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-local-features-'));roots.push(root)
 const changed=vi.fn(),log=vi.fn(),host={requireFrom:path.resolve('package.json'),capabilities:{},options:()=>({}),busy:()=>false,changed,catalog:[]}
 const service=new FeaturePluginService(path.join(root,'profile/features'),host);await service.initialize()
 const loader=new FeatureDevelopmentLoader(root,service,log,source)
 return{root,service,host,loader,changed,log}
}
async function publish(root:string,value:string,options:{id?:string;code?:string;corrupt?:boolean;dependencies?:string[];extension?:'mmfeature'|'mmstudio'}={}) {
 const id=options.id??'live-example'
 const studioRuntime=options.extension==='mmstudio'?',studios:{shader:{templateFiles:()=>[],inspectExisting:()=>({}),adoptExisting:()=>({})}}':''
 const files=new Map([['main.cjs',Buffer.from(options.code??`exports.activate=()=>({actions:{read:()=>${JSON.stringify(value)}}${studioRuntime}})`)],['renderer.js',Buffer.from('/* '+value+' */')],['renderer.css',Buffer.from('')]])
 const manifest={format:'modmind-feature',apiVersion:2,hostVersion:FEATURE_PLUGIN_HOST,id,name:'Live Example',version:'1.0.0',main:'main.cjs',renderer:'renderer.js',style:'renderer.css',dependencies:options.dependencies??[],...(options.extension==='mmstudio'?{studios:shaderManifest.studios}:{}),actions:[{id:'read',handler:'read',permission:'read',inputSchema:{type:'object',additionalProperties:false}}],tools:[{name:'modmind_'+id.replaceAll('-','_')+'_read',action:'read',description:'Read live build'}],files:Object.fromEntries([...files].map(([name,bytes])=>[name,createHash('sha256').update(bytes).digest('hex')]))}
 files.set('manifest.json',Buffer.from(JSON.stringify(manifest)))
 const archive=new zip.ZipFile();for(const[name,bytes]of files)archive.addBuffer(bytes,name);archive.end()
 const chunks:Buffer[]=[];for await(const chunk of archive.outputStream)chunks.push(chunk)
 const bytes=Buffer.concat(chunks),sha256=createHash('sha256').update(bytes).digest('hex'),relative=`packages/${id}-${sha256}.zip`
 await fs.mkdir(path.join(root,'packages'),{recursive:true});await fs.writeFile(path.join(root,relative),options.corrupt?Buffer.from('damaged'):bytes)
 if(options.extension)await fs.writeFile(path.join(root,`${id}.${options.extension}`),options.corrupt?Buffer.from('damaged'):bytes)
 let state={version:1,builds:[] as any[]};try{state=JSON.parse(await fs.readFile(path.join(root,'ready.json'),'utf8'))}catch{}
 state.builds=state.builds.filter(build=>build.id!==id);state.builds.push({id,archive:relative,sha256});await fs.writeFile(path.join(root,'ready.json'),JSON.stringify(state))
 return sha256
}
describe('local feature development loading',()=>{
 it('loads a local package, then replaces UI and actual tools without a version bump',async()=>{
  const{root,service,loader}=await fixture();await publish(root,'before');await loader.refresh()
  const previous=service.list()[0].contentHash
  expect(await service.invoke('live-example','read',{})).toBe('before')
  expect(service.tools()[0].name).toBe('modmind_live_example_read')
  await publish(root,'after');await loader.refresh()
  expect(service.list()[0]).toMatchObject({version:'1.0.0',enabled:true})
  expect(service.list()[0].contentHash).not.toBe(previous)
  expect(await service.invoke('live-example','read',{})).toBe('after')
  expect(await(await service.serve(new Request('modmind-feature://live-example/renderer.js?v=latest'))).text()).toContain('after')
 })
 it('defers while a task runs, then loads when the host becomes idle',async()=>{
  const{root,service,loader,host}=await fixture();await publish(root,'before');await loader.refresh()
  await publish(root,'after');host.busy=()=>true;await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('before')
  host.busy=()=>false;await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('after')
 })
 it('preserves the previous version after corrupt or broken new builds, and recovers on the next valid build',async()=>{
  const{root,service,loader}=await fixture();await publish(root,'before');await loader.refresh()
  await publish(root,'damaged',{corrupt:true});await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('before')
  await publish(root,'throws',{code:'exports.activate=()=>{throw new Error("fixture activation failed")}'});await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('before')
  await publish(root,'recovered');await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('recovered')
 })
 it('removes a failing first install and accepts a repaired build',async()=>{
  const{root,service,loader}=await fixture();await publish(root,'broken',{code:'exports.activate=()=>{throw Error("broken")}'});await loader.refresh();expect(service.list()).toEqual([])
  await publish(root,'fixed');await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('fixed')
 })
 it('loads dependencies before retrying their dependent package',async()=>{
  const{root,service,loader}=await fixture();await publish(root,'parent',{dependencies:['live-dependency']});await publish(root,'dependency',{id:'live-dependency'})
  await loader.refresh();expect(service.enabled('live-example')).toBe(false)
  await loader.refresh();expect(service.enabled('live-example')).toBe(true)
 })
 it('ignores unfinished indexes and rejects path escapes',async()=>{
  const{root,service,loader}=await fixture();await fs.writeFile(path.join(root,'ready.json'),'partial');await loader.refresh();expect(service.list()).toEqual([])
  await fs.writeFile(path.join(root,'ready.json'),JSON.stringify({version:1,builds:[{id:'live-example',sha256:'a'.repeat(64),archive:'../../outside.zip'}]}));await loader.refresh();expect(service.list()).toEqual([])
 })
 it('does not unload a busy runtime or load anything after stopping',async()=>{
  const{root,service,loader}=await fixture();await publish(root,'before',{code:'exports.activate=()=>({actions:{read:()=>"before"},isBusy:()=>true})'});await loader.refresh();expect(service.canChange()).toBe(false)
  await publish(root,'after');await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('before')
  loader.stop();await loader.refresh();expect(await service.invoke('live-example','read',{})).toBe('before')
 })
})

describe('exported feature packages in npm run dev',()=>{
 it('loads only top-level exported feature/studio archives and resolves dependencies at startup',async()=>{
  const{root,service,loader}=await fixture('archives')
  await publish(root,'feature',{id:'a-feature',dependencies:['z-dependency'],extension:'mmfeature'})
  await publish(root,'studio',{id:'new-studio',extension:'mmstudio'})
  await publish(root,'dependency',{id:'z-dependency',extension:'mmfeature'})
  await publish(root,'not-exported',{id:'unpacked-source'})
  await fs.mkdir(path.join(root,'unpacked-source'));await fs.writeFile(path.join(root,'unpacked-source/main.cjs'),'throw Error("source must not execute")')
  await fs.copyFile(path.join(root,'a-feature.mmfeature'),path.join(root,'unfinished.mmfeature.tmp'))
  await loader.refresh()
  expect(service.list().map(row=>row.id).sort()).toEqual(['a-feature','new-studio','z-dependency'])
  expect(await service.invoke('a-feature','read',{})).toBe('feature')
  expect(service.tools().map(tool=>tool.name)).toContain('modmind_a_feature_read')
 })
 it('replaces same-version packages and defers updates while the host is busy',async()=>{
  const{root,service,loader,host}=await fixture('archives')
  await publish(root,'before',{extension:'mmfeature'});await loader.refresh()
  const before=service.fingerprint('live-example')
  await publish(root,'after',{extension:'mmfeature'});host.busy=()=>true;await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('before')
  host.busy=()=>false;await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('after')
  expect(service.fingerprint('live-example')).not.toBe(before)
  expect(await(await service.serve(new Request('modmind-feature://live-example/renderer.js'))).text()).toContain('after')
 })
 it('isolates incomplete and broken archives, keeps the last working version, and recovers after repacking',async()=>{
  const{root,service,loader}=await fixture('archives')
  await publish(root,'before',{extension:'mmfeature'});await loader.refresh()
  await publish(root,'damaged',{corrupt:true,extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('before')
  await publish(root,'throws',{code:'exports.activate=()=>{throw Error("broken export")}',extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('before')
  await publish(root,'other',{id:'other-feature',extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('other-feature','read',{})).toBe('other')
  await publish(root,'repaired',{extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('repaired')
 })
 it('waits for missing dependencies and picks up packages exported later',async()=>{
  const{root,service,loader}=await fixture('archives')
  await publish(root,'dependent',{dependencies:['late-dependency'],extension:'mmfeature'});await loader.refresh()
  expect(service.list()).toEqual([])
  await publish(root,'dependency',{id:'late-dependency',extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('dependent')
 })
 it('skips built-in studio exports and rejects ambiguous or mismatched package names',async()=>{
  const{root,service,loader}=await fixture('archives')
  const hash=await publish(root,'builtin',{id:'studio-mod'})
  const prepared=await prepareFeaturePlugin(path.join(root,`packages/studio-mod-${hash}.zip`)),directory=path.join(root,'builtin')
  await fs.mkdir(directory);for(const[name,bytes]of prepared.files)await fs.writeFile(path.join(directory,name),bytes)
  await service.initialize([{id:'studio-mod',directory}])
  await fs.writeFile(path.join(root,'studio-mod.mmstudio'),'corrupt built-in export must be skipped')
  await publish(root,'mismatch',{id:'real-id',extension:'mmfeature'})
  await fs.rename(path.join(root,'real-id.mmfeature'),path.join(root,'wrong-id.mmfeature'))
  await publish(root,'ambiguous',{extension:'mmfeature'})
  await fs.copyFile(path.join(root,'live-example.mmfeature'),path.join(root,'live-example.mmstudio'))
  await loader.refresh()
  expect(service.list()).toHaveLength(1);expect(service.list()[0]).toMatchObject({id:'studio-mod',builtin:true})
  await fs.unlink(path.join(root,'live-example.mmstudio'));await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('ambiguous')
 })
 it('accepts an initially absent export directory and starts loading after it appears',async()=>{
  const{root,service,log}=await fixture('archives'),directory=path.join(root,'exports')
  const loader=new FeatureDevelopmentLoader(directory,service,log,'archives')
  await loader.refresh();expect(service.list()).toEqual([])
  await publish(directory,'created later',{extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('created later')
  loader.stop();await publish(directory,'after stop',{extension:'mmfeature'});await loader.refresh()
  expect(await service.invoke('live-example','read',{})).toBe('created later')
 })
})
