import { activate as createPreview } from '../../vendor/mc-offline-tool/preview-feature/backend/main.js'
import { bindProjectRuntime } from '../../vendor/mc-offline-tool/src/host-runtime.mjs'
import { app, BrowserWindow } from 'electron'
import path from 'node:path'
import { saveCaptureForReply } from './src/main/captureFile'
import type { NativeFeatureHost } from '../../src/main/index'
import { sameProjectPath } from '../../src/main/projectPath'
import { findVanillaClient } from '../../src/main/vanillaClientAssets'
import { createItemSearch } from '../../src/shared/itemEditor'
import { listVanillaItems } from '../item-editor/src/main/itemCatalogService'
import { bundledVanillaItems } from '../item-editor/src/main/itemCatalogBundled'
import type { FeaturePluginInvocationContext } from '../../src/shared/featurePlugins'
// @ts-expect-error The shared viewer core is JavaScript.
import { queryDocuments, changeDocument, editDocument } from '../../vendor/mc-offline-tool/src/structure-store.mjs'
// @ts-expect-error The shared viewer core is JavaScript.
import { statesOfBuild } from '../../vendor/mc-offline-tool/preview/src/structure-scene.js'

interface CaptureInput {
  projectPath: string
  id: string
  expectedRevision?: number
  view?: string
  resolution?: 'standard' | 'high'
  lighting?: 'neutral' | 'daylight'
  camera?: {position: [number,number,number]; lookAt: [number,number,number]}
}

export function activate({ host, pluginDirectory }: { host: NativeFeatureHost; pluginDirectory: string }) {
  function projectFor(path: string) {
    const project = host.requireProject()
    if (!sameProjectPath(project.path, path)) throw new Error('项目已经切换，请重新打开建筑预览')
    return project
  }
  const cacheDirectory = app?.getPath('userData')
  const preview = createPreview({
    createItemSearch,
    vanillaItems(projectPath) {
      return listVanillaItems(projectFor(projectPath).minecraftVersion, undefined, cacheDirectory)
    },
    async vanillaResources(projectPath) {
      const version = projectFor(projectPath).minecraftVersion
      const client = await findVanillaClient(projectPath, version, projectPath, cacheDirectory)
      const catalog = bundledVanillaItems(version) ?? (client ? [] : await listVanillaItems(version, undefined, cacheDirectory))
      return { version, client, catalog, dataVersion: catalogDataVersions[version] }
    }
  })
  function saved(input: {projectPath: string; id: string; expectedRevision?: number}) {
    const { document } = queryDocuments(input)
    if (input.expectedRevision !== undefined && input.expectedRevision !== document.revision) throw new Error('建筑已更新，请重新读取当前修订')
    return document
  }
  // Render one WebGL capture at a time when an agent requests several angles together.
  let captureTail = Promise.resolve()
  let pendingCaptures = 0
  async function capture(input: CaptureInput, context: FeaturePluginInvocationContext) {
    if (pendingCaptures >= 6) throw new Error('建筑截图队列已满，请等当前图片完成后重试')
    pendingCaptures++
    const result = captureTail.then(() => {
      context.signal?.throwIfAborted()
      projectFor(input.projectPath)
      return renderCapture(input, context)
    })
    captureTail = result.then(() => {}, () => {})
    try {
      return await result
    } finally {
      pendingCaptures--
    }
  }
  async function renderCapture(input: CaptureInput, context: FeaturePluginInvocationContext) {
    const document = saved(input)
    const receipt = {status:'captured', id:document.id, revision:document.revision, blocks:document.build.blocks.length, gameVerified:false}
    const { camera } = input
    if (camera && Math.hypot(...camera.position.map((value,i) => value - camera.lookAt[i])) < 0.001) {
      throw new Error('相机站位与注视点太近，请选择另一个注视点')
    }
    const preferViewport = !input.view && input.resolution !== 'high' && input.lighting !== 'daylight'
    if (!camera && (input.view === 'viewport' || preferViewport)) for (const window of BrowserWindow?.getAllWindows?.() ?? []) {
      if (window.isDestroyed()) continue
      const scene = await window.webContents.executeJavaScript(`(() => {
        const host = document.querySelector('.mcp-host');
        if(!host || host.dataset.projectPath !== ${JSON.stringify(context.projectPath)} || host.dataset.documentId !== ${JSON.stringify(input.id)} || host.dataset.dirty !== 'false' || host.dataset.sceneReady !== 'true') return null;
        const canvas = host.shadowRoot?.getElementById('stage');
        if(!canvas || Number(host.dataset.revision) !== ${document.revision}) return null;
        const rect = canvas.getBoundingClientRect();
        if(rect.width < 1 || rect.height < 1) return null;
        return {dataUrl:canvas.toDataURL('image/png'),renderWarnings:JSON.parse(host.dataset.renderWarnings || '[]')};
      })()`).catch(() => null)
      if (scene?.dataUrl.startsWith('data:image/png;base64,')) return {...receipt,view:'viewport',...scene}
    }
    if (input.view === 'viewport') throw new Error('当前没有与已保存版本一致的可见视口，请打开建筑或选择 overview')
    let window: BrowserWindow | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const close = () => { if (window && !window.isDestroyed()) window.destroy() }
    try {
      const {size,palette,blocks,frames} = document.build
      const scene = await preview.preview_scene({projectPath:input.projectPath,states:statesOfBuild({palette,frames})})
      context.signal?.throwIfAborted()
      window = new BrowserWindow({show:false, width:768, height:576, useContentSize:true,
        webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false,partition:'mc-preview-capture'}})
      context.signal?.addEventListener('abort',close,{once:true})
      timer = setTimeout(close,30000)
      await window.loadFile(path.join(pluginDirectory,'assets','capture','index.html'))
      const view = camera ? 'camera' : input.view ?? 'overview'
      const args = [{size,palette,blocks,frames},scene,view,camera ?? null,input.resolution ?? 'standard',input.lighting ?? 'neutral'].map(value => JSON.stringify(value)).join(',')
      const image = await window.webContents.executeJavaScript(`window.renderSavedBuild(${args})`)
      return {...receipt,view,...(camera && {camera}),resourceSource:scene.resourceSource,...image}
    } finally {
      clearTimeout(timer)
      context.signal?.removeEventListener('abort', close)
      close()
    }
  }
  return bindProjectRuntime({ ...preview,
    prepareSources: async (input: { projectPath: string }) => {
      const project = projectFor(input.projectPath)
      if (host.featurePluginService.enabled('mc-game-assets')) return true
      if (!host.requestOptionalComponent) throw new Error('请在「功能与下载」中安装或启用「游戏资源库」')
      return host.requestOptionalComponent('mc-game-assets', project.path)
    }, preview_documents: queryDocuments, preview_save: changeDocument,
    preview_edit: async (input: {projectPath: string; id?: string; dataVersion?: number; operations: {block?: string}[]}) => {
      if (!input.id && input.dataVersion === undefined) {
        const block = input.operations.find(op => op.block)?.block ?? 'minecraft:stone'
        const scene = await preview.preview_scene({projectPath:input.projectPath,states:[block]})
        input.dataVersion = scene.dataVersion
      }
      return editDocument(input)
    },
    preview_export: (input: {projectPath: string; id?: string; expectedRevision?: number; format: string; allowLossy?: boolean}) => {
      if (!input.id) return preview.preview_export(input)
      const document = saved({...input,id:input.id})
      return {...preview.preview_export({...input,build:document.build}),id:document.id,revision:document.revision}
    },
    preview_capture: capture,
    preview_capture_for_reply: async (input: CaptureInput & {caption?: string}, context: FeaturePluginInvocationContext) => {
      const image = await capture(input,context)
      context.signal?.throwIfAborted()
      projectFor(input.projectPath)
      const file = await saveCaptureForReply(input.projectPath, image, input.caption ?? '建筑预览', context.signal)
      return {...image,...file}
    }
  })
}

// dataVersion in PrismarineJS/minecraft-data data/pc/common/protocolVersions.json, for bundled catalogs.
const catalogDataVersions: Record<string, number> = {
  '1.18.2': 2975, '1.20.1': 3465, '1.21': 3953, '1.21.1': 3955, '26.2': 4903, '26.3': 5023
}
