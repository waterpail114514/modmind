import { randomUUID } from 'node:crypto'
import type { ModProviderRegistry } from '../../../../src/main/modProviderService'
import { downloadActivities } from '../../../../src/main/downloadActivityService'
import type { ProjectInfo } from '../../../../src/shared/types'
import { applyModpackCatalogVersion, previewCatalogSelections, readBatchSelections } from './modpackCatalog'

type BatchStatus = 'resolving' | 'downloading' | 'cancelling' | 'completed' | 'cancelled' | 'failed'
interface Batch {
  taskId: string
  project: string
  owner?: AbortSignal
  fingerprint: string
  controller: AbortController
  finished: Promise<void>
  status: BatchStatus
  requested: number
  ready: number
  total?: number
  result?: Awaited<ReturnType<typeof applyModpackCatalogVersion>>
  issues?: string[]
  error?: string
}

const active = (task: Batch) => ['resolving', 'downloading', 'cancelling'].includes(task.status)
function snapshot(task: Batch) {
  const { taskId, status, requested, ready, total, error, issues, result } = task
  return { taskId, status, requested, ready, total, error, issues, ...result, success: status === 'completed' ? true : active(task) ? undefined : false }
}

export class ModpackDownloadBatches {
  private tasks = new Map<string, Batch>()

  private cancel(task: Batch) {
    if (!active(task)) return
    task.status = 'cancelling'
    task.controller.abort(new Error('批量下载已取消'))
  }

  async stop(matches: (task: Batch) => boolean) {
    const tasks = [...this.tasks.values()].filter(task => active(task) && matches(task))
    for (const task of tasks) this.cancel(task)
    await Promise.all(tasks.map(task => task.finished))
  }

  isBusy() { return [...this.tasks.values()].some(active) }

  async invoke(registry: ModProviderRegistry, project: ProjectInfo, input: Record<string, unknown>, owner?: AbortSignal) {
    owner?.throwIfAborted()
    const operation = input.operation ?? 'start'
    if (operation === 'state' || operation === 'cancel') {
      if (input.versions !== undefined) throw new Error('查询或取消只需传入 taskId')
      const task = this.tasks.get(String(input.taskId))
      if (!task || task.project !== project.path || task.owner !== owner) throw new Error('找不到当前项目、本轮拥有的批量下载')
      const wait = input.waitSeconds ?? 0
      if (typeof wait !== 'number' || !Number.isFinite(wait) || wait < 0 || wait > 20) throw new Error('waitSeconds 须在 0–20 之间')
      if (operation === 'cancel') this.cancel(task)
      if (wait && active(task)) {
        let timer: ReturnType<typeof setTimeout> | undefined
        try { await Promise.race([task.finished, new Promise(resolve => { timer = setTimeout(resolve, wait * 1000) })]) }
        finally { clearTimeout(timer) }
      }
      return snapshot(task)
    }
    if (operation !== 'start' || input.taskId !== undefined || input.waitSeconds !== undefined) throw new Error('开始下载时请传入 versions')
    const versions = readBatchSelections(project, input.versions)
    const fingerprint = JSON.stringify(versions.map(item => JSON.stringify(item)).sort())
    const running = [...this.tasks.values()].find(task => active(task) && task.project === project.path)
    if (running) {
      if (running.owner === owner && running.fingerprint === fingerprint) return snapshot(running)
      throw new Error('当前整合包已有批量下载，请在完成后提交新清单')
    }
    if (this.tasks.size >= 32) {
      const oldest = [...this.tasks.values()].find(task => !active(task))
      if (!oldest) throw new Error('下载任务已满，请等待已有任务完成')
      this.tasks.delete(oldest.taskId)
    }
    const controller = new AbortController()
    const task: Batch = { taskId: randomUUID(), project: project.path, owner, fingerprint, controller, finished: Promise.resolve(),
      status: 'resolving', ready: 0, requested: versions.length }
    this.tasks.set(task.taskId, task)
    const abort = () => this.cancel(task)
    owner?.addEventListener('abort', abort, { once: true })
    const activity = downloadActivities.start({ label: project.name + ' · 批量下载模组', detail: '正在核对版本和必需前置', progressUnit: 'files',
      cancel: async () => { abort(); await task.finished } })
    task.finished = (async () => {
      try {
        const preview = await previewCatalogSelections(registry, project, versions, controller.signal)
        controller.signal.throwIfAborted()
        if (!preview.catalogPlanId) {
          task.issues = preview.issues
          throw new Error('批量下载预检失败：' + preview.issues.join('；'))
        }
        task.status = 'downloading'
        task.result = await applyModpackCatalogVersion(registry, project, { catalogPlanId: preview.catalogPlanId }, controller.signal, (ready, total) => {
          task.ready = ready
          task.total = total
          downloadActivities.update(activity, { downloadedBytes: ready, totalBytes: total, detail: ready === total ? '正在写入并校验模组锁' : '正在准备模组文件' })
        })
        task.status = 'completed'
        downloadActivities.complete(activity, '已校验 ' + task.result.audit.checked + ' 个锁定文件')
      } catch (error) {
        task.error = error instanceof Error ? error.message : String(error)
        task.status = controller.signal.aborted ? 'cancelled' : 'failed'
        if (task.status === 'cancelled') downloadActivities.markCancelled(activity)
        else downloadActivities.fail(activity, error)
      } finally { owner?.removeEventListener('abort', abort) }
    })()
    return snapshot(task)
  }
}
