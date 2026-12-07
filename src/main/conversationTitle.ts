import { isAiContinuationRequest } from '../shared/aiPrompt'
import type { AiModelSelection } from '../shared/aiSelection'
import type { AgentSettings, ConversationSummary } from '../shared/types'

export function extractTitlePromptUserText(userText: string): string {
  const trimmed = userText.trim()
  if (!trimmed) return ''
  const delegated = trimmed.match(/(?:^|\n)具体需求：\s*\n([\s\S]+)$/)
  if (delegated?.[1]?.trim()) return delegated[1].trim()
  const latest = trimmed.match(/(?:^|\n)最新请求：\s*\n([\s\S]+)$/)
  if (latest?.[1]?.trim()) return latest[1].trim()
  return trimmed
}

export function needsConversationTitle(document: Pick<ConversationSummary, 'titleSource'>): boolean {
  return document.titleSource !== 'ai' && document.titleSource !== 'manual'
}

export function titleQuestion(row: unknown): string {
  const item = row && typeof row === 'object' ? row as { replay?: { prompt?: unknown }; prompt?: unknown; content?: unknown } : undefined
  const text = [item?.replay?.prompt, item?.prompt, item?.content, row].find((value): value is string => typeof value === 'string' && !!value.trim())
  if (!text) return ''
  const focus = extractTitlePromptUserText(text).split(/\n(?:附件：|已附 \d+ 个文件)(?:\n|$)/u, 1)[0].trim()
  if (!focus || isAiContinuationRequest(focus.slice(0, 1200)) || /^(?:好的?|收到|开干|开始吧|再试一次|重试|ok)[。.!！\s]*$/iu.test(focus)) return ''
  return focus.slice(0, 1200)
}

export function initialConversationTitle(userText: string): string {
  const focus = extractTitlePromptUserText(userText)
    .replaceAll(/```[\s\S]*?```/gu, ' ')
    .replaceAll(/[#>*`_]/gu, ' ')
    .replaceAll(/\s+/gu, ' ')
    .trim()
  if (!focus) return '新的对话'
  const chars = [...focus.slice(0, 60)]
  return chars.length > 28 ? `${chars.slice(0, 28).join('')}…` : focus
}

export function cleanGeneratedTitle(raw: string): string {
  const firstLine = raw
    .replaceAll(/<[^>]*>/gu, '')
    .split(/\r?\n/u)
    .map(line => line.trim())
    .find(Boolean) ?? ''
  return firstLine
    .replaceAll(/^[\s"'“”「」《》#*`]+|[\s"'“”「」《》。.!！?？#*`]+$/gu, '')
    .trim()
}

export function buildConversationTitlePrompt(userText: string): string {
  return `根据用户需求起一个简短、具体的中文对话标题，最多 20 个汉字。只输出标题。\n用户：${extractTitlePromptUserText(userText).slice(0, 1200)}`
}

export interface ConversationTitleDeps {
  keyFor: (projectPath: string, conversationId: string) => string
  read: (projectPath: string, conversationId: string) => Promise<ConversationSummary | null>
  firstQuestion: (projectPath: string, conversationId: string, generation: number, triggerTurnId?: string) => Promise<string>
  setGeneratedTitle: (projectPath: string, conversationId: string, title: string, generation: number, source: 'ai' | 'local') => Promise<ConversationSummary>
  resolveBackend: (backend?: AgentSettings['codingBackend']) => Promise<AgentSettings['codingBackend']>
  requestAiName: (projectPath: string, prompt: string, conversationId: string, backend: AgentSettings['codingBackend'], modelSelection?: AiModelSelection) => Promise<string>
  onTitleUpdated?: (projectPath: string, document: ConversationSummary) => void
}

export class ConversationTitleCoordinator {
  private readonly inFlight = new Map<string, Promise<ConversationSummary | null>>()

  constructor(private readonly deps: ConversationTitleDeps) {}

  async ensureTitle(input: {
    projectPath: string
    conversationId: string
    generation?: number
    triggerTurnId?: string
    backend?: AgentSettings['codingBackend']
    modelSelection?: AiModelSelection
    strict?: boolean
  }): Promise<ConversationSummary | null> {
    const { projectPath, conversationId } = input
    const document = await this.deps.read(projectPath, conversationId)
    if (!document) {
      if (input.strict) throw new Error('对话不存在')
      return null
    }
    if (!needsConversationTitle(document) || (input.generation !== undefined && input.generation !== document.generation)) return document
    const key = this.deps.keyFor(projectPath, conversationId) + ':' + document.generation
    const pending = this.inFlight.get(key)
    if (pending) return pending
    const focus = await this.deps.firstQuestion(projectPath, conversationId, document.generation, input.triggerTurnId)
    if (!focus) return document
    const current = await this.deps.read(projectPath, conversationId)
    if (!current || !needsConversationTitle(current) || current.generation !== document.generation) return current
    const existing = this.inFlight.get(key)
    if (existing) return existing
    const run = this.nameFromQuestion(current, projectPath, focus, input.backend, input.modelSelection).finally(() => this.inFlight.delete(key))
    this.inFlight.set(key, run)
    return run
  }

  private async nameFromQuestion(document: ConversationSummary, projectPath: string, focus: string, backend?: AgentSettings['codingBackend'], modelSelection?: AiModelSelection): Promise<ConversationSummary> {
    let title: string
    let source: 'ai' | 'local' = 'ai'
    try {
      const selected = await this.deps.resolveBackend(backend)
      title = cleanGeneratedTitle(await this.deps.requestAiName(projectPath, buildConversationTitlePrompt(focus), document.id, selected, modelSelection))
      if (!title) throw new Error('AI 未返回有效对话名称')
    } catch {
      source = 'local'
      title = initialConversationTitle(focus)
    }
    if (source === 'local' && document.titleSource === source && document.title === title) return document
    const updated = await this.deps.setGeneratedTitle(projectPath, document.id, title, document.generation, source)
    if (updated.generation === document.generation && updated.titleSource === source) this.deps.onTitleUpdated?.(projectPath, updated)
    return updated
  }
}
