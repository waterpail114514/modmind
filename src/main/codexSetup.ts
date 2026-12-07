import { syncPreparedText } from './preparationFiles'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { verifiedDownload } from './downloadService'
import { pruneDownloadCache } from './downloadCache'
import { withToolInstallLock } from './managedToolInstall'
import { retryTransientFileLock } from './fileLockRetry'
import { extractSevenZipArchive } from './sevenZipArchive'
import { diagnosticJournal } from './diagnosticLog'

import { CODEX_RUNTIME_VERSION, requireCodexRuntimeTarget, resolveCodexRuntimeTarget } from './runtimeTarget'
import { probeCodexExecutable, validateCodexFile } from './codexExecutable'
import { buildCodexModelCatalog, prepareCodexModelCatalog, resolveCodexAutoCompactTokenLimit, validateCodexAutoCompactTokenLimit } from './codexModelCatalog'
import builtinCatalog from './codexBuiltinModels.json'
import { syncWorkbenchSkills } from './workbenchSkills'
import { validModelContext } from '../shared/modelContext'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort } from '../shared/modelReasoning'
import type { ExternalAgentStatus, ModelReasoningCapabilities, ReasoningEffort } from '../shared/types'
export { CODEX_RUNTIME_VERSION } from './runtimeTarget'
const CODEX_ENV_KEY = 'MODMIND_THIRD_PARTY_API_KEY'
const DOWNLOAD_ATTEMPTS_PER_SOURCE = 2

export type CodexSetupStage = 'checking' | 'downloading' | 'verifying' | 'configuring' | 'ready' | 'error'

export interface CodexSetupProgress {
  stage: CodexSetupStage
  title: string
  detail: string
  status: 'running' | 'success' | 'warning' | 'error'
}

export interface CodexServerConfig {
  apiKey: string
  baseUrl: string
  model: string
  reasoningEffort?: ReasoningEffort
  reasoningCapabilities?: ModelReasoningCapabilities
  contextWindow?: number
  autoCompactTokenLimit?: number
  allowLongerContext?: boolean
  /** Capacity the endpoint advertised; outranks local tables but never a typed override. */
  declaredContextWindow?: number
  /** Output ceiling the endpoint advertised, used to reserve space inside the window. */
  declaredMaxOutputTokens?: number
  declaredMaxInputTokens?: number
  /** Original provider address before routing through the local protocol adapter. */
  upstreamBaseUrl?: string
}

export interface CodexSetupResult {
  model: string
  adapterRouteId?: string
  contextWindow?: number
  executable: string
  version: string
  configPath: string
  runtimePath: string
  home: string
  environment: Record<string, string>
  configChanged: boolean
  configSource: 'device' | 'local-settings'
}

export interface PrepareCodexOptions {
  rootDir: string
  signal?: AbortSignal
  /** Optional isolated CODEX_HOME; the managed runtime cache still uses rootDir. */
  homeDir?: string
  serverConfig: CodexServerConfig
  configSource?: 'device' | 'local-settings'
  existingExecutable?: string
  bundledSkillsDir?: string
  bundledSkillNames?: readonly string[]
  bundledSkillDirectories?: readonly string[]
  imageToolsEnabled?: boolean
  rememberPrepared?: boolean
  onProgress?: (progress: CodexSetupProgress) => void
}

export interface EnsureManagedCodexOptions {
  rootDir: string
  signal?: AbortSignal
  onProgress?: (progress: CodexSetupProgress) => void
}

let preparedExecutable = ''
let preparedHome = ''
let preparedEnvironment: Record<string, string> = {}
interface ManagedRuntimePreparation {
  promise: Promise<string>
  controller: AbortController
  subscribers: number
  listeners: Set<(progress: CodexSetupProgress) => void>
}
const managedRuntimePreparations = new Map<string, ManagedRuntimePreparation>()

function progress(options: Pick<PrepareCodexOptions, 'onProgress'>, value: CodexSetupProgress): void {
  options.onProgress?.(value)
}

export function managedCodexRuntimePath(rootDir: string, platform: string = process.platform, arch: string = process.arch): string {
  return path.join(rootDir, 'codex-runtime', `${CODEX_RUNTIME_VERSION}-${requireCodexRuntimeTarget(platform, arch).id}`)
}

export function managedCodexExecutablePath(rootDir: string, platform: string = process.platform, arch: string = process.arch): string {
  return path.join(managedCodexRuntimePath(rootDir, platform, arch), requireCodexRuntimeTarget(platform, arch).executableRelativePath)
}

async function usableManagedCodex(root: string, executable: string, signal?: AbortSignal): Promise<boolean> {
  try { signal?.throwIfAborted(); await validateCodexFile(root, executable); return await probeCodexExecutable(executable, signal) === CODEX_RUNTIME_VERSION }
  catch { signal?.throwIfAborted(); return false }
}

export async function getManagedCodexStatus(rootDir: string): Promise<ExternalAgentStatus> {
  const target = resolveCodexRuntimeTarget()
  if (!target.supported) return { kind: 'codex', label: 'Codex', installed: false, compatible: false, executable: '', detail: target.reason }
  const executable = managedCodexExecutablePath(rootDir)
  const installed = await usableManagedCodex(managedCodexRuntimePath(rootDir), executable)
  return {
    kind: 'codex', label: 'Codex', installed, executable: installed ? executable : '',
    version: installed ? CODEX_RUNTIME_VERSION : undefined,
    detail: installed ? '托管运行时已就绪' : '首次使用时准备托管运行时'
  }
}

/** Only retire completed installations after the pinned runtime has passed validation. */
async function pruneObsoleteCodexRuntimes(rootDir: string): Promise<void> {
  const cache = path.resolve(rootDir, 'codex-runtime')
  const currentName = path.basename(managedCodexRuntimePath(rootDir))
  const target = requireCodexRuntimeTarget().id
  try {
    // Never traverse a redirected cache or an installation supplied by the user.
    if (!(await fs.lstat(cache)).isDirectory()) return
    const realCache = await fs.realpath(cache)
    for (const entry of await fs.readdir(cache, { withFileTypes: true })) {
      const match = /^(\d+\.\d+\.\d+)-([a-z0-9]+-[a-z0-9]+)$/.exec(entry.name)
      if (!entry.isDirectory() || entry.name === currentName || entry.name === '0.154.0-' + target || match?.[2] !== target) continue
      const obsolete = path.join(realCache, entry.name)
      try {
        if (!(await fs.lstat(obsolete)).isDirectory() || path.relative(realCache, await fs.realpath(obsolete)) !== entry.name) continue
        await fs.rm(obsolete, { recursive: true, force: true })
      } catch (error) {
        // Windows may still hold an old executable. Retry on the next preparation;
        // cleanup must never prevent the verified current runtime from starting.
        console.warn(`Could not retire managed Codex runtime ${entry.name}; will retry on next preparation`, error)
      }
    }
  } catch (error) {
    console.warn('Could not inspect obsolete managed Codex runtimes; will retry on next preparation', error)
  }
}

function normalizeBaseUrl(value: string): string {
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('第三方 AI 地址必须使用 HTTP 或 HTTPS')
  if (url.username || url.password) throw new Error('第三方 AI 地址不能包含账号密码')
  return url.toString().replace(/\/$/, '')
}

function validateConfig(value: unknown): CodexServerConfig {
  const record = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  const apiKey = typeof record.apiKey === 'string' ? record.apiKey.trim() : ''
  const baseUrl = typeof record.baseUrl === 'string' ? normalizeBaseUrl(record.baseUrl) : ''
  const model = typeof record.model === 'string' ? record.model.trim() : ''
  const reasoningEffort = isReasoningEffort(record.reasoningEffort) ? record.reasoningEffort : DEFAULT_REASONING_EFFORT
  if (!apiKey || !baseUrl || !model) throw new Error('服务端配置缺少 API Key、Base URL 或模型名')
  if (record.contextWindow !== undefined && !validModelContext(record.contextWindow)) throw new Error('上下文窗口必须是 1,024–100,000,000 之间的整数')
  const upstreamBaseUrl = typeof record.upstreamBaseUrl === 'string' ? normalizeBaseUrl(record.upstreamBaseUrl) : undefined
  const contextWindow = record.contextWindow as number | undefined
  const autoCompactTokenLimit = record.autoCompactTokenLimit as number | undefined
  const declaredContextWindow = record.declaredContextWindow as number | undefined
  const declaredMaxOutputTokens = record.declaredMaxOutputTokens as number | undefined
  const declaredMaxInputTokens = record.declaredMaxInputTokens as number | undefined
  if (declaredMaxInputTokens !== undefined && !validModelContext(declaredMaxInputTokens)) throw new Error('端点声明的输入上限无效')
  if (declaredContextWindow !== undefined && !validModelContext(declaredContextWindow)) throw new Error('端点声明的上下文窗口必须是 1,024–100,000,000 之间的整数')
  if (declaredMaxOutputTokens !== undefined && !validModelContext(declaredMaxOutputTokens)) throw new Error('端点声明的输出上限必须是 1,024–100,000,000 之间的整数')
  validateCodexAutoCompactTokenLimit(model, { baseUrl: upstreamBaseUrl ?? baseUrl, contextWindow, declaredContextWindow, declaredMaxOutputTokens, declaredMaxInputTokens }, autoCompactTokenLimit)
  return {apiKey, baseUrl, model, reasoningEffort, reasoningCapabilities: record.reasoningCapabilities as ModelReasoningCapabilities | undefined, contextWindow, autoCompactTokenLimit, allowLongerContext: record.allowLongerContext === true, declaredContextWindow, declaredMaxOutputTokens, declaredMaxInputTokens, upstreamBaseUrl}
}

function codexConfigText(config: CodexServerConfig, modelCatalogPath: string | undefined, autoCompactTokenLimit: number): string {
  return [
    '# ModMind managed Codex provider',
    `model = ${JSON.stringify(config.model)}`,
    ...(modelCatalogPath ? [`model_catalog_json = ${JSON.stringify(modelCatalogPath)}`] : []),
    `model_auto_compact_token_limit = ${autoCompactTokenLimit}`,
    ...(config.reasoningEffort ? [`model_reasoning_effort = ${JSON.stringify(config.reasoningEffort)}`] : []),
    'model_provider = "thirdparty"',
    '',
    '[features]',
    'enable_request_compression = false',
    '',
    '[model_providers.thirdparty]',
    'name = "Third-party AI"',
    `base_url = ${JSON.stringify(config.baseUrl)}`,
    `env_key = ${JSON.stringify(CODEX_ENV_KEY)}`,
    'wire_api = "responses"',
    'requires_openai_auth = false',
    ''
  ].join('\n')
}

function codexModelOptions(config: CodexServerConfig) {
  return { baseUrl: config.upstreamBaseUrl ?? config.baseUrl, contextWindow: config.contextWindow, declaredContextWindow: config.declaredContextWindow, declaredMaxOutputTokens: config.declaredMaxOutputTokens, declaredMaxInputTokens: config.declaredMaxInputTokens, reasoning: config.reasoningCapabilities, allowLongerContext: config.allowLongerContext }
}

async function writeCodexConfig(configPath: string, config: CodexServerConfig): Promise<boolean> {
  const options = codexModelOptions(config)
  const catalog = await prepareCodexModelCatalog(path.dirname(configPath), config.model, options)
  const autoCompactTokenLimit = resolveCodexAutoCompactTokenLimit(config.model, options, config.autoCompactTokenLimit)
  const desired = codexConfigText(config, catalog.path, autoCompactTokenLimit)
  return await syncPreparedText(configPath, desired) || catalog.changed
}

async function syncBundledSkills(sourceDirectory: string | undefined, home: string, names?: readonly string[], directories?: readonly string[]): Promise<boolean> {
  if (!sourceDirectory) return false
  const sourceExists = await fs.stat(sourceDirectory).then((value) => value.isDirectory()).catch(() => false)
  if (!sourceExists) return false
  const targetRoot = path.join(home, 'skills')
  await syncWorkbenchSkills(sourceDirectory, targetRoot, names, directories)
  return true
}

async function runTar(args: string[], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted()
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.platform === 'win32' ? 'tar.exe' : 'tar', args, {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], signal})
    let error = ''
    child.stderr.on('data', (chunk) => { error += String(chunk).slice(-4_000) })
    child.once('error', reject)
    child.once('close', (code) => code === 0 ? resolve() : reject(new Error(error.trim() || `tar 退出码 ${code}`)))
  })
}

async function extractCodexArchive(archive: string, destination: string, options: EnsureManagedCodexOptions): Promise<void> {
  await fs.mkdir(destination, { recursive: true })
  try {
    await runTar(['-xzf', archive, '-C', destination], options.signal)
  } catch (systemError) {
    options.signal?.throwIfAborted()
    diagnosticJournal.record({ subsystem: 'codex-runtime', operation: 'extract', phase: 'fallback', level: 'warning', message: 'System tar failed; using bundled 7-Zip', error: systemError })
    progress(options, { stage: 'verifying', title: '正在验证开发工具', detail: '系统解压不可用，正在使用 ModMind 托管解压', status: 'running' })
    // Keep the archive outside this empty directory so 7-Zip can unwrap gzip and tar.
    await fs.rm(destination, { recursive: true, force: true })
    try {
      await extractSevenZipArchive(archive, destination, undefined, options.signal)
    } catch (managedError) {
      throw new AggregateError([systemError, managedError], `Codex 解压失败，系统解压和 ModMind 托管解压均未成功：${managedError instanceof Error ? managedError.message : String(managedError)}`)
    }
  }
}

async function downloadCodex(rootDir: string, archive: string, options: EnsureManagedCodexOptions): Promise<string> {
  const descriptor = requireCodexRuntimeTarget()
  const urls = ['https://registry.npmmirror.com', 'https://registry.npmjs.org'].map((origin) => `${origin}/@openai/codex/-/${descriptor.archiveName}`)
  const runtimePath = managedCodexRuntimePath(rootDir)
  const executable = managedCodexExecutablePath(rootDir)
  options.signal?.throwIfAborted()

  const staging = `${runtimePath}.staging-${randomUUID()}`
  const extracted = path.join(staging, 'extracted')
  await fs.mkdir(staging, {recursive: true})
  progress(options, {stage: 'downloading', title: '正在准备开发工具', detail: `正在连接 ${urls.length} 个可用下载源`, status: 'running'})
  try {
    await verifiedDownload.download({
      sources: urls.map((url, index) => ({ id: `codex-${index + 1}`, label: `Codex 下载源 ${index + 1}`, url })),
      destination: archive,
      maxBytes: 256 * 1024 * 1024,
      resume: true,
      retriesPerSource: DOWNLOAD_ATTEMPTS_PER_SOURCE,
      signal: options.signal,
      activityLabel: `Codex ${CODEX_RUNTIME_VERSION}`,
      expectedHash: { algorithm: 'sha512', value: descriptor.sha512 }
    })
    options.signal?.throwIfAborted()
    progress(options, {stage: 'verifying', title: '正在验证开发工具', detail: '下载完整性已通过，正在解压', status: 'running'})
    await extractCodexArchive(archive, extracted, options)
    options.signal?.throwIfAborted()
    const stagedExecutable = path.join(extracted, descriptor.executableRelativePath)
    await validateCodexFile(extracted, stagedExecutable)
    if (process.platform !== 'win32') await fs.chmod(stagedExecutable, 0o755)
    if (await probeCodexExecutable(stagedExecutable, options.signal) !== CODEX_RUNTIME_VERSION) throw new Error('Codex 版本探测不匹配')
    options.signal?.throwIfAborted()
    const backup = `${runtimePath}.previous-${randomUUID()}`
    const hasPrevious = await fs.stat(runtimePath).then(() => true).catch(() => false)
    if (hasPrevious) await fs.rename(runtimePath, backup)
    try { await retryTransientFileLock(() => { options.signal?.throwIfAborted(); return fs.rename(extracted, runtimePath) }) }
    catch (error) { if (hasPrevious) await fs.rename(backup, runtimePath); throw error }
    if (hasPrevious) await fs.rm(backup, { recursive: true, force: true }).catch(() => undefined)
    await fs.rm(archive, { force: true }).catch(() => undefined)
    return executable
  } finally { await fs.rm(staging, {recursive: true, force: true}).catch(() => undefined) }
}

export async function ensureManagedCodexRuntime(options: EnsureManagedCodexOptions): Promise<string> {
  options.signal?.throwIfAborted()
  const runtimePath = path.resolve(managedCodexRuntimePath(options.rootDir))
  const key = process.platform === 'win32' ? runtimePath.toLowerCase() : runtimePath
  let active = managedRuntimePreparations.get(key)
  if (active?.controller.signal.aborted) {
    await active.promise.catch(() => undefined)
    return ensureManagedCodexRuntime(options)
  }
  if (!active) {
    const controller = new AbortController()
    const listeners = new Set<(progress: CodexSetupProgress) => void>()
    const promise = (async () => {
      const archiveRoot = path.join(options.rootDir, 'codex-runtime', 'downloads')
      const installed = managedCodexExecutablePath(options.rootDir)
      const executable = await usableManagedCodex(runtimePath, installed, controller.signal) ? installed : await withToolInstallLock(runtimePath, controller.signal, async () => {
        if (await usableManagedCodex(runtimePath, installed, controller.signal)) return installed
        const descriptor = requireCodexRuntimeTarget()
        const archive = path.join(archiveRoot, `${descriptor.sha512}-${descriptor.archiveName}`)
        await fs.mkdir(archiveRoot, { recursive: true })
        if (!(await fs.lstat(archiveRoot)).isDirectory()) throw new Error('Codex 下载缓存不是普通目录')
        try {
          return await withToolInstallLock(`${archive}.lease`, controller.signal, () => downloadCodex(options.rootDir, archive, { ...options, signal: controller.signal, onProgress: value => { for (const listener of listeners) listener(value) } }))
        } finally {
          await pruneDownloadCache(archiveRoot, /^[a-f0-9]{128}-codex-[a-z0-9.-]+\.tgz$/, 768 * 1024 * 1024, 7 * 24 * 60 * 60 * 1000).catch(() => undefined)
        }
      })
      controller.signal.throwIfAborted()
      await pruneObsoleteCodexRuntimes(options.rootDir)
      return executable
    })()
    active = { promise, controller, subscribers: 0, listeners }
    managedRuntimePreparations.set(key, active)
    const preparation = active
    void promise.finally(() => { if (managedRuntimePreparations.get(key) === preparation) managedRuntimePreparations.delete(key) }).catch(() => undefined)
  }
  const preparation = active
  preparation.subscribers += 1
  if (options.onProgress) preparation.listeners.add(options.onProgress)
  return await new Promise<string>((resolve, reject) => {
    let settled = false
    const finish = (error: unknown, value?: string): void => {
      if (settled) return
      settled = true
      options.signal?.removeEventListener('abort', onAbort)
      if (options.onProgress) preparation.listeners.delete(options.onProgress)
      preparation.subscribers -= 1
      if (error) reject(error)
      else resolve(value!)
    }
    const onAbort = (): void => {
      const error = Object.assign(new Error('Codex 准备已停止'), { name: 'AbortError', cause: options.signal?.reason })
      if (preparation.subscribers === 1) {
        preparation.controller.abort()
        // Do not release the cache lock until aborted extraction and rollback
        // have settled; another caller can then safely start a fresh attempt.
        void preparation.promise.then(() => finish(error), () => finish(error))
      } else finish(error)
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    if (options.signal?.aborted) onAbort()
    void preparation.promise.then(value => {
      if (options.signal?.aborted) finish(Object.assign(new Error('Codex 准备已停止'), { name: 'AbortError', cause: options.signal.reason }))
      else finish(undefined, value)
    }, error => finish(error))
  })
}

export async function prepareCodex(options: PrepareCodexOptions): Promise<CodexSetupResult> {
  options.signal?.throwIfAborted()
  progress(options, {stage: 'checking', title: '正在检查开发工具', detail: '正在准备 ModMind 托管的 Codex', status: 'running'})
  const executable = options.existingExecutable || await ensureManagedCodexRuntime(options)
  options.signal?.throwIfAborted()
  const version = await probeCodexExecutable(executable, options.signal)
  options.signal?.throwIfAborted()
  const runtimePath = options.existingExecutable ? path.dirname(options.existingExecutable) : managedCodexRuntimePath(options.rootDir)
  const home = options.homeDir ? path.resolve(options.homeDir) : path.join(options.rootDir, 'codex-home')
  const configPath = path.join(home, 'config.toml')
  const config = validateConfig(options.serverConfig)
  progress(options, {stage: 'configuring', title: '正在检查开发工具配置', detail: '正在比对本地配置并准备项目助手', status: 'running'})
  const configChanged = await writeCodexConfig(configPath, config)
  const skillsSynced = await syncBundledSkills(options.bundledSkillsDir, home, options.bundledSkillNames, options.bundledSkillDirectories)
  options.signal?.throwIfAborted()
  if (!skillsSynced && options.bundledSkillsDir) {
    progress(options, {
      stage: 'configuring',
      title: '内置技能未同步',
      detail: '未找到随应用附带的 Codex 技能目录；已继续使用 Codex，建议更新或重装 ModMind',
      status: 'warning'
    })
  }
  const environment = {CODEX_HOME: home, [CODEX_ENV_KEY]: config.apiKey}
  if (options.rememberPrepared !== false) {
    preparedExecutable = executable
    preparedHome = home
    preparedEnvironment = environment
  }
  progress(options, {stage: 'ready', title: '开发工具已准备好', detail: configChanged ? '配置已更新，可以开始制作' : '配置没有变化，可以开始制作', status: 'success'})
  return {
    executable,
    model: config.model,
    adapterRouteId: config.baseUrl.match(/\/adapter\/([a-f0-9]{32})\/v1\/?$/)?.[1],
    contextWindow: (buildCodexModelCatalog(config.model, codexModelOptions(config))?.models.find(entry => entry.slug === config.model)
      ?? builtinCatalog.models.find(entry => entry.slug === config.model))?.context_window,
    version,
    configPath,
    runtimePath,
    home,
    environment,
    configChanged,
    configSource: options.configSource ?? 'local-settings'
  }
}

export function getPreparedCodexExecutable(): string | undefined {
  return preparedExecutable || undefined
}

export function getPreparedCodexEnvironment(): Record<string, string> {
  return {...preparedEnvironment}
}

/**
 * Device credentials are only valid for the active quota-backed task. The
 * managed config contains no secret; this removes the process-only API key
 * and prevents later local Codex runs from inheriting it.
 */
export function clearPreparedCodexCredentials(): void {
  preparedEnvironment = {}
  preparedExecutable = ''
  preparedHome = ''
}

export function getPreparedCodexHome(): string | undefined {
  return preparedHome || undefined
}
