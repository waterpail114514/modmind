import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import vm from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { QuotaChargeAnomalyError, QuotaChargeHistory } from './quotaChargeGuard'
import { TaskRouteChangedError } from './providerSync'
import { queryDeviceUsage } from './deviceIntegration'
import { aiNoticeDetails, CODEX_THREAD_BUSY_MESSAGE } from '../shared/aiNotice'
import { CODEX_USAGE_LIMIT_MESSAGE } from '../shared/aiFailure'
import { WorkbenchTaskPausedError } from './workbenchCompletion'

const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
const entry = (name: string) => source.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name) as ts.FunctionDeclaration

it.each(['burst', 'sustained', 'route-change'] as const)('persists the %s task pause with changed files even when the runtime wraps abort errors', async rule => {
  const run = entry('runExternalCodingAgent')
  const cleanup = run.body!.statements.find(ts.isTryStatement)!
  const changes = run.body!.statements.find(statement => ts.isVariableStatement(statement) && statement.declarationList.declarations.some(decl => decl.name.getText(source) === 'conversationChanges'))!
  const code = ts.transpileModule(`(async () => { ${changes.getText(source)}; try { throw runtimeError } ${cleanup.catchClause!.getText(source)} finally ${cleanup.finallyBlock!.getText(source)} })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const charge = rule === 'route-change' ? new TaskRouteChangedError() : new QuotaChargeAnomalyError(rule)
  const activeTask = { state: { warnings: [] }, changedFiles: [] as string[], lifecycle: 'running', recovery: undefined }
  const writeTask = vi.fn(async () => {})
  const buildTasks = { close: vi.fn(async () => {}) }, moduleTasks = { close: vi.fn(async () => {}) }
  const chargeMonitor = { error: charge, stop: vi.fn() }
  const creation = { finish: vi.fn(async () => {}) }
  const signal = AbortSignal.abort(charge)
  const featurePluginService = { stopForSignal: vi.fn(async () => {}) }
  const sandbox = { Error, chargeMonitor, routeWatch: { stop: vi.fn(), check: vi.fn() }, runtimeError: Object.assign(new Error('runtime interrupted'), { name: 'AbortError' }),
    workflowWrite: Promise.resolve(), specialists: undefined, turnAdapterRoutes: [], buildTasks, moduleTasks, isInspiration: false, activeTask, project: {},
    managedCodingHashes: async () => new Map([['changed.txt', 'new'], ['sibling.txt', 'other']]), before: new Map([['changed.txt', 'old']]),
    run: { sharedWorkspace: true }, reportedWrites: new Set(['changed.txt']), changedSinceSnapshot: new Set(),
    writeTask, creation, creationTaskId: 'task', flushBufferedProgress: vi.fn(),
    optionalTestingService: () => undefined, featurePluginService, signal, usesQuota: true, codexSetup: undefined, refreshWalletAfterTurn: vi.fn(async () => {}) }
  await expect(vm.runInNewContext(code, sandbox)).rejects.toBe(charge)
  expect(activeTask).toMatchObject({ lifecycle: 'paused', changedFiles: ['changed.txt'], recovery: { category: 'cancelled', message: charge.message } })
  expect(writeTask).toHaveBeenCalledOnce()
  expect(creation.finish).toHaveBeenCalledWith('task', expect.objectContaining({ status: 'cancelled', changedFiles: ['changed.txt'], error: charge.message }))
  expect(buildTasks.close).toHaveBeenCalled()
  expect(moduleTasks.close).toHaveBeenCalled()
  expect(featurePluginService.stopForSignal).toHaveBeenCalledWith(signal)
  expect(chargeMonitor.stop).toHaveBeenCalledOnce()
})

it.each([false, true])('persists blocked delivery and its checkpoint (user action=%s)', async needsUser => {
  const cleanup = entry('runExternalCodingAgent').body!.statements.find(ts.isTryStatement)!
  const code = ts.transpileModule(`(async () => { try { throw stopped } ${cleanup.catchClause!.getText(source)} finally ${cleanup.finallyBlock!.getText(source)} })()`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
  const stopped = new WorkbenchTaskPausedError(needsUser ? '授权私有依赖' : '第二个文件尚未交付', needsUser)
  const activeTask = { state: { warnings: [] }, changedFiles: ['first.json'], lifecycle: 'running' }
  const writeTask = vi.fn(async () => {}), finish = vi.fn(async () => {}), clearActiveAiTask = vi.fn()
  const close = vi.fn(async () => {})
  const sandbox = { Error, WorkbenchTaskPausedError, stopped, routeWatch: { stop: vi.fn(), check: vi.fn() }, activeTask, writeTask, clearActiveAiTask, chargeMonitor: undefined,
    settleWithin: (operation: Promise<unknown>) => operation, BOOKKEEPING_TIMEOUT_MS: 20_000,
    turnAdapterRoutes: [], specialists: undefined, workflowWrite: Promise.resolve(), buildTasks: { close }, moduleTasks: { close }, isInspiration: false,
    creationTaskId: 'task', creation: { finish }, flushBufferedProgress: vi.fn(), optionalTestingService: () => undefined,
    signal: new AbortController().signal, featurePluginService: { stopForSignal: close }, usesQuota: false }
  await expect(vm.runInNewContext(code, sandbox)).rejects.toBe(stopped)
  expect(activeTask).toMatchObject({ lifecycle: needsUser ? 'action_required' : 'paused', recovery: { message: stopped.message } })
  expect(writeTask).toHaveBeenCalledOnce()
  expect(clearActiveAiTask).not.toHaveBeenCalled()
  expect(finish).toHaveBeenCalledWith('task', expect.objectContaining({ status: 'blocked', changedFiles: ['first.json'] }))
})

it('keeps the charge explanation in host presentation and emits a recoverable warning on every task entry path', () => {
  const error = new QuotaChargeAnomalyError()
  const describe = vm.runInNewContext(ts.transpileModule(`(${entry('describeAgentRunError').getText(source)})`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, { Error })
  expect(describe(error)).toBe(error.message)
  expect(aiNoticeDetails('warning', describe(error))).toMatchObject({ key: 'quota-charge-anomaly', detail: expect.stringContaining('已自动暂停') })
  const recoverable = vm.runInNewContext(ts.transpileModule(`(${entry('isRecoverableAgentRunError').getText(source)})`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, { Error, QuotaChargeAnomalyError })
  expect(recoverable(error, error.message)).toBe(true)
  const warnings: ts.CallExpression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.getText(source) === 'sendAiOutput'
      && node.arguments[1]?.getText(source).includes('error instanceof QuotaChargeAnomalyError')) warnings.push(node)
    ts.forEachChild(node, visit)
  }
  visit(source)
  expect(warnings).toHaveLength(3)
  for (const warning of warnings) {
    expect(vm.runInNewContext(warning.arguments[1].getText(source), { cancellation: false, error, QuotaChargeAnomalyError, message: error.message })).toBe('warning')
  }
})

it('shows the saved recovery point in the workbench without adding a second failure', async () => {
  const renderer = ts.createSourceFile('App.tsx', readFileSync('src/renderer/src/App.tsx', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let handler: ts.Expression | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.name.getText(renderer) === 'handleContextPause') handler = node.initializer
    ts.forEachChild(node, visit)
  }
  visit(renderer)
  const recovery = { pending: true, sessionId: 'paused-task' }
  const setAiRecovery = vi.fn(), setAiOutputStatus = vi.fn(), setBeginnerTaskState = vi.fn()
  const call = vm.runInNewContext(ts.transpileModule(`(${handler!.getText(renderer)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    { CODEX_THREAD_BUSY_MESSAGE, CODEX_USAGE_LIMIT_MESSAGE, rawErrorMessage: (error: Error) => error.message, window: { modmind: { ai: { getRecovery: async () => recovery } } },
      isForegroundProject: () => true, setAiRecovery, setAiOutputStatus, setBeginnerTaskState })
  expect(await call(new QuotaChargeAnomalyError(), '/project')).toBe(true)
  expect(setAiRecovery).toHaveBeenCalledWith(recovery)
  expect(setAiOutputStatus).toHaveBeenCalledWith('idle')
  expect(setBeginnerTaskState).toHaveBeenCalledWith('idle')
  expect(await call(new WorkbenchTaskPausedError('需要你：授权下载私有依赖', true), '/project')).toBe(true)
  expect(await call(new Error(`Error invoking remote method 'ai:resumeRecovery': Error: ${CODEX_THREAD_BUSY_MESSAGE}`), '/project')).toBe(true)
  expect(setAiRecovery).toHaveBeenCalledTimes(3)
  expect(await call(new Error('another failure'), '/project')).toBe(false)
})

it('reads settled billing through the real usage HTTP contract and interrupts the owning task', async () => {
  const base = Date.parse('2026-11-17T00:00:00Z')
  const requests: Array<{ url?: string; authorization?: string }> = []
  let amount = 0
  const server = createServer((request, response) => {
    requests.push({ url: request.url, authorization: request.headers.authorization })
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ success: true, data: {
      keyStatus: 'ACTIVE', frozenReason: null, balanceCents: '500093', usedQuota: '0', remainQuota: '0',
      billedCentsTotal: String(amount), lastSeenUsedQuota: '0', quotaSyncedAt: null, checkedAt: new Date().toISOString()
    } }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing fixture port')
  const history = new QuotaChargeHistory(), task = new AbortController()
  const release = history.subscribe('http-scope', error => task.abort(error))
  try {
    // Real HTTP timers; only the observation clock is controlled.
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let step = 0; step < 3; step++) {
      vi.setSystemTime(base + step * 30000)
      amount = step * 3100
      const result = await queryDeviceUsage(`http://127.0.0.1:${address.port}`, 'fixture-billing-key', AbortSignal.timeout(5000), fetch)
      history.observe('http-scope', result)
    }
    expect(task.signal.aborted).toBe(true)
    expect(task.signal.reason).toMatchObject({ name: 'QuotaChargeAnomalyError', rule: 'burst' })
    expect(requests).toEqual(Array.from({ length: 3 }, () => ({ url: '/api/device/usage', authorization: 'Bearer fixture-billing-key' })))
  } finally {
    vi.useRealTimers()
    release()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
