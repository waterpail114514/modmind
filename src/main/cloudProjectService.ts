import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import type { LinkCloudProjectOpen, LinkCloudProjectUpload, LinkReceivedPreview } from '../shared/deviceLink'
import { LinkError, linkId, linkKey } from './linkApi'
import { LinkCloudStorage } from './linkCloudStorage'
import { LinkExchange, linkActivityProgress, type LinkTransferProgress } from './linkExchange'
import { downloadActivities } from './downloadActivityService'
import { ensureLinkProjectId } from './linkProjectJobs'
import { projectVersion } from './linkProjectFiles'

interface CloudTask {
  id: string; projectId: string; operation: string; status: 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'
  packageId?: string; result?: unknown; error?: string; errorCode?: string; retryable?: boolean; createdAt: number
}

interface DesktopTransfer {
  checkOwner(): void
  progress: LinkTransferProgress
  signal: AbortSignal
  setLabel(name: string): void
}

/** Shared service for project-scoped AI operations. Recovery keys never leave the main process. */
export class CloudProjectService {
  private tasks = new Map<string, { owner: string; path: string; revision: string; task: CloudTask; cancel(): void; run(): Promise<void> }>()
  private active?: string
  private desktopActive = false
  private migrating = false
  constructor(private readonly cloud: LinkCloudStorage, private readonly exchange: LinkExchange) {}
  private owner() { return JSON.stringify(this.cloud.api.identity ?? null) }
  private async desktopOperation<T extends LinkCloudProjectOpen | LinkCloudProjectUpload>(direction: 'upload' | 'download', label: string,
    action: (transfer: DesktopTransfer) => Promise<T>): Promise<T> {
    if (this.active || this.desktopActive) throw new LinkError('TRANSFER_BUSY', '请先完成当前云端项目操作')
    this.desktopActive = true
    const controller = new AbortController()
    const stop = new LinkError('STOPPED', '已停止云端项目传输')
    const activity = downloadActivities.start({ direction, label, detail: direction === 'upload' ? '正在准备上传' : '正在读取云端版本',
      cancel: async () => { controller.abort(stop) } })
    try {
      await this.cloud.api.initialize()
      if (!this.cloud.api.identity) throw new LinkError('NOT_ENROLLED', '请先登录云端项目')
      const owner = this.owner()
      const checkOwner = () => {
        controller.signal.throwIfAborted()
        if (this.owner() !== owner) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换')
      }
      const result = await action({ checkOwner, progress: linkActivityProgress(activity), signal: controller.signal,
        setLabel: name => downloadActivities.update(activity, { label: name }) })
      if (result.state === 'key-required') downloadActivities.markCancelled(activity, '输入旧备份密钥后可继续')
      else downloadActivities.complete(activity, result.state === 'current' ? '云端已是最新版本' : direction === 'upload' ? '项目已上传' : '项目已准备好')
      return result
    } catch (error) {
      if (controller.signal.aborted || error instanceof LinkError && error.code === 'STOPPED') downloadActivities.markCancelled(activity)
      else downloadActivities.fail(activity, error)
      throw error
    } finally { this.desktopActive = false }
  }

  uploadProject(projectPath: string): Promise<LinkCloudProjectUpload> {
    return this.desktopOperation('upload', typeof projectPath === 'string' ? path.basename(projectPath) || '云端项目' : '云端项目', async ({ checkOwner, progress, signal, setLabel }) => {
      const policy = await this.cloud.api.policy(signal)
      if (!policy.enabled || policy.storage?.managedRecovery !== true) throw new LinkError('MANAGED_RECOVERY_UNAVAILABLE', '当前服务暂未开放登录恢复，云端项目尚未上传')
      const projectId = await this.exchange.projectId(projectPath)
      progress('正在检查本地和云端版本')
      const [{ revision }, view] = await Promise.all([projectVersion(projectPath, signal), this.exchange.overview(true, signal)])
      checkOwner()
      const currentVersion = (versions: typeof view.versions) => versions.filter(version => version.projectId === projectId && !version.recoveryPending &&
        ['ready', 'available', 'complete', 'verified', 'uploaded'].includes(version.status) && (!version.expiresAt || Date.parse(version.expiresAt) > Date.now()))
        .sort((a, b) => (Date.parse(b.createdAt ?? '') || 0) - (Date.parse(a.createdAt ?? '') || 0))[0]
      const prior = currentVersion(view.versions)
      if (prior?.revision === revision && prior.managedRecovery) return { state: 'current', version: prior }
      const space = view.spaces.find(item => item.kind === 'backup')
      if (!space) throw new LinkError('SPACE_NOT_FOUND', '请先在账号页开通备份空间')
      if (Date.parse(space.expiresAt ?? '') <= Date.now()) throw new LinkError('SPACE_EXPIRED', '备份空间已停止写入，请先续期')
      const pending = view.packages.find(item => item.projectId === projectId && item.revision === revision && item.managed &&
        (!item.storageVersionId || view.versions.some(version => version.id === item.storageVersionId && !['expired', 'deleted'].includes(version.status))))
      progress(pending ? '正在检查暂存的工程包' : '正在打包项目')
      const prepared = pending ?? await this.exchange.prepare(projectId, [], undefined, undefined, signal, true)
      checkOwner()
      setLabel(prepared.name)
      let version
      try { version = await this.exchange.saveStorage(prepared.id, 'backup', undefined, 14, signal, progress) }
      catch (error) {
        if (!(error instanceof LinkError) || error.code !== 'VERSION_ALREADY_CURRENT') throw error
        const current = currentVersion((await this.exchange.overview(true, signal)).versions)
        if (current?.revision !== revision || !current.managedRecovery) throw error
        checkOwner()
        await this.exchange.removeLocal(prepared.id).catch(() => undefined)
        return { state: 'current', version: current }
      }
      checkOwner()
      await this.exchange.removeLocal(prepared.id).catch(() => undefined)
      return { state: 'uploaded', version }
    })
  }

  openProject(id: string, recoveryKey?: string): Promise<LinkCloudProjectOpen> {
    return this.desktopOperation('download', '打开云端项目', async ({ checkOwner, progress, signal, setLabel }) => {
      try {
        const matching = await this.exchange.matchingCloudProject(id, signal)
        checkOwner()
        if (matching) {
          setLabel(matching.name)
          progress('已找到同一版本的本机项目')
          return { state: 'ready', project: matching }
        }
        const received = await this.exchange.restoreStorage(id, recoveryKey, signal, (projectId, versionId) => this.cloud.recoveryKey(projectId, versionId), progress)
        checkOwner()
        setLabel(received.name)
        progress('正在安装项目')
        const { project } = await this.exchange.installCopy(received.id, signal, true)
        checkOwner()
        return { state: 'ready', project }
      } catch (error) {
        if (error instanceof LinkError && error.code === 'RECOVERY_KEY_REQUIRED') return { state: 'key-required' }
        throw error
      }
    })
  }

  async migrateLegacyKeys(approve = false): Promise<{ enabled: boolean; migrated: number }> {
    if (this.migrating) return { enabled: false, migrated: 0 }
    this.migrating = true
    try {
      await this.cloud.api.initialize()
      if (!this.cloud.api.identity) return { enabled: false, migrated: 0 }
      const owner = this.owner()
      const checkOwner = () => {
        if (this.owner() !== owner) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换')
      }
      const keys = await this.cloud.localVersionKeys()
      if (!approve && !Object.keys(keys).length) return { enabled: false, migrated: 0 }
      const policy = await this.cloud.api.policy()
      if (!policy.enabled || policy.storage?.managedRecovery !== true) return { enabled: false, migrated: 0 }
      checkOwner()
      if (approve) await this.cloud.enableLegacyMigration()
      if (!await this.cloud.legacyMigrationEnabled()) return { enabled: false, migrated: 0 }
      const view = await this.exchange.overview(true)
      let migrated = 0
      for (const version of view.versions) {
        if (migrated >= 4) break
        checkOwner()
        const local = keys[version.id]
        if (version.managedRecovery || version.recoveryPending || version.status !== 'ready' || !local || local.projectId !== version.projectId) continue
        try {
          await this.exchange.migrateRecoveryKey(version.id, async projectId => {
            checkOwner()
            if (projectId !== local.projectId) throw new LinkError('WRONG_VERSION', '旧备份版本信息已变化')
            return local.key
          })
          migrated++
        } catch (error) {
          if (!(error instanceof LinkError) || !['RECOVERY_KEY_REQUIRED', 'INVALID_RECOVERY_KEY', 'SPACE_EXPIRED', 'VERSION_NOT_FOUND', 'VERSION_NOT_READY'].includes(error.code)) throw error
        }
      }
      return { enabled: true, migrated }
    } finally { this.migrating = false }
  }
  private async projectId(project: ProjectInfo): Promise<string | undefined> {
    const manifest = JSON.parse(await fs.readFile(path.join(project.path, 'modmind.project.json'), 'utf8'))
    return linkId(manifest.projectId) ? manifest.projectId : undefined
  }
  async query(project: ProjectInfo, input: Record<string, unknown>): Promise<unknown> {
    if (Object.keys(input).some(key => !['operation', 'taskId', 'query', 'offset', 'limit'].includes(key))) throw new LinkError('INVALID_INPUT', '云空间查询参数无效')
    await this.cloud.api.initialize()
    if (input.operation === 'task') {
      const found = this.tasks.get(String(input.taskId))
      if (!found || found.owner !== this.owner() || found.path !== project.path) throw new LinkError('TASK_NOT_FOUND', '当前项目没有该云空间任务')
      return { ...found.task, progress: this.active === found.task.id ? this.exchange.getProgress() : undefined }
    }
    if (input.operation === 'overview') return { ...await this.cloud.overview(), projectId: await this.projectId(project), revision: (await projectVersion(project.path)).revision }
    if (input.operation !== 'versions') throw new LinkError('INVALID_INPUT', '请选择 overview、versions 或 task')
    const owner = this.owner(), projectId = await this.projectId(project)
    if (!projectId) return { items: [], total: 0, nextOffset: null }
    const view = await this.exchange.overview(true)
    if (this.owner() !== owner) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换')
    const query = typeof input.query === 'string' ? input.query.toLocaleLowerCase().slice(0, 200) : ''
    const items = view.versions.filter(version => version.projectId === projectId && (!query || (version.label ?? '').toLocaleLowerCase().includes(query)))
    const offset = input.offset ?? 0, limit = input.limit ?? 20
    if (!Number.isSafeInteger(offset) || Number(offset) < 0 || !Number.isSafeInteger(limit) || Number(limit) < 1 || Number(limit) > 100) throw new LinkError('INVALID_INPUT', '分页范围无效')
    return { items: items.slice(Number(offset), Number(offset) + Number(limit)), total: items.length,
      nextOffset: Number(offset) + Number(limit) < items.length ? Number(offset) + Number(limit) : null }
  }
  async manage(project: ProjectInfo, input: Record<string, unknown>): Promise<unknown> {
    if (Object.keys(input).some(key => !['operation', 'taskId', 'expectedRevision', 'kind', 'retentionDays', 'versionId', 'conversationIds'].includes(key))) throw new LinkError('INVALID_INPUT', '云空间操作参数无效')
    await this.cloud.api.initialize()
    if (input.operation === 'cancel') {
      const found = this.tasks.get(String(input.taskId))
      if (!found || found.owner !== this.owner() || found.path !== project.path) throw new LinkError('TASK_NOT_FOUND', '当前项目没有该任务')
      if (found.task.id === this.active && found.task.status === 'running') { found.task.status = 'cancelling'; found.cancel() }
      return found.task
    }
    if (input.operation === 'retry') {
      const found = this.tasks.get(String(input.taskId))
      if (!found || found.owner !== this.owner() || found.path !== project.path) throw new LinkError('TASK_NOT_FOUND', '当前项目没有该任务')
      if (this.active || this.desktopActive || !['failed', 'cancelled'].includes(found.task.status)) throw new LinkError('TRANSFER_BUSY', '任务当前不可重试')
      if (input.expectedRevision !== found.revision || (await projectVersion(project.path)).revision !== found.revision) throw new LinkError('REVISION_MISMATCH', '项目已变化，请核对后创建新的备份任务')
      if (this.active || this.desktopActive) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
      found.task.status = 'running'; delete found.task.error; delete found.task.errorCode; delete found.task.retryable
      this.active = found.task.id; void found.run(); return { ...found.task }
    }
    if (!['backup', 'restore'].includes(String(input.operation))) throw new LinkError('INVALID_INPUT', '请选择 backup 或 restore')
    if (!this.cloud.api.identity) throw new LinkError('NOT_ENROLLED', '请先连接云空间账号')
    if (this.active || this.desktopActive) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
    const owner = this.owner()
    // Validate the captured revision before adding a missing persistent project identity.
    if (typeof input.expectedRevision !== 'string' || (await projectVersion(project.path)).revision !== input.expectedRevision) throw new LinkError('REVISION_MISMATCH', '项目已变化，请重新查询当前版本')
    const projectId = await ensureLinkProjectId(project)
    let key: string | undefined
    let restoredVersion: string | undefined
    if (input.operation === 'restore') {
      if (!linkId(input.versionId)) throw new LinkError('INVALID_INPUT', '请选择云端版本')
      const view = await this.exchange.overview(true)
      const version = view.versions.find(version => version.id === input.versionId && version.projectId === projectId)
      if (!version) throw new LinkError('PROJECT_BOUNDARY', '该云端版本不属于当前项目')
      if (!version.managedRecovery) key = await this.cloud.recoveryKey(projectId, version.id)
      restoredVersion = input.versionId
    } else {
      if (!['private', 'backup'].includes(String(input.kind)) || input.kind === 'backup' && (!Number.isInteger(input.retentionDays ?? 14) || Number(input.retentionDays ?? 14) < 1 || Number(input.retentionDays ?? 14) > 30)) throw new LinkError('INVALID_INPUT', '备份空间或保留期无效')
      if (input.conversationIds !== undefined && (!Array.isArray(input.conversationIds) || input.conversationIds.length > 50 || input.conversationIds.some(id => !linkId(id)))) throw new LinkError('INVALID_INPUT', '对话范围无效')
      if (input.kind !== 'backup' || (await this.cloud.api.policy()).storage?.managedRecovery !== true) {
        key = await this.cloud.recoveryKey(projectId)
      }
    }
    if (owner !== this.owner()) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换')
    for (const [id, entry] of this.tasks) if (entry.task.status !== 'running' && Date.now() - entry.task.createdAt > 86400_000) this.tasks.delete(id)
    if (this.tasks.size >= 12) {
      const oldest = [...this.tasks].find(([, entry]) => entry.task.status !== 'running')
      if (oldest) this.tasks.delete(oldest[0])
    }
    if (this.active || this.desktopActive) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
    const task: CloudTask = { id: linkKey(), projectId, operation: String(input.operation), status: 'running', createdAt: Date.now() }
    let controller = new AbortController()
    const check = () => { controller.signal.throwIfAborted(); if (owner !== this.owner()) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换') }
    const run = async () => {
      controller = new AbortController()
      const activity = downloadActivities.start({ direction: restoredVersion ? 'download' : 'upload', label: project.name, detail: restoredVersion ? '正在读取云端版本' : '正在打包项目' })
      const progress = linkActivityProgress(activity)
      try {
        check()
        if (restoredVersion) {
          const preview: LinkReceivedPreview = await this.exchange.restoreStorage(restoredVersion, key, controller.signal, undefined, progress); check()
          progress('正在安装项目')
          // AI restores to a separate editable copy; original-project replacement remains in the UI.
          const { name, projectId: installedId } = await this.exchange.installCopy(preview.id, controller.signal, true); check()
          task.result = { name, projectId: installedId, sourceVersionId: restoredVersion }
        } else {
          if (!task.packageId) task.packageId = (await this.exchange.prepare(projectId, (input.conversationIds ?? []) as string[], undefined, undefined, controller.signal, key === undefined)).id
          check()
          const version = await this.exchange.saveStorage(task.packageId, input.kind as 'private' | 'backup', key, input.kind === 'backup' ? Number(input.retentionDays ?? 14) : undefined, controller.signal, progress); check()
          task.result = version
          if (key !== undefined) {
            try { await this.cloud.rememberKey(projectId, key, version.id) }
            catch { task.result = { ...version, warning: '加密版本已上传；恢复密钥未能保存到本机，请保留原密钥。' } }
          } else {
            await this.exchange.removeLocal(task.packageId).catch(() => undefined)
          }
          check()
        }
        task.status = 'succeeded'
        downloadActivities.complete(activity, restoredVersion ? '项目已准备好' : '项目已上传')
      } catch (error) {
        if (task.status === 'cancelling') { task.status = 'cancelled'; downloadActivities.markCancelled(activity) }
        else { task.status = 'failed'; task.error = error instanceof Error ? error.message : '云空间任务失败'; task.errorCode = error instanceof LinkError ? error.code : 'CLOUD_FAILED'; task.retryable = error instanceof LinkError && error.retryable; downloadActivities.fail(activity, error) }
      } finally { if (this.active === task.id) this.active = undefined }
    }
    this.tasks.set(task.id, { owner, path: project.path, revision: String(input.expectedRevision), task, run, cancel: () => controller.abort(new LinkError('STOPPED', '任务已取消')) })
    this.active = task.id; void run()
    return { ...task }
  }
}
