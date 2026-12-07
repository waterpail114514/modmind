import { createPlacementScene } from './placementScene'
import type { ItemAppearance } from './itemAppearance'
import type { FittingView, PreviewSlot, Pose } from '../placement'

const render = async (appearance: ItemAppearance, slot: PreviewSlot, poses: Pose[], skin: string, view?: FittingView, guides = false) => {
  const scene = await createPlacementScene(document.querySelector('main')!,appearance,slot,skin)
  try {
    if (view) scene.setView(view)
    scene.setFittingAids(guides,false)
    return poses.map(pose => {
      scene.update(pose)
      const canvas = document.createElement('canvas')
      canvas.width=480; canvas.height=270
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle='#e9ecea'; ctx.fillRect(0,0,canvas.width,canvas.height); ctx.drawImage(scene.canvas,0,0,canvas.width,canvas.height)
      if (slot.startsWith('first')) {
        ctx.fillStyle='#788782'; ctx.fillRect(235,134,11,2); ctx.fillRect(240,129,2,12)
      }
      return canvas.toDataURL('image/png')
    })
  } finally { scene.dispose() }
}
Object.assign(window, { renderItemPlacement: render })
