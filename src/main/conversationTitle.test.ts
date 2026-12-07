import { describe, expect, it, vi } from 'vitest'
import {
  buildConversationTitlePrompt,
  cleanGeneratedTitle,
  ConversationTitleCoordinator,
  extractTitlePromptUserText,
  initialConversationTitle, titleQuestion
} from './conversationTitle'
import type { ConversationDocument } from '../shared/types'

function makeDocument(overrides: Partial<ConversationDocument> = {}): ConversationDocument {
  return {
    id: 'ws-delegated-1',
    surface: 'workspace',
    title: '新的对话',
    createdAt: '2026-12-02T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    generation: 0,
    schemaVersion: 2,
    lastSequence: 1,
    checkpointSequence: 1,
    events: [],
    view: {},
    native: {},
    nativeTurns: {},
    ...overrides
  }
}

describe('ConversationTitleCoordinator', () => {
  it('extracts concrete requirement from delegated modpack prompts', () => {
    const delegated = [
      '你是自制模组工作台，正在接收整合包工作台的委派。只在当前模组项目中实现以下需求。',
      '来源整合包：农业整合包；目标：Minecraft 1.21.1 / neoforge。',
      '',
      '具体需求：',
      '实现并托管构建整合包的农业核心 NeoForge 模组，留出协作接口。'
    ].join('\n')
    expect(extractTitlePromptUserText(delegated)).toBe('实现并托管构建整合包的农业核心 NeoForge 模组，留出协作接口。')
    expect(buildConversationTitlePrompt(delegated)).not.toContain('你是自制模组工作台')
    expect(initialConversationTitle(delegated)).toBe('实现并托管构建整合包的农业核心 NeoForge 模组，…')
    expect(initialConversationTitle('   ')).toBe('新的对话')
  })

  it('cleans punctuation and markdown from model-generated titles', () => {
    expect(cleanGeneratedTitle('「实现农业核心模组与接口」。\n第二行忽略')).toBe('实现农业核心模组与接口')
  })

  it('names any untitled conversation regardless of caller and deduplicates concurrent requests', async () => {
    let doc = makeDocument()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const requestAiName = vi.fn(async () => { await gate; return '“农业核心模组实现”' })
    const onTitleUpdated = vi.fn()
    const coordinator = new ConversationTitleCoordinator({
      keyFor: (p, id) => `${p}::${id}`,
      read: async () => doc,
      firstQuestion: async () => '实现农业核心模组',
      setGeneratedTitle: async (_p, _id, title) => { doc = { ...doc, title, titleSource: 'ai' }; return doc },
      resolveBackend: async () => 'quota',
      requestAiName,
      onTitleUpdated
    })

    const first = coordinator.ensureTitle({ projectPath: '/pack/modules/farming_core', conversationId: doc.id })
    const second = coordinator.ensureTitle({ projectPath: '/pack/modules/farming_core', conversationId: doc.id })
    release()
    const [a, b] = await Promise.all([first, second])
    expect(requestAiName).toHaveBeenCalledTimes(1)
    expect(a?.title).toBe('农业核心模组实现')
    expect(b?.title).toBe('农业核心模组实现')
    expect(onTitleUpdated).toHaveBeenCalledTimes(1)
  })

  it('uses the same persisted first question after offline fallback and stops after the API names it', async () => {
    let doc = makeDocument()
    const requestAiName = vi.fn<() => Promise<string>>().mockRejectedValueOnce(new Error('offline')).mockResolvedValue('模组目录缓存')
    const firstQuestion = vi.fn().mockResolvedValueOnce('').mockResolvedValue('修复模组目录切换后反复刷新')
    const coordinator = new ConversationTitleCoordinator({
      keyFor: (_p, id) => id, read: async () => doc, firstQuestion, resolveBackend: async () => 'codex', requestAiName,
      setGeneratedTitle: async (_p, _id, title, generation, source) => {
        expect(generation).toBe(doc.generation)
        return doc = { ...doc, title, titleSource: source }
      }
    })
    const input = { projectPath: '/p', conversationId: doc.id }
    await coordinator.ensureTitle(input)
    expect(requestAiName).not.toHaveBeenCalled()
    expect(await coordinator.ensureTitle(input)).toMatchObject({ title: '修复模组目录切换后反复刷新', titleSource: 'local' })
    expect(await coordinator.ensureTitle(input)).toMatchObject({ title: '模组目录缓存', titleSource: 'ai' })
    await coordinator.ensureTitle(input)
    expect(requestAiName).toHaveBeenCalledTimes(2)
    expect(requestAiName.mock.calls[0]).toEqual(requestAiName.mock.calls[1])
    expect(firstQuestion).toHaveBeenCalledTimes(3)
  })

  it.each(['ai', 'manual'] as const)('skips reading the first question for a %s title', async titleSource => {
    const firstQuestion = vi.fn(), requestAiName = vi.fn()
    const doc = makeDocument({ title: '已命名', titleSource })
    const coordinator = new ConversationTitleCoordinator({
      keyFor: (p, id) => p + id, read: async () => doc, firstQuestion,
      setGeneratedTitle: vi.fn(), resolveBackend: async () => 'quota', requestAiName
    })
    await coordinator.ensureTitle({ projectPath: '/p', conversationId: doc.id })
    expect(firstQuestion).not.toHaveBeenCalled()
    expect(requestAiName).not.toHaveBeenCalled()
  })

  it('skips the API if someone renames the conversation during the history lookup', async () => {
    let document = makeDocument()
    const requestAiName = vi.fn()
    const coordinator = new ConversationTitleCoordinator({
      keyFor: (_p, id) => id, read: async () => document,
      firstQuestion: async () => { document = { ...document, title: '已手动命名', titleSource: 'manual' }; return '创建农场' },
      setGeneratedTitle: vi.fn(), resolveBackend: async () => 'quota', requestAiName
    })
    const result = await coordinator.ensureTitle({ projectPath: '/p', conversationId: document.id })
    expect(result?.title).toBe('已手动命名')
    expect(requestAiName).not.toHaveBeenCalled()
  })

  it('selects the original user text and skips bare confirmations', () => {
    expect(titleQuestion({ replay: { prompt: '设计一把剑' }, content: '工作台上下文' })).toBe('设计一把剑')
    expect(titleQuestion('继续。')).toBe('')
    expect(titleQuestion('按原计划继续')).toBe('')
    expect(titleQuestion('继续完善登录页面')).toBe('继续完善登录页面')
    expect(titleQuestion({ prompt: '设计一把剑\n附件：\n- private/path' })).toBe('设计一把剑')
  })

})
