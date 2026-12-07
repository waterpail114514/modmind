const preparationTitles = new Set([
  '正在检查开发工具', '正在检查开发工具配置', '正在准备开发工具', '正在验证开发工具', '开发工具已准备好',
  'Codex 正在接管任务', '托管任务已启动', '正在准备工具', 'Codex 已恢复会话', 'Codex 正在分析项目',
  '检查项目工具连接', '正在准备任务'
])

export function isPreparationStep(item: { content: string; status?: string; activity?: { tool?: string; status?: string; title?: string } }) {
  const { activity, status } = item
  if (status === 'error' || status === 'warning' || status === 'cancelled' || ['failed', 'interrupted', 'cancelled'].includes(activity?.status ?? '')) return false
  if (activity?.tool === 'modmind_mcp_probe') return true
  if (activity?.tool && activity.tool !== 'modmind_stage_progress') return false
  return preparationTitles.has(activity?.title || item.content.split('\n', 1)[0])
}

export function preparationLabel(items: { content: string; activity?: { title?: string } }[], active: boolean): string {
  const connected = items.some(item => ['Codex 已恢复会话', 'Codex 正在分析项目'].includes(item.activity?.title || item.content.split('\n', 1)[0]))
  if (connected) return '工作环境已准备好'
  return active ? '正在准备工作环境' : '工作环境准备'
}
