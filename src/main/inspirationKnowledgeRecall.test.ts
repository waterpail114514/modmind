import { expect, it } from 'vitest'
import { inspirationRecallContext, legacyCollaborationKnowledge, readInspirationKnowledge } from './inspirationKnowledgeRecall'

it('retrieves evidence from deep in old notes while bounding the material attached to a turn', () => {
  const noise = Array.from({ length: 30 }, (_, i) => ({ id: String(i), title: '展柜 ' + i,
    content: '无关的建筑记录'.repeat(2000), updatedAt: '' }))
  const relevant = { id: 'old', title: '玩法设定', content: '背景资料'.repeat(4000) + '归还拓印发放船票，可选下一条航线。', updatedAt: '' }
  const notes = [...noise, relevant]
  const context = inspirationRecallContext(notes, '这次远航怎么领船票？')
  expect(context).toContain('归还拓印发放船票')
  expect(context).not.toContain('无关的建筑记录')
  expect(context.length).toBeLessThan(8000)
  expect(readInspirationKnowledge(notes, { operation: 'search', query: '航线' })).toMatchObject({ total: 1, items: [{ id: 'old' }] })
  expect(readInspirationKnowledge(notes, { operation: 'get', id: 'old' })).toEqual(relevant)
  expect(readInspirationKnowledge(notes, { operation: 'list', offset: 30 })).toMatchObject({ total: 31, items: [{ id: 'old' }] })
  expect(readInspirationKnowledge(notes, {})).toEqual(notes)
})

it('finds and reads authorized team notes from an older collaboration plugin', () => {
  const overview = { keyReady: true, offline: false, knowledge: [
    { recordId: 'knowledge-release', state: { title: '对外分发清单' }, content: { body: '指定当前版本，先安装依赖。' }, updatedAt: '2026-11-24' },
    { recordId: 'unreadable', state: { title: '未解密' }, updatedAt: '2026-11-24' }
  ] }
  const notes = legacyCollaborationKnowledge(overview)
  expect(readInspirationKnowledge(notes, { operation: 'search', query: '分发清单' })).toMatchObject({ total: 1, items: [{ id: 'team-knowledge-release' }] })
  expect(readInspirationKnowledge(notes, { operation: 'get', id: 'team-knowledge-release' })).toMatchObject({ scope: 'project', content: '指定当前版本，先安装依赖。' })
  expect(legacyCollaborationKnowledge({ ...overview, offline: true })).toEqual([])
  expect(legacyCollaborationKnowledge({ ...overview, keyReady: false })).toEqual([])
})

it('leaves a browsable title index for unfamiliar wording and validates targeted reads', () => {
  const notes = [{ id: 'rules', title: '海图与地标导航', content: '航海规则存档', updatedAt: '' }]
  const context = inspirationRecallContext(notes, '推荐一个模组')
  expect(context).toContain('海图与地标导航')
  expect(context).not.toContain('航海规则存档')
  for (const invalid of [{ operation: ['list'] }, { operation: 'search' }, { operation: 'list', offset: -1 },
    { operation: 'list', limit: 31 }, { operation: 'get', id: 'foreign' }]) {
    expect(() => readInspirationKnowledge(notes, invalid)).toThrow()
  }
  expect(inspirationRecallContext([], '你好')).toBe('')
})
