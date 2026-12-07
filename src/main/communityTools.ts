import Ajv from 'ajv'
import type { FeaturePluginCatalogEntry, FeaturePluginDefinition, FeaturePluginDiscoveredTool, FeaturePluginInvocationContext } from '../shared/featurePlugins'
import type { CommunityDraft, CommunitySource } from '../shared/community'
import type { CommunityService } from './communityService'

const id = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,128}$' }
const schema = (properties: Record<string, unknown>, required: string[]) => ({ type: 'object', additionalProperties: false, properties, required })
export const communityTools: FeaturePluginDiscoveredTool[] = [
  { pluginId: 'community', name: 'modmind_community_query', action: 'query', description: 'Query the authenticated ModMind community: capabilities, accepted terms state, verified works or your own works, and work details. Cursor pagination; does not accept terms or download files.', permission: 'read', projectRequired: true,
    inputSchema: schema({ operation: { enum: ['overview','list','detail'] }, workId: id, scope: { enum: ['verified','mine'] }, category: { enum: ['PLUGIN','MOD','MODPACK'] }, q: { type: 'string', maxLength: 100 }, cursor: { type: 'string', maxLength: 4096 }, limit: { type: 'integer', minimum: 1, maximum: 50 } }, ['operation']) },
  { pluginId: 'community', name: 'modmind_community_manage', action: 'manage', description: 'Use ONLY when the user explicitly requests community publishing, downloading, installing, or copying a community work; never publish or upload to ModMind community unprompted. Prepare the current project release or extension for community publishing; download and verify a currently certified work; install it through the normal trust dialog; or create an independent development copy when available. Publishing requires a prepared sourceId, complete draft and confirmed=true; the host presents the concrete upload for user confirmation. Never accepts community terms on behalf of the user. Returns actual resulting state.', permission: 'write', projectRequired: true,
    inputSchema: schema({ operation: { enum: ['prepare','download','install','publish','import'] }, workId: id, downloadId: id, sourceId: id, confirmed: { type: 'boolean' }, draft: schema({ name: { type: 'string', minLength: 1, maxLength: 80 }, summary: { type: 'string', minLength: 1, maxLength: 200 }, description: { type: 'string', minLength: 1, maxLength: 10000 }, version: { type: 'string', minLength: 1, maxLength: 40 }, releaseNotes: { type: 'string', maxLength: 10000 } }, ['name','summary','description','version']) }, ['operation']) }
]
const ajv = new Ajv({ strictTypes: false }), checks = new Map(communityTools.map(tool => [tool.action, ajv.compile(tool.inputSchema)]))
export const communityDefinition: FeaturePluginDefinition = { format: 'modmind-feature', apiVersion: 2, hostVersion: '1.5.0-plugintest', id: 'community', name: 'ModMind 社区', version: '1.0.0', main: 'main.cjs', renderer: 'renderer.js', style: 'renderer.css',
  actions: communityTools.map(tool => ({ id: tool.action, handler: tool.action, permission: tool.permission, inputSchema: tool.inputSchema, projectRequired: true })), tools: communityTools }
export const communityCatalog: FeaturePluginCatalogEntry = { id: 'community', name: 'ModMind 社区', version: '1.0.0', builtin: true, installed: true, enabled: true, available: true, state: 'ready', installHint: '', manifest: communityDefinition }
export interface CommunityToolHost {
  service(): CommunityService
  projectPath: string
  assertActive(): void
  prepare(): Promise<CommunitySource>
  confirmPublish(sourceId: string, draft: CommunityDraft): Promise<boolean>
  import?(downloadId: string): Promise<unknown>
}
export async function invokeCommunityTool(host: CommunityToolHost, action: string, input: Record<string, unknown>, context: FeaturePluginInvocationContext): Promise<unknown> {
  host.assertActive()
  if (context.projectPath !== host.projectPath || !checks.get(action)?.(input)) throw new Error('社区工具参数或项目范围无效')
  if (context.readOnly && action !== 'query') throw new Error('只读会话禁止下载、安装或上传社区作品')
  context.signal?.throwIfAborted()
  const service = host.service()
  if (action === 'query') {
    if (input.operation === 'overview') return service.overview()
    if (input.operation === 'detail') return service.detail(input.workId as string)
    const { operation: _operation, workId: _workId, ...query } = input
    return service.list(query)
  }
  switch (input.operation) {
    case 'prepare': return host.prepare()
    case 'download': return service.download(input.workId as string, context.signal)
    case 'install': return service.install(input.downloadId as string)
    case 'import': if (!host.import) throw new Error('请在开发者工作台使用“从社区下载”导入此包'); return host.import(input.downloadId as string)
    case 'publish': {
      if (input.confirmed !== true || !input.draft || !input.sourceId) throw new Error('提交需要完整发布草稿、sourceId 和明确确认')
      service.assertSourceScope(input.sourceId as string, host.projectPath)
      if (!await host.confirmPublish(input.sourceId as string, input.draft as unknown as CommunityDraft)) return { status: 'cancelled' }
      host.assertActive(); service.assertSourceScope(input.sourceId as string, host.projectPath)
      return { status: 'submitted', work: await service.publish(input.sourceId as string, input.draft as unknown as CommunityDraft, context.signal) }
    }
  }
  throw new Error('未知社区动作')
}
