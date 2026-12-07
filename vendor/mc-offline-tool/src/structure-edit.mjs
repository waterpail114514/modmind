import { stateStringOf } from '../preview/src/edits.js'

const air = 'minecraft:air'
const isAir = name => /^minecraft:(?:air|cave_air|void_air)$/.test(name)

function parseBlock(text) {
  const match = typeof text === 'string' && text.length <= 512 &&
    /^([a-z0-9_.-]+:[a-z0-9_./-]+)(?:\[([a-z0-9_]+=[a-z0-9_.-]+(?:,[a-z0-9_]+=[a-z0-9_.-]+)*)\])?$/.exec(text)
  if (!match) throw new Error('使用完整方块 ID，例如 minecraft:oak_stairs[facing=north,half=bottom]')
  const pairs = match[2]?.split(',').map(pair => pair.split('=')) ?? []
  const props = Object.fromEntries(pairs)
  if (Object.keys(props).length !== pairs.length) throw new Error('方块状态含重复属性')
  return { Name: match[1], Properties: props }
}

export function editBlocks(build, operations, maxBlocks) {
  if (!Array.isArray(operations) || !operations.length || operations.length > 256) throw new Error('每批需要 1 至 256 项操作')
  const {size} = build
  const palette = build.palette.slice()
  const keys = palette.map(entry => stateStringOf(entry.Name, entry.Properties))
  const indices = new Map(keys.map((key, i) => [key, i]))
  const index = ([x,y,z]) => (x * size[1] + y) * size[2] + z
  const cells = new Map(build.blocks.map(block => [index(block.pos), block]))
  const before = new Map()
  let visited = 0
  const stateAt = block => block && !isAir(palette[block.state].Name) ? keys[block.state] : air
  for (const op of operations) {
    if (!['fill','clear','replace'].includes(op?.op)) throw new Error('未知建筑编辑操作')
    const ends = [op.from, op.to ?? op.from]
    for (const pos of ends) {
      if (!Array.isArray(pos) || pos.length !== 3 || pos.some((n,i) => !Number.isInteger(n) || n < 0 || n >= size[i])) throw new Error('编辑坐标超出建筑尺寸')
    }
    const lo = ends[0].map((n,i) => Math.min(n,ends[1][i]))
    const hi = ends[0].map((n,i) => Math.max(n,ends[1][i]))
    visited += hi.reduce((volume,n,i) => volume * (n - lo[i] + 1), 1)
    if (visited > 1000000) throw new Error('单批编辑最多访问 100 万格，请拆分区域')
    const entry = op.op === 'clear' ? {Name:air} : parseBlock(op.block)
    const target = isAir(entry.Name) ? air : stateStringOf(entry.Name,entry.Properties)
    const match = op.op === 'replace' ? parseBlock(op.match) : undefined
    const filter = match && (isAir(match.Name) ? air : stateStringOf(match.Name,match.Properties))
    for (let x=lo[0]; x<=hi[0]; x++) for (let y=lo[1]; y<=hi[1]; y++) for (let z=lo[2]; z<=hi[2]; z++) {
      const pos = [x,y,z], key = index(pos), current = stateAt(cells.get(key))
      if ((filter && current !== filter) || current === target) continue
      if (!before.has(key)) before.set(key,current)
      if (target === air) cells.delete(key)
      else {
        if (!indices.has(target)) {
          if (palette.length >= 20000) throw new Error('建筑最多支持 2 万种方块状态')
          indices.set(target,palette.length)
          keys.push(target)
          palette.push(entry)
        }
        cells.set(key,{pos,state:indices.get(target)})
        if (cells.size > maxBlocks) throw new Error('建筑最多支持 25 万个方块')
      }
    }
  }
  let changedBlocks = 0
  for (const [key,previous] of before) if (stateAt(cells.get(key)) !== previous) changedBlocks++
  return {build:{...build,palette,blocks:[...cells.values()]},changedBlocks}
}
