import { createHash } from 'node:crypto'
import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import type { ConversationSummary, ProjectCreateInput, ProjectInfo } from '../shared/types'
import { redactDiagnosticText } from '../shared/redactDiagnosticText'
import type { ConversationStore } from './conversationStore'
import { LinkError, linkId, linkKey, writeLinkFile } from './linkApi'
import { compareProjectVersions, PROJECT_MANIFEST, projectVersion } from './linkProjectFiles'
import { isExplicitProjectNamespace } from './projectNamespace'
import type { LinkJob, LinkJobEvent, LinkRun, LinkWorkbenchHost } from './linkWorkbench'

export interface LinkProjectHost {
  projects(): Promise<ProjectInfo[]>
  creationOptions?(kind: 'mod' | 'modpack' | 'server-plugin', loader?: string): Promise<LinkCreationOptions>
  create(input: ProjectCreateInput): Promise<ProjectInfo>
  operations(project: ProjectInfo): Promise<string[]>
  assertIdle(project: ProjectInfo): void
  code(project: ProjectInfo, conversation: ConversationSummary, job: LinkJob, context: LinkRun): Promise<{ answer: string; changedFiles?: string[] }>
  build(project: ProjectInfo, job: LinkJob, context: LinkRun): Promise<LinkJobEvent | undefined>
  test(project: ProjectInfo, job: LinkJob, context: LinkRun): Promise<LinkJobEvent | undefined>
  deliverArtifact?(job: LinkJob, context: LinkRun): Promise<void>
  conversations: ConversationStore
}

export interface LinkCreationOptions {
  platforms: { value: string; title: string }[]
  loader: string
  defaultVersion: string
  versions: { value: string; title: string }[]
}

const exclusiveOperations = new Set(['build', 'test'])
const versioned = new Set(['continue_conversation', 'edit', 'build', 'test'])
const projectIdentityWrites = new Map<string, Promise<string>>()

export async function ensureLinkProjectId(project: ProjectInfo): Promise<string> {
  if (linkId(project.projectId)) return project.projectId
  const manifest = path.join(await fs.realpath(project.path), PROJECT_MANIFEST)
  const pending = projectIdentityWrites.get(manifest)
  if (pending) return pending
  const operation = (async () => {
    const stat = await fs.lstat(manifest)
    if (!stat.isFile() || stat.size > 128 * 1024) throw new LinkError('PROJECT_UNAVAILABLE', '工程清单不可用')
    const value = JSON.parse(await fs.readFile(manifest, 'utf8')) as Record<string, unknown>
    if (linkId(value.projectId)) return value.projectId
    const projectId = linkKey()
    await writeLinkFile(manifest, JSON.stringify({ ...value, projectId }, null, 2))
    return projectId
  })()
  projectIdentityWrites.set(manifest, operation)
  try { return await operation } finally { projectIdentityWrites.delete(manifest) }
}

export function linkText(value: unknown, max = 600): string {
  return typeof value === 'string' ? redactDiagnosticText(value).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').slice(0, max) : ''
}

function offset(value: unknown): number {
  if (value === undefined || value === '') return 0
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,6})$/.test(value)) throw new LinkError('INVALID_CURSOR', '分页位置无效')
  return Number(value)
}

function pageLimit(job: LinkJob): number {
  return Number.isSafeInteger(job.limit) ? Math.max(1, Math.min(10, job.limit!)) : 10
}

function summary(chat: ConversationSummary) {
  return { id: chat.id, title: linkText(chat.title, 120), surface: chat.surface, createdAt: chat.createdAt, updatedAt: chat.updatedAt, generation: chat.generation, archived: !!chat.archived }
}

function creationInput(job: LinkJob): ProjectCreateInput {
  const name = job.title?.trim()
  if (!name || name.length > 100) throw new LinkError('INVALID_INPUT', '请输入项目名称')
  let options: { kind?: string; loader?: string; minecraftVersion?: string; namespace?: unknown } = {}
  if (job.instruction) {
    try {
      const value = JSON.parse(job.instruction) as typeof options
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
      options = value
    } catch { throw new LinkError('INVALID_INPUT', '项目类型、平台和游戏版本需要按约定格式传入') }
  }
  const { kind = 'mod', loader = 'fabric', minecraftVersion = '1.21.1', namespace } = options
  if (namespace !== undefined && !isExplicitProjectNamespace(namespace)) {
    throw new LinkError('INVALID_INPUT', '项目标识须为 2 至 48 位小写字母、数字或下划线，以字母开头，并避开 Java 关键字')
  }
  if (!['mod', 'modpack', 'server-plugin'].includes(kind) ||
      !['fabric', 'quilt', 'forge', 'neoforge', 'paper', 'spigot', 'folia', 'velocity', 'bedrock', 'netease-pc', 'netease-mobile'].includes(loader) ||
      typeof minecraftVersion !== 'string' || !/^\d[\w.-]{0,40}$/.test(minecraftVersion)) throw new LinkError('CAPABILITY_UNAVAILABLE', '电脑不支持请求的项目类型或版本')
  return { name, kind, loader, minecraftVersion, ...(namespace !== undefined ? { namespace } : {}) }
}

export function visibleHistoryRow(value: unknown): { role: 'user' | 'assistant'; text: string; id?: string; time?: string; turnId?: string } | undefined {
  if (!value || typeof value !== 'object') return undefined
  const row = value as { kind?: string; role?: string; content?: string; text?: string; id?: string; time?: string; turnId?: string;
    phase?: string; isFinal?: boolean }
  const role = row.kind === 'user' || (!row.kind && row.role === 'user') ? 'user'
    : row.kind === 'response' || row.kind === 'answer' || (!row.kind && row.role === 'assistant') ? 'assistant' : undefined
  const text = row.content ?? row.text
  if (!role || typeof text !== 'string' || !text.trim()) return undefined
  if (role === 'assistant' && (row.phase === 'commentary' || row.isFinal === false)) return undefined
  return { role, text, id: row.id, time: row.time, turnId: row.turnId }
}

type HistoryMessage = NonNullable<ReturnType<typeof visibleHistoryRow>> & { truncated?: boolean; bodyCursor?: string; bodyHash?: string }

function messageBody(text: string) {
  return linkText(text, Infinity)
}

function bodyHash(text: string) {
  return createHash('sha256').update(text).digest('hex')
}

function bodyChunk(text: string, start: number) {
  let end = start
  let bytes = 0
  for (const point of text.slice(start)) {
    bytes += Buffer.byteLength(JSON.stringify(point)) - 2
    if (bytes > 4800) break
    end += point.length
  }
  return { content: text.slice(start, end), nextOffset: end < text.length ? end : null }
}

export async function visibleLinkHistory(
  store: ConversationStore, project: string, chat: ConversationSummary, cursor: string | undefined, limit: number, byteBudget = Infinity
): Promise<{ messages: HistoryMessage[]; nextCursor: string | null }> {
  const match = cursor ? /^([jp]):(\d{1,10}):([a-f0-9]{64})$/.exec(cursor) : undefined
  if (cursor && !match) throw new LinkError('INVALID_CURSOR', '历史位置无效')
  const position = match ? Number(match[2]) : undefined
  const batchSize = Math.max(limit, 32)
  const head = await store.historyPage(project, chat.id, { limit: batchSize, generation: chat.generation, token: match?.[3],
    ...(match?.[1] === 'p' ? { before: position } : {}) })
  if (!head) throw new LinkError('CONVERSATION_NOT_FOUND', '指定对话不存在')
  const checkpoint = head.document.checkpointSequence
  const end = match?.[1] === 'j' ? position! : head.document.lastSequence
  const messages: HistoryMessage[] = []
  const finish = (kind: 'j' | 'p', next: number) => ({ messages: messages.reverse(), nextCursor: next > 0 ? `${kind}:${next}:${head.token}` : null })
  const collect = (row: HistoryMessage, locator: string): boolean => {
    if (messages.length >= limit) return false
    if (Number.isFinite(byteBudget)) {
      const full = messageBody(row.text)
      const text = full.slice(0, 6500).replace(/[\uD800-\uDBFF]$/, '')
      row = { ...row, text, ...(text.length < full.length ? { truncated: true, bodyCursor: locator, bodyHash: bodyHash(full) } : {}) }
      const size = (value: HistoryMessage) => Buffer.byteLength(JSON.stringify(value)) + 8
      if (size(row) > byteBudget) {
        if (messages.length) return false
        row = { ...row, truncated: true, bodyCursor: locator, bodyHash: bodyHash(full) }
        const points = Array.from(text)
        let low = 0, high = points.length
        while (low < high) {
          const mid = Math.ceil((low + high) / 2)
          if (size({ ...row, text: points.slice(0, mid).join(''), truncated: true }) <= byteBudget) low = mid
          else high = mid - 1
        }
        row = { ...row, text: points.slice(0, low).join(''), truncated: true }
      }
      byteBudget -= size(row)
    }
    messages.push(row)
    return true
  }
  // A remote turn can finish without any renderer projecting it. Read the
  // durable tail as well as the already checkpointed visible history.
  if (match?.[1] !== 'p' && end > checkpoint) {
    let next = end
    const journalBatch = 64
    // A reply can have dozens of streamed deltas. Scan bounded ranges backwards
    // for visible messages so those deltas do not push the prompt off the page.
    for (let batch = 0; batch < 4 && next > checkpoint; batch++) {
      const upper = next
      next = Math.max(checkpoint, upper - journalBatch)
      const page = await store.eventsSince(project, chat.id, chat.generation, next, journalBatch)
      const rows = page.events.filter(event => event.sequence <= upper).flatMap(event => {
        const payload = event.payload as { prompt?: unknown; kind?: string; content?: unknown } | undefined
        const kind = event.kind === 'user' ? 'user' : event.kind === 'output' ? payload?.kind : undefined
        // The inspiration renderer treats response events as progress and answer events as final.
        if (chat.surface === 'inspiration' && kind === 'response') return []
        const row = visibleHistoryRow({ kind, content: kind === 'user' ? payload?.prompt : payload?.content,
          id: event.eventId, time: event.time, turnId: event.turnId })
        return row ? [{ sequence: event.sequence, row }] : []
      })
      for (const { sequence, row } of rows.reverse()) {
        if (!collect(row, `j:${sequence}:${head.token}`)) return finish('j', sequence)
      }
    }
    if (next > checkpoint) return finish('j', next)
  }
  let page = head
  for (let batch = 0; batch < 4; batch++) {
    for (let index = page.items.length - 1; index >= 0; index--) {
      const row = visibleHistoryRow(page.items[index])
      if (row && !collect(row, `p:${page.start + index + 1}:${head.token}`)) return finish('p', page.start + index + 1)
    }
    if (page.nextBefore === null || batch === 3 || messages.length >= limit) return finish('p', page.nextBefore ?? 0)
    const older = await store.historyPage(project, chat.id, { limit: batchSize, generation: chat.generation, token: head.token, before: page.nextBefore })
    if (!older || older.start >= page.start) throw new LinkError('HISTORY_CHANGED', '对话历史已变化，请重新打开对话')
    page = older
  }
  return finish('p', page.nextBefore ?? 0)
}

export class LinkProjectJobs implements LinkWorkbenchHost {
  constructor(readonly host: LinkProjectHost) {}

  async find(id: string): Promise<ProjectInfo | undefined> {
    const found = (await this.host.projects()).filter(project => project.projectId === id)
    if (found.length > 1) throw new LinkError('DUPLICATE_PROJECT', '电脑上有多个同标识工程，请先处理副本')
    return found[0]
  }

  private async describe(project: ProjectInfo, signal: AbortSignal) {
    const id = await ensureLinkProjectId(project)
    let revision: string | null = null
    let unavailable: string | undefined
    try { revision = (await projectVersion(project.path, signal)).revision } catch (error) {
      signal.throwIfAborted()
      unavailable = error instanceof LinkError ? error.code : 'PROJECT_UNAVAILABLE'
    }
    return { id, name: linkText(project.name, 120), namespace: project.namespace, kind: project.kind ?? 'mod', loader: project.loader, minecraftVersion: project.minecraftVersion,
      projectVersion: project.projectVersion, inlineChat: true, revision, ...(unavailable ? { unavailable } : {}),
      operations: (await this.host.operations(project)).filter(operation => revision || !versioned.has(operation)) }
  }

  async prepare(job: LinkJob, signal: AbortSignal): ReturnType<LinkWorkbenchHost['prepare']> {
    const host = this.host
    if (job.operation === 'list_projects') {
      if (job.title === 'catalog-v2' && !job.instruction) {
        return { run: async () => {
          const projects = await host.projects()
          const byId = new Map<string, ProjectInfo>()
          const duplicates = new Set<string>()
          for (const project of projects) {
            signal.throwIfAborted()
            const id = await ensureLinkProjectId(project)
            if (byId.has(id)) duplicates.add(id)
            else byId.set(id, project)
          }
          const ids = Array.from(byId.keys()).filter(id => !job.cursor || id > job.cursor).sort()
          const page = []
          for (const id of ids.slice(0, pageLimit(job))) {
            signal.throwIfAborted()
            const project = byId.get(id)!
            const duplicate = duplicates.has(id)
            const entry = { id, name: linkText(project.name, 120), kind: project.kind ?? 'mod',
              loader: project.loader, minecraftVersion: project.minecraftVersion, summaryOnly: true, inlineChat: true,
              operations: duplicate ? [] : await host.operations(project), ...(duplicate ? { unavailable: 'DUPLICATE_PROJECT' } : {}) }
            if (Buffer.byteLength(JSON.stringify([...page, entry])) > 5800) {
              if (!page.length) throw new LinkError('PAYLOAD_TOO_LARGE', '电脑工程信息过长')
              break
            }
            page.push(entry)
          }
          return { projects: page, nextCursor: page.length < ids.length ? page.at(-1)?.id : null }
        } }
      }
      if (job.title === 'project-detail-v2' && job.projectId) {
        return { run: async () => {
          const project = await this.find(job.projectId!)
          if (!project) throw new LinkError('PROJECT_NOT_FOUND', '电脑上找不到指定工程')
          return { project: await this.describe(project, signal) }
        } }
      }
      const start = offset(job.cursor)
      if (job.instruction) {
        let query: { query?: string; kind?: string; loader?: string }
        try { query = JSON.parse(job.instruction) } catch { throw new LinkError('INVALID_INPUT', '项目选项查询无效') }
        if (query?.query !== 'creation_options' || !['mod', 'modpack', 'server-plugin'].includes(query.kind ?? '')
          || query.loader !== undefined && (typeof query.loader !== 'string' || query.loader.length > 40)) {
          throw new LinkError('INVALID_INPUT', '项目选项查询无效')
        }
        if (!host.creationOptions) throw new LinkError('CAPABILITY_UNAVAILABLE', '请更新电脑端后读取游戏版本')
        return { run: async () => {
          const options = await host.creationOptions!(query.kind as 'mod' | 'modpack' | 'server-plugin', query.loader)
          signal.throwIfAborted()
          const versions: LinkCreationOptions['versions'] = []
          for (const version of options.versions.slice(start)) {
            if (Buffer.byteLength(JSON.stringify({ ...options, versions: [...versions, version] })) > 5000) break
            versions.push(version)
          }
          if (!versions.length && start < options.versions.length) throw new LinkError('PAYLOAD_TOO_LARGE', '电脑版本选项过长')
          const next = start + versions.length
          return { ...options, versions, nextCursor: next < options.versions.length ? String(next) : null }
        } }
      }
      return { run: async () => {
        const projects = await host.projects()
        const projectsPage: unknown[] = []
        for (const project of projects.slice(start, start + pageLimit(job))) {
          signal.throwIfAborted()
          projectsPage.push(await this.describe(project, signal))
        }
        const next = start + projectsPage.length
        return { projects: projectsPage, nextCursor: next < projects.length ? String(next) : null }
      } }
    }
    if (job.operation === 'create_project') {
      const input = creationInput(job)
      return { run: async () => ({ project: await this.describe(await host.create(input), signal) }) }
    }
    const project = job.projectId && await this.find(job.projectId)
    if (!project) throw new LinkError('PROJECT_NOT_FOUND', '电脑上找不到指定工程')
    if (!(await host.operations(project)).includes(job.operation)) throw new LinkError('CAPABILITY_UNAVAILABLE', '该工程不支持此操作')
    const requiresVersion = versioned.has(job.operation)
    const before = requiresVersion ? await projectVersion(project.path, signal) : undefined
    if (requiresVersion && before?.revision !== job.revision) {
      throw new LinkError('REVISION_MISMATCH', '工程版本已变化，请在手机刷新工程后重试', false, 0, before?.revision)
    }
    if (exclusiveOperations.has(job.operation)) host.assertIdle(project)
    const chat = job.conversationId ? await host.conversations.readContext(project.path, job.conversationId) : null
    if ((job.conversationId && job.operation !== 'create_conversation' && !chat) ||
        (['get_history', 'continue_conversation'].includes(job.operation) && !chat)) throw new LinkError('CONVERSATION_NOT_FOUND', '指定对话不存在')
    if ((job.operation === 'edit' || job.operation === 'continue_conversation') && chat?.archived) {
      throw new LinkError('CAPABILITY_UNAVAILABLE', '该对话已归档，请在电脑恢复后继续')
    }
    if (job.operation === 'edit' && chat?.surface === 'inspiration') {
      throw new LinkError('CAPABILITY_UNAVAILABLE', '请在工作台修改项目')
    }
    if (['edit', 'continue_conversation'].includes(job.operation) && (typeof job.instruction !== 'string' || !job.instruction.trim())) {
      throw new LinkError('INVALID_INPUT', '任务缺少指令')
    }
    return { actualRevision: before?.revision, run: async context => {
      context.signal.throwIfAborted()
      if (exclusiveOperations.has(job.operation)) host.assertIdle(project)
      if (requiresVersion && (await projectVersion(project.path, signal)).revision !== before?.revision) {
        throw new LinkError('REVISION_MISMATCH', '任务开始前工程已变化，请重新发起')
      }
      switch (job.operation) {
        case 'list_conversations': {
          const surface = job.title === 'workspace' || job.title === 'inspiration' ? job.title : undefined
          const all = await host.conversations.list(project.path, surface, !surface)
          const query = surface ? job.instruction?.trim().toLocaleLowerCase() : ''
          const matching = query ? all.filter(item => item.title.toLocaleLowerCase().includes(query)) : all
          let start = 0
          if (surface && job.cursor?.startsWith('chat:')) {
            const last = matching.findIndex(item => item.id === job.cursor!.slice(5))
            if (last < 0) throw new LinkError('HISTORY_CHANGED', '对话目录已变化，请重新打开')
            start = last + 1
          } else start = offset(job.cursor)
          const end = start + pageLimit(job)
          const page = matching.slice(start, end).map(summary)
          return { conversations: page, nextCursor: end < matching.length ? surface ? 'chat:' + page[page.length - 1].id : String(end) : null }
        }
        case 'get_history':
          return this.history(project.path, chat!, job)
        case 'create_conversation': {
          const inspiration = job.instruction === 'inspiration'
          const created = await host.conversations.create(project.path, {
            id: (inspiration ? 'idea-link-' : 'ws-link-') + job.id.slice(0, 80),
            surface: inspiration ? 'inspiration' : 'workspace', title: job.title?.slice(0, 120) || '新对话'
          })
          return { conversation: summary(created) }
        }
        case 'build':
        case 'test': {
          const artifact = job.operation === 'build' ? await host.build(project, job, context) : await host.test(project, job, context)
          const after = await projectVersion(project.path, signal)
          if (after.revision !== before?.revision) throw new LinkError('PROJECT_CHANGED_DURING_RUN', '运行期间工程发生变化，无法将结果验证为指定版本')
          if (artifact) {
            context.emit(artifact)
            if (context.deliverArtifact && host.deliverArtifact) {
              try { await host.deliverArtifact(job, context) } catch (error) {
                context.signal.throwIfAborted()
                context.emit({ type: 'artifact', message: '构建已完成，暂存交接未完成', data: { ...artifact.data, status: 'delivery_failed' } })
              }
            }
          }
          return { projectId: job.projectId, revision: before!.revision }
        }
        case 'edit':
        case 'continue_conversation': {
          const conversation = chat ?? await host.conversations.create(project.path, {
            id: (job.title === 'new-inspiration-v2' ? 'idea-link-' : 'ws-link-') + job.id.slice(0, 80),
            surface: job.title === 'new-inspiration-v2' ? 'inspiration' : 'workspace',
            title: ['new-inspiration-v2', 'new-workspace-v2'].includes(job.title ?? '') ? job.instruction?.slice(0, 60) || '手机对话' : job.title?.slice(0, 120) || '手机提交的任务'
          })
          const result = await host.code(project, conversation, job, context)
          if (conversation.surface === 'inspiration') {
            return { conversation: summary(conversation), answer: linkText(result.answer, 1000), answerTruncated: messageBody(result.answer).length > 1000, revision: before!.revision, changedFiles: 0 }
          }
          const after = await projectVersion(project.path, signal)
          const owned = result.changedFiles && new Set(result.changedFiles)
          const changes = compareProjectVersions(before!, after).filter(change => !owned || owned.has(change.path))
          // Each event can fit the 8 KiB control packet, including long paths.
          for (let index = 0; index < Math.min(200, changes.length); index += 4) {
            context.emit({ type: 'diff', data: { items: changes.slice(index, index + 4), offset: index, total: changes.length, resultRevision: after.revision } })
          }
          return { conversation: summary(conversation), answer: linkText(result.answer, 1000), answerTruncated: messageBody(result.answer).length > 1000, revision: after.revision, changedFiles: changes.length }
        }
        default: throw new LinkError('CAPABILITY_UNAVAILABLE', '电脑不支持该任务')
      }
    } }
  }

  private async history(project: string, chat: ConversationSummary, job: LinkJob): Promise<Record<string, unknown>> {
    if (job.title === 'message-body-v2') {
      const part = /^(\d{1,10}):([a-f0-9]{64})$/.exec(job.instruction ?? '')
      if (!part || !job.cursor) throw new LinkError('INVALID_CURSOR', '消息位置无效')
      const found = await visibleLinkHistory(this.host.conversations, project, chat, job.cursor, 1)
      const full = found.messages[0] && messageBody(found.messages[0].text)
      const start = Number(part[1])
      if (!full || bodyHash(full) !== part[2] || start >= full.length || /[\uDC00-\uDFFF]/.test(full[start])) {
        throw new LinkError('HISTORY_CHANGED', '消息已更新，请刷新对话后重新展开')
      }
      return { ...bodyChunk(full, start), offset: start, bodyHash: part[2] }
    }
    const page = await visibleLinkHistory(this.host.conversations, project, chat, job.cursor, pageLimit(job), 6200)
    return {
      conversation: summary(chat),
      messages: page.messages.map(({ text, ...identity }) => ({ ...identity, content: text })),
      nextCursor: page.nextCursor
    }
  }
}
