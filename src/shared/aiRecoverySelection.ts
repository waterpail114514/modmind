import { normalizeAiModelSelection, type AiModelSelection, type SurfaceAiSelection } from './aiSelection'
import { isWorkbenchTier, type WorkbenchTier } from './smartWorkflow'
import type { CodingBackend } from './types'

/** With no override the runner restores the checkpoint's own model and route. */
export function resolveRecoveryAiSelection(
  savedBackend: CodingBackend | undefined,
  requested: SurfaceAiSelection | undefined,
  automatic = false
): { backend: CodingBackend; modelSelection?: AiModelSelection; managedTier?: WorkbenchTier } {
  if (automatic || requested === undefined) return { backend: savedBackend === 'quota' ? 'quota' : 'codex' }
  if (!requested || !['quota', 'codex'].includes(requested.backend)) throw new Error('模型连接无效')
  if (requested.managedTier !== undefined) {
    if (requested.backend !== 'quota' || !isWorkbenchTier(requested.managedTier)) throw new Error('模型档位无效')
    return { backend: 'quota', managedTier: requested.managedTier }
  }
  return { backend: requested.backend, modelSelection: normalizeAiModelSelection(requested) }
}
