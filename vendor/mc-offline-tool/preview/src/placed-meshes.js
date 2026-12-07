import { inferConnect, SIDES } from './statelogic.js'
// Render-only views of a saved structure. Picking, editing and exports use the original blocks.
const frameId = 'modmind_preview:frame'
const waterId = 'modmind_preview:water'
const lavaId = 'modmind_preview:lava'
const chestId = 'modmind_preview:double_chest'
const shulkerId = 'modmind_preview:shulker'
const neighbours = [[0,1,0],[0,-1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]]
const faces = ['up','down','north','south','west','east']
const fluidOf = s => !s ? null : s.is('lava') ? 'lava' : s.isWaterlogged() ? 'water' : null

function liquidState(D,kind,[x,y,z],get,resources) {
  function height(dx,dz) {
    const s=get([x+dx,y,z+dz])?.state
    if (fluidOf(s)!==kind) return s && !s.isFluid() ? -1 : 0
    if (fluidOf(get([x+dx,y+1,z+dz])?.state)===kind) return 1
    const level=Number(s.getProperty('level') || 0)
    return (8-(level>=8?0:level))/9
  }
  const center=height(0,0), corners=[]
  for (const dz of [-1,1]) for (const dx of [-1,1]) {
    const a=height(dx,0), b=height(0,dz)
    const values=[center,a,b]
    if (a>0 || b>0) values.push(height(dx,dz))
    let sum=0,weight=0
    for (const v of values) if (v>=0) { const w=v>=0.8?10:1; sum+=v*w;weight+=w }
    corners.push(values.includes(1)?1:sum/weight)
  }
  const hidden = neighbours.map(([dx,dy,dz])=>{
    const s=get([x+dx,y+dy,z+dz])?.state
    return fluidOf(s)===kind || !!(s && dy!==1 && resources.getBlockFlags(s.getName())?.opaque)
  })
  return new D.BlockState(kind==='water'?waterId:lavaId,{corners,hidden})
}

export function renderingStructure(D,structure,resources,limit=Infinity) {
  const get = pos => pos[1]<=limit ? structure.getBlock(pos) : null
  const states = new WeakMap()
  function rendered(state) {
    if (states.has(state)) return states.get(state)
    const id=state.getName().toString(), props={...resources.previewDefaults?.[id],...state.getProperties()}
    let result = new D.BlockState(id,props)
    if (resources.chestTextures?.[id] && ['left','right'].includes(props.type))
      result=new D.BlockState(chestId,{...props,texture:resources.chestTextures[id]+(props.type==='left'?'_right':'_left')})
    else if (id==='minecraft:shulker_box') result=new D.BlockState(shulkerId,props)
    else if (/^minecraft:(glow_)?item_frame$/.test(id)) result=new D.BlockState(frameId,{...props,id})
    else if (result.isWaterlogged() && !result.isFluid()) result.isWaterlogged=()=>false
    states.set(state,result)
    return result
  }
  return {getSize:()=>structure.getSize(),getBlock:get,getBlocks() {
    const out=[]
    for (const b of structure.getBlocks()) {
      if (b.pos[1]>limit) continue
      if (!b.state.isFluid()) {
        let state=rendered(b.state)
        const props=state.getProperties(), original=b.state.getProperties()
        // Saved directions win. Fill only directions omitted by a bare/partial builder state.
        if (props.north!==undefined && SIDES.some(side=>original[side]===undefined)) {
          const inferred=inferConnect(state.getName().toString(),props,{
            getAt(dx,dy,dz) {
              const other=get([b.pos[0]+dx,b.pos[1]+dy,b.pos[2]+dz])?.state
              return other && {id:other.getName().toString(),props:other.getProperties()}
            },
            isOpaque:id=>resources.getBlockFlags(id)?.fullCube
          })
          if (inferred) {
            state = new D.BlockState(state.getName(),{...inferred,...original})
            if (state.isWaterlogged()) state.isWaterlogged=()=>false
          }
        }
        out.push({...b,state})
      }
      const fluid=fluidOf(b.state)
      if (fluid) out.push({pos:b.pos,state:liquidState(D,fluid,b.pos,get,resources)})
    }
    for (const f of structure.previewFrames || []) if (f.pos[1]<=limit)
      out.push({pos:f.pos,state:new D.BlockState(frameId,f)})
    return out
  }}
}

function orient(mat4,m,facing) {
  mat4.translate(m,m,[0.5,0.5,0.5])
  if (facing==='up' || facing==='down') mat4.rotateX(m,m,facing==='up'?Math.PI/2:-Math.PI/2)
  else mat4.rotateY(m,m,({south:Math.PI,east:-Math.PI/2,west:Math.PI/2})[facing] || 0)
  mat4.translate(m,m,[-0.5,-0.5,-0.5])
}

function itemFrame(D,res,props,mat4) {
  const mesh=new D.Mesh(), none=D.Cull.none()
  const modelId=D.Identifier.parse(props.id)
  const def=res.getBlockDefinition(modelId)
  if (!props.invisible && def) mesh.merge(def.getMesh(modelId,{map:String(props.item==='minecraft:filled_map')},res,res,none))
  const item=res.frameItems?.[props.item]
  if (item) {
    const model=item.model && res.getBlockModel(item.model)
    let content=model && !model.generationMarker ? model.getMesh(res,none) : undefined
    if (content && !content.isEmpty()) content.transform(model.getDisplayTransform('fixed'))
    else {
      content=new D.Mesh()
      for (const [i,texture] of item.layers.entries()) {
        const layer=D.BlockModel.fromJson({textures:{layer:texture},elements:[{from:[0,0,8-i*0.05],to:[16,16,8-i*0.05],faces:{north:{texture:'#layer',uv:[0,0,16,16]}}}]})
        content.merge(layer.getMesh(res,none))
      }
    }
    const m=mat4.create()
    mat4.translate(m,m,[0.5,0.5,0.92]); mat4.rotateZ(m,m,(props.rotation || 0)*Math.PI/4)
    mat4.scale(m,m,[1/32,1/32,1/32]); mat4.translate(m,m,[-8,-8,-8])
    mesh.merge(content.transform(m))
  }
  const m=mat4.create();orient(mat4,m,props.facing)
  return mesh.transform(m)
}

// Minecraft double-chest skins unwrap each half separately on a 64×64 texture.
function doubleChest(D,res,p,mat4) {
  const left=p.type==='left', lo=left?1:0, hi=left?16:15
  function cuboid(from,to,u,v) {
    const [w,h,d]=to.map((n,i)=>n-from[i])
    const face=(x,y,dx,dy,rotation=0)=>({texture:'#skin',rotation,uv:[x,y,x+dx,y+dy].map(n=>n/4)})
    return {from,to,faces:{west:face(u,v+d,d,h,180),south:face(u+d,v+d,w,h,180),
      east:face(u+d+w,v+d,d,h,180),north:face(u+2*d+w,v+d,w,h,180),
      down:face(u+d,v,w,d),up:face(u+d+w,v,w,d)}}
  }
  const lockX=left?15:0
  const lock=cuboid([lockX,7,0],[lockX+1,11,2],0,0)
  for (const face of Object.values(lock.faces)) face.uv=[0.25,0.25,0.5,1.25]
  const model=D.BlockModel.fromJson({textures:{skin:p.texture},elements:[
    cuboid([lo,0,1],[hi,10,15],0,19),cuboid([lo,10,1],[hi,14,15],0,0),
    lock]})
  const m=mat4.create();orient(mat4,m,p.facing);mat4.scale(m,m,[1/16,1/16,1/16])
  return model.getMesh(res,D.Cull.none()).transform(m)
}

export function placedDefinition(D,id,res) {
  if (![waterId,lavaId,frameId,chestId,shulkerId].includes(id)) return
  return {getMesh(_id,p) {
    if (id===frameId) return itemFrame(D,res,p,window.glMatrix.mat4)
    if (id===chestId) return doubleChest(D,res,p,window.glMatrix.mat4)
    if (id===shulkerId) {
      const state=new D.BlockState('minecraft:white_shulker_box',p)
      return D.SpecialRenderers.getBlockMesh(state,undefined,{...res,getTextureUV:()=>res.getTextureUV('minecraft:entity/shulker/shulker')},D.Cull.none())
    }
    const cull=Object.fromEntries(faces.map((name,i)=>[name,p.hidden[i]]))
    const mesh=D.SpecialRenderers.getBlockMesh(new D.BlockState(id===waterId?'minecraft:water':'minecraft:lava'),undefined,res,cull)
    for (const quad of mesh.quads) quad.forEach(v=>{
      if (v.pos.y>0) v.pos.y=p.corners[(v.pos.z>0.5?2:0)+(v.pos.x>0.5?1:0)]
    })
    return mesh
  }}
}
