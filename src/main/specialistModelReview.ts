import path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import type { ModelReviewReceipt, SpecialistContext, WorkbenchSpecialists } from './workbenchSpecialists'

type ModelStudio = ReturnType<typeof import('../../feature-plugins/model-studio/main').activate>

/** The reviewer sees host captures of the sealed bytes, never the producer's active editor. */
export function requestSpecialistModelReview(workers: WorkbenchSpecialists, owner: SpecialistContext, file: string,
  originalRequest: string, stage: ProjectInfo, signal: AbortSignal, studio: ModelStudio): Promise<ModelReviewReceipt> {
  return workers.reviewModel(owner, file, originalRequest, signal, source => captureModelEvidence(source, file, stage, signal, studio))
}

export async function captureModelEvidence(source: Buffer, file: string, stage: ProjectInfo, signal: AbortSignal, studio: ModelStudio) {
  const preview = new AbortController()
  const lifetime = AbortSignal.any([signal, preview.signal])
  try {
    return await studio.withSpecialistWorkspace(stage, lifetime, async () => {
      const bridge = studio.requireBlockbenchForProject(stage)
      const model = JSON.parse(source.toString('utf8').replace(/^\uFEFF/, ''))
      await bridge.loadSourceDocument({ name: path.basename(file), format: 'project', model, textures: [], animations: [] })
      const result = await bridge.captureViews({ views: ['south', 'north', 'east', 'isometric_left', 'isometric_right'], width: 1024, height: 768 }, true)
      const geometry = typeof bridge.inspectIntersections === 'function' ? await bridge.inspectIntersections() : {
        index: JSON.stringify({ complete: false, reason: '当前模型工坊未提供几何相交检查' }), locations: ''
      }
      return { frames: result.captures, geometry }
    })
  } finally { preview.abort() }
}

/** An author may claim acceptance before using review-model. The host collects the same receipt. */
export async function reviewSpecialistModelDelivery(workers: WorkbenchSpecialists, owner: SpecialistContext,
  files: string[], originalRequest: string, stage: ProjectInfo, signal: AbortSignal, studio: ModelStudio): Promise<string | undefined> {
  for (const file of files) {
    let review = await requestSpecialistModelReview(workers, owner, file, originalRequest, stage, signal, studio)
    while (review.status === 'queued' || review.status === 'running') {
      signal.throwIfAborted()
      review = await workers.waitForModelReview(owner.id, review.taskId)
    }
    if (review.status !== 'completed' || review.verdict !== 'pass') {
      return '独立验收返回草稿。' + (review.summary ?? review.error ?? review.status)
    }
  }
}
