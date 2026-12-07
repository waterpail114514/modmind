import { manageProjectItem, queryProjectItems } from './src/main/itemEditorOperations'
import { capturePlacement } from './src/main/capturePlacement'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { readPlacement, readWearablePlacement } from './src/main/itemPlacement'
import { isWearableSlot } from './placement'
import { inspectProjectItemAppearance, refreshFtbQuestResources } from '../ftb-quests/src/main/ftbquesticonservice'
import { diagnosticIpcOperations } from '../../src/main/diagnosticOperations'
import { diagnosticArguments } from '../../src/main/diagnosticContext'
import { sameProjectPath } from "../../src/main/projectPath"
import { importItemTexture, listManagedItems, removeManagedItem, saveManagedItem } from "./src/main/itemEditorService"
import { listVanillaItems } from "./src/main/itemCatalogService"
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, safeStorage, screen, shell, Tray } from "electron"
import type { ItemEditorSaveInput } from "../../src/shared/itemEditor"
import type { NativeFeatureHost } from '../../src/main/index'
import type { FeaturePluginInvocationContext } from '../../src/shared/featurePlugins'

export function activate(options: { host: NativeFeatureHost; pluginDirectory?: string }) {
const host = options.host
const directory = options.pluginDirectory ?? __dirname
let skin: string | undefined
const playerSkin = async () => skin ??= 'data:image/png;base64,' + (await readFile(path.join(directory,'assets','placement','player-slim.png'))).toString('base64')
const actions: Record<string, (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => unknown> = {}
const preview = async (input: Record<string, unknown>, remote: boolean, context: FeaturePluginInvocationContext) => {
  const project = host.requireProject()
  if (input.refresh === true) await refreshFtbQuestResources(project)
  const { icon, reason, sources } = await inspectProjectItemAppearance(project, input.id, remote)
  const model = icon?.modelPreview
  if (context.surface && model) {
    return { id: input.id, reason, sources, elements: model.elements.length, assets: Object.entries(model.textures).slice(0, 4).map(([name, dataUrl]) => ({ name, dataUrl })) }
  }
  return { id: input.id, dataUrl: icon?.url ?? '', model, reason, sources }
}
actions.query = async (input, context) => {
  const project = host.requireProject()
  if (input.operation === 'preview') return preview(input, false, context)
  if (input.operation === 'placement-image') return capturePlacement(directory,project,input,await playerSkin())
  if (input.operation === 'placement' && isWearableSlot(input.slot)) {
    const state = await readWearablePlacement(project, input.id)
    return context.surface ? state : { ...state, skinDataUrl: await playerSkin() }
  }
  if (input.operation === 'placement' && !context.surface) {
    const [{ state }, skinDataUrl] = await Promise.all([readPlacement(project,input.id),playerSkin()])
    return { ...state, skinDataUrl }
  }
  return queryProjectItems(project,input,() => listVanillaItems(project.minecraftVersion,undefined,app.getPath('userData')))
}
actions['preview-reference'] = (input, context) => preview(input, true, context)
actions.manage = input => {
  const project = host.requireProject()
  host.assertProjectMutationAllowed(project.path, '编辑物品')
  return manageProjectItem(project, input)
}
const diagnosticHandle = (channel: string, handler: (event: import('electron').IpcMainInvokeEvent, ...args: any[]) => unknown): void => { actions[channel] = (input, context) => diagnosticIpcOperations.run('feature-ipc', channel, { input: diagnosticArguments(channel, input.args as unknown[]), projectPath: context.projectPath, pluginId: "item-editor" }, () => handler(host.event(), ...(input.args as any[]))) }
diagnosticHandle('itemEditor:list', async (_event, projectPath: string) => {
    const project = host.requireProject();
    if (typeof projectPath !== 'string' || !sameProjectPath(projectPath, project.path))
        throw new Error('项目已经切换，请重新打开物品编辑器');
    return listManagedItems(project);
});
diagnosticHandle('itemEditor:catalog', async (_event, projectPath: string) => {
    const project = host.requireProject();
    if (typeof projectPath !== 'string' || !sameProjectPath(projectPath, project.path))
        throw new Error('项目已经切换，请重新打开物品编辑器');
    return listVanillaItems(project.minecraftVersion, undefined, app.getPath('userData'));
});
diagnosticHandle('itemEditor:save', async (_event, projectPath: string, input: ItemEditorSaveInput) => {
    const project = host.requireProject();
    if (typeof projectPath !== 'string' || !sameProjectPath(projectPath, project.path))
        throw new Error('项目已经切换，请重新打开物品编辑器');
    return manageProjectItem(project, { operation: 'save', definition: input });
});
diagnosticHandle('itemEditor:remove', async (_event, projectPath: string, id: string, revision: number) => {
    const project = host.requireProject();
    if (typeof projectPath !== 'string' || !sameProjectPath(projectPath, project.path))
        throw new Error('项目已经切换，请重新打开物品编辑器');
    return manageProjectItem(project, { operation: 'remove', id, revision });
});
diagnosticHandle('itemEditor:importTexture', async (_event, projectPath: string) => {
    const project = host.requireProject();
    if (typeof projectPath !== 'string' || !sameProjectPath(projectPath, project.path))
        throw new Error('项目已经切换，请重新打开物品编辑器');
    const selection = await dialog.showOpenDialog(host.mainWindow!, { title: '导入物品贴图', properties: ['openFile'], filters: [{ name: 'PNG 图片', extensions: ['png'] }] });
    if (selection.canceled || !selection.filePaths[0])
        return null;
    if (!sameProjectPath(project.path, host.requireProject().path))
        throw new Error('项目已经切换，请重新导入贴图');
    return importItemTexture(project, selection.filePaths[0]);
});

return { actions, importItemTexture, listManagedItems, removeManagedItem, saveManagedItem, listVanillaItems,  }
}
