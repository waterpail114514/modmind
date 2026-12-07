import { createHash } from 'node:crypto'
import path from 'node:path'
import type { CreationCheck, CreationTargetRecord, CreationTaskRecord } from '../shared/creationFeedback'
import type { CodingResult } from '../shared/types'

/** A pause message names the blocker, so the sentence stays within one screen line budget. */
const noticeHeadline = (text: string, limit = 140): string => (text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text)

export class WorkbenchTaskPausedError extends Error {
  constructor(reason: string | { message: string }, readonly needsUser = false) {
    super(typeof reason === 'string' ? '任务已暂停：' + reason : reason.message)
    this.name = 'WorkbenchTaskPausedError'
  }
}

/** A verification the request asked for, recorded by the managed runtime itself. */
export interface VerificationAttempt {
  /** finished: the managed run reported a result; unavailable: it could not run in this environment. */
  outcome: 'finished' | 'unavailable'
  passed: boolean
  detail: string
  time: string
}

export interface CompletionSnapshot {
  answer: string
  todo: NonNullable<CodingResult['todo']>
  delivery?: CreationTaskRecord['delivery']
  missing: string[]
  engineering: boolean
  hasResult: boolean
  /** This turn changed at least one file, so finishing is a delivery, not a stop. */
  wrote?: boolean
  /** Managed build/test attempts from this turn. Absent means no attempt was recorded. */
  verification?: { build?: VerificationAttempt; runtime?: VerificationAttempt }
  /** Requested checks that could not run in this environment. They are not missing work. */
  unverified?: { build?: string; runtime?: string }
  evidenceFingerprint: string
}

/** What the host records for a turn the gate accepted with unverified claims. */
export type DeliveryVerification = NonNullable<CreationTaskRecord['delivery']>

export type CompletionOutcome =
  | { kind: 'continue'; followUp: string }
  /** Accepted. verification is present when a requested check could not be completed here. */
  | { kind: 'delivered'; verification?: DeliveryVerification }

// Only the user's current instruction defines scope. A plan or an explanation
// can itself be the complete deliverable, even when it mentions later phases.
const planningOnly = /(?:只(?:要|需|做|讨论|分析|解释)|仅(?:需|做)|先给|先写).{0,10}(?:方案|分析|计划|解释)|(?:如何|怎么|为什么)[^。！？\n]{0,60}[?？]\s*$|暂不(?:实施|修改)|先别(?:改|实施)|(?:只|仅)(?:分析|解释|审计|评估)|^(?:(?:请|帮我)\s*)?(?:什么是|为什么|如何|怎么|解释|分析一下|审计|评估|查一下|看看)|\b(?:plan only|explain|what is|how (?:does|would))\b/i
const unattended = /无人值守|全程自动|做(?:到|完)为止|做到最后|全部(?:做完|完成)|不要(?:中途停|等我确认)|\b(?:unattended|end.to.end|until (?:done|complete))\b/i
const editRequest = /修复|实现|新增|添加|创建|制作|做个|修改|改成|安装|移除|生成|交付|\b(?:fix|implement|create|install|remove|generate)\b/i
const phaseAnswer = /(?:仅|只|目前|本轮).{0,10}(?:完成了?|做完了?).{0,10}(?:第一|第\s*1|首个|部分)|(?:第一|第\s*1|当前|本)阶段[^。，,；;！!？?\n]{0,6}(?:已完成|完成了?|结束)[。！.!\s]*$|(?:第一|第\s*1|当前|本)阶段[^。，,；;！!？?\n]{0,6}(?:已完成|完成了?|结束).{0,160}(?:剩余.{0,6}未|等待.{0,10}继续)|(?:接下来我会|下一步我(?:会|将)|等你确认后.{0,6}继续)|\b(?:only (?:completed|finished)|phase (?:one|1) (?:is )?complete[\s\S]{0,100}(?:next|phase (?:two|2)))\b/is

export class WorkbenchCompletionGate {
  private continuations = 0
  private previousEvidence?: string
  private needsNewExecution = false
  private previousBlocker?: string
  private readonly planOnly: boolean
  private readonly onlyFirstPhase: boolean
  private readonly receipts = new Set<string>()
  /** Attempts the managed runtime made outside a snapshot, one per stage. */
  private readonly attempts: { build?: VerificationAttempt; runtime?: VerificationAttempt } = {}
  readonly requireDelivery: boolean
  readonly requestsEdit: boolean
  readonly outputFiles: string[]
  readonly needsBuild: boolean
  readonly needsRuntime: boolean

  guidance(engineering = false): string {
    if (!engineering && !this.requestsEdit && !this.requireDelivery && !this.needsBuild && !this.needsRuntime && !this.outputFiles.length) return ''
    return '多项交付用 modmind_update_todo 分项记录并逐项回读。无人值守工程用 modmind_creation_context(operation=delivery) 记录状态、remaining 和 evidenceIds。阶段成果记 partial，已有产物先登记 target 再用 artifacts 回读。受阻时记 blocked，填写 blocker.kind、attempt、nextAction。delivery、target 和 hypothesis 自动关联当前任务。'
  }

  constructor(request: string) {
    this.planOnly = planningOnly.test(request)
    this.onlyFirstPhase = /(?:只|仅)(?:需|做|完成|要做)*第(?:一|1)阶段|only (?:do )?phase (?:one|1)/i.test(request)
    this.requestsEdit = !this.planOnly && editRequest.test(request)
    this.requireDelivery = !this.planOnly && unattended.test(request)
    this.needsBuild = !this.planOnly && !/(?:不要|无需|不用|跳过|不做)(?:进行)?(?:构建|编译)/.test(request) && /(?:并|再|请|执行|运行|完成|最后|然后|以及|必须|需要)(?:一次)?(?:构建|编译)(?:验证|检查|项目|[，。！？\s]|$)|(?:构建|编译)验证|\b(?:run (?:the |a )?build|build and test)\b/i.test(request)
    this.needsRuntime = !this.planOnly && !/(?:不要|无需|不用|跳过|不做)(?:进行)?(?:游戏|无头|进游戏|联机)测试/.test(request) && /(?:进(?:入)?游戏|启动客户端|无头|联机)(?:做|进行|实际)?(?:测试|验证)|(?:运行|执行)(?:一次)?(?:游戏|无头)测试|\b(?:in.game test|headless test)\b/i.test(request)
    // Match literal output names, leaving source documents and prose references alone.
    this.outputFiles = []
    if (!this.planOnly) {
      for (const match of request.matchAll(/(?:^|[。；;，,\n]|请|帮我|同时|并|然后|再|并且)\s*(?:创建|新建|生成|输出|写入|create\s+|generate\s+)\s*((?:[`"“]?[\w./-]+\.[\w-]+[`"”]?)(?:\s*(?:、|和|与|及|,|，|\band\b)\s*[`"“]?[\w./-]+\.[\w-]+[`"”]?)*)/gi)) {
        for (const file of match[1].match(/[\w./-]+\.[\w-]+/g) ?? []) this.outputFiles.push(file.replace(/^\.\//, ''))
      }
    }
  }

  assertPlanUpdate(previous: CompletionSnapshot['todo'], next: CompletionSnapshot['todo']): void {
    if (!this.requireDelivery) return
    const retained = new Set(next.map(item => item.id))
    const dropped = previous.filter(item => item.status !== 'completed' && !retained.has(item.id))
    if (dropped.length) throw new Error('仍有待办从列表移除，请保留原 ID 并逐项更新：' + dropped.map(item => item.title).join('；').slice(0, 1000))
  }

  /**
   * Remember that this turn really tried a requested check. A build or a game run
   * that finished green is evidence; one that could not run here is not work that
   * is missing, and must not be reported as an unfinished task.
   */
  recordVerificationAttempt(stage: 'build' | 'runtime', outcome: VerificationAttempt['outcome'], passed: boolean, detail: string): void {
    this.attempts[stage] = { outcome, passed, detail: detail.trim().slice(0, 300), time: new Date().toISOString() }
  }

  recordToolResult(action: string, input: Record<string, unknown> | undefined, result: unknown): void {
    // Planning and polling do not advance delivery. Keep only a digest of a
    // successful managed action, so repeating an identical receipt buys no retry.
    if (!/^(?:dependency_install|maven_dependency_install|modpack_apply_plan|modpack_download_batch|modpack_migration_apply|modpack_apply_keybinds|modpack_apply_optimization_profile|set_app_setting|project_knowledge_save|test_scenario)$/.test(action)) return
    if (!result || typeof result !== 'object') return
    const receipt = result as Record<string, unknown>
    if (receipt.success === false || receipt.success !== true && !['applied', 'installed', 'passed'].includes(String(receipt.status))) return
    const key = createHash('sha256').update(JSON.stringify([action, input, receipt.status, receipt.success])).digest('hex')
    if (this.receipts.size < 128) this.receipts.add(key)
  }

  reviewProject(input: {
    root: string
    task: CreationTaskRecord
    targets: Omit<CreationTargetRecord, 'before'>[]
    checks: CreationCheck[]
    changedFiles?: string[]
    pendingModelReviews?: string[]
    before: Map<string, string>
    current: Map<string, string>
    buildVerified: boolean
    runtimeVerified: boolean
    buildCount: number
    answer: string
    todo: CompletionSnapshot['todo']
    engineering: boolean
    /** Attempts from this turn. Defaults to the ones recorded on the gate. */
    verification?: CompletionSnapshot['verification']
  }): CompletionOutcome {
    const { task, targets, before, current, buildVerified, runtimeVerified } = input
    const evidence = new Set(task.delivery?.evidenceIds)
    const checks = input.checks.filter(check => evidence.has(check.id) && check.createdAt >= task.createdAt)
    const files = (input.changedFiles?.slice() ?? [...new Set([...before.keys(), ...current.keys()])].filter(file => before.get(file) !== current.get(file))).sort()
    // This turn wrote files. Finishing there is a completed delivery, not a stop:
    // the diff list is the receipt, and the completion gate exists only to catch a
    // turn that claims work it never performed.
    const wrote = files.length > 0 || targets.some(target => (target.changedFiles?.length ?? 0) > 0)
    const artifacts = targets.flatMap(target => target.artifacts ?? [])
    const changedTargets = targets.flatMap(target => (target.changedFiles ?? []).map(file => [target.path, file]))
    const missing = [...(input.pendingModelReviews ?? []), ...targets.flatMap(target => target.missing ?? [])]
    const latestChecks = new Map(checks.map(check => [[check.sessionId, check.stage].join('/'), check]))
    for (const check of latestChecks.values()) if (!check.passed) missing.push('验收未通过：' + check.detail)
    // Three states, not two: not attempted, attempted and green, attempted and
    // impossible here. Only the first is missing work. An environment that cannot
    // start the game is reported as an unverified delivery, never as a failed task.
    const attempts = input.verification ?? this.attempts
    const unverified = {
      ...(this.needsBuild && !buildVerified && attempts.build?.outcome === 'unavailable' ? { build: attempts.build.detail } : {}),
      ...(this.needsRuntime && !runtimeVerified && attempts.runtime?.outcome === 'unavailable' && !checks.some(check => check.passed && ['joined', 'interaction', 'visual'].includes(check.stage)) ? { runtime: attempts.runtime.detail } : {})
    }
    if (this.needsBuild && !buildVerified && !unverified.build) missing.push('执行请求中的构建验证')
    if (this.needsRuntime && !runtimeVerified && !unverified.runtime && !checks.some(check => check.passed && ['joined', 'interaction', 'visual'].includes(check.stage))) missing.push('执行请求中的游戏内验证')
    let foundOutputs = 0
    for (const file of this.outputFiles) {
      if (current.has(file) || artifacts.some(item => path.resolve(item.path) === path.resolve(input.root, file))
        || !file.includes('/') && files.some(name => current.has(name) && path.posix.basename(name) === file)) foundOutputs++
      else missing.push('尚未回读到请求的文件 ' + file)
    }
    const fingerprint = createHash('sha256').update(JSON.stringify([
      files.map(file => [file, current.get(file)]), changedTargets, artifacts, checks.map(check => check.id), input.buildCount, runtimeVerified, [...this.receipts]
    ])).digest('hex')
    return this.evaluate({ answer: input.answer, todo: input.todo, engineering: input.engineering, delivery: task.delivery, missing,
      hasResult: Boolean(this.receipts.size || files.length || changedTargets.length || artifacts.length || foundOutputs || buildVerified || runtimeVerified || checks.some(check => check.passed)),
      wrote, unverified, evidenceFingerprint: fingerprint })
  }

  assertCanContinue(delivery: CreationTaskRecord['delivery']): void {
    const blocker = delivery?.status === 'blocked' ? delivery.blocker : undefined
    if (blocker && ['user-input', 'authorization', 'project-boundary'].includes(blocker.kind)) {
      // The reader acts on what is blocked and what unblocks it; the agent's
      // attempt log and the leftover list stay in the delivery record.
      throw new WorkbenchTaskPausedError(`卡在「${noticeHeadline(blocker.attempt, 100)}」。这一步需要你：${blocker.nextAction}`, true)
    }
  }

  evaluate(snapshot: CompletionSnapshot): CompletionOutcome {
    const { delivery, todo, missing } = snapshot
    this.assertCanContinue(delivery)
    const blocker = delivery?.status === 'blocked' ? delivery.blocker : undefined
    // An accepted delivery carries unverified checks as notes. Re-reading them as
    // outstanding work is what kept every later turn paused on the same missing game run.
    const carried = delivery?.status === 'awaiting-verification' ? [] : delivery?.remaining ?? []
    const remaining = [...new Set([...todo.filter(item => item.status !== 'completed').map(item => item.title), ...missing, ...carried])]
    if (delivery && delivery.status !== 'complete' && !remaining.length) remaining.push('交付记录仍为 ' + delivery.status)
    if (!this.planOnly && !this.onlyFirstPhase && phaseAnswer.test(snapshot.answer)) remaining.push('继续原请求中尚未交付的阶段')
    if (this.needsNewExecution && (snapshot.engineering || this.requestsEdit) && !remaining.length && !this.planOnly && snapshot.evidenceFingerprint === this.previousEvidence) {
      remaining.push('上一轮遗留事项缺少新的产物或验证回执')
    }
    if (!snapshot.hasResult && (snapshot.engineering || this.requestsEdit) && !this.planOnly) remaining.push('回读目标产物或提供本任务实际验证过的结果')
    // A turn that changed files and left nothing outstanding has finished. The gate
    // exists to catch a turn that claims work it never did, not to pause a delivery
    // whose diff is already on screen: an unregistered delivery record, a pending
    // phase answer and a missing receipt are bookkeeping, not the reader's problem.
    const bookkeeping = /^(?:交付记录仍为|逐项核对原始要求并登记交付结果|上一轮遗留事项缺少新的产物)/
    const outstanding = remaining.some(item => !bookkeeping.test(item))
    if (snapshot.wrote && !missing.length && !outstanding) return this.delivered(snapshot)
    const needsNewExecution = remaining.length > 0
    if (this.requireDelivery && !delivery) remaining.push('逐项核对原始要求并登记交付结果')
    if (!remaining.length) return this.delivered(snapshot)

    const detail = remaining.slice(0, 12).join('；').slice(0, 1600)
    const evidence = snapshot.evidenceFingerprint
    const blockerKey = blocker ? JSON.stringify([blocker.kind, delivery?.remaining]) : undefined
    const sameBlocker = blockerKey !== undefined && blockerKey === this.previousBlocker
    const repeated = this.previousEvidence === evidence
    if (sameBlocker || repeated || this.continuations >= 2) {
      // One sentence: why it stopped and where it stopped. The attempt log and
      // the full remaining list stay on the paused task for diagnostics.
      const reason = sameBlocker ? '自动续跑后仍卡在同一处'
        : repeated ? '自动续跑后没有新的进展' : '已自动续跑两次'
      const next = blocker ? '下一步：' + blocker.nextAction : '可从当前进度继续。'
      throw new WorkbenchTaskPausedError(`${reason}，任务停在「${noticeHeadline(detail)}」。${next}`)
    }
    this.needsNewExecution = needsNewExecution
    this.previousEvidence = evidence
    this.previousBlocker = blockerKey
    this.continuations++
    return { kind: 'continue', followUp: `自动继续（${this.continuations}/2）。待完成：${detail}。先收取并保留已有成果，只处理原请求中剩余的工作，完成后更新 Todo 和交付状态。遇到具体阻塞请登记 blocker、已尝试的操作和解锁办法。` }
  }

  /**
   * The turn is accepted either way. A requested check that could not run here is
   * recorded as awaiting verification on the task, so the next turn and the host
   * both know the work is done and only the demonstration is outstanding.
   */
  private delivered(snapshot: CompletionSnapshot): CompletionOutcome {
    const unverified = snapshot.unverified ?? {}
    const details = [...(unverified.build ? [`构建验证未完成：${unverified.build}`] : []),
      ...(unverified.runtime ? [`游戏内验证未完成：${unverified.runtime}`] : [])]
    if (!details.length) return { kind: 'delivered' }
    // A blocker is only valid on a blocked delivery, and blocked is exactly the
    // state that pauses. An accepted delivery carries the outstanding check as a
    // note instead, so nothing downstream treats the work as unfinished.
    return { kind: 'delivered', verification: { status: 'awaiting-verification', remaining: details, evidenceIds: [] } }
  }
}
