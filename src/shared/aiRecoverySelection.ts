import { normalizeAiModelSelection, type AiModelSelection, type SurfaceAiSelection } from './aiSelection'
import type { CodingBackend } from './types'

/** Resolve a user-initiated resume once; automatic retries keep their frozen choice. */
export async function resolveRecoveryAiSelection(
  backend: CodingBackend,
  requested: SurfaceAiSelection | undefined,
  readCurrent: () => Promise<AiModelSelection | undefined>,
  saved?: AiModelSelection
): Promise<AiModelSelection | undefined> {
  if (requested !== undefined) {
    if (!requested || requested.backend !== backend) throw new Error('当前模型所属的 AI 内核与未完成任务不同，请切换回原内核后继续任务')
    return normalizeAiModelSelection(requested)
  }
  const current = await readCurrent()
  return normalizeAiModelSelection(current ?? saved)
}
