import path from 'node:path'
import { BrowserWindow } from 'electron'
import type { ProjectInfo } from '../../../../src/shared/types'
import { inspectProjectItemAppearance } from '../../../ftb-quests/src/main/ftbquesticonservice'
import { checkChanges, fittingAnchors, fittingViews, isPlacementSlot, isWearableSlot, slotPose } from '../../placement'
import { projectItemId, readPlacement, readWearablePlacement } from './itemPlacement'

export async function capturePlacement(directory: string, project: ProjectInfo, input: Record<string,unknown>, skin: string) {
  const id = projectItemId(project,input.id), slot = input.slot
  if (typeof slot !== 'string' || !(isPlacementSlot(slot) || isWearableSlot(slot))) throw new Error('请选择要预览的摆放场景')
  const wearing = isWearableSlot(slot)
  if (!wearing && (input.view !== undefined || input.guides !== undefined)) throw new Error('指定视角和参考线仅用于胸前或背部试戴')
  if (input.view !== undefined && (typeof input.view !== 'string' || !Object.hasOwn(fittingViews,input.view))) throw new Error('试戴视角无效')
  const readState = () => wearing ? readWearablePlacement(project,id) : readPlacement(project,id).then(result => result.state)
  const state = await readState()
  const { icon,reason } = await inspectProjectItemAppearance(project,project.namespace+':'+id)
  if (!icon?.modelPreview && !icon?.url) throw new Error(reason || '物品外观尚未就绪')
  const poses = [slotPose(wearing ? state.slots : { ...icon.modelPreview?.display, ...state.slots },slot)]
  if (input.pose) {
    const changes = { [slot]:input.pose }; checkChanges(changes)
    poses.push(changes[slot]!)
  }
  const viewName = wearing ? input.view ?? 'oblique' : undefined
  const args = [{ model:icon.modelPreview, dataUrl:icon.url },slot,poses,skin,viewName,input.guides === true]
  const view = new BrowserWindow({ show:false, width:480,height:270,useContentSize:true,
    webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false, backgroundThrottling:false } })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const render = async () => {
      await view.loadFile(path.join(directory,'assets','placement','capture.html'))
      return await view.webContents.executeJavaScript('window.renderItemPlacement(...' + JSON.stringify(args) + ')') as string[]
    }
    const images = await Promise.race([render(),new Promise<never>((_,reject) => {
      timer=setTimeout(() => reject(new Error('摆放画面渲染超时，请重试')),15000)
    })])
    if ((await readState()).baseline !== state.baseline) throw new Error('渲染期间摆放参数已变化，请重试')
    return { id,slot,baseline:state.baseline,poses,...(wearing ? {view:viewName,guides:input.guides === true,anchor:fittingAnchors[slot]} : {}),
      assets:images.map((dataUrl,i) => ({ name:i ? '调整后' : '当前摆放',dataUrl })) }
  } finally { clearTimeout(timer); if (!view.isDestroyed()) view.destroy() }
}
