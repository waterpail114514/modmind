import { expect, it } from 'vitest'
import { buildArtifactMatchesDelivery, withBuildArtifactRows } from './buildArtifactRows'
import type { WorkbenchTimelineItem } from './workbenchTimeline'
const link = { id: 'built', turnId: 'one', runId: 'run', path: 'build/libs/demo-project.jar', sha256: '0'.repeat(64) }
const reply: WorkbenchTimelineItem = { kind: 'response', content: '成品', id: 'reply', time: '', turnId: 'one', runId: 'run' }
const notice: WorkbenchTimelineItem = { ...reply, id: 'notice', kind: 'error', content: '构建尚未完成或结果未读取；请用 modmind_build_project operation=state 查询，再结束任务' }

it('reconciles the legacy warning with the same build, preserves other failures and marks the actual reply path', () => {
  const real = { ...notice, id: 'runtime', content: '游戏启动失败' }
  const items = withBuildArtifactRows([reply, notice, real], [link])
  expect(items.map(i => i.id)).toEqual(['reply', 'runtime', 'build-artifact-built'])
  expect(items[0].replyArtifact).toEqual(link)
  expect(items.at(-1)?.buildArtifact).toEqual(link)
  const unrelated = withBuildArtifactRows([notice], [{ ...link, runId: 'another' }])
  expect(unrelated).toHaveLength(1)
  expect(unrelated[0]).toMatchObject({ buildPending: true })
})

it('matches a live delivery to its build receipt by run when the stored turn ID is scoped', () => {
  const scoped = { ...link, turnId: 'turn-' + '0'.repeat(64) }
  expect(buildArtifactMatchesDelivery(scoped, { runId: 'run', turnId: 'one' })).toBe(true)
  expect(buildArtifactMatchesDelivery(link, { runId: 'different-run', turnId: 'one' })).toBe(false)
  expect(buildArtifactMatchesDelivery({ ...link, runId: undefined }, { turnId: 'one' })).toBe(true)
})
