import type { BuildArtifactLink } from '../../shared/creationFeedback'
import type { WorkbenchTimelineItem } from './workbenchTimeline'

const unreadBuild = /^构建尚未完成或结果未读取[；;]\s*请用 modmind_build_project operation=state 查询，再结束任务[。.]?$/

export function buildArtifactMatchesDelivery(artifact: BuildArtifactLink, delivery: { turnId?: string; runId?: string }): boolean {
  // Build receipts can store a conversation-scoped turn ID.
  return artifact.runId && delivery.runId ? artifact.runId === delivery.runId : artifact.turnId === delivery.turnId
}

export function withBuildArtifactRows(items: WorkbenchTimelineItem[], links: BuildArtifactLink[]): WorkbenchTimelineItem[] {
  const byTurn = new Map(links.map(link => [link.turnId, link]))
  const byRun = new Map(links.filter(link => link.runId).map(link => [link.runId, link]))
  const after = new Map<BuildArtifactLink, number>()
  const rows: WorkbenchTimelineItem[] = []
  for (const item of items) {
    const link = item.runId ? byRun.get(item.runId) ?? (item.turnId && byTurn.get(item.turnId)) : item.turnId && byTurn.get(item.turnId)
    const match = link && (!item.runId || !link.runId || item.runId === link.runId) ? link : undefined
    const oldNotice = (item.kind === 'warning' || item.kind === 'error') && unreadBuild.test(item.content.trim())
    if (oldNotice && !match) {
      rows.push({ ...item, kind: 'status', status: 'warning', buildPending: true, content: '本轮已结束，构建结果待确认' })
    } else if (!oldNotice) rows.push(match && (item.kind === 'answer' || item.kind === 'response') ? { ...item, replyArtifact: match } : item)
    if (match) after.set(match, rows.length)
  }
  for (const [link, position] of [...after].sort((a, b) => b[1] - a[1])) {
    rows.splice(position, 0, { id: 'build-artifact-' + link.id, kind: 'status', status: 'done', time: rows[Math.max(0, position - 1)]?.time ?? '',
      turnId: link.turnId, runId: link.runId, content: '构建成功', buildArtifact: link })
  }
  return rows
}
