import type { BrowserWindow, RenderProcessGoneDetails } from 'electron'

interface RendererRecoveryOptions {
  shouldRecover: () => boolean
  confirmRetry: (reason: RenderProcessGoneDetails['reason']) => Promise<boolean>
  report: (phase: 'reload' | 'cancelled' | 'error', reason: string, error?: unknown) => void
  now?: () => number
}

/** Restore a dead renderer; leave live, potentially unsaved editors alone. */
export function installRendererRecovery(window: BrowserWindow, options: RendererRecoveryOptions): void {
  const now = options.now ?? Date.now
  let lastReload = -Infinity
  let recovering = false
  const available = (): boolean => !window.isDestroyed() && !window.webContents.isDestroyed() && options.shouldRecover()
  window.webContents.on('render-process-gone', async (_event, details) => {
    if (details.reason === 'clean-exit' || recovering || !available()) return
    recovering = true
    try {
      // A crash loop requires an explicit retry, rather than repeatedly loading
      // the same large document and exhausting memory again.
      if (now() - lastReload < 60_000 && !await options.confirmRetry(details.reason)) {
        options.report('cancelled', details.reason)
        return
      }
      if (!available()) return
      lastReload = now()
      options.report('reload', details.reason)
      window.webContents.reload()
    } catch (error) { options.report('error', details.reason, error) }
    finally { recovering = false }
  })
}
