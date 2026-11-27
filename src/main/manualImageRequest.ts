import type { WebContents } from 'electron'
import type { ImageGenerationRequest, ImageGenerationResult } from '../shared/imageStudio'

const active = new WeakMap<WebContents, Map<string, AbortController>>()

// The host can still be resolving the generate action when its cancellation arrives.
const earlyCancellations = new WeakMap<WebContents, Map<string, number>>()
const validId = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9-]{36}$/i.test(value)

export async function manualImageRequest(
  sender: WebContents,
  request: ImageGenerationRequest & { cancelRequestId?: string },
  generate: (input: ImageGenerationRequest, signal: AbortSignal) => Promise<ImageGenerationResult>
) {
  if (request?.cancelRequestId) {
    const id = request.cancelRequestId
    if (!validId(id)) throw new Error('画布任务标识无效')
    const run = active.get(sender)?.get(id)
    if (run) run.abort()
    else {
      const recent = earlyCancellations.get(sender) ?? new Map<string, number>()
      if (recent.size >= 128) recent.delete(recent.keys().next().value!)
      recent.set(id, Date.now())
      earlyCancellations.set(sender, recent)
    }
    return
  }
  const id = request?.manualRequestId
  const recent = earlyCancellations.get(sender)
  const cancelledAt = id ? recent?.get(id) : undefined
  if (id) recent?.delete(id)
  if (sender.isDestroyed() || (cancelledAt !== undefined && Date.now() - cancelledAt < 300_000)) throw new Error('画布任务已取消')
  const controller = new AbortController()
  const runs = active.get(sender) ?? new Map<string, AbortController>()
  if (id !== undefined) {
    if (!validId(id) || runs.has(id)) throw new Error('画布任务标识无效或重复')
    runs.set(id, controller)
    active.set(sender, runs)
  }
  const stop = () => controller.abort()
  const navigate = (event: { isMainFrame: boolean; isSameDocument: boolean }) => {
    if (event.isMainFrame && !event.isSameDocument) stop()
  }
  sender.once('destroyed', stop)
  sender.once('render-process-gone', stop)
  sender.on('did-start-navigation', navigate)
  try { return await generate(request, controller.signal) }
  finally {
    if (id) runs.delete(id)
    sender.removeListener('destroyed', stop)
    sender.removeListener('render-process-gone', stop)
    sender.removeListener('did-start-navigation', navigate)
  }
}
