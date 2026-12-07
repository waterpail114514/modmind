import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import D from '../../vendor/mc-offline-tool/preview/vendor/deepslate.umd.cjs'
import { writeSchem } from '../../vendor/mc-offline-tool/preview/api.mjs'
import { decode } from '../../vendor/mc-offline-tool/src/png.mjs'

export async function checkSpecial({page,app,project,work,glassClient,rpc,report}) {
  if (glassClient) await fs.copyFile(glassClient,path.join(project,'client.jar'))
  const build={size:[12,5,7],blocks:[],palette:[],dataVersion:3955}
  function fill(min,max,name,props={}) {
    const state=build.palette.push({Name:'minecraft:'+name,Properties:props})-1
    for(let x=min[0];x<=max[0];x++) for(let y=min[1];y<=max[1];y++) for(let z=min[2];z<=max[2];z++)
      build.blocks.push({pos:[x,y,z],state})
  }
  fill([0,0,0],[11,0,6],'smooth_stone')
  fill([3,1,0],[8,3,0],'birch_planks')
  fill([1,1,2],[1,1,3],'water',{level:'0'})
  fill([1,1,4],[1,1,4],'water',{level:'3'})
  fill([1,1,5],[1,1,5],'water',{level:'7'})
  fill([3,1,2],[3,1,2],'chest',{facing:'south',type:'right'})
  fill([4,1,2],[4,1,2],'chest',{facing:'south',type:'left'})
  fill([6,1,2],[6,1,2],'chest',{facing:'south'})
  fill([8,1,3],[8,1,3],'oak_stairs',{facing:'south'})
  fill([9,1,3],[9,1,3],'oak_slab')
  fill([10,1,1],[10,1,1],'red_bed',{facing:'north',part:'head'})
  fill([10,1,2],[10,1,2],'red_bed',{facing:'north',part:'foot'})
  const file=D.NbtFile.read(writeSchem(build))
  file.root.set('Entities',new D.NbtList([
    D.NbtTag.fromString('{Id:"minecraft:item_frame",Pos:[5.5d,2.5d,1.03125d],Facing:3b,Item:{id:"minecraft:diamond",count:1},ItemRotation:1b}'),
    D.NbtTag.fromString('{Id:"minecraft:glow_item_frame",Pos:[7.5d,2.5d,1.03125d],Facing:3b,Item:{id:"minecraft:stone",count:1}}')
  ]))
  const filename=path.join(work,'special-gallery.schem')
  await fs.writeFile(filename,file.write())
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,680))
  await page.locator('#importInput').setInputFiles(filename)
  await page.waitForFunction(()=>{
    const h=document.querySelector('.mcp-host')
    return h.dataset.sceneReady==='true' && h.shadowRoot.querySelector('#projName').textContent==='special-gallery'
  })
  await page.locator('#saveBtn').click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').dataset.dirty==='false')
  const id=await page.locator('.mcp-host').getAttribute('data-document-id')
  async function call(tool,args) {
    const result=(await rpc('tools/call',{name:'modmind_mc_building_'+tool,arguments:args})).result
    assert.ok(!result.isError,result.content[0]?.text)
    return result.content
  }
  const {document}=JSON.parse((await call('documents',{id}))[0].text)
  assert.equal(document.build.frames.length,2)
  assert.equal(document.build.blocks.length,build.blocks.length)
  await page.screenshot({path:path.join(work,'special-editor.png')})
  await page.evaluate(()=>{
    const vp=window.__APP__.vp
    vp.setGrid(false)
    vp.lookFrom([5.5,2.5,2.4],[5.5,2.5,1.05])
    vp.draw()
  })
  const live=(await call('capture',{id,view:'viewport'})).find(item=>item.type==='image')
  const livePixels=decode(Buffer.from(live.data,'base64')).data
  async function shot(id,camera,name) {
    const content=await call('capture',{id,camera})
    const bytes=Buffer.from(content.find(c=>c.type==='image').data,'base64')
    if (name) await fs.writeFile(path.join(work,name+'.png'),bytes)
    return decode(bytes)
  }
  const front={position:[6,4.7,11.8],lookAt:[5.4,1.35,2]}
  await shot(id,front,'special-gallery')
  const frameCamera={position:[5.5,2.5,2.4],lookAt:[5.5,2.5,1.05]}
  const frame=await shot(id,frameCamera,'special-frame')
  const {frames,...blocks}=document.build
  delete blocks.original
  const comparison=JSON.parse((await call('save',{operation:'create',build:{...blocks,frames:[]}}))[0].text)
  const empty=await shot(comparison.document.id,frameCamera)
  let pixels=0
  for (let i=0;i<frame.data.length;i+=4) if (Math.abs(frame.data[i]-empty.data[i])+Math.abs(frame.data[i+1]-empty.data[i+1])+Math.abs(frame.data[i+2]-empty.data[i+2])>30) pixels++
  assert.ok(pixels>3000,'Imported frame must be visibly distinct from the wall')
  if (glassClient) {
    const diamond=data=>data.some((v,i)=>i%4===0 && v<130 && data[i+1]>140 && data[i+2]>125)
    assert.ok(diamond(frame.data),'Saved frame should contain the diamond sprite')
    assert.ok(diamond(livePixels),'Editor frame should contain the same sprite')
  }
  report.checks.push('实际 Schem 导入、编辑器保存、MCP 回读与室内截图验证，展示框与墙面有可测的像素差异')
}
