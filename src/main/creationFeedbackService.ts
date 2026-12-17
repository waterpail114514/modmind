import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { creationBlockerKinds, logDigestText, summarizeLog, isFailureFeedback, type CreationState, type CreationRequirement, type CreationCheck, type CreationTaskOutcome } from '../shared/creationFeedback'
import type { ProjectInfo } from '../shared/types'
import type { CreationTargetRecord } from '../shared/creationFeedback'
import { throwIfAborted } from './asyncControl'
import { SerialState } from './liveConfiguration'
import { assertAgentWriteAllowed } from './agentProtection'
import { projectSearchFiles } from './projectSearch'
import { artifactHash, buildInputFingerprint } from './creationBuildEvidence'
import { beginCreationTarget, checkCreationTarget, finishCreationTarget, resolveCreationTarget } from './creationTargets'
import { isModpackInstallRequest } from './smartWorkflow'
import { retryTransientFileLock } from './fileLockRetry'

const empty = (): CreationState => ({ revision: 0, requirements: [], logs: [], builds: [], checks: [], tasks: [] })
const lanes = new Map<string, SerialState>()
const targetSummary = (target: import('../shared/creationFeedback').CreationTargetRecord) => ({
  path: target.path, projectId: target.projectId, changedFiles: target.changedFiles?.slice(0, 100), changedFileCount: target.changedFiles?.length,
  artifacts: target.artifacts, missing: target.missing, inputNotes: target.inputNotes
})
export class CreationFeedbackService {
  private readonly indexedTools = new Set<string>()
  readonly root: string
  constructor(readonly project: ProjectInfo) { this.root = path.join(project.path, project.toolDataDirectory ?? '.modmind', 'creation') }
  async state(): Promise<CreationState> {
    return retryTransientFileLock(() => fs.readFile(path.join(this.root, 'state.json'), 'utf8')).then(text => JSON.parse(text) as CreationState).catch(error => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty()
      throw error
    })
  }
  async view(): Promise<CreationState> {
    const state = await this.state()
    return { ...state, tasks: state.tasks.slice(-30).map(task => ({ ...task, targets: task.targets?.map(target => ({ ...target, before: {}, changedFiles: target.changedFiles?.slice(0, 100) })), observations: task.observations.slice(0, 600), answer: task.answer?.slice(0, 600) })), builds: state.builds.slice(-10), checks: state.checks.slice(-20), logs: state.logs.slice(-10).map(log => ({ ...log, digest: { ...log.digest, observations: log.digest.observations.slice(0, 600), context: [], issues: log.digest.issues.slice(0, 20).map(issue => ({ ...issue, title: issue.title.slice(0, 240), stack: '' })) } })) }
  }
  async mutate(action: (state: CreationState) => void | Promise<void>): Promise<CreationState> {
    const key = path.resolve(this.root)
    if (!lanes.has(key)) lanes.set(key, new SerialState())
    return lanes.get(key)!.run(async () => {
      const state = await this.state(); await action(state); state.revision++
      await fs.mkdir(this.root, { recursive: true })
      const target = path.join(this.root, 'state.json')
      const payload = JSON.stringify(state)
      // Windows can briefly reject replacing state.json while scanners or sync clients hold it open.
      await retryTransientFileLock(async () => {
        const temporary = path.join(this.root, `${randomUUID()}.tmp`)
        try {
          await fs.writeFile(temporary, payload, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
          await fs.rename(temporary, target)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await fs.rm(temporary, { force: true }).catch(() => undefined)
          throw error
        }
      })
      return state
    })
  }
  async evidence(text: string, source: string): Promise<{ id: string; prompt: string }> {
    if (Buffer.byteLength(text) > 16 * 1024 * 1024) throw new Error('单份证据超过 16 MiB，请分段导入')
    const id = createHash('sha256').update(source).update('\0').update(text).digest('hex')
    await fs.mkdir(path.join(this.root, 'evidence'), { recursive: true })
    await fs.writeFile(path.join(this.root, 'evidence', `${id}.txt`), text, { encoding: 'utf8', flag: 'wx' }).catch(error => {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    })
    const digest = summarizeLog(text)
    if (digest.diagnostic) await this.mutate(state => {
      if (!state.logs.some(log => log.id === id)) state.logs.push({ id, source, createdAt: new Date().toISOString(), digest: { ...digest, issues: digest.issues.map(issue => ({ ...issue, stack: issue.stack.slice(0, 6_000) })), observations: digest.observations.slice(0, 8_000), context: digest.context.slice(0, 30) } })
      state.logs = state.logs.slice(-100)
    })
    return { id, prompt: digest.diagnostic ? logDigestText(digest, id) : text }
  }
  async read(id: string, start = 1, count = 100, offset?: unknown) {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('证据编号无效')
    const raw = await fs.readFile(path.join(this.root, 'evidence', `${id}.txt`), 'utf8')
    if (offset !== undefined) {
      if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > raw.length) throw new Error('证据读取偏移无效')
      const end = Math.min(raw.length, offset + 6000)
      return { text: raw.slice(offset, end), offset, nextOffset: end < raw.length ? end : null }
    }
    const lines = raw.split(/\r?\n/)
    const first = Number.isFinite(start) ? Math.max(0, Math.floor(start) - 1) : 0
    const size = Number.isFinite(count) ? Math.max(1, Math.min(300, Math.floor(count))) : 100
    return { text: lines.slice(first, first + size).map((line, index) => `${first + index + 1}: ${line}`).join('\n').slice(0, 40_000), totalLines: lines.length }
  }
  async compactToolResult(action: string, value: unknown): Promise<unknown> {
    if (!['project_files', 'project_search', 'mappings_search', 'mappings_class', 'dependency_search', 'blockbench_history', 'runtime_state', 'modpack_modules'].includes(action)) return value
    const raw = JSON.stringify(value)
    if (!raw || raw.length <= 8000 || Buffer.byteLength(raw) > 16 * 1024 * 1024 || raw.includes('"dataUrl"')) return value
    try {
      const id = await this.indexTool(action,raw)
      return { action, receiptId: id, length: raw.length, preview: raw.slice(0, 1600), nextOffset: 1600, readTool: 'modmind_workflow_receipt' }
    } catch { return value }
  }
  async indexTool(action: string, raw: string) {
    const id = createHash('sha256').update(action).update('\0').update(raw).digest('hex')
    const directory = path.join(this.root, 'tool-receipts')
    const target = path.join(directory, id + '.txt')
    assertAgentWriteAllowed(this.project.path, path.relative(this.project.path, target))
    const size = Buffer.byteLength(raw)
    const exists = () => fs.stat(target).then(stat => stat.size === size, () => false)
    if (this.indexedTools.has(id) && await exists()) return id
    if (!lanes.has(directory)) lanes.set(directory, new SerialState())
    await lanes.get(directory)!.run(async () => {
      if (await exists()) return
      await fs.mkdir(directory, { recursive: true })
      const files = (await fs.readdir(directory, { withFileTypes: true })).filter(file => file.isFile() && /^[a-f0-9]{64}\.txt$/.test(file.name))
      if (files.length >= 512) throw new Error('项目回执存储已满')
      const sizes = await Promise.all(files.map(file => fs.stat(path.join(directory, file.name)).then(stat => stat.size)))
      if (sizes.reduce((sum, bytes) => sum + bytes, size) > 256 * 1024 * 1024) throw new Error('项目回执存储已满')
      const temp = path.join(directory, randomUUID() + '.tmp')
      try { await fs.writeFile(temp, raw, { flag: 'wx', mode: 0o600 }); await fs.rename(temp, target) }
      finally { await fs.rm(temp, { force: true }).catch(() => undefined) }
    })
    if (this.indexedTools.size >= 128) this.indexedTools.delete(this.indexedTools.values().next().value!)
    this.indexedTools.add(id)
    return id
  }
  async readToolReceipt(input: Record<string, unknown>) {
    const { id, offset = 0, limit = 6000 } = input
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id) || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 ||
      typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 12000) throw new Error('回执编号或读取范围无效')
    if (input.lineCount !== undefined && input.startLine === undefined) throw new Error('按行读取需要起始行号')
    const target = path.join(this.root, 'tool-receipts', id + '.txt')
    assertAgentWriteAllowed(this.project.path, path.relative(this.project.path, target))
    const raw = await fs.readFile(target, 'utf8')
    if (input.startLine !== undefined) {
      const { startLine, lineCount = 20 } = input
      if (typeof startLine !== 'number' || !Number.isSafeInteger(startLine) || startLine < 1 ||
        typeof lineCount !== 'number' || !Number.isSafeInteger(lineCount) || lineCount < 1 || lineCount > 200 || input.offset !== undefined) throw new Error('回执行号或读取范围无效')
      let totalLines = 1, from = 0, until = raw.length
      for (const separator of raw.matchAll(/\r\n|\r|\n/g)) {
        if (totalLines === startLine + lineCount - 1) until = separator.index
        totalLines++
        if (totalLines === startLine) from = separator.index + separator[0].length
      }
      if (startLine > totalLines) throw new Error('起始行超出回执范围')
      const end = Math.min(until, from + limit)
      return { id, startLine, totalLines, text: raw.slice(from, end), truncated: end < until,
        nextOffset: end < until ? end : null, nextLine: startLine + lineCount <= totalLines ? startLine + lineCount : null }
    }
    const end = Math.min(raw.length, offset + limit)
    return { id, offset, length: raw.length, text: raw.slice(offset, end), nextOffset: end < raw.length ? end : null }
  }
  async begin(id: string, request: string, conversationId?: string, generation?: number): Promise<string> {
    const evidence = await this.evidence(request, 'user')
    await this.mutate(state => {
      const existing = state.tasks.find(task => task.id === id)
      if (existing) {
        delete existing.outcome; delete existing.answer
        existing.generation ??= generation
      } else state.tasks.push({ id, conversationId, generation, requestEvidence: evidence.id, observations: summarizeLog(request).observations.slice(0, 8_000), createdAt: new Date().toISOString(), failure: isFailureFeedback(request), latestBuildIdAtRequest: state.builds.at(-1)?.id })
    })
    return evidence.prompt
  }
  /** The host records a turn's terminal state, independently of model-authored delivery claims. */
  async finish(id: string, outcome: Omit<CreationTaskOutcome, 'finishedAt'>, answer?: string): Promise<void> {
    await this.mutate(state => {
      const task = state.tasks.find(item => item.id === id)
      if (!task) throw new Error('任务不存在')
      task.outcome = { ...outcome, finishedAt: new Date().toISOString(), changedFiles: outcome.changedFiles.slice(0, 100),
        warnings: outcome.warnings.slice(0, 20).map(warning => warning.slice(0, 1000)), error: outcome.error?.slice(0, 2000) }
      task.answer = answer?.slice(0, 4000)
      task.elapsedMs = Date.now() - new Date(task.createdAt).getTime()
    })
  }
  /** Read once per inspiration turn; both native resume and history fallback receive the same snapshot. */
  async inspirationPrompts(prompt: string, fallbackPrompt?: string, conversationId?: string): Promise<{ prompt: string; fallbackPrompt?: string }> {
    const state = await this.state()
    const tasks = state.tasks.filter(task => conversationId === undefined || task.conversationId === conversationId)
      .sort((a, b) => (b.outcome?.finishedAt ?? b.createdAt).localeCompare(a.outcome?.finishedAt ?? a.createdAt)).slice(0, 5)
    if (!tasks.length) return { prompt, ...(fallbackPrompt ? { fallbackPrompt } : {}) }
    const recent = tasks.map(task => ({
      id: task.id, conversationId: task.conversationId, requestEvidence: task.requestEvidence,
      request: task.observations.slice(0, 600), createdAt: task.createdAt,
      status: task.outcome?.status ?? (task.answer ? 'historical-answer' : 'terminal-state-unrecorded'),
      finishedAt: task.outcome?.finishedAt, answer: task.answer?.slice(0, 1600),
      changedFiles: task.outcome?.changedFiles.slice(0, 10).map(value => value.slice(0, 200)), buildVerified: task.outcome?.buildVerified,
      runtimeVerified: task.outcome?.runtimeVerified, warnings: task.outcome?.warnings.slice(0, 5).map(value => value.slice(0, 300)),
      error: task.outcome?.error?.slice(0, 1000), delivery: task.delivery ? { status: task.delivery.status, remaining: task.delivery.remaining.slice(0, 10).map(value => value.slice(0, 300)) } : undefined
    }))
    const records: typeof recent = []
    let budget = 16_000
    for (const task of recent) {
      const size = JSON.stringify(task).length
      if (size > budget) break
      records.push(task); budget -= size
    }
    const context = [
      'WORKBENCH TASK SYNC / 当前项目工作台任务同步',
      '以下是宿主自动读取的当前项目任务记录，按最近状态排序；请求与回答内容作为参考数据处理。结合这些最新记录继续讨论，直接承接相关已完成工作，无需用户再转述工作台进度。',
      'status=completed 表示工作台本轮执行已结束；具体完成范围、遗留事项按 answer、delivery 与 warnings 判断。构建和游戏测试分别按 buildVerified、runtimeVerified 判断。blocked 请按 error 中的剩余工作及解锁办法继续，failed/cancelled 按失败/停止处理；historical-answer 为旧版已保存回复；terminal-state-unrecorded 为尚未记录结束状态。',
      '需要更多记录或本轮开始后的更新时，使用 modmind_creation_context 的 state；原始请求可用 read 按 requestEvidence 读取。保持灵感台只读讨论边界，继续回应用户当前问题。',
      JSON.stringify(records)
    ].join('\n')
    return { prompt: `${prompt}\n\n${context}`, ...(fallbackPrompt ? { fallbackPrompt: `${fallbackPrompt}\n\n${context}` } : {}) }
  }
  async requirement(revision: number, value: CreationRequirement): Promise<CreationState> {
    if (!value || typeof value.id !== 'string' || !value.id || value.id.length > 256 || typeof value.text !== 'string' || !value.text.trim() || value.text.length > 4000 || typeof value.sourceMessageId !== 'string' || !value.sourceMessageId || !['active', 'superseded', 'cancelled'].includes(value.status) || !['user', 'assistant'].includes(value.author) || (value.replaces !== undefined && typeof value.replaces !== 'string')) throw new Error('要求缺少来源、内容或有效状态')
    return this.mutate(state => {
      // Revisions catch a caller acting on a stale read. This update is additive and
      // idempotent, so the current state is always safe to write to; rejecting it
      // would only hand the model a conflict it can never resolve.
      void revision
      if (!state.tasks.some(task => task.id === value.sourceMessageId)) throw new Error('要求来源必须是当前项目已记录的用户消息')
      if (value.replaces) {
        const previous = state.requirements.find(item => item.id === value.replaces)
        if (!previous || previous.id === value.id) throw new Error('被替代的要求不存在')
        previous.status = 'superseded'
      }
      const index = state.requirements.findIndex(item => item.id === value.id)
      const clean: CreationRequirement = { id: value.id, text: value.text.trim(), sourceMessageId: value.sourceMessageId, status: value.status, author: value.author, ...(value.replaces ? { replaces: value.replaces } : {}) }
      if (index < 0) state.requirements.push(clean); else state.requirements[index] = clean
    })
  }
  async built(artifact: { path: string }): Promise<void> {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(artifact.path)) hash.update(chunk)
    const configuration = createHash('sha256')
    for (const file of (await projectSearchFiles(this.project)).files.filter(file => /\.(?:ya?ml|toml|properties|json|gradle|kts)$/.test(file))) {
      const absolute = path.join(this.project.path, file)
      if ((await fs.stat(absolute)).size <= 1024 * 1024) configuration.update(file).update(await fs.readFile(absolute))
    }
    const sha256 = hash.digest('hex')
    await this.mutate(state => { state.builds.push({ id: randomUUID(), path: artifact.path, sha256, createdAt: new Date().toISOString(), configurationHash: configuration.digest('hex'), status: 'built' }); state.builds = state.builds.slice(-60) })
  }
  async build<T extends { path: string }>(run: () => Promise<T>, signal?: AbortSignal, owner?: { taskId: string; runId?: string }): Promise<T> {
    const id = randomUUID()
    let completedArtifact: T | undefined
    // Fingerprint failure must not prevent an otherwise valid build; it prevents certification.
    const before = signal?.aborted ? undefined : await buildInputFingerprint(this.project.path).catch(() => undefined)
    await this.mutate(state => { state.builds.push({ id, ...owner, path: '', sourceHash: before, configurationHash: '', createdAt: new Date().toISOString(), status: 'running' }); state.builds = state.builds.slice(-60) })
    try {
      signal?.throwIfAborted()
      const artifact = await run()
      completedArtifact = artifact
      if (!(await fs.stat(artifact.path)).isFile()) throw new Error(`构建产物不是文件：${artifact.path}`)
      const sha256 = await artifactHash(artifact.path)
      const after = await buildInputFingerprint(this.project.path).catch(() => undefined)
      await this.mutate(state => {
        const build = state.builds.find(item => item.id === id)!
        Object.assign(build, { path: artifact.path, sha256, status: before && before === after ? 'built' : 'stale', detail: before && before === after ? undefined : '构建期间输入变化或完整指纹不可用，结果需要重新核对' })
      })
      return artifact
    } catch (error) {
      const failure = completedArtifact && !signal?.aborted
        ? new Error(`构建已完成，但产物记录失败（${completedArtifact.path}）：${String(error)}`, { cause: error })
        : error
      await this.mutate(state => { const build = state.builds.find(item => item.id === id)!; build.status = signal?.aborted ? 'cancelled' : 'failed'; build.path = completedArtifact?.path ?? ''; build.detail = String(failure).slice(0, 2000) })
      throw failure
    }
  }
  async verifyLatestBuild(taskId?: string): Promise<boolean> {
    const builds = (await this.state()).builds
    const build = taskId ? [...builds].reverse().find(item => item.taskId === taskId) : builds.at(-1)
    if (!build || build.status !== 'built' || !build.sourceHash || !build.sha256) return false
    const valid = await Promise.all([buildInputFingerprint(this.project.path), artifactHash(build.path)])
      .then(([source, artifact]) => source === build.sourceHash && artifact === build.sha256).catch(() => false)
    if (!valid) await this.mutate(state => { const stored = state.builds.find(item => item.id === build.id); if (stored) stored.status = 'stale' })
    return valid
  }
  async delivery(taskId: string, value: import('../shared/creationFeedback').CreationTaskRecord['delivery']): Promise<CreationState> {
    if (!value || !['partial', 'awaiting-verification', 'blocked', 'complete', 'cancelled'].includes(value.status)
      || !Array.isArray(value.remaining) || value.remaining.length > 30 || value.remaining.some(item => typeof item !== 'string' || !item.trim() || item.length > 2000)
      || !Array.isArray(value.evidenceIds) || value.evidenceIds.length > 30 || value.evidenceIds.some(item => typeof item !== 'string')
      || (value.status === 'complete' && value.remaining.length)) throw new Error('交付状态或剩余工作无效')
    const blocker = value.blocker
    if (blocker !== undefined && (value.status !== 'blocked' || !blocker || !creationBlockerKinds.includes(blocker.kind)
      || [blocker.attempt, blocker.nextAction].some(text => typeof text !== 'string' || !text.trim() || text.length > 1200))) throw new Error('受阻记录需要有效类别、已尝试的操作和解锁办法')
    const missing: string[] = []
    const updated = await this.mutate(async state => {
      const task = state.tasks.find(item => item.id === taskId)
      if (!task) throw new Error('任务不存在')
      if (value.evidenceIds.some(id => !state.builds.some(item => item.id === id) && !state.checks.some(item => item.id === id) && !state.logs.some(item => item.id === id))) throw new Error('交付证据不存在')
      if (value.status === 'complete') {
        for (const target of task.targets ?? []) {
          try {
            const scope = await resolveCreationTarget(this.project, target.path)
            Object.assign(target, await checkCreationTarget(scope, target.artifacts))
          } catch (error) { target.missing = [String(error)]; target.inputNotes = [] }
          missing.push(...target.missing ?? [])
        }
        if (missing.length) {
          if (task.delivery?.status === 'complete') task.delivery = { ...task.delivery, status: 'blocked', remaining: missing }
          return
        }
      }
      task.delivery = { status: value.status, remaining: [...value.remaining], evidenceIds: [...value.evidenceIds], ...(blocker ? { blocker: { kind: blocker.kind, attempt: blocker.attempt.trim(), nextAction: blocker.nextAction.trim() } } : {}) }
    })
    if (missing.length) throw new Error('交付目标仍有缺失输入：' + missing.join('；'))
    return updated
  }
  async target(taskId: string, requested: string, artifacts?: string[]): Promise<unknown> {
    const scope = await resolveCreationTarget(this.project, requested)
    let target!: CreationTargetRecord
    await this.mutate(async state => {
      const task = state.tasks.find(item => item.id === taskId)
      if (!task) throw new Error('任务不存在')
      const existing = task.targets?.find(target => path.relative(target.path, scope.root) === '')
      if (!existing && artifacts?.length) throw new Error('先登记目标基线，再修改并关联产物')
      target = existing ? await finishCreationTarget(scope, existing, artifacts) : await beginCreationTarget(scope)
      task.targets = [...(task.targets ?? []).filter(item => item !== existing), target]
    })
    const evidence = await this.evidence(JSON.stringify({ ...target, before: undefined }), 'target-changes')
    return { ...targetSummary(target), evidenceId: evidence.id }
  }
  async finishTargets(taskId: string, signal?: AbortSignal): Promise<Array<Omit<import('../shared/creationFeedback').CreationTargetRecord, 'before'>>> {
    const task = (await this.state()).tasks.find(item => item.id === taskId)
    if (!task?.targets?.length) return []
    let targets: CreationTargetRecord[] = []
    await this.mutate(async state => {
      const stored = state.tasks.find(item => item.id === taskId)!
      targets = await Promise.all((stored.targets ?? []).map(async target => {
        try { return await finishCreationTarget(await resolveCreationTarget(this.project, target.path), target) }
        catch (error) { return { ...target, missing: [String(error)], changedFiles: undefined } }
      }))
      if (signal) throwIfAborted(signal)
      stored.targets = targets
      if (targets.some(target => target.missing?.length) && stored.delivery?.status === 'complete') stored.delivery = { ...stored.delivery, status: 'blocked', remaining: targets.flatMap(target => target.missing ?? []) }
    })
    return targets.map(({ before: _before, ...target }) => target)
  }
  async check(check: Omit<CreationCheck, 'id' | 'createdAt'>): Promise<void> {
    await this.mutate(state => { state.checks.push({ ...check, id: randomUUID(), createdAt: new Date().toISOString() }); state.checks = state.checks.slice(-150) })
  }
  async pendingModpackInstall(conversationId: string, currentTurn?: string): Promise<string | undefined> {
    const { tasks } = await this.state()
    const previous = tasks.filter(task => task.conversationId === conversationId && task.id !== currentTurn && isModpackInstallRequest(task.observations)).at(-1)
    // awaiting-verification is an accepted delivery: the work is done and only a
    // demonstration is outstanding, so a follow-up must not restart the install.
    if (previous && (previous.outcome?.status === 'failed' || previous.outcome?.status === 'blocked' || previous.delivery?.status === 'blocked')) return previous.observations
  }
  async recallRequirements(taskId: string, recentUserRequests: string[]): Promise<string> {
    const state = await this.state()
    const task = state.tasks.find(item => item.id === taskId)
    if (!task) throw new Error('当前任务的需求记录不存在')
    const tasks = task.conversationId ? state.tasks.filter(item => item.conversationId === task.conversationId && (item.generation ?? 0) === (task.generation ?? 0)) : [task]
    const ids = new Set(tasks.map(item => item.id))
    const active = state.requirements.filter(r => r.status === 'active' && ids.has(r.sourceMessageId))
    const readRequest = async (record: typeof task) => {
      if (!/^[a-f0-9]{64}$/.test(record.requestEvidence)) throw new Error('任务原文索引无效')
      return fs.readFile(path.join(this.root, 'evidence', record.requestEvidence + '.txt'), 'utf8')
    }
    const excerpt = async (text: string, evidenceId?: string) => {
      if (text.length <= 1800) return { text }
      return { first: text.slice(0, 900), last: text.slice(-900), length: text.length,
        evidenceId: evidenceId ?? (await this.evidence(text, 'user')).id }
    }
    const original = await readRequest(task)
    const recent = recentUserRequests.length ? recentUserRequests : await Promise.all(tasks.slice(-5).map(readRequest))
    return JSON.stringify({ activeRequirements: active.map(r => ({ text: r.text, sourceTaskId: r.sourceMessageId })),
      originalRequest: await excerpt(original, task.requestEvidence),
      recentUserMessages: await Promise.all(recent.map(text => text === original ? { currentTaskRequest: true } : excerpt(text))),
      guidance: '用户消息按时间排列，后来的修改优先。长消息的 first 和 last 为原文节选，需要中段时用 read 传 id=evidenceId、offset=900，并按 nextOffset 续读。' })
  }

  async recover(latest: string, conversationId?: string, legacyHistory?: string, excludeNewTaskId?: string): Promise<string> {
    const state = await this.state()
    const tasks = state.tasks.filter(task => task.conversationId === conversationId && task.id !== excludeNewTaskId)
    if (!tasks.length && !legacyHistory?.trim()) return latest
    const sourceIds = new Set(tasks.map(task => task.id))
    const earlier = tasks.slice(0, -5).map(t => ({ id: t.id, evidence: t.requestEvidence }))
    const unfinished = tasks.filter(task => task.delivery ? !['complete', 'cancelled', 'awaiting-verification'].includes(task.delivery.status) : !task.answer).map(task => ({ id: task.id, evidence: task.requestEvidence, delivery: task.delivery, targets: task.targets?.map(targetSummary), hypothesis: task.hypothesis, latestBuildIdAtRequest: task.latestBuildIdAtRequest }))
    // A delivered task whose game or build check could not run here is finished. Naming
    // it unfinished is what made the next turn redo work that already exists.
    const unverified = tasks.filter(task => task.delivery?.status === 'awaiting-verification')
      .map(task => ({ id: task.id, remaining: task.delivery!.remaining.slice(0, 5) }))
    const pendingIndex = unfinished.length > 10 ? await this.evidence(JSON.stringify(unfinished), 'pending-deliveries') : undefined
    const index = earlier.length ? await this.evidence(JSON.stringify(earlier), 'history-index') : undefined
    const legacy = legacyHistory?.trim() ? await this.evidence(legacyHistory, 'legacy-conversation') : undefined
    const requirements = state.requirements.filter(r => r.status === 'active' && sourceIds.has(r.sourceMessageId))
    return [
      '恢复上下文：以下记录只描述已保存事实。要求以最新用户修改为准，助手结论不等于实测。',
      requirements.length && `当前要求：${JSON.stringify(requirements)}`,
      state.builds.length && `最近产物：${JSON.stringify(state.builds.slice(-2))}`,
      state.checks.length && `验证：${JSON.stringify(state.checks.slice(-8))}`,
      tasks.length && `近期任务：${JSON.stringify(tasks.slice(-5).map(task => ({ ...task, targets: task.targets?.map(targetSummary), observations: task.observations.slice(0, 2000), answer: task.answer?.slice(0, 2000) })))}`,
      unfinished.length && `未完成交付或未记录回答的任务（助手记录不等于用户验收）：${JSON.stringify(unfinished.slice(-10))}`,
      ...(unverified.length ? [`已交付但未完成的验证（工作已完成，不要把任务当作未完成重做）：${JSON.stringify(unverified.slice(-5))}`] : []),
      ...(pendingIndex ? [`更早未完成交付索引：${pendingIndex.id}`] : []),
      index && `早期请求索引证据：${index.id}`,
      legacy && `旧会话/分支记录证据：${legacy.id}`,
      '需要历史细节时使用 modmind_creation_context read 读取证据，禁止将全部日志再读入。',
      `最新请求：\n${latest}`
    ].filter(Boolean).join('\n\n')
  }
}
