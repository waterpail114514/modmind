// Project opaque full cubes onto the ground along a fixed sun direction.
// Each texel stores the highest intersection of that light ray with a caster.
export function makeDaylightMap(size, blocks, palette, opaqueNames) {
  const sunX = 0.8, sunZ = 0.6
  const spanX = size[0] + sunX * size[1], spanZ = size[2] + sunZ * size[1]
  const scale = Math.min(3, 1022 / Math.max(spanX, spanZ))
  const width = Math.ceil(spanX * scale) + 2, height = Math.ceil(spanZ * scale) + 2
  const offsetZ = sunZ * size[1]
  const depth = new Float32Array(width * height).fill(-Infinity)
  const casters = palette.map(state => opaqueNames.has(state.Name))
  for (const {pos: [x, y, z], state} of blocks) {
    if (!casters[state]) continue
    const left = Math.floor((x + sunX * y) * scale)
    const right = Math.ceil((x + 1 + sunX * (y + 1)) * scale)
    const top = Math.floor((z - sunZ * (y + 1) + offsetZ) * scale)
    const bottom = Math.ceil((z + 1 - sunZ * y + offsetZ) * scale)
    for (let j = top; j < bottom; j++) {
      const v = (j + 0.5) / scale - offsetZ
      for (let i = left; i < right; i++) {
        const u = (i + 0.5) / scale
        const low = Math.max(y, (u - x - 1) / sunX, (z - v) / sunZ)
        const high = Math.min(y + 1, (u - x) / sunX, (z + 1 - v) / sunZ)
        const index = j * width + i
        if (high >= low && high > depth[index]) depth[index] = high
      }
    }
  }
  return ({x, y, z}) => {
    const u = (x + sunX * y) * scale - 0.5
    const v = (z - sunZ * y + offsetZ) * scale - 0.5
    const i = Math.floor(u), j = Math.floor(v)
    const fx = u - i, fz = v - j
    const bias = y + 0.9 / scale
    let shade = 0
    for (let dz = 0; dz <= 1; dz++) {
      for (let dx = 0; dx <= 1; dx++) {
        const tx = i + dx, tz = j + dz
        if (tx >= 0 && tx < width && tz >= 0 && tz < height && depth[tz * width + tx] > bias) {
          shade += (dx ? fx : 1 - fx) * (dz ? fz : 1 - fz)
        }
      }
    }
    return shade
  }
}

// Reuse the prepared Deepslate geometry, UVs and tint. Only this capture's
// vertex colors change. Transparent surfaces receive light but cast no shadow.
export function applyDaylight(viewport, build, opaqueNames) {
  const shadowAt = makeDaylightMap(build.size, build.blocks, build.palette, opaqueNames)
  const {gl, renderer} = viewport
  for (const mesh of renderer.chunkBuilder.getMeshes()) {
    const colors = new Float32Array(mesh.quads.length * 12)
    let index = 0
    for (const quad of mesh.quads) {
      const n = quad.v1.normal
      // Meter exposure for a horizontal sunlit surface. Keep a warm highlight
      // on the south facade and enough sky fill to read partly shaded bays.
      const direct = Math.min(1, Math.max(0, -0.8 * n.x + n.y + 0.6 * n.z))
      for (const vertex of quad.vertices()) {
        const sun = direct * (1 - shadowAt(vertex.pos))
        colors[index++] = vertex.color[0] * (0.72 + 0.54 * sun)
        colors[index++] = vertex.color[1] * (0.75 + 0.40 * sun)
        colors[index++] = vertex.color[2] * (0.80 + 0.23 * sun)
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh.colorBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, colors)
  }
}
