import { BrowserWindow } from 'electron'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { ItemEditorSaveInput, ItemEditorState } from '../../../../src/shared/itemEditor'
import { sourceItemDefinition } from '../../../../src/shared/itemEditor'
import { listManagedItems, removeManagedItem, saveManagedItem, saveItemPlacement } from './itemEditorService'
import type { PlacementEdit } from '../../placement'
import { projectItemId, readPlacement } from './itemPlacement'

export async function manageProjectItem(project: ProjectInfo, input: Record<string, unknown>): Promise<ItemEditorState & { editedId: string; page: 'item-editor' }> {
  let state: ItemEditorState
  let id: string
  if (input.operation === 'save') {
    const definition = input.definition as ItemEditorSaveInput
    state = await saveManagedItem(project, definition)
    id = definition.item.id
  } else if (input.operation === 'set-placement') {
    id = projectItemId(project, input.id)
    state = await saveItemPlacement(project, id, input.revision, input.placement as PlacementEdit)
  } else if (input.operation === 'edit-source') {
    const { source, changes } = input
    if (typeof input.id !== 'string' || !Number.isSafeInteger(input.revision) ||
        !source || typeof source !== 'object' || !('path' in source) || typeof source.path !== 'string' ||
        !('baseline' in source) || typeof source.baseline !== 'string' ||
        !changes || typeof changes !== 'object' || Array.isArray(changes) || !Object.keys(changes).length ||
        Object.keys(changes).some(key => !['name', 'englishName', 'stackSize'].includes(key))) throw new Error('请提供来源文件、基线及要修改的名称或堆叠数')
    const current = await listManagedItems(project)
    const entry = current.sourceItems?.find(item => item.id === input.id && item.path === source.path)
    if (!entry || source.baseline !== entry.baseline) throw new Error('这条物品的源码在编辑期间被改动，请重新打开后再比较修改')
    const item = { ...sourceItemDefinition(entry), ...changes }
    state = await saveManagedItem(project, { revision: Number(input.revision), source: { path: source.path, baseline: source.baseline }, item })
    id = entry.id
  } else if (input.operation === 'remove' && typeof input.id === 'string' && Number.isSafeInteger(input.revision)) {
    id = input.id
    state = await removeManagedItem(project, id, Number(input.revision))
  } else throw new Error('请提供保存定义，或删除物品的 ID 和当前修订号')
  for (const window of BrowserWindow?.getAllWindows() ?? []) {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) window.webContents.send('itemEditor:changed', { projectPath: project.path, revision: state.revision, id })
  }
  return { ...state, editedId: id, page: 'item-editor' }
}

export async function queryProjectItems(project: ProjectInfo, input: Record<string, unknown>, catalog: () => Promise<unknown>) {
  if (input.operation === 'catalog') return catalog()
  if (input.operation === 'placement') return (await readPlacement(project, input.id)).state
  if (input.operation !== 'list') throw new Error('请选择项目物品或原版参照目录')
  const state = await listManagedItems(project)
  if (input.id === undefined) return state
  if (typeof input.id !== 'string') throw new Error('物品 ID 无效')
  const id = input.id.startsWith(project.namespace + ':') ? input.id.slice(project.namespace.length + 1) : input.id
  return { ...state, items: state.items.filter(item => item.id === id), sourceItems: state.sourceItems?.filter(item => item.id === id) }
}
