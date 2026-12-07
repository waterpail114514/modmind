import {Worker} from 'node:worker_threads'
import type {AdvancedAssetPrimitive} from '../../../../src/shared/advancedAsset'
import type {BlockbenchVector3} from '../../../../src/shared/blockbench'

export interface FormaMesh {
  points: BlockbenchVector3[]
  faces: number[][]
}

export async function buildFormaMeshes(primitives: AdvancedAssetPrimitive[], workerPath: string, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const jobs = new Map<string, string>()
  for (const primitive of primitives) {
    if (primitive.type === 'forma' && !jobs.has(primitive.code)) jobs.set(primitive.code, primitive.id)
  }
  const meshes = new Map<string, FormaMesh>()
  if (!jobs.size) return meshes

  const workerData = Array.from(jobs, ([code, id]) => ({code, id}))
  const worker = new Worker(workerPath, {workerData, resourceLimits: {maxOldGenerationSizeMb: 128}})
  const timeout = AbortSignal.timeout(15_000)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  let abort: () => void
  try {
    const result = await new Promise<FormaMesh[]>((resolve, reject) => {
      abort = () => reject(timeout.aborted ? new Error('Forma exceeded 15 seconds. Simplify the operation or split parts.') : stop.reason)
      stop.addEventListener('abort', abort, {once: true})
      worker.once('message', (reply: FormaMesh[] | {error: string}) => {
        if (Array.isArray(reply)) resolve(reply)
        else reject(new Error(reply.error))
      })
      worker.once('error', reject)
      worker.once('exit', code => reject(new Error(`Forma worker exited before returning geometry (${code})`)))
    })
    workerData.forEach(({code}, index) => meshes.set(code, result[index]))
    return meshes
  } finally {
    stop.removeEventListener('abort', abort!)
    await worker.terminate()
  }
}
