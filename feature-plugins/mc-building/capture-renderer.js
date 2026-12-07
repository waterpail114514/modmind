import * as deepslateNS from '../../vendor/mc-offline-tool/preview/vendor/deepslate.umd.cjs'
import * as glMatrixNS from '../../vendor/mc-offline-tool/preview/vendor/gl-matrix.js'
import { buildResources } from '../../vendor/mc-offline-tool/preview/src/resources.js'
import { structureFrom, sceneWarnings } from '../../vendor/mc-offline-tool/preview/src/structure-scene.js'
import { createViewport } from '../../vendor/mc-offline-tool/preview/src/viewport.js'
import { applyDaylight } from './capture-daylight.js'

const directions = {overview:[1,0.85,-1], north:[0,0,-1], south:[0,0,1], east:[1,0,0], west:[-1,0,0], top:[0,1,0]}

export async function renderSavedBuild(build,scene,view,camera,resolution,lighting) {
  const D = deepslateNS.default || deepslateNS
  window.glMatrix = glMatrixNS.default || glMatrixNS
  const resources = await buildResources(D, {
    assets:{blockstates:scene.blockstates,models:scene.models,textures:scene.uv}, opaque:scene.flags, atlasUrl:scene.atlas
  })
  const {st} = structureFrom(build,D)
  const canvas = document.querySelector('canvas')
  const viewport = createViewport(D,{canvas,structure:st,resources:resources.resources,pixelRatio:resolution === 'high' ? 2 : 1})
  try {
    if (lighting === 'daylight') {
      const casters = new Set(scene.flags?.opaque)
      for (const id of scene.flags?.nonSelfCulling ?? []) casters.delete(id)
      for (const id of scene.flags?.transparent ?? []) casters.delete(id)
      applyDaylight(viewport,build,casters)
    }
    viewport.setBackdrop(lighting === 'daylight' ? [0.75,0.83,0.90] : [0.77,0.8,0.82])
    viewport.setGrid(false)
    if (camera) {
      viewport.lookFrom(camera.position, camera.lookAt)
    } else {
      viewport.fitContent()
      const {yr,xr} = viewport.anglesFor(directions[view])
      viewport.setAngles(yr,xr,{animate:false})
    }
    viewport.draw()
    const renderWarnings = sceneWarnings(scene,resources)
    if (camera) {
      const cell = camera.position.map(Math.floor)
      const block = st.isInside(cell) && st.getBlock(cell)
      if (block) renderWarnings.push(`相机所在格 [${cell.join(', ')}] 有 ${block.state.getName()}，视线受挡时请移动站位`)
    }
    return {dataUrl:canvas.toDataURL('image/png'),lighting,renderWarnings}
  } finally {
    viewport.dispose()
  }
}
