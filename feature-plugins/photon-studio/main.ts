import path from 'node:path'
import type { NativeFeatureHost } from '../../src/main/index'
import type { FeaturePluginInvocationContext } from '../../src/shared/featurePlugins'
import { defaultTrail, segments } from '../../src/shared/photonTrail'
import { isJavaLoader } from '../../src/shared/projectPlatform'
import { exportTrail, listTrails, readTrail, saveTrail } from './src/main/files'
import { mcpOverview, nativeEdit, nativeQuery } from './src/main/nativeProject'
import type { NativeOverview } from '../../src/shared/photonProject'

export function activate({host, emitEvent}: {host: NativeFeatureHost; emitEvent?: (name: string, value: unknown) => void}) {
  function current(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext, write = false) {
    const project = host.requireProject()
    if (!isJavaLoader(project.loader) || project.kind === 'modpack' || project.kind === 'server-plugin') throw new Error('请先打开 Java Mod 工程')
    if (!ctx.projectPath || path.relative(project.path, ctx.projectPath) || (input.projectPath !== undefined && input.projectPath !== project.path)) throw new Error('项目已切换，请重新打开特效工程')
    if (write) {
      if (ctx.readOnly) throw new Error('当前会话为只读')
      host.assertProjectMutationAllowed(project.path, '写入 Photon 特效')
    }
    return project
  }
  return { actions: {
    async projectQuery(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext) {
      const result=await nativeQuery(current(input,ctx),input)
      return ctx.surface && input.operation==='overview' ? mcpOverview(result as NativeOverview,Number(input.offset??0)) : result
    },
    async projectEdit(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext) {
      const project=current(input,ctx,true)
      const result=await nativeEdit(project,input)
      if (ctx.surface==='workbench' && input.operation!=='export') emitEvent?.('projectChanged',{projectPath:project.path,file:input.file,revision:result.revision})
      return ctx.surface && 'objects' in result ? mcpOverview(result) : result
    },
    async query(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext) {
      const project = current(input, ctx)
      if (input.operation === 'list') return { ...await listTrails(project), template: defaultTrail(), runtimeCompatible: project.loader === 'neoforge' && project.minecraftVersion === '1.21.1' }
      if (input.operation === 'read') return readTrail(project,input.id)
      if (input.operation === 'preview') {
        const doc = await readTrail(project,input.id)
        return { revision: doc.revision, unit: 'blocks', ticksPerSecond:20, persistence:doc.trail.persistence,
          color:doc.trail.color, segments: segments(doc.trail) }
      }
      throw new Error('未知的查询操作')
    },
    async save(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext) {
      const project = current(input, ctx, true)
      const document = await saveTrail(project, input)
      if (ctx.surface === 'workbench') emitEvent?.('saved', { projectPath: project.path, document })
      return document
    },
    async export(input: Record<string, unknown>, ctx: FeaturePluginInvocationContext) {
      const project = current(input, ctx, true)
      if (input.format === 'fx' && (project.loader !== 'neoforge' || project.minecraftVersion !== '1.21.1')) throw new Error('游戏资源目标为 NeoForge 1.21.1，与当前项目版本不同。可导出 Photon 编辑工程。')
      return exportTrail(project, input)
    }
  } }
}
