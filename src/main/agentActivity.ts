import type { AiActivity } from '../shared/aiActivity'
import type { MCP_TOOL_ROUTES } from './mcpToolRegistry'

const record = (value: unknown): Record<string, any> => value && typeof value === 'object' ? value as Record<string, any> : {}
// 内置路由由类型检查覆盖，插件工具也可以在这里登记中文名。
const labels: Record<string, string> = {
  modmind_cloud_query: '查看云空间',
  modmind_cloud_project: '管理云端备份',
  modmind_version_query: '查找项目快照',
  modmind_version_manage: '管理项目版本',
  modmind_project_knowledge_read: '查阅项目知识',
  modmind_project_knowledge_save: '保存项目知识',
  modmind_inspiration_submit: '提交灵感方案',
  modmind_inspiration_review: '召集评审角色',
  modmind_research: '分析材料',
  modmind_web_search: '搜索资料',
  modmind_web_read: '读取网页',
  modmind_project_info: '读取项目信息',
  modmind_mcp_probe: '检查项目工具连接',
  modmind_project_setup: '创建项目',
  modmind_modpack_modules: '管理自制模组',
  modmind_modpack_optimization_profiles: '查看优化方案',
  modmind_modpack_content_query: '查看整合包内容',
  modmind_modpack_content_manage: '管理整合包内容',
  modmind_modpack_ftb_quests_query: '查看任务书',
  modmind_modpack_restore_ftb_quest_backup: '恢复任务书备份',
  modmind_relationships_audit: '检查依赖与联动',
  modmind_relationships_manage: '管理依赖与联动',
  modmind_workflow_escalate: '切换推理模型',
  modmind_specialist_file: '读写专项文件',
  modmind_workflow_delegate: '分派专项任务',
  modmind_workflow_receipt: '读取工具回执',
  modmind_review_tool_history: '整理长任务上下文',
  modmind_modpack_delegate_module: '分派模组任务',
  modmind_modpack_module_task: '管理模组任务',
  modmind_resource_pack: '管理资源包',
  modmind_sound_library: '浏览音效库',
  modmind_sound_create: '编辑音效',
  modmind_local_server: '管理服务器',
  modmind_creation_context: '整理创作记录',
  modmind_test_session: '操作测试会话',
  modmind_test_observe: '检查游戏状态',
  modmind_test_action: '操作游戏',
  modmind_test_capture: '截取游戏画面',
  modmind_test_scenario: '运行游戏测试步骤',
  modmind_project_files: '查看项目文件',
  modmind_read_project_file: '读取文件',
  modmind_read_document: '读取文档',
  modmind_list_project_directory: '查看目录',
  modmind_project_search: '搜索项目',
  modmind_rename_project: '重命名项目',
  modmind_set_intent: '标记任务类型',
  modmind_apply_edits: '编辑文件',
  modmind_update_todo: '更新任务清单',
  modmind_stage_review: '阶段审核',
  modmind_mapping_search: '搜索名称映射',
  modmind_mapping_class: '查看类映射',
  modmind_dependency_search: '搜索模组依赖',
  modmind_dependency_install: '安装模组依赖',
  modmind_maven_dependency_install: '添加构建依赖',
  modmind_addon_relationships: '查看前置模组',
  modmind_addon_prepare: '准备前置模组',
  modmind_addon_import: '导入前置模组',
  modmind_addon_link_project: '关联前置项目',
  modmind_validate_content: '校验项目内容',
  modmind_test_matrix: '运行项目测试',
  modmind_release_preflight: '检查发布条件',
  modmind_modpack_export: '导出整合包',
  modmind_build_status: '查看构建进度',
  modmind_cancel_build: '取消构建',
  modmind_build_project: '构建项目',
  modmind_test_minecraft: '启动游戏验证',
  modmind_test_rendered: '运行客户端测试',
  modmind_modpack_plan: '规划整合包',
  modmind_modpack_apply_plan: '应用整合包方案',
  modmind_modpack_download_batch: '批量下载模组',
  modmind_modpack_lock: '核对模组版本',
  modmind_modpack_migration_targets: '查找迁移目标',
  modmind_modpack_migration_preview: '预览迁移方案',
  modmind_modpack_migration_apply: '迁移整合包',
  modmind_modpack_migration_history: '查看迁移记录',
  modmind_modpack_migration_undo: '撤销迁移',
  modmind_modpack_download_content: '下载项目内容',
  modmind_mcmod_search: '搜索模组百科',
  modmind_mcmod_files: '查询模组文件',
  modmind_modpack_write_ftb_quest: '编写任务章节',
  modmind_modpack_write_patchouli_book: '编写游戏手册',
  modmind_modpack_read_patchouli_books: '读取游戏手册',
  modmind_modpack_apply_keybinds: '应用按键预设',
  modmind_modpack_build_server: '构建服务端包',
  modmind_modpack_verify_server_join: '验证进服',
  modmind_modpack_apply_optimization_profile: '应用优化方案',
  modmind_modpack_run_server_scenario: '测试服务端',
  modmind_blockbench_project_state: '查看模型结构',
  modmind_blockbench_validate: '校验模型',
  modmind_blockbench_capture_views: '截取模型视图',
  modmind_blockbench_actions: '编辑模型',
  modmind_blockbench_history: '查看模型快照',
  modmind_blockbench_checkpoint: '创建模型快照',
  modmind_blockbench_restore_history: '恢复模型快照',
  modmind_asset_compile_intent: '生成模型草案',
  modmind_asset_preview_intent: '预览模型草案',
  modmind_asset_apply_intent: '应用模型草案',
  modmind_asset_compile_refinement: '拟定微调方案',
  modmind_asset_preview_refinement: '预览模型微调',
  modmind_asset_apply_refinement: '应用模型微调',
  modmind_asset_compile_advanced: '生成进阶模型',
  modmind_asset_preview_advanced: '预览进阶模型',
  modmind_asset_apply_advanced: '应用进阶模型',
  modmind_asset_compile_reference: '照图建模',
  modmind_asset_preview_reference: '预览参考模型',
  modmind_asset_apply_reference: '应用参考模型',
  modmind_asset_visual_review: '评估模型外观',
  modmind_runtime_state: '查看游戏状态',
  modmind_scan_java_homes: '查找运行环境',
  modmind_probe_java_home: '检查运行环境',
  modmind_get_app_settings: '读取应用设置',
  modmind_get_quota_balance: '查看 ModMind 额度',
  modmind_diagnostics: '查看诊断记录',
  modmind_model_image_capability: '检查识图能力',
  modmind_set_app_setting: '修改应用设置',
  modmind_image_studio_info: '查看绘图设置',
  modmind_image_select_connection: '更改项目生图连接',
  modmind_image_generate: '生成图像',
  modmind_image_perfect_pixel: '处理像素图像',
  modmind_image_remove_background: '移除图像背景',
  modmind_image_project_assets: '浏览项目图片',
  modmind_image_read_project_asset: '读取项目图片',
  modmind_plugins_scaffold: '创建插件骨架',
  modmind_plugins_read_source: '读取插件源码',
  modmind_plugins_write_files: '写入插件文件',
  modmind_plugins_reload: '重载插件',
} satisfies Record<keyof typeof MCP_TOOL_ROUTES, string> & Record<string, string>

function filesFromItem(item: Record<string, any>): AiActivity['files'] {
  const args = record(item.arguments)
  const changes = Array.isArray(item.changes) ? item.changes : Array.isArray(args.edits) ? args.edits : []
  return changes.slice(0, 100).flatMap((change: unknown) => {
    const value = record(change)
    if (typeof value.path !== 'string') return []
    const kind = typeof value.kind === 'string' ? value.kind : record(value.kind).type
    const diff = typeof value.diff === 'string' ? value.diff.split('\n') : undefined
    const count = (text: unknown) => typeof text === 'string' && text ? text.replace(/\n$/, '').split('\n').length : 0
    return [{ path: value.path, operation: kind === 'add' || (!diff && !value.oldText && typeof value.newText === 'string') ? 'create' as const : kind === 'delete' ? 'delete' as const : 'edit' as const,
      ...(diff ? { added: diff.filter(line => line.startsWith('+') && !line.startsWith('+++')).length, removed: diff.filter(line => line.startsWith('-') && !line.startsWith('---')).length }
        : typeof value.newText === 'string' ? { added: count(value.newText), removed: count(value.oldText) } : {}) }]
  })
}

/** Adapts native lifecycle notifications; it never executes or replays an action. */
export class AgentActivityTracker {
  private items = new Map<string, AiActivity>()
  private lastOutput = new Map<string, number>()
  private taskIds = new Map<string, string>()
  private aliases = new Map<string, string>()
  constructor(private publish: (id: string, activity: AiActivity) => void, private now = () => new Date().toISOString()) {}

  item(value: unknown, completed = false): void {
    const item = record(value)
    if (typeof item.id !== 'string' || !['commandExecution', 'fileChange', 'webSearch', 'imageGeneration', 'mcpToolCall', 'dynamicToolCall'].includes(item.type)) return
    const args = record(item.arguments)
    let payload = record(item.result)
    for (const block of Array.isArray(payload.content) ? payload.content : []) {
      if (record(block).type === 'text') try { payload = { ...payload, ...record(JSON.parse(block.text)) } } catch { /* Non-JSON output is valid. */ }
    }
    const taskId = typeof payload.taskId === 'string' ? payload.taskId : typeof args.taskId === 'string' ? args.taskId : undefined
    const id = this.aliases.get(item.id) ?? (taskId ? this.taskIds.get(taskId) : undefined) ?? item.id
    this.aliases.set(item.id, id)
    if (this.aliases.size > 1024) this.aliases.delete(this.aliases.keys().next().value!)
    if (taskId) this.taskIds.set(taskId, id)
    const previous = this.items.get(id)
    const tool = typeof item.tool === 'string' ? item.tool : typeof item.name === 'string' ? item.name : ''
    const name = tool.replace(/^mcp__modmind__/, '')
    const kind: AiActivity['kind'] | undefined = item.type === 'commandExecution' ? 'command' : item.type === 'fileChange' ? 'file'
      : item.type === 'webSearch' ? 'search' : item.type === 'imageGeneration' ? 'tool'
      : ['mcpToolCall', 'dynamicToolCall'].includes(item.type) ? /build/.test(name) ? 'build' : /test_|server_/.test(name) ? 'test' : /apply_edits/.test(name) ? 'file' : 'tool' : undefined
    if (!kind) return
    const files = filesFromItem(item)
    const failed = ['failed', 'declined'].includes(item.status) || payload.status === 'failed' || item.error != null || item.success === false || payload.isError === true || payload.success === false || typeof item.exitCode === 'number' && item.exitCode !== 0
    const textError = failed && Array.isArray(record(item.result).content)
      ? item.result.content.filter((block: unknown) => record(block).type === 'text' && typeof record(block).text === 'string').map((block: { text: string }) => block.text).join('\n').slice(0, 1000) : ''
    const backgroundRunning = completed && ['running', 'cancelling'].includes(payload.status)
    const activity: AiActivity = { ...previous, kind, title: previous?.title ?? (kind === 'command' ? '运行命令' : kind === 'file' ? '编辑文件' : item.type === 'webSearch' ? '搜索资料' : item.type === 'imageGeneration' ? '生成图像' : labels[name] ?? `调用 ${tool || '工具'}`),
      status: backgroundRunning ? 'running' : completed ? item.status === 'cancelled' || payload.status === 'cancelled' ? 'cancelled' : failed ? 'failed' : 'completed' : 'running',
      startedAt: previous?.startedAt ?? this.now(), ...(completed && !backgroundRunning ? { completedAt: this.now() } : {}),
      ...(tool ? { tool: name } : {}), ...(typeof item.command === 'string' ? { command: item.command.slice(0, 4000) } : {}),
      ...(kind === 'command' && typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}),
      ...(typeof args.path === 'string' ? { detail: args.path.slice(0, 500) } : {}),
      ...(files?.length ? { files } : {}),
      ...(typeof item.aggregatedOutput === 'string' ? { output: item.aggregatedOutput.slice(-12000) } : {}),
      ...(typeof record(payload.state).message === 'string' ? { detail: payload.state.message.slice(-1000) } : {}),
      ...(failed && (item.error || payload.error || textError) ? { detail: String(record(item.error ?? payload.error).message ?? item.error ?? payload.error ?? textError).slice(0, 1000) } : {}) }
    if (previous?.status !== 'running' && previous?.completedAt && !completed) return
    if (this.items.size >= 512 && !previous) {
      const oldest = [...this.items].find(([, value]) => value.status !== 'running')
      if (oldest) {
        this.items.delete(oldest[0]); this.lastOutput.delete(oldest[0])
        for (const [task, owner] of this.taskIds) if (owner === oldest[0]) this.taskIds.delete(task)
      }
    }
    this.items.set(id, activity)
    this.publish(id, activity)
  }

  output(id: unknown, delta: unknown, progress = false): void {
    if (typeof id !== 'string' || typeof delta !== 'string') return
    const canonical = this.aliases.get(id) ?? id
    const item = this.items.get(canonical)
    if (!item || item.status !== 'running') return
    const updated = { ...item, output: `${item.output ?? ''}${delta}`.slice(-12000), ...(progress ? { detail: delta.trim().slice(-1000) } : {}) }
    this.items.set(canonical, updated)
    if (Date.now() - (this.lastOutput.get(canonical) ?? 0) >= 180) {
      this.lastOutput.set(canonical, Date.now())
      this.publish(canonical, updated)
    }
  }

  approval(id: string, completed: boolean, failed = false, detail?: string): void {
    const previous = this.items.get(id)
    const activity: AiActivity = { kind: 'approval', title: '检查操作权限', startedAt: previous?.startedAt ?? this.now(), status: completed ? failed ? 'failed' : 'completed' : 'running', ...(completed ? { completedAt: this.now() } : {}), ...(detail ? { detail: detail.slice(0, 1000) } : {}) }
    this.items.set(id, activity)
    this.publish(id, activity)
  }
}
