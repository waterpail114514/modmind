import {test} from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createRequire} from 'node:module'
import {validateBuild,queryDocuments,changeDocument} from '../vendor/mc-offline-tool/src/structure-store.mjs'
import {parseNbt,readNbtFile} from '../vendor/mc-offline-tool/src/nbt.mjs'
import {readBuildFile} from '../vendor/mc-offline-tool/src/schem-reader.mjs'
import {writeSchem,writeLitematic} from '../vendor/mc-offline-tool/preview/api.mjs'
import {structureToBuildJson} from '../vendor/mc-offline-tool/preview/src/io.js'
import {decode} from '../vendor/mc-offline-tool/src/png.mjs'
import {createSceneAssets} from '../vendor/mc-offline-tool/preview/scene-assets.mjs'
import {readFrames, validateFrames} from '../vendor/mc-offline-tool/src/item-frames.mjs'
import {structureFrom, statesOfBuild} from '../vendor/mc-offline-tool/preview/src/structure-scene.js'
import {renderingStructure, placedDefinition} from '../vendor/mc-offline-tool/preview/src/placed-meshes.js'
import {makeDaylightMap} from '../feature-plugins/mc-building/capture-daylight.js'
const require=createRequire(import.meta.url),D=require('../vendor/mc-offline-tool/preview/vendor/deepslate.umd.cjs')
test('daylight projects opaque eaves over the quay and leaves the roof and glass sunlit',()=>{
  const palette=[{Name:'minecraft:stone'},{Name:'minecraft:glass'}]
  const blocks=[]
  for(let x=1;x<=4;x++) for(let z=5;z<=8;z++) blocks.push({pos:[x,4,z],state:0})
  blocks.push({pos:[9,4,8],state:1})
  const shade=makeDaylightMap([16,10,14],blocks,palette,new Set(['minecraft:stone']))
  assert.equal(shade({x:6,y:1,z:5}),1)
  assert.equal(shade({x:3,y:5,z:7}),0)
  assert.equal(shade({x:12,y:1,z:6}),0)
})
test('special atlas uses renderer textures, fallback silhouettes and complete variants',()=>{
  const names=['water','lava','chest','oak_slab','oak_stairs','oak_fence','red_bed','oak_sign','bell','shulker_box']
  const ids=names.map(n=>'minecraft:'+n)
  const provider=createSceneAssets({catalogBlocks:new Set(ids)})
  const scene=provider.buildForStates(ids)
  for (const key of ['block/water_still','block/water_flow','block/lava_still','entity/chest/normal','entity/bed/red','entity/signs/oak','entity/bell/bell_body','entity/shulker/shulker'])
    assert.ok(scene.uv['minecraft:'+key],key)
  for (const id of ['minecraft:chest','minecraft:water','minecraft:red_bed']) assert.deepEqual(scene.blockstates[id].variants,{})
  assert.deepEqual(scene.flags.transparent,['minecraft:water'])
  assert.equal(scene.defaults['minecraft:oak_slab'].type,'bottom')
  assert.equal(Object.keys(scene.blockstates['minecraft:oak_stairs'].variants).length,40)
  assert.equal(scene.blockstates['minecraft:oak_fence'].multipart.length,5)
})

test('water levels meet at a shared sloping edge and a waterlogged slab keeps its solid mesh',()=>{
  const b={size:[4,2,2],palette:[{Name:'minecraft:water',Properties:{level:'0'}},{Name:'minecraft:water',Properties:{level:'6'}},
    {Name:'minecraft:oak_slab',Properties:{waterlogged:'true'}}],blocks:[{pos:[0,0,0],state:0},{pos:[1,0,0],state:1},{pos:[3,0,0],state:2}]}
  const {st}=structureFrom(b,D)
  const res={getBlockFlags:()=>({opaque:false}),previewDefaults:{'minecraft:oak_slab':{type:'bottom'}},getTextureUV:()=>[0,0,1,1]}
  const blocks=renderingStructure(D,st,res).getBlocks()
  const [a,c,slab,water]=blocks.map(x=>x.state),p=a.getProperties(),q=c.getProperties()
  assert.equal(p.corners[1],q.corners[0])
  assert.ok(q.corners[0]>q.corners[1])
  assert.ok(p.hidden[5] && q.hidden[4])
  assert.equal(slab.getProperty('type'),'bottom')
  assert.equal(slab.isWaterlogged(),false)
  assert.equal(water.getName().toString(),'modmind_preview:water')
  assert.deepEqual(st.getBlock([3,0,0]).state.getProperties(),{waterlogged:'true'})
  const mesh=placedDefinition(D,'modmind_preview:water',res).getMesh(null,p)
  assert.equal(mesh.quads.length,5)
  assert.equal(mesh.quads[0].v1.pos.y,p.corners[2])
})

test('frames follow each format’s coordinate origin, six orientations and stay out of the block palette',()=>{
  const e={id:'minecraft:glow_item_frame',Facing:5,Pos:[0.1,1.5,0.5],Item:{id:'minecraft:diamond'},ItemRotation:3}
  const expected={id:e.id,pos:[1,1,0],facing:'east',item:'minecraft:diamond',rotation:3}
  const size=[4,3,2]
  assert.deepEqual(readFrames({entities:[{nbt:e,blockPos:[0,1,0]}],blocks:[{pos:[-1,0,0]}]},size),[expected])
  assert.deepEqual(readFrames({entities:[{nbt:e,blockPos:new Int32Array([1,1,0])}],blocks:[]},size),[expected])
  assert.deepEqual(readFrames({Offset:[300,0,-80],Entities:[{...e,Id:e.id,Pos:[1.1,1.5,0.5]}]},size),[expected])
  assert.deepEqual(readFrames({Regions:{test:{Position:{x:7,y:2,z:3},Size:{x:-2,y:3,z:2},Entities:[e]}}},size),[expected])
  for (const [i,facing] of ['down','up','north','south','west','east'].entries()) {
    assert.equal(readFrames({Entities:[{...e,Facing:i}]},size)[0].facing,facing)
  }
  assert.throws(()=>validateFrames([{...expected,pos:[9,2,1]}],size),/展示框/)
  const build={size,palette:[],blocks:[],frames:[expected]}
  assert.match(statesOfBuild(build)[0],/preview_item=minecraft:diamond/)
  assert.equal(structureFrom(build,D).st.getBlocks().length,0)
})

test('older saved imports recover frame previews from the original without changing edits or revision',()=>{
  const projectPath=fs.mkdtempSync(path.join(os.tmpdir(),'preview-saved-frame-'))
  try {
    const file=D.NbtFile.read(writeSchem(building))
    file.root.set('Entities',new D.NbtList([D.NbtTag.fromString('{Id:"minecraft:item_frame",Pos:[0.5d,0.5d,0.03d],Facing:3b}')]))
    const old={...building,blocks:[],losses:['1 个实体不会写入导出文件'],original:{name:'old.schem',dataBase64:Buffer.from(file.write()).toString('base64')}}
    const {document}=changeDocument({projectPath,operation:'create',build:old})
    const saved=queryDocuments({id:document.id,projectPath}).document
    assert.equal(saved.revision,1)
    assert.equal(saved.build.blocks.length,0)
    assert.equal(saved.build.frames[0].facing,'south')
  } finally {fs.rmSync(projectPath,{recursive:true,force:true})}
})
const building={name:'Directions',dataVersion:3955,size:[2,1,1],palette:[{Name:'minecraft:oak_stairs',Properties:{facing:'north',half:'bottom',shape:'straight',waterlogged:'false'}},{Name:'minecraft:oak_stairs',Properties:{facing:'south',half:'top',shape:'straight',waterlogged:'false'}}],blocks:[{pos:[0,0,0],state:0},{pos:[1,0,0],state:1}]}
test('RGB and grayscale PNG textures retain the transparent sample from tRNS',()=>{
  // Each two-pixel strip contains the keyed sample followed by a neighboring color.
  const strips = [
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAABnRSTlMAEQAiADO3P0o7AAAAD0lEQVR4nGMQVDIWVDIBAAKOAM7kJ3ZAAAAAAElFTkSuQmCC',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABBAAAAAAUuc1XAAAAAnRSTlMAB+j3WJsAAAAKSURBVHicY6gAAAB6AHmzYbV7AAAAAElFTkSuQmCC',
    'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAAAAADRSSBWAAAAAnRSTlMAB+j3WJsAAAALSURBVHicY2DnAAAAGQAQjh3oSwAAAABJRU5ErkJggg==',
  ]
  for(const strip of strips){
    const {data}=decode(Buffer.from(strip,'base64'))
    assert.deepEqual([data[3],data[7]],[0,255])
  }
})
test('a missing glass texture keeps its model and the offline pane keeps its connections',()=>{
  const id='minecraft:red_stained_glass', pane='minecraft:glass_pane', texture='minecraft:block/red_stained_glass'
  const provider=createSceneAssets({catalogBlocks:new Set([id,pane])})
  const assets=provider.load()
  assets.blockstates.set(id,{variants:{'':{model:texture}}})
  assets.models.set(texture,{textures:{all:texture},elements:[{from:[0,0,0],to:[16,16,16],faces:{north:{texture:'#all'}}}]})
  const scene=provider.buildForStates([id,pane])
  assert.deepEqual(scene.missing,[texture])
  assert.deepEqual(scene.flags.transparent,[id])
  assert.ok(scene.uv[texture])
  assert.deepEqual(scene.simplifiedBlocks,[pane])
  const parts=scene.blockstates[pane].multipart
  assert.deepEqual(parts.slice(1).map(part=>Object.keys(part.when)[0]),['north','east','south','west'])
  assert.deepEqual(scene.models[parts[0].apply.model].elements[0].from,[7,0,7])
})
test('actual Deepslate structure preserves different properties of the same block',()=>{
  const structure=new D.Structure(building.size)
  for(const block of building.blocks){const entry=building.palette[block.state];structure.addBlock(block.pos,entry.Name,entry.Properties)}
  const result=structureToBuildJson(structure)
  assert.notEqual(result.blocks[0].state,result.blocks[1].state)
  assert.equal(result.palette[result.blocks[1].state].Properties.facing,'south')
})
test('export keeps source DataVersion and direction properties in both formats',()=>{
  for(const [format,writer] of [['schem',writeSchem],['litematic',writeLitematic]]){
    const bytes=writer(building),root=readNbtFile(bytes).value
    assert.equal(root.DataVersion || root.MinecraftDataVersion,3955)
    const result=readBuildFile(bytes,'directions.'+format)
    assert.equal(result.palette[result.blocks[1].p].props.facing,'south')
  }
})

test('Litematic signed region sizes retain relative placement and invalid references stay invalid',()=>{
  const file=D.NbtFile.read(writeLitematic(building)),regions=file.root.getCompound('Regions'),key=[...regions.keys()][0],first=regions.getCompound(key);
  first.getCompound('Position').set('x',new D.NbtInt(3));
  first.getCompound('Size').set('x',new D.NbtInt(-2));
  const second=D.NbtCompound.fromJson(first.toJson());
  second.getCompound('Position').set('x',new D.NbtInt(0));
  second.getCompound('Size').set('x',new D.NbtInt(2));
  regions.set('second',second);
  const result=readBuildFile(Buffer.from(file.write()),'signed.litematic');
  assert.equal(result.size.x,4);
  assert.deepEqual(result.blocks.map(block=>block.x),[2,3,0,1]);
  const single=D.NbtFile.read(writeLitematic(building)),region=single.root.getCompound('Regions').getCompound(key);
  region.set('BlockStates',new D.NbtLongArray([3n]));
  const corrupt=readBuildFile(Buffer.from(single.write()),'corrupt.litematic');
  assert.equal(corrupt.stats.skippedBadRef,1);
})
test('truncated NBT compounds and oversized list claims fail with bounded reads',()=>{
  assert.throws(()=>parseNbt(Buffer.from([10,0,0,10,0,0])),/不完整/)
  assert.throws(()=>parseNbt(Buffer.from([10,0,0,9,0,1,97,10,127,255,255,255])),/长度/)
})
test('invalid coordinates, duplicate blocks and oversized bounds are rejected',()=>{
  assert.throws(()=>validateBuild({...building,size:[2048,2048,2048]}),/尺寸/)
  assert.throws(()=>validateBuild({...building,blocks:[{pos:[2,0,0],state:0}]}),/坐标/)
  assert.throws(()=>validateBuild({...building,blocks:[building.blocks[0],building.blocks[0]]}),/重复/)
  assert.throws(()=>validateBuild({...building,blocks:[{pos:[0,0,0],state:20}]}),/调色板/)
})
test('project documents persist, reject stale edits, preserve backups and isolate projects',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'modmind-structures-')),other=path.join(root,'other');fs.mkdirSync(other)
  try {
    const first=changeDocument({projectPath:root,operation:'create',build:building}).document
    assert.equal(queryDocuments({projectPath:other}).items.length,0)
    assert.throws(()=>changeDocument({projectPath:root,operation:'save',id:first.id,expectedRevision:3,build:building}),/更新/)
    const second=changeDocument({projectPath:root,operation:'rename',id:first.id,expectedRevision:1,name:'Renamed'}).document
    assert.equal(second.revision,2)
    assert.equal(queryDocuments({projectPath:root,id:first.id}).document.build.name,'Renamed')
    assert.equal(JSON.parse(fs.readFileSync(path.join(root,'structures',first.id+'.modmind.json.bak'),'utf8')).revision,1)
    changeDocument({projectPath:root,operation:'delete',id:first.id,expectedRevision:2})
    assert.equal(queryDocuments({projectPath:root}).items.length,0)
    assert.ok(fs.readdirSync(path.join(root,'structures')).some(name=>name.includes('.deleted-')))
    assert.throws(()=>queryDocuments({projectPath:root,id:'../escape'}),/ID/)
  }finally{fs.rmSync(root,{recursive:true,force:true})}
})
