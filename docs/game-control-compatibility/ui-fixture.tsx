import React from 'react'
import { createRoot } from 'react-dom/client'
import BackgroundGamePanel from '../../feature-plugins/testing/components/BackgroundGamePanel'
import { applyAppearance } from '../../src/renderer/src/theme'
import '../../src/renderer/src/theme-tokens.css'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/palette.css'
const host = window as any
host.setDark = (dark = true) => applyAppearance({ darkMode: dark, themePreset: 'modmind' })
host.setDark(); host.calls = []; host.failNext = false
let running = false, ready = false, ownership = 'ai', frameId = 100
const sessionId = 'panel-validation', snapshot = () => ({ sessionId: running ? sessionId : undefined, running, ready, ownership, mode: 'rendered', backend: 'background-agent', status: running && !ready ? 'running' : ready ? 'ready' : 'idle' })
const image = async () => {
  const png = await fetch('/docs/game-control-compatibility/phase1-evidence/modern/after.png').then(response => response.blob())
  const dataUrl = await new Promise<string>(resolve => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result)); reader.readAsDataURL(png) })
  return { captures: [{ path: 'fixture.png', dataUrl, mimeType: 'image/png', width: 960, height: 540, logicalWidth: 960, logicalHeight: 540, framebufferWidth: 960, framebufferHeight: 540, frameId: ++frameId, capturedAt: Date.now(), actionSequence: 1, revision: 'panel-fixture-' + frameId }] }
}
host.modmind = { featurePlugins: { invoke: async (_plugin: string, action: string, input: any) => {
  host.calls.push({ action, input })
  if (host.failNext) { host.failNext = false; throw new Error('画面连接暂时不可用，请更新画面后重试') }
  if (action === 'test_session') {
    if (input.operation === 'start') { running = true; ready = false; setTimeout(() => { if (running) ready = true }, 900) }
    if (input.operation === 'pause') ownership = 'paused'
    if (input.operation === 'resume') ownership = 'ai'
    if (input.operation === 'takeover') ownership = 'human'
    if (input.operation === 'stop') { running = false; ready = false; return { status: 'stopped' } }
    return snapshot()
  }
  if (action === 'test_capture') return image()
  return { status: 'completed', ...await image() }
} } }
createRoot(document.getElementById('root')!).render(<div style={{ width: '100vw', height: '100vh', paddingTop: 46, paddingLeft: 224, boxSizing: 'border-box', background: 'var(--theme-bg)' }}><BackgroundGamePanel project={{ name: '验证项目', path: 'panel-project', kind: 'mod', loader: 'fabric', minecraftVersion: '1.20.1' } as any} /></div>)
