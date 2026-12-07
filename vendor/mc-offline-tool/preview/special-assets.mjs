import D from './vendor/deepslate.umd.cjs'

// Ask the installed renderer itself which resources its built-in mesh uses.
// No WebGL context or client assets are needed for this UV discovery pass.
export function specialTextures(id) {
  if (!id.startsWith('minecraft:')) return []
  const textures = new Set()
  const state = new D.BlockState(D.Identifier.parse(id), {})
  const atlas = {getTextureUV(texture) { textures.add(texture.toString()); return [0, 0, 1, 1] }}
  D.SpecialRenderers.getBlockMesh(state, undefined, atlas, D.Cull.none())
  if (id === 'minecraft:shulker_box') textures.add('minecraft:entity/shulker/shulker')
  return [...textures]
}

export function previewTexture(id) {
  const water = id.includes('block/water_'), lava = id.includes('block/lava_')
  const colors = water ? [187,205,233] : lava ? [245,113,25] : id.includes('/chest/') ? [163,108,54] :
    id.includes('/bed/') ? [156,90,84] : id.includes('sign') || id.includes('item_frame') ? [171,132,86] : [150,144,132]
  const data = Buffer.alloc(16*16*4)
  for (let y=0; y<16; y++) for (let x=0; x<16; x++) {
    const i = (y*16+x)*4, shade = (x+2*y)%9 < 2 ? 0.88 : 1
    colors.forEach((v,k) => { data[i+k] = Math.round(v*shade) })
    data[i+3] = water ? 174 : 255
  }
  return {width:16,height:16,data}
}

export function boxElement(from, to, texture='#all') {
  const faces = Object.fromEntries(['down','up','north','south','west','east'].map(face => [face,{texture}]))
  return {from,to,faces}
}

// Small schematic shapes for common Minecraft blocks when no matching client is installed.
export function schematicShape(id, texture, register) {
  if (!id.startsWith('minecraft:')) return
  const part = (name,boxes) => ({model:register(name,{textures:{all:texture},elements:boxes.map(([a,b])=>boxElement(a,b))})})
  const variants = {}
  if (id.endsWith('_slab')) {
    for (const [type,y,h] of [['bottom',0,8],['top',8,16],['double',0,16]])
      variants['type='+type] = part('slab_'+type,[[[0,y,0],[16,h,16]]])
  } else if (id.endsWith('_stairs')) {
    for (const half of ['top','bottom']) for (const shape of ['straight','inner_left','inner_right','outer_left','outer_right']) {
      const [base,step] = half==='top' ? [8,0] : [0,8]
      const boxes = [[[0,base,0],[16,base+8,16]]]
      const left = shape.endsWith('left'), side = left ? 0 : 8
      if (!shape.startsWith('outer')) boxes.push([[0,step,0],[16,step+8,8]])
      if (shape!=='straight') {
        const z=shape.startsWith('inner')?8:0
        boxes.push([[side,step,z],[side+8,step+8,z+8]])
      }
      const model=part('stairs_'+half+'_'+shape,boxes)
      ;['north','east','south','west'].forEach((f,i)=>{ variants[`facing=${f},half=${half},shape=${shape}`]={...model,y:i*90} })
    }
  } else if (id.endsWith('_fence') || id==='minecraft:iron_bars') {
    const bars = id.endsWith('bars'), lo=bars?7:6, hi=16-lo
    const post=part('post_'+lo,[[[lo,0,lo],[hi,16,hi]]])
    const arm=part('rail_'+lo,bars?[[[7,0,0],[9,16,7]]]:[[[7,6,0],[9,9,6]],[[7,12,0],[9,15,6]]])
    return {multipart:[{apply:post},...['north','east','south','west'].map((f,i)=>({when:{[f]:'true'},apply:{...arm,y:i*90}}))]}
  } else if (id.endsWith('_wall')) {
    const post=part('wall_post',[[[4,0,4],[12,16,12]]])
    const multipart=[{when:{up:'true'},apply:post}]
    for (const [i,side] of ['north','east','south','west'].entries()) for (const h of ['low','tall']) {
      const arm=part('wall_'+h,[[[5,0,0],[11,h==='low'?14:16,8]]])
      multipart.push({when:{[side]:h},apply:{...arm,y:i*90}})
    }
    return {multipart}
  } else if (id.endsWith('_trapdoor') || id.endsWith('_door')) {
    const sides=['north','east','south','west']
    const upright=part('vertical_panel',[[[0,0,13],[16,16,16]]])
    if (id.endsWith('_trapdoor')) {
      for (const half of ['top','bottom']) {
        const y=half==='top'?13:0
        const flat=part('trapdoor_'+half,[[[0,y,0],[16,y+3,16]]])
        for (const [i,facing] of sides.entries()) {
          variants[`facing=${facing},half=${half},open=false`]=flat
          variants[`facing=${facing},half=${half},open=true`]={...upright,y:i*90}
        }
      }
    } else for (const [i,facing] of sides.entries()) for (const hinge of ['left','right']) for (const open of ['true','false']) {
      const turn=open==='false'?0:hinge==='left'?1:3
      variants[`facing=${facing},hinge=${hinge},open=${open}`]={...upright,y:((i+turn)%4)*90}
    }
  } else if (id==='minecraft:snow') {
    for(let n=1;n<=8;n++) variants['layers='+n]=part('snow_'+n,[[[0,0,0],[16,n*2,16]]])
  } else if (id.endsWith('_pressure_plate')) variants['']=part('plate',[[[1,0,1],[15,1,15]]])
  else if (id.endsWith('_carpet')) variants['']=part('carpet',[[[0,0,0],[16,1,16]]])
  else if (/^minecraft:(glow_)?item_frame$/.test(id)) {
    variants['']=part('frame',[[[3,3,15.5],[13,13,16]],[[2,2,15],[14,3,16]],[[2,13,15],[14,14,16]],[[2,3,15],[3,13,16]],[[13,3,15],[14,13,16]]])
  } else return
  return {variants}
}
