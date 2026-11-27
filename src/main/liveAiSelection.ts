import { normalizeAiModelSelection, type AiModelSelection } from '../shared/aiSelection'
import { LiveConfiguration } from './liveConfiguration'

/** One task owns its selection; a change during startup wins over its initial snapshot. */
export class LiveAiSelection {
  readonly configuration = new LiveConfiguration()
  selection?: AiModelSelection
  onSelection?: (selection: AiModelSelection | undefined) => void
  private initialized = false
  private gate: Promise<void> = Promise.resolve()

  initialize(selection?: AiModelSelection): void {
    if (this.initialized) return
    this.selection = normalizeAiModelSelection(selection)
    this.initialized = true
  }

  update(selection?: AiModelSelection): void {
    const normalized = normalizeAiModelSelection(selection)
    if (this.initialized && JSON.stringify(normalized) === JSON.stringify(this.selection)) return
    this.initialized = true
    this.selection = normalized
    this.onSelection?.(normalized)
    this.refresh()
  }

  refresh(gate = this.gate): void {
    this.gate = gate
    const revision = this.configuration.begin()
    void gate.then(() => this.configuration.finish(revision))
  }
}
