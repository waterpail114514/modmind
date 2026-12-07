import { manualImageRequest } from '../../src/main/manualImageRequest'
import { saveGeneratedImages } from '../../src/main/saveGeneratedImages'
import { scopedFilePath } from '../../src/main/scopedFilePath'
import { ImageStudioService, type ImageStudioServiceOptions } from './src/main/imageStudioService'
import type { FeaturePluginInvocationContext, FeaturePluginRuntime } from '../../src/shared/featurePlugins'
import type { ImageConnectionSource, ImageProcessingOptions } from '../../src/shared/imageStudio'
import type { NativeFeatureHost } from '../../src/main/index'
import { dialog } from 'electron'
import path from 'node:path'
import { promises as fs } from 'node:fs'
import { isJavaLoader } from '../../src/shared/projectPlatform'
import { nativeActions } from '../sdk/native'

export function activate(options: ImageStudioServiceOptions & { host?: NativeFeatureHost; emitEvent?: (name: string, value: unknown) => void; confirmConnectionChange?: (detail: string) => Promise<boolean> }): ImageStudioService & FeaturePluginRuntime {
  const service = new ImageStudioService(options)
  const host = options.host
  const decode = (dataUrl: unknown) => {
    if (typeof dataUrl !== 'string') throw new Error('图片数据格式无效')
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl)
    if (!match) throw new Error('只支持 PNG、JPEG 或 WebP 图片')
    const bytes = Buffer.from(match[2], 'base64')
    if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('图片不能为空且不能超过 20 MB')
    return { bytes, extension: match[1] === 'jpeg' ? 'jpg' : match[1] }
  }
  const safeName = (value: unknown) => String(value || 'modmind-image').replace(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 180) || 'modmind-image'
  const actions = {
    info: (input: Record<string, unknown>) => service.describe(input.includeModels === true || typeof input.imageProvider === 'string' || typeof input.connection === 'string', typeof input.imageProvider === 'string' ? input.imageProvider : undefined, input.connection as ImageConnectionSource | undefined),
    selectConnection: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      const confirm = async (model: string) => {
        context.signal?.throwIfAborted()
        const target = input.connection === 'custom' ? '已配置的自定义图片 API' : '账号额度 · ' + (input.imageProvider || '自动线路')
        const detail = [path.basename(context.projectPath || '') || '当前工作区', target, model].join('\n')
        const allowed = options.confirmConnectionChange ? await options.confirmConnectionChange(detail) : (await dialog.showMessageBox({ type: 'question', message: '更改这个项目后续使用的生图连接？', detail, buttons: ['保留当前选择', '更改连接'], defaultId: 0, cancelId: 0 })).response === 1
        if (!allowed) throw new Error('已保留当前生图连接')
        context.signal?.throwIfAborted()
      }
      const result = await service.selectConnection(input as Parameters<ImageStudioService['selectConnection']>[0], context.surface === 'workbench' ? confirm : undefined)
      options.emitEvent?.('connectionChanged', {})
      return result
    },
    configureCustomApi: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('请在图像工坊中配置图片 API')
      const result = await service.configureCustomApi(input as Parameters<ImageStudioService['configureCustomApi']>[0])
      options.emitEvent?.('connectionChanged', {})
      return result
    },
    generate: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      context.signal?.throwIfAborted()
      const project = host?.requireProject()
      if (context.projectPath && project?.path !== context.projectPath) throw new Error('项目已经切换，请重新生成图片')
      const toolDirectory = (project?.toolDataDirectory ?? '.modmind').replaceAll('\\', '/')
      const outputRelative = path.posix.join(toolDirectory, 'image-studio', 'generated')
      if (project) {
        await scopedFilePath(project.path, toolDirectory)
        await scopedFilePath(project.path, outputRelative)
      }
      const generated = await service.generate(input, 'agent', context.signal)
      return saveGeneratedImages(generated, project?.path, outputRelative, options.userDataDir, context.signal?.aborted === true)
    },
    perfectPixel: (input: Record<string, unknown>) => service.process('perfect-pixel', String(input.dataUrl), { perfectPixel: input.perfectPixel } as ImageProcessingOptions),
    removeBackground: (input: Record<string, unknown>) => service.process('remove-background', String(input.dataUrl))
  }
  const native = host ? nativeActions(host) : { actions: {}, handle: () => undefined }
  native.handle('image-studio:getSettings', () => service.getSettings())
  native.handle('image-studio:saveSettings', async (_, input) => {
    const saved = await service.saveSettings(input)
    options.emitEvent?.('connectionChanged', {})
    return saved
  })
  native.handle('image-studio:capabilities', (_, route) => service.capabilities(route))
  native.handle('image-studio:generate', (event, request) => manualImageRequest(event.sender, request, (input, signal) => service.generate(input, 'manual', signal)))
  native.handle('image-studio:process', (_, operation, dataUrl, input) => service.process(operation, dataUrl, input))
  native.handle('image-studio:history', () => service.history())
  native.handle('image-studio:revealApiKey', () => service.revealApiKey())
  native.handle('image-studio:saveAsset', async (_, dataUrl, suggestedName) => {
    const { bytes, extension } = decode(dataUrl)
    const selected = await dialog.showSaveDialog({ defaultPath: `${safeName(suggestedName)}.${extension}`, filters: [{ name: 'Image', extensions: [extension] }] })
    if (selected.canceled || !selected.filePath) return null
    await fs.writeFile(selected.filePath, bytes)
    return selected.filePath
  })
  native.handle('image-studio:saveToProject', async (_, dataUrl, suggestedName) => {
    const project = host!.requireProject()
    host!.assertProjectMutationAllowed(project.path, '加入图片')
    const { bytes, extension } = decode(dataUrl)
    const directory = project.kind === 'modpack' ? 'overrides/modmind-images' : isJavaLoader(project.loader) ? `src/main/resources/assets/${project.namespace}/textures/modmind` : 'resource_pack/textures/modmind'
    const relative = `${directory}/${safeName(suggestedName)}.${extension}`
    const output = path.resolve(project.path, ...relative.split('/'))
    await fs.mkdir(path.dirname(output), { recursive: true })
    const canonical = path.relative(await fs.realpath(project.path), await fs.realpath(path.dirname(output)))
    if (canonical.startsWith('..') || path.isAbsolute(canonical)) throw new Error('图片目标通过链接指向项目外部')
    await fs.writeFile(output, bytes)
    return relative
  })
  return Object.assign(service, { actions: { ...actions, ...native.actions } })
}
