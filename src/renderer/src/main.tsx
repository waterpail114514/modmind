import { applyRendererModelPolicy } from './useModelPolicy'
import IconButtonHints from './components/IconButtonHints'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import AppBackground from './components/AppBackground'
import AppScrollbars from './components/AppScrollbars'
import { ExternalPluginOverlayRoot } from './components/ExternalPluginOverlayRoot'
import './theme-tokens.css'
import './styles.css'
import './workspace-chrome.css'
import './palette.css'
import './appearance.css'
import './floating-surfaces.css'
import './motion.css'
import './theme'
import { diagnosticErrorPayload } from '../../shared/diagnostics'
import { selectStyles } from '../../shared/selectStyles'
import { setAppLoading } from './useAppLoading'

// Capture in the page world: preload's isolated world cannot reliably read page Error objects.
const reportPageError = (reason: unknown, operation: string): void => {
  window.modmind.diagnostics.reportError(diagnosticErrorPayload(reason), operation)
}
window.addEventListener('error', event => reportPageError(event.error ?? event.message, 'page-error'))
window.addEventListener('unhandledrejection', event => reportPageError(event.reason, 'page-unhandled-rejection'))

const externalPluginOverlay = new URLSearchParams(window.location.search).has('pluginOverlay')
if (externalPluginOverlay) {
  document.documentElement.classList.add('plugin-overlay-window-document')
  setAppLoading(false, true)
}

const root = ReactDOM.createRoot(document.getElementById('root')!)
root.render(
  <React.StrictMode>
    <AppErrorBoundary>
      <AppScrollbars />
      <IconButtonHints />
      <style>{selectStyles}</style>
      {!externalPluginOverlay && <AppBackground />}
      {externalPluginOverlay ? <ExternalPluginOverlayRoot /> : <App />}
    </AppErrorBoundary>
  </React.StrictMode>
)

if (!externalPluginOverlay && window.modmind.device.getModelPolicy) {
  let receivedUpdate = false
  const unsubscribe = window.modmind.device.onModelPolicy(policy => { receivedUpdate = true; applyRendererModelPolicy(policy) })
  void window.modmind.device.getModelPolicy().then(policy => { if (!receivedUpdate) applyRendererModelPolicy(policy) }).catch(() => {})
  if (import.meta.hot) import.meta.hot.dispose(unsubscribe)
}
