import { awaitWithAbort, throwIfAborted } from './asyncControl'

export interface ConfigurationRevision {
  sequence: number
  signal: AbortSignal
  ready: Promise<void>
}

/** A configuration update invalidates old work before publishing its replacement. */
export class LiveConfiguration {
  private controller = new AbortController()
  private release: () => void = () => undefined
  private revision: ConfigurationRevision = { sequence: 0, signal: this.controller.signal, ready: Promise.resolve() }
  private listeners = new Set<(revision: ConfigurationRevision) => void>()
  private attempts = new Set<symbol>()
  private idleListeners = new Set<() => void>()

  get busy(): boolean { return this.attempts.size > 0 }

  subscribe(listener: (revision: ConfigurationRevision) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** Track preparation, execution and tool draining as one attempt. */
  enter(revision: ConfigurationRevision): () => void {
    throwIfAborted(revision.signal)
    const token = Symbol()
    this.attempts.add(token)
    return () => {
      this.attempts.delete(token)
      if (!this.busy) for (const listener of this.idleListeners) listener()
    }
  }

  async waitForIdle(signal: AbortSignal): Promise<void> {
    if (!this.busy) return
    let resolve!: () => void
    const idle = new Promise<void>(done => { resolve = done })
    this.idleListeners.add(resolve)
    try { await awaitWithAbort(idle, signal) }
    finally { this.idleListeners.delete(resolve) }
  }

  current(): ConfigurationRevision { return this.revision }

  begin(): ConfigurationRevision {
    const previous = this.controller
    this.release()
    this.controller = new AbortController()
    const ready = new Promise<void>((resolve) => { this.release = resolve })
    this.revision = { sequence: this.revision.sequence + 1, signal: this.controller.signal, ready }
    previous.abort(Object.assign(new Error('Execution configuration changed'), { name: 'AbortError' }))
    for (const listener of this.listeners) listener(this.revision)
    return this.revision
  }

  finish(revision: ConfigurationRevision): void {
    if (revision === this.revision) this.release()
  }

  async acquire(signal: AbortSignal): Promise<ConfigurationRevision> {
    for (;;) {
      throwIfAborted(signal)
      const revision = this.revision
      await awaitWithAbort(revision.ready, signal)
      if (revision === this.revision) return revision
    }
  }
}

/** Serialize a compare-and-write operation; atomic rename alone cannot prevent stale writes. */
export class SerialState {
  private tail: Promise<unknown> = Promise.resolve()

  run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation)
    this.tail = result.catch(() => undefined)
    return result
  }
}
