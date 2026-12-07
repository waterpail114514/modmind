import { stateStringOf } from './edits.js';

export function structureFrom(build, D) {
  const [sx, sy, sz] = build.size;
  const st = new D.Structure([sx, sy, sz]);
  st.previewFrames = build.frames || [];
  const isAir = (id) => /(^|:)air$|cave_air$|void_air$/.test(id);
  // ★ 三个计数器**分开**（审核员 B5/B6）：出界丢弃、调色板越界（数据损坏）、空气，三者含义完全不同，
  //   合在一个数里用户就会"查错方向"。以前这里 `catch { /* 忽略 */ }`、`if (!p) continue` 全是静默的。
  let placed = 0, skippedAir = 0, skippedBadRef = 0, skippedOutOfBounds = 0;
  for (const b of build.blocks) {
    const p = build.palette[b.state];
    if (!p) { skippedBadRef++; continue; }
    if (isAir(p.Name)) { skippedAir++; continue; }
    try { st.addBlock(b.pos, p.Name, p.Properties || {}); placed++; } catch { skippedOutOfBounds++; }
  }
  return { st, placed, skippedAir, skippedBadRef, skippedOutOfBounds };
}

export function statesOfBuild(build) {
  const out = new Set();
  for (const p of build?.palette || []) if (p && p.Name) out.add(stateStringOf(p.Name, p.Properties || {}));
  for (const f of build?.frames || []) out.add(stateStringOf(f.id,{map:String(f.item==='minecraft:filled_map'),...(f.item && {preview_item:f.item})}));
  return [...out];
}

export function sceneWarnings(scene,resources) {
  const notes=[];
  if(scene.simplifiedBlocks?.length)notes.push(`${scene.simplifiedBlocks.length} 种方块使用简化外观`);
  if(scene.unknownStates?.length)notes.push(`${scene.unknownStates.length} 种方块状态在当前实例中不存在`);
  if(scene.flags?.noModel?.length)notes.push(`${scene.flags.noModel.length} 种方块没有静态模型`);
  if(scene.stats?.missingTextures)notes.push(`缺少 ${scene.stats.missingTextures} 张贴图`);
  if(scene.stats?.atlasFull)notes.push(`${scene.stats.atlasFull} 张贴图超出图集容量`);
  if(resources?.skipped?.length)notes.push(`${resources.skipped.length} 条模型定义无法解析`);
  const items = scene.flags?.frameItems || {};
  const missing = Object.keys(items).filter(id=>!items[id].model && !items[id].layers.length);
  if (missing.length) notes.push(`${missing.length} 种展示框物品缺少模型或贴图（${missing.slice(0,3).join('、')}）`);
  if (items['minecraft:filled_map']) notes.push('展示框地图仅显示物品外观，地图画面保存在世界存档中');
  return notes;
}
