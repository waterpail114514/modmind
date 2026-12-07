import { promises as fs, createWriteStream } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { decode, encodeRGBA } from '../vendor/mc-offline-tool/src/png.mjs'
import { writeSchem, toApiJson } from '../vendor/mc-offline-tool/preview/api.mjs'
import { readBuildFile } from '../vendor/mc-offline-tool/src/schem-reader.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { checkEmptyNavigation, checkSurfaceNavigation } from './fixtures/mc-preview-navigation-checks.mjs'
import { checkFirstPerson } from './fixtures/mc-preview-first-person.mjs'
import { checkInterior } from './fixtures/mc-preview-interior-checks.mjs'
import { checkSpecial } from './fixtures/mc-preview-special-checks.mjs'
import { checkGlass } from './fixtures/mc-preview-glass-checks.mjs'
import { readEntry } from '../vendor/mc-offline-tool/src/zipread.mjs'

// Browser plugin bootstrap is unavailable on this host. Exercise the desktop
// feature in an isolated Electron profile with real FeaturePluginService IPC.
const require=createRequire(import.meta.url),{_electron:electron}=require('playwright'),archiver=require('archiver')
const root=path.resolve(import.meta.dirname,'..'),work=path.join(root,'test-results','mc-preview-ui',String(Date.now()))
const realInstance=process.argv.find(argument=>argument.startsWith('--real-instance='))?.slice(16)
const navigationOnly=process.argv.includes('--navigation-only')
const themeOnly=process.argv.includes('--theme-only')
const glassClient=process.argv.find(argument=>argument.startsWith('--glass-client='))?.slice(15)
const glassOnly=Boolean(glassClient) || process.argv.includes('--glass-only')
await fs.mkdir(work,{recursive:true})
const project=path.join(work,'project'),other=path.join(work,'other-project'),instance=path.join(work,'minecraft','versions','fixture')
const projectInfo={name:'建筑工作区验收',kind:'mod',loader:'fabric',studioId:'minecraft-mod',minecraftVersion:'1.20.1',namespace:'qa',createdAt:new Date().toISOString()}
if (glassClient) projectInfo.minecraftVersion = JSON.parse(readEntry(await fs.readFile(glassClient),'version.json')).id
for(const target of [project,other]){await fs.mkdir(target,{recursive:true});await fs.writeFile(path.join(target,'modmind.project.json'),JSON.stringify({...projectInfo,path:target}))}
await fs.mkdir(path.join(instance,'mods'),{recursive:true})
const faces=Object.fromEntries(['up','down','north','south','east','west'].map(face=>[face,{texture:'#all'}]))
const entries={'version.json':JSON.stringify({id:'1.20.1',world_version:3465}),'assets/fixture/lang/zh_cn.json':JSON.stringify(Object.fromEntries(Array.from({length:110},(_,i)=>['block.fixture.cube_'+i,'测试方块 '+i])))}
for(let n=0;n<110;n++) {
  const rgba=Buffer.alloc(16*16*4)
  for(let i=0;i<rgba.length;i+=4){const checker=((i/4)%16+Math.floor(i/64))%4<2;rgba[i]=checker?74+(n*23)%130:45;rgba[i+1]=checker?130:70;rgba[i+2]=checker?86+(n*11)%110:54;rgba[i+3]=255}
  entries[`assets/fixture/blockstates/cube_${n}.json`]=JSON.stringify({variants:{'':{model:`fixture:block/cube_${n}`}}})
  entries[`assets/fixture/models/block/cube_${n}.json`]=JSON.stringify({textures:{all:`fixture:block/cube_${n}`},elements:[{from:[0,0,0],to:[16,16,16],faces}]})
  entries[`assets/fixture/textures/block/cube_${n}.png`]=encodeRGBA(16,16,rgba)
}
await new Promise((resolve,reject)=>{const out=createWriteStream(path.join(instance,'fixture.jar')),zip=archiver('zip');out.on('close',resolve);out.on('error',reject);zip.on('error',reject);zip.pipe(out);for(const [name,data] of Object.entries(entries))zip.append(data,{name});void zip.finalize().catch(reject)})
await fs.writeFile(path.join(instance,'fixture.json'),JSON.stringify({id:'fixture',inheritsFrom:'1.20.1'}))
const house={name:'验收小屋',dataVersion:3465,size:[14,11,12],palette:[{Name:'fixture:cube_0',Properties:{}},{Name:'fixture:cube_3',Properties:{}},{Name:'fixture:cube_9',Properties:{}}],blocks:[]}
for(let x=1;x<13;x++)for(let z=1;z<11;z++)for(let y=0;y<6;y++){
  if(y===0 || ((x===1||x===12||z===1||z===10) && !(z===1&&x>=6&&x<=7&&y<4) && !(y===3&&((z===1||z===10)&&x>=3&&x<=4))))house.blocks.push({pos:[x,y,z],state:y===0?0:1})
}
for(let y=6;y<10;y++){const inset=y-6;for(let x=1+inset;x<=12-inset;x++)for(let z=0;z<12;z++)if(x===1+inset||x===12-inset)house.blocks.push({pos:[x,y,z],state:2})}
await fs.writeFile(path.join(work,'house.schem'),writeSchem(house));await fs.writeFile(path.join(work,'broken.schem'),Buffer.from('broken input'))
await fs.writeFile(path.join(work,'missing.schem'),writeSchem({...house,name:'缺资源建筑',palette:[{Name:'unavailable:block',Properties:{}},...house.palette.slice(1)]}))
const entry=path.join(work,'service.ts')
await fs.writeFile(entry,`export {readProjectImage} from ${JSON.stringify(path.join(root,'src/main/projectImages.ts').split(path.sep).join('/'))};export {FeaturePluginService,prepareFeaturePlugin} from ${JSON.stringify(path.join(root,'src/main/featurePluginService.ts').replaceAll('\\','/'))};export {ModMindBridge} from ${JSON.stringify(path.join(root,'src/main/externalAgents.ts').replaceAll('\\','/'))};export {StudioRegistry,configureStudios} from ${JSON.stringify(path.join(root,'src/main/studioRegistry.ts').replaceAll('\\','/'))}`)
await build({entryPoints:[entry],outfile:path.join(work,'service.cjs'),bundle:true,platform:'node',format:'cjs',define:{'import.meta.url':JSON.stringify(pathToFileURL(path.join(root,'src/main/externalAgents.ts')).href)},external:['electron','sharp','ffmpeg-static','7zip-bin'],logLevel:'silent'})
await build({entryPoints:[path.join(root,'scripts/fixtures/mc-preview-ui.tsx')],outfile:path.join(work,'ui.js'),bundle:true,platform:'browser',format:'iife',jsx:'automatic',logLevel:'silent'})
await fs.writeFile(path.join(work,'index.html'),`<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="ui.css"><style>html,body{margin:0;height:100%;overflow:hidden;background:var(--appearance-base)}.qa-shell{display:grid;height:100%;grid-template-columns:172px 1fr;grid-template-rows:36px 1fr;background:var(--theme-canvas)}.qa-title{grid-column:1/-1;background:var(--theme-panel);border-bottom:1px solid var(--theme-line);padding:8px 14px;color:var(--theme-muted);font:12px system-ui}.qa-nav{background:var(--theme-panel);border-right:1px solid var(--theme-line);padding:20px 10px;font:13px system-ui}.qa-nav .qa-item{padding:7px 9px}.qa-nav h2{font:11px system-ui;color:var(--theme-muted);margin:13px 9px 4px}.qa-nav .active{background:var(--theme-selected);color:var(--theme-accent);border-radius:6px}#workspace{height:100%;min-width:0;min-height:0;overflow:hidden}</style><div class="qa-shell"><div class="qa-title">ModMind　 /　建筑工作区验收</div><aside class="qa-nav"><div>工作台</div><div>代码</div><div>物品与装备</div><div class="active">建筑</div><div>游戏数据采集</div></aside><main id="workspace"></main></div><script src="ui.js"></script>`)
await fs.writeFile(path.join(work,'preload.cjs'),`const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('modmind',{project:{readImageAsset:(file,project)=>ipcRenderer.invoke('readImageAsset',file,project)},featurePlugins:{invoke:(id,action,input)=>ipcRenderer.invoke('feature',id,action,input)}});contextBridge.exposeInMainWorld('qa',{rendererUrl:${JSON.stringify(pathToFileURL(path.join(root,'feature-plugin-dist/mc-building/renderer.js')).href)},project:()=>ipcRenderer.invoke('project'),switchProject:()=>ipcRenderer.invoke('switchProject')});`)
await fs.writeFile(path.join(work,'main.cjs'),`const {app,BrowserWindow,ipcMain,dialog}=require('electron');const path=require('path');app.setPath('userData',${JSON.stringify(path.join(work,'profile'))});app.commandLine.appendSwitch('use-angle','swiftshader');app.whenReady().then(async()=>{let project=${JSON.stringify(project)};const {FeaturePluginService,prepareFeaturePlugin}=require('./service.cjs');const info=()=>({...${JSON.stringify(projectInfo)},path:project});const service=new FeaturePluginService(${JSON.stringify(path.join(work,'plugins'))},{requireFrom:${JSON.stringify(path.join(root,'package.json'))},capabilities:{runtime:{networkRequest:{fetchTextWithRetry:async()=>{throw Error('offline')}}},studioV1:true},options:()=>({host:{requireProject:info}}),busy:()=>false,changed:()=>{},projectRoot:()=>project,project:info});await service.initialize(['studio-mod','studio-modpack','studio-server-plugin'].map(id=>({id,directory:path.join(${JSON.stringify(root)},'resources/bundled-studios',id)})));for(const id of ['mc-game-assets','mc-building'])await service.install(await prepareFeaturePlugin(path.join(${JSON.stringify(root)},'feature-plugin-dist',id+'.mmfeature')));dialog.showOpenDialog=async()=>({canceled:false,filePaths:[${JSON.stringify(instance)}]});ipcMain.handle('feature',(_,id,action,input)=>service.invoke(id,action,input,{projectPath:project,surface:'workbench'}));ipcMain.handle('project',info);ipcMain.handle('readImageAsset',(_,file,expected)=>{if(expected!==project)throw Error('图片项目已切换');return require('./service.cjs').readProjectImage(project,file)});ipcMain.handle('switchProject',()=>{project=project===${JSON.stringify(project)}?${JSON.stringify(other)}:${JSON.stringify(project)};return info()});const win=new BrowserWindow({width:1440,height:900,minWidth:1080,minHeight:680,show:false,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true}});await win.loadFile(path.join(__dirname,'index.html'));});app.on('window-all-closed',()=>app.quit());`)
let mainSource=await fs.readFile(path.join(work,'main.cjs'),'utf8')
mainSource=mainSource.replace("ipcMain.handle('project',info);",`const {ModMindBridge,StudioRegistry,configureStudios}=require('./service.cjs');configureStudios(new StudioRegistry(()=>service.catalog(),id=>service.service(id),(id,group)=>service.assetDirectory(id,group),(id,action,input,context)=>service.invoke(id,action,input,context)));const bridge=new ModMindBridge(info(),{featureCatalog:async()=>service.catalog(),featureTools:async surface=>service.tools(surface),featureInvoke:async(id,action,input,context)=>service.invoke(id,action,input,context)},'preview-qa');globalThis.mcPreviewQaConfig=await bridge.start();app.on('before-quit',()=>bridge.stop());ipcMain.handle('project',info);`)
mainSource=mainSource.replace('show:false,webPreferences:{','frame:false,show:false,webPreferences:{backgroundThrottling:false,')
mainSource=mainSource.replace('await win.loadFile',"win.webContents.session.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_,done)=>done({cancel:true}));await win.loadFile")
await fs.mkdir(path.join(work,'exports'))
mainSource=mainSource.replace("await win.loadFile",`win.webContents.session.on('will-download',(_,item)=>{item.setSavePath(path.join(${JSON.stringify(path.join(work,'exports'))},item.getFilename()));item.once('done',(_,state)=>{globalThis.mcPreviewQaDownload={state,path:item.getSavePath()}})});await win.loadFile`)
await fs.writeFile(path.join(work,'main.cjs'),mainSource)
const env={...process.env};delete env.ELECTRON_RUN_AS_NODE
if (!realInstance) env.APPDATA = path.join(work,'isolated-appdata')
const app=await electron.launch({args:[path.join(work,'main.cjs')],env,cwd:root})
const page=await app.firstWindow();page.setDefaultTimeout(20000)
const errors=[];page.on('pageerror',error=>errors.push(error.message))
const report={work,checks:[],errors,rendererNetwork:'HTTP/HTTPS blocked; fresh isolated profile, project and capture cache'}
let child,reader
const ready=()=>page.waitForFunction(()=>document.querySelector('.mcp-host')?.dataset.ready==='true')
const checkViewportTheme=async(mode,preset='modmind',background=false,surface)=>{
  await page.evaluate(({mode,preset,background,surface})=>{window.qaTheme(mode,preset);window.qaBackground(background);if(surface)document.documentElement.style.setProperty('--appearance-base',surface)},{mode,preset,background,surface})
  // Theme observers run before the next evaluate. Draw explicitly in this hidden window.
  const colors=await page.evaluate(()=>{
    const stage=document.querySelector('.mcp-host').shadowRoot.querySelector('#stage')
    window.__APP__.vp.draw()
    const gl=stage.getContext('webgl'),pixel=new Uint8Array(4)
    gl.readPixels(4,4,1,1,gl.RGBA,gl.UNSIGNED_BYTE,pixel)
    const probe=document.createElement('canvas');probe.width=probe.height=1
    const theme=getComputedStyle(document.documentElement),ctx=probe.getContext('2d')
    ctx.fillStyle=`color-mix(in srgb, ${theme.getPropertyValue('--appearance-base')} 72%, ${theme.getPropertyValue('--theme-muted')})`;ctx.fillRect(0,0,1,1)
    return {expected:Array.from(ctx.getImageData(0,0,1,1).data),pixel:Array.from(pixel),clear:Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE))}
  })
  assert.ok(colors.pixel.every((value,index)=>Math.abs(value-colors.expected[index])<=1),JSON.stringify({mode,preset,background,...colors}))
  report.checks.push(`${mode}/${preset} 主题${background?'及背景图模式':''}：实际视口像素与主题底色一致`)
}
async function connectMcp() {
  const config=await app.evaluate(()=>globalThis.mcPreviewQaConfig)
  child=spawn(process.execPath,[path.join(path.dirname(config.mcpConfigPath),'modmind-mcp-server.mjs')],{stdio:['pipe','pipe','ignore'],windowsHide:true})
  reader=createInterface({input:child.stdout});let sequence=0;const pending=new Map()
  reader.on('line',line=>{const response=JSON.parse(line);pending.get(response.id)?.(response);pending.delete(response.id)})
  const rpc=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>reject(Error('MCP timeout')),30000);pending.set(id,result=>{clearTimeout(timer);resolve(result)});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
  await rpc('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'preview-ui-qa',version:'1'}})
  return rpc
}
try {
  await ready()
  assert.equal(await page.locator('#err').innerText(),'')
  if (process.argv.includes('--first-person-only')) {
    if (glassClient) await fs.copyFile(glassClient,path.join(project,'client.jar'))
    const file = process.argv.find(arg=>arg.startsWith('--first-person-build='))?.slice('--first-person-build='.length)
    await checkFirstPerson({page,app,work,report,file:file ?? path.join(work,'house.schem')})
  } else if (process.argv.includes('--special-only')) {
    await checkSpecial({page,app,project,work,glassClient,rpc:await connectMcp(),report})
  } else if (process.argv.includes('--building-only')) {
    if (glassClient) await fs.copyFile(glassClient,path.join(project,'client.jar'))
    await page.evaluate(()=>window.qaMount(false))
    assert.equal(await page.locator('.mcp-host').count(),0)
    const rpc = await connectMcp()
    const call = async (tool,args) => {
      const response = await rpc('tools/call',{name:'modmind_mc_building_'+tool,arguments:args})
      assert.ok(!response.result.isError,response.result.content[0]?.text)
      return response.result.content
    }
    const oak='minecraft:oak_planks', glass='minecraft:glass'
    const fill=(from,to,block)=>({op:'fill',from,to,block})
    const operations=[fill([0,0,0],[8,0,6],'minecraft:stone'), fill([1,1,1],[7,3,1],oak),
      fill([1,1,5],[7,3,5],oak),fill([1,1,2],[1,3,4],oak),fill([7,1,2],[7,3,4],oak),
      {op:'clear',from:[2,1,1],to:[2,2,1]},fill([4,2,1],[6,2,1],glass)]
    for(let y=4;y<=6;y++) {
      operations.push(fill([y-4,y,0],[y-4,y,6],oak),fill([12-y,y,0],[12-y,y,6],oak))
    }
    operations.push(fill([3,7,0],[5,7,6],oak))
    const house=JSON.parse((await call('edit',{name:'北窗木屋',size:[9,8,7],operations}))[0].text)
    const {id}=house
    assert.equal(house.revision,1)
    const baseline=(await call('capture',{id,expectedRevision:1,view:'north'})).find(item=>item.type==='image')
    const edit=JSON.parse((await call('edit',{id,expectedRevision:1,operations:[{op:'replace',from:[1,1,1],to:[7,3,1],match:glass,block:'minecraft:blue_stained_glass'}]}))[0].text)
    assert.equal(edit.changedBlocks,3);assert.equal(edit.revision,2)
    const blueWindow=(await call('capture',{id,expectedRevision:2,view:'north'})).find(item=>item.type==='image')
    assert.notEqual(blueWindow.data,baseline.data)
    // The north elevation exposed an opening under the ridge. Close both gables.
    const gables=[]
    for (let y=4;y<=6;y++) for (const z of [1,5]) gables.push(fill([y-3,y,z],[11-y,y,z],oak))
    const completed=JSON.parse((await call('edit',{id,expectedRevision:2,operations:gables}))[0].text)
    assert.equal(completed.changedBlocks,30)
    const angles=new Set()
    for(const view of ['overview','north','south','east','west','top']) {
      const content=await call('capture',{id,expectedRevision:completed.revision,view})
      const meta=JSON.parse(content[0].text), image=content.find(item=>item.type==='image')
      assert.equal(meta.view,view);assert.equal(meta.revision,completed.revision);assert.ok(image);assert.equal(meta.gameVerified,false)
      assert.equal(meta.resourceSource,glassClient?'client':'schematic')
      if (!glassClient) assert.ok(meta.renderWarnings.length>0)
      const bytes=Buffer.from(image.data,'base64'), {width,height,data}=decode(bytes)
      assert.deepEqual([width,height],[768,576])
      let changed=0
      for(let i=0;i<data.length;i+=4) if(Math.abs(data[i]-data[0])+Math.abs(data[i+1]-data[1])+Math.abs(data[i+2]-data[2])>15) changed++
      assert.ok(changed>width*height*0.02,'Image must contain visible geometry')
      angles.add(image.data)
      if(view==='north')assert.notEqual(image.data,blueWindow.data)
      await fs.writeFile(path.join(work,'built-'+view+'.png'),bytes)
    }
    assert.ok(angles.size>=3)
    const auto=await call('capture',{id})
    assert.equal(JSON.parse(auto[0].text).view,'overview')
    const sameView = {id,expectedRevision:completed.revision,resolution:'high'}
    const neutral = await call('capture',{...sameView,lighting:'neutral'})
    const daylight = await call('capture_for_reply',{...sameView,lighting:'daylight',caption:'木屋日照'})
    const daylightMeta = JSON.parse(daylight[0].text)
    assert.equal(daylightMeta.view,'overview')
    assert.equal(daylightMeta.lighting,'daylight')
    const pixels = content => decode(Buffer.from(content.find(item=>item.type==='image').data,'base64'))
    const before = pixels(neutral), after = pixels(daylight)
    for (const img of [before,after]) assert.deepEqual([img.width,img.height],[1536,1152])
    let shaded = 0
    for (let i=0;i<before.data.length;i+=4) {
      const [r,g,b] = [before.data[i],before.data[i+1],before.data[i+2]]
      if (Math.abs(r-before.data[0])+Math.abs(g-before.data[1])+Math.abs(b-before.data[2])<25) continue
      if (r+g+b-after.data[i]-after.data[i+1]-after.data[i+2]>18) shaded++
    }
    assert.ok(shaded>1000,'Daylight must shade visible building surfaces')
    report.checks.push('同机位高清总览的日照改变了建筑表面，实际工作台 MCP 可将日照图存入项目')
    const exported=JSON.parse((await call('export',{id,expectedRevision:completed.revision,format:'schem'}))[0].text)
    const imported=JSON.parse((await call('import',{name:exported.filename,dataBase64:exported.dataBase64}))[0].text)
    assert.equal(imported.build.blocks.length,completed.blocks)
    assert.equal(imported.build.dataVersion,glassClient?JSON.parse(readEntry(await fs.readFile(glassClient),'version.json')).world_version:3465)
    await checkInterior({call,page,app,project,work,report})
    report.checks.push(`真实工作台 MCP 离开建筑页后搭建北窗木屋，替换 3 格玻璃，补齐两侧山墙 30 格，成品 ${completed.blocks} 格。六视角 PNG 像素及 Schem 往返通过`)
  } else if (glassOnly) {
    await checkGlass({ page, app, project, work, glassClient, report })
  } else {
  const oak = page.locator('#grid [data-id="minecraft:oak_planks"]')
  await page.locator('#grid.catalog-list .cell').first().waitFor()
  assert.equal(await page.locator('#sourceEmpty').isVisible(),false)
  await page.locator('#q').fill(' Oak Planks ')
  await oak.click()
  assert.match(await page.locator('#selLine').innerText(),/橡木木板.*minecraft:oak_planks/)
  await page.locator('#m_place').click()
  const stage = await page.locator('#stage').boundingBox()
  await page.mouse.click(stage.x + stage.width / 2, stage.y + stage.height * .58)
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent==='1')
  if (!realInstance) {
    assert.equal(await page.locator('#resourceStatus').isVisible(),false)
    await page.locator('#fileHead').click()
    assert.match(await page.locator('#resourceStatus').innerText(),/简化外观/)
    await page.locator('#fileHead').click()
  }
  else {
    assert.equal(await page.locator('#resourceStatus').isVisible(),false)
    const scene=await page.evaluate(async()=>window.modmind.featurePlugins.invoke('mc-building','preview:scene',{
      projectPath:document.querySelector('.mcp-host').dataset.projectPath,states:['minecraft:oak_planks']
    }))
    assert.equal(scene.resourceSource,'client')
    assert.ok(scene.uv['minecraft:block/oak_planks'])
  }
  await page.locator('#saveBtn').click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').dataset.dirty==='false')
  const savedOak = await page.evaluate(async()=>{
    const host=document.querySelector('.mcp-host')
    return (await window.modmind.featurePlugins.invoke('mc-building','preview:documents',{projectPath:host.dataset.projectPath,id:host.dataset.documentId})).document.build
  })
  assert.equal(savedOak.palette[savedOak.blocks[0].state].Name,'minecraft:oak_planks')
  assert.equal(savedOak.dataVersion,3465)
  await page.screenshot({path:path.join(work,'placed-vanilla-oak.png')})
  await page.locator('#m_select').click()
  const cx=stage.x+stage.width/2, cy=stage.y+stage.height*.58
  await page.mouse.move(cx,cy);await page.mouse.down();await page.mouse.move(cx+65,cy+24,{steps:5});await page.mouse.up()
  await page.locator('#selFill').click()
  await page.waitForFunction(()=>window.__APP__.source.getBlocks().length>1)
  await page.locator('#undoBtn').click()
  assert.equal(await page.locator('#stBlocks').innerText(),'1')
  await page.locator('#undoBtn').click()
  assert.equal(await page.locator('#stBlocks').innerText(),'0')
  await page.locator('#m_place').click()
  report.checks.push('无手选实例：点击地面放置橡木木板，保存回读 ID 与 DataVersion，框选填充并撤销')
  await page.locator('#favorite').click()
  await page.locator('#q').fill('')
  await page.locator('#tabs').getByText('收藏').click()
  await oak.waitFor()
  assert.equal(await page.locator('#grid .cell').count(),1)
  await page.locator('#tabs').getByText('方块').click()
  await page.locator('#q').fill('铁剑')
  await page.locator('.inventory-empty').waitFor()
  await page.locator('#tabs').getByText('全部').click()
  await page.locator('[data-id="minecraft:iron_sword"]').waitFor()
  await page.locator('#q').fill('')
  await page.locator('#tabs').getByText('方块').click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelectorAll('#grid .cell').length===48)
  report.checks.push('首次离线打开原版目录，按英文名称选择方块、收藏，方块筛选排除铁剑')
  assert.deepEqual((await page.locator('.qa-nav .qa-item').allTextContents()).slice(0,2),['工作台','灵感台'])
  assert.equal(await page.locator('.qa-nav [data-view-id="building"]').isVisible(),true)
  report.checks.push('实际导航定义：创作只含工作台和灵感台，建筑预览位于资源')
  await checkViewportTheme('light','modmind',true)
  await page.screenshot({path:path.join(work,'first-offline-background-light.png')})
  await checkViewportTheme('dark','modmind',true)
  await page.screenshot({path:path.join(work,'first-offline-background-dark.png')})
  await checkViewportTheme('light','warm',true)
  await checkViewportTheme('light','modmind',true,'color-mix(in srgb, #d4e4e9 80%, white)')
  await page.screenshot({path:path.join(work,'first-offline-custom-color.png')})
  await checkViewportTheme('light')
  await page.screenshot({path:path.join(work,'first-offline-light.png')})
  report.checks.push('首次无资源启动，视口和就近资源入口可用')
  if(themeOnly){
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,680))
    await checkViewportTheme('light','modmind',true)
    await page.screenshot({path:path.join(work,'first-offline-background-light-1080.png')})
    await checkViewportTheme('dark','modmind',true)
    await page.screenshot({path:path.join(work,'first-offline-background-dark-1080.png')})
  }else await checkEmptyNavigation(page,work,report)
  if(!navigationOnly && !themeOnly){
  await page.locator('#sourceBtn').click()
  await page.getByRole('dialog',{name:'资源来源'}).getByRole('button',{name:'选择游戏实例'}).click()
  await page.locator('#grid [data-id^="fixture:"]').first().waitFor({state:'attached'})
  await page.getByRole('button',{name:'关闭资源来源'}).click()
  assert.ok(await page.locator('#ns option[value="fixture"]').count())
  assert.equal(await page.locator('.cell').count(),48)
  await page.getByRole('button',{name:'下一页',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#invFoot').textContent.includes('2 /'))
  await page.locator('#q').fill('测试方块 109')
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelectorAll('.cell').length===1)
  await page.locator('.cell').first().click()
  await page.locator('#q').fill('')
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelectorAll('.cell').length===48)
  report.checks.push('本地实例采集、48 项分页、中文搜索和选择')
  const canvas=await page.locator('#stage').boundingBox()
  await page.mouse.click(canvas.x+canvas.width/2,canvas.y+canvas.height*.58)
  await page.waitForFunction(()=>Number(document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent)>0)
  await page.locator('#saveBtn').click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#projSave').textContent.startsWith('已保存'))
  let before=await page.locator('#stBlocks').innerText()
  await page.locator('#undoBtn').click();assert.equal(await page.locator('#stBlocks').innerText(),'0')
  await page.locator('#redoBtn').click();assert.equal(await page.locator('#stBlocks').innerText(),before)
  const blockCenter=await page.evaluate(()=>{const app=window.__APP__,pos=app.source.getBlocks()[0].pos;return app.vp.project(pos.map(value=>value+.5))})
  await page.locator('#m_pick').click();await page.mouse.click(...blockCenter)
  assert.ok((await page.locator('#selLine').innerText()).includes('fixture:cube_109'))
  await page.locator('#m_erase').click();await page.mouse.click(...blockCenter)
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent==='0')
  await page.locator('#undoBtn').click();assert.equal(await page.locator('#stBlocks').innerText(),before)
  await page.locator('#projHead').click();await page.locator('#projRen').click()
  const rename=page.getByRole('dialog',{name:'重命名建筑'});await rename.getByRole('textbox').fill('离线小屋');await rename.getByRole('button',{name:'重命名',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#projName').textContent==='离线小屋')
  await page.locator('#saveBtn').click()
  await page.screenshot({path:path.join(work,'edited-light-1440.png')})
  report.checks.push('空地放置首块、撤销重做、宿主重命名弹窗和项目文件保存')
  await page.evaluate(()=>window.qaMount(false));await page.waitForFunction(()=>!document.querySelector('.mcp-host'))
  await page.evaluate(()=>window.qaMount());await ready();assert.equal(await page.locator('#stBlocks').innerText(),before)
  assert.equal(await page.locator('#projName').innerText(),'离线小屋')
  report.checks.push('切走再返回恢复建筑和控件，不重复绑定监听')
  await page.locator('#importInput').setInputFiles(path.join(work,'broken.schem'))
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#msg').className.includes('err'))
  assert.equal(await page.locator('#stBlocks').innerText(),before)
  await page.locator('#importInput').setInputFiles(path.join(work,'missing.schem'))
  await page.locator('#fileHead').click()
  await page.locator('#resourceStatus').waitFor();assert.ok((await page.locator('#resourceStatus').innerText()).includes('不存在'))
  await page.locator('#fileHead').click()
  await page.locator('#importInput').setInputFiles(path.join(work,'house.schem'))
  await page.waitForFunction(count=>Number(document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent)===count,house.blocks.length)
  before=String(house.blocks.length)
  await page.locator('#projHead').click();await page.locator('#projRen').click()
  const renameHouse=page.getByRole('dialog',{name:'重命名建筑'});await renameHouse.getByRole('textbox').fill('离线小屋');await renameHouse.getByRole('button',{name:'重命名',exact:true}).click()
  await page.locator('#saveBtn').click();await page.waitForFunction(()=>document.querySelector('.mcp-host').dataset.dirty==='false')
  await page.waitForFunction(()=>document.querySelector('.mcp-host').dataset.sceneReady==='true')
  await page.locator('#fileHead').click()
  assert.equal(await page.locator('#resourceStatus').isVisible(),false)
  await page.locator('#fileHead').click()
  await page.locator('#fileHead').click();await page.locator('#matBtn').click()
  assert.equal(await page.locator('#dlgBody tbody tr').count(),3)
  await page.keyboard.press('Escape');assert.equal(await page.locator('#dlg').isVisible(),false)
  await page.screenshot({path:path.join(work,'house-light-1440.png')})
  await checkViewportTheme('light','modmind',true)
  await page.screenshot({path:path.join(work,'house-background-light-1440.png')})
  await checkViewportTheme('light')
  const framing=await page.evaluate(()=>{const app=window.__APP__,vp=app.vp,rect=document.querySelector('.mcp-host').shadowRoot.querySelector('#stage').getBoundingClientRect(),size=app.source.getSize();const corners=[];for(const x of [0,size[0]])for(const y of [0,size[1]])for(const z of [0,size[2]])corners.push(vp.project([x,y,z]));return {corners,rect:{x:rect.x,y:rect.y,right:rect.right,bottom:rect.bottom}}})
  assert.ok(framing.corners.every(([x,y])=>x>=framing.rect.x && x<=framing.rect.right && y>=framing.rect.y && y<=framing.rect.bottom),JSON.stringify(framing))
  report.checks.push('损坏导入保留当前建筑，重试导入独立建筑，原件随项目保留')
  report.checks.push('拾取、删除与撤销，缺资源时保留数据并提示，材料清单和 Esc 关闭')
  const rpc = await connectMcp()
  const docs=await rpc('tools/call',{name:'modmind_mc_building_documents',arguments:{}})
  assert.ok(!docs.result.isError,JSON.stringify(docs));const id=await page.evaluate(()=>document.querySelector('.mcp-host').dataset.documentId)
  const captured=await rpc('tools/call',{name:'modmind_mc_building_capture',arguments:{id,view:'viewport'}})
  assert.ok(!captured.result.isError,JSON.stringify(captured));const png=captured.result.content.find(item=>item.type==='image');assert.ok(png)
  assert.equal(JSON.parse(captured.result.content[0].text).view,'viewport')
  const liveImage=decode(Buffer.from(png.data,'base64'))
  const canvasSize=await page.locator('#stage').evaluate(canvas=>[canvas.width,canvas.height])
  assert.deepEqual([liveImage.width,liveImage.height],canvasSize)
  const background=liveImage.data.subarray(0,3)
  assert.ok(liveImage.data.some((channel,i)=>i%4<3 && Math.abs(channel-background[i%4])>20))
  await fs.writeFile(path.join(work,'mcp-house.png'),Buffer.from(png.data,'base64'))
  report.checks.push('真实 stdio MCP 发现和查询建筑，返回与已保存版本一致的 PNG 图片')
  await page.locator('#fileHead').click()
  await page.locator('#expSchem').click()
  // Electron handles downloads through session.DownloadItem; its native download
  // does not emit Playwright Page's browser-download event.
  let exportedDownload
  const downloadDeadline=Date.now()+20000
  while(Date.now()<downloadDeadline){exportedDownload=await app.evaluate(()=>globalThis.mcPreviewQaDownload);if(exportedDownload)break;await new Promise(resolve=>setTimeout(resolve,100))}
  assert.equal(exportedDownload?.state,'completed',JSON.stringify(exportedDownload))
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#msg').textContent.includes('已导出'))
  if(await page.locator('#filePop').isVisible())await page.locator('#fileHead').click()
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,680))
  await page.evaluate(()=>window.qaTheme('dark'))
  await checkSurfaceNavigation(page,report,work)
  await page.screenshot({path:path.join(work,'dark-1080.png')})
  const rects=await page.evaluate(()=>{const root=document.querySelector('.mcp-host').shadowRoot;return [...root.querySelectorAll('#bar button:not([hidden]),#editbar>.btn,#toolGroup button')].filter(node=>node.getClientRects().length).map(node=>({id:node.id,x:node.getBoundingClientRect().x,right:node.getBoundingClientRect().right}))})
  assert.ok(rects.every(rect=>rect.x>=172 && rect.right<=1080),JSON.stringify(rects))
  await page.locator('#mirrorHead').click();await page.screenshot({path:path.join(work,'dark-view-menu-1080.png')});await page.locator('#mirrorHead').click()
  await page.evaluate(()=>window.qaTheme('light','warm'))
  await page.screenshot({path:path.join(work,'custom-light-1080.png')})
  report.checks.push('1080×680 工具栏、视图菜单、深浅和其他主题')
  await page.evaluate(async()=>{await window.qaMount(false);await window.qa.switchProject()});await page.evaluate(()=>window.qaMount());await ready()
  await page.locator('#grid.catalog-list .cell').first().waitFor()
  assert.equal(await page.locator('#stBlocks').innerText(),'0');assert.equal(await page.locator('#ns option[value="fixture"]').count(),0)
  await page.evaluate(async()=>{await window.qaMount(false);await window.qa.switchProject()});await page.evaluate(()=>window.qaMount());await ready()
  assert.equal(await page.locator('#projName').innerText(),'离线小屋');assert.equal(await page.locator('#stBlocks').innerText(),before)
  report.checks.push('切换宿主项目：建筑和资源隔离，返回恢复')
  const files=await fs.readdir(path.join(work,'exports'));const schem=files.find(file=>file.endsWith('.schem'));assert.ok(schem)
  const roundTrip=toApiJson(readBuildFile(await fs.readFile(path.join(work,'exports',schem)),schem),schem)
  assert.equal(roundTrip.blocks.length,house.blocks.length)
  report.checks.push('实际下载的 Schem 文件回读，方块数量保持一致')
  const activeId=await page.evaluate(()=>document.querySelector('.mcp-host').dataset.documentId)
  const current=await rpc('tools/call',{name:'modmind_mc_building_documents',arguments:{id:activeId}})
  const currentDoc=JSON.parse(current.result.content[0].text).document
  assert.equal(currentDoc.build.dataVersion,3465)
  const external=await rpc('tools/call',{name:'modmind_mc_building_save',arguments:{operation:'rename',id:activeId,expectedRevision:currentDoc.revision,name:'工作台更新的建筑'}})
  assert.ok(!external.result.isError,JSON.stringify(external))
  await page.locator('#saveBtn').click();await page.locator('#saveRecovery').waitFor()
  await page.locator('#saveCopy').click();await page.locator('#saveRecovery').waitFor({state:'hidden'})
  assert.notEqual(await page.evaluate(()=>document.querySelector('.mcp-host').dataset.documentId),activeId)
  const preserved=await rpc('tools/call',{name:'modmind_mc_building_documents',arguments:{id:activeId}})
  assert.equal(JSON.parse(preserved.result.content[0].text).document.name,'工作台更新的建筑')
  report.checks.push('MCP 与界面并发修改拒绝覆盖，视口草稿可另存，外部版本保留')
  await page.evaluate(build=>localStorage.setItem('mc-preview:autosave',JSON.stringify({build})),{name:'旧版会话',dataVersion:3465,size:[2,1,1],palette:house.palette.slice(0,1),blocks:[{pos:[0,0,0],state:0}]})
  await page.evaluate(()=>window.qaMount(false));await page.evaluate(()=>window.qaMount());await ready()
  await page.locator('#projHead').click();await page.locator('#legacyImport').click()
  await page.getByRole('dialog',{name:'恢复旧版建筑存档'}).getByRole('button',{name:'恢复上次会话'}).click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#projName').textContent==='旧版会话')
  assert.equal(await page.locator('#stBlocks').innerText(),'1')
  assert.ok(await page.evaluate(()=>localStorage.getItem('mc-preview:autosave')))
  await page.locator('#projHead').click();await page.locator('#newBtn').click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent==='0')
  await page.locator('#projInput').setInputFiles(path.join(work,'house.schem'))
  await page.locator('#projApply').waitFor();await page.locator('#projApply').click()
  await page.waitForFunction(count=>Number(document.querySelector('.mcp-host').shadowRoot.querySelector('#stBlocks').textContent)===count,house.blocks.length)
  await page.locator('#undoBtn').click();assert.equal(await page.locator('#stBlocks').innerText(),'0')
  await page.locator('#redoBtn').click();assert.equal(await page.locator('#stBlocks').innerText(),String(house.blocks.length))
  await page.locator('#saveBtn').click()
  await page.locator('#projHead').click();await page.locator('#projDel').click()
  await page.getByRole('alertdialog',{name:'删除建筑'}).getByRole('button',{name:'删除建筑',exact:true}).click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.querySelector('#projName').textContent==='旧版会话')
  assert.ok((await fs.readdir(path.join(project,'structures'))).some(file=>file.includes('.deleted-')))
  report.checks.push('旧版存档明确恢复并保留原数据，新建建筑、导入投影补全、撤销重做及删除恢复副本')
  if(realInstance){
    const realHouse={...house,name:'本地原版资源验收',palette:[{Name:'minecraft:stone_bricks',Properties:{}},{Name:'minecraft:oak_planks',Properties:{}},{Name:'minecraft:bricks',Properties:{}}]}
    await fs.writeFile(path.join(work,'real-house.schem'),writeSchem(realHouse))
    const realCapture=await page.evaluate(async directory=>{const project=await window.qa.project();return window.modmind.featurePlugins.invoke('mc-game-assets','pull:run',{instanceDir:directory,projectPath:project.path})},realInstance)
    await page.locator('#importInput').setInputFiles(path.join(work,'real-house.schem'))
    await page.waitForFunction(()=>{
      const host=document.querySelector('.mcp-host')
      return host.dataset.sceneReady==='true' && host.shadowRoot.querySelector('#projName').textContent==='real-house'
    },undefined,{polling:100,timeout:120000})
    assert.equal(await page.locator('#projBar').isVisible(),false)
    await page.evaluate(()=>window.qaMount(false));await page.evaluate(()=>window.qaMount());await ready()
    await page.locator('#fitBtn').click()
    await page.locator('#saveBtn').click()
    await page.waitForFunction(()=>document.querySelector('.mcp-host').dataset.dirty==='false')
    await page.evaluate(()=>window.qaTheme('light'));await page.screenshot({path:path.join(work,'real-vanilla-light-1080.png')})
    await page.evaluate(()=>window.qaTheme('dark'));await page.screenshot({path:path.join(work,'real-vanilla-dark-1080.png')})
    report.realCapture={count:realCapture.count,instance:realInstance}
    report.checks.push('本机 Minecraft 1.20.1 客户端资源：实际采集、贴图模型、建筑导入和深浅主题画面')
  }
  }
  }
  assert.deepEqual(errors,[])
} catch(error) {report.failure=String(error);report.lastState=await page.evaluate(()=>document.querySelector('.mcp-host')?.shadowRoot?.textContent.slice(-4000));await page.screenshot({path:path.join(work,'failure.png')});throw error}
finally {child?.kill();reader?.close();await fs.writeFile(path.join(work,'report.json'),JSON.stringify(report,null,2));await app.close();console.log(JSON.stringify(report,null,2))}
