import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import type { LinkReceivedPreview } from '../shared/deviceLink'
import { LinkError, linkId, linkKey } from './linkApi'
import { LinkCloudStorage } from './linkCloudStorage'
import { LinkExchange } from './linkExchange'
import { ensureLinkProjectId } from './linkProjectJobs'
import { projectVersion } from './linkProjectFiles'

interface CloudTask {
  id: string; projectId: string; operation: string; status: 'running' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'
  packageId?: string; result?: unknown; error?: string; errorCode?: string; retryable?: boolean; createdAt: number
}

/** Shared service for project-scoped AI operations. Recovery keys never leave the main process. */
export class CloudProjectService {
  private tasks = new Map<string, { owner: string; path: string; revision: string; task: CloudTask; cancel(): void; run(): Promise<void> }>()
  private active?: string
  constructor(private readonly cloud: LinkCloudStorage, private readonly exchange: LinkExchange) {}
  private owner() { return JSON.stringify(this.cloud.api.identity ?? null) }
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
      if (this.active || !['failed', 'cancelled'].includes(found.task.status)) throw new LinkError('TRANSFER_BUSY', '任务当前不可重试')
      if (input.expectedRevision !== found.revision || (await projectVersion(project.path)).revision !== found.revision) throw new LinkError('REVISION_MISMATCH', '项目已变化，请核对后创建新的备份任务')
      if (this.active) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
      found.task.status = 'running'; delete found.task.error; delete found.task.errorCode; delete found.task.retryable
      this.active = found.task.id; void found.run(); return { ...found.task }
    }
    if (!['backup', 'restore'].includes(String(input.operation))) throw new LinkError('INVALID_INPUT', '请选择 backup 或 restore')
    if (!this.cloud.api.identity) throw new LinkError('NOT_ENROLLED', '请先连接云空间账号')
    if (this.active) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
    const owner = this.owner()
    // Validate the captured revision before adding a missing persistent project identity.
    if (typeof input.expectedRevision !== 'string' || (await projectVersion(project.path)).revision !== input.expectedRevision) throw new LinkError('REVISION_MISMATCH', '项目已变化，请重新查询当前版本')
    const projectId = await ensureLinkProjectId(project), key = await this.cloud.recoveryKey(projectId, typeof input.versionId === 'string' ? input.versionId : undefined)
    if (owner !== this.owner()) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换')
    let restoredVersion: string | undefined
    if (input.operation === 'restore') {
      if (!linkId(input.versionId)) throw new LinkError('INVALID_INPUT', '请选择云端版本')
      const view = await this.exchange.overview(true)
      if (!view.versions.some(version => version.id === input.versionId && version.projectId === projectId)) throw new LinkError('PROJECT_BOUNDARY', '该云端版本不属于当前项目')
      restoredVersion = input.versionId
    } else {
      if (!['private', 'backup'].includes(String(input.kind)) || input.kind === 'backup' && (!Number.isInteger(input.retentionDays ?? 14) || Number(input.retentionDays ?? 14) < 1 || Number(input.retentionDays ?? 14) > 30)) throw new LinkError('INVALID_INPUT', '备份空间或保留期无效')
      if (input.conversationIds !== undefined && (!Array.isArray(input.conversationIds) || input.conversationIds.length > 50 || input.conversationIds.some(id => !linkId(id)))) throw new LinkError('INVALID_INPUT', '对话范围无效')
    }
    for (const [id, entry] of this.tasks) if (entry.task.status !== 'running' && Date.now() - entry.task.createdAt > 86400_000) this.tasks.delete(id)
    if (this.tasks.size >= 12) {
      const oldest = [...this.tasks].find(([, entry]) => entry.task.status !== 'running')
      if (oldest) this.tasks.delete(oldest[0])
    }
    if (this.active) throw new LinkError('TRANSFER_BUSY', '请先完成当前云空间任务')
    const task: CloudTask = { id: linkKey(), projectId, operation: String(input.operation), status: 'running', createdAt: Date.now() }
    let controller = new AbortController()
    const check = () => { controller.signal.throwIfAborted(); if (owner !== this.owner()) throw new LinkError('DEVICE_CHANGED', '云空间账号已切换') }
    const run = async () => {
      controller = new AbortController()
      try {
        check()
        if (restoredVersion) {
          const preview: LinkReceivedPreview = await this.exchange.restoreStorage(restoredVersion, key, controller.signal); check()
          // AI restores to a separate editable copy; original-project replacement remains in the UI.
          task.result = { ...await this.exchange.installCopy(preview.id, controller.signal), sourceVersionId: restoredVersion }; check()
        } else {
          if (!task.packageId) task.packageId = (await this.exchange.prepare(projectId, (input.conversationIds ?? []) as string[], undefined, undefined, controller.signal)).id
          check()
          const version = await this.exchange.saveStorage(task.packageId, input.kind as 'private' | 'backup', key, input.kind === 'backup' ? Number(input.retentionDays ?? 14) : undefined, controller.signal); check()
          task.result = version
          try { await this.cloud.rememberKey(projectId, key, version.id) }
          catch { task.result = { ...version, warning: '加密版本已上传；恢复密钥未能保存到本机，请保留原密钥。' } }
          check()
        }
        task.status = 'succeeded'
      } catch (error) {
        if (task.status === 'cancelling') task.status = 'cancelled'
        else { task.status = 'failed'; task.error = error instanceof Error ? error.message : '云空间任务失败'; task.errorCode = error instanceof LinkError ? error.code : 'CLOUD_FAILED'; task.retryable = error instanceof LinkError && error.retryable }
      } finally { if (this.active === task.id) this.active = undefined }
    }
    this.tasks.set(task.id, { owner, path: project.path, revision: String(input.expectedRevision), task, run, cancel: () => controller.abort(new LinkError('STOPPED', '任务已取消')) })
    this.active = task.id; void run()
    return { ...task }
  }
}
