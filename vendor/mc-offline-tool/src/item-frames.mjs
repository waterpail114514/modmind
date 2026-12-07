const directions = ['down','up','north','south','west','east']
const isFrame = id => id === 'minecraft:item_frame' || id === 'minecraft:glow_item_frame'
const itemId = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/
export function exportLosses(build) {
  const losses=build.losses || []
  return build.frames?.length && !losses.some(line=>/^\d+ 个实体.*导出|展示框.*导出/.test(line))
    ? [...losses,`${build.frames.length} 个物品展示框不会写入导出文件`] : losses
}
export function validateFrames(frames,size) {
  if (!Array.isArray(frames) || frames.length>8192) throw new Error('每座建筑最多预览 8192 个物品展示框')
  for (const f of frames) {
    if (!isFrame(f?.id) || !Array.isArray(f.pos) || f.pos.length!==3 ||
        f.pos.some((v,i)=>!Number.isInteger(v) || v<0 || v>=size[i]) || !directions.includes(f.facing) ||
        !Number.isInteger(f.rotation) || f.rotation<0 || f.rotation>7 ||
        (f.item!==undefined && (typeof f.item!=='string' || f.item.length>256 || !itemId.test(f.item))) ||
        (f.invisible!==undefined && typeof f.invisible!=='boolean')) throw new Error('物品展示框的位置、朝向或物品数据无效')
  }
}

export function readFrames(root,size) {
  const frames = []
  function collect(rows, offset) {
    for (const row of rows || []) {
      const e = row.nbt ?? row
      const id = e.id ?? e.Id
      if (!isFrame(id)) continue
      // Outer structure coordinates and Sponge Pos are local. TileX/Y/Z can still refer to the original world.
      const xyz = row.blockPos ?? row.pos ?? e.Pos ?? e.block_pos
      if ((!Array.isArray(xyz) && !ArrayBuffer.isView(xyz)) || xyz.length!==3) continue
      const pos = Array.from(xyz,(v,i)=>Math.floor(v+offset[i]))
      if (pos.some((v,i)=>!Number.isInteger(v) || v<0 || v>=size[i])) continue
      const dir = e.facing ?? e.Facing ?? 2
      const facing = directions.includes(dir) ? dir : directions[dir] ?? 'north'
      const rotation = (Number(e.ItemRotation ?? e.item_rotation) || 0) & 7
      const stack = e.Item ?? e.item
      const item = stack?.id
      frames.push({id,pos,facing,rotation,...(itemId.test(item) && item!=='minecraft:air' && {item}),
        ...((e.Invisible || e.invisible) && {invisible:true})})
      if (frames.length>8192) throw new Error('每座建筑最多预览 8192 个物品展示框')
    }
  }
  if (root.Regions) {
    const regions = Object.values(root.Regions), axes=['x','y','z']
    const minimum = axes.map(axis=>regions.reduce((min,r)=>Math.min(min,r.Position[axis]+Math.min(0,r.Size[axis]+1)),Infinity))
    for (const r of regions) collect(r.Entities,axes.map((axis,i)=>r.Position[axis]-minimum[i]))
  } else if (root.entities) {
    const offset=[0,0,0]
    for (const b of root.blocks || []) for (let i=0;i<3;i++) offset[i]=Math.max(offset[i],-b.pos[i])
    collect(root.entities,offset)
  } else collect(root.Entities,[0,0,0])
  return frames
}
