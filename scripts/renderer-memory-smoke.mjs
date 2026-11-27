import { _electron as electron } from 'playwright'
import { build, createServer } from 'vite'
import { resolveConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import extractZip from 'extract-zip'

const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'test-results', 'renderer-memory', String(Date.now()))
const profile = path.join(work, 'profile')
await mkdir(profile, { recursive: true })
const { config } = await resolveConfig({ root, build: { outDir: path.join(work, 'build') } }, 'build', 'production')
await build(config.main)
await build(config.preload)
const bootstrap = path.join(work, 'bootstrap.cjs')
await writeFile(bootstrap, `const { app } = require('electron'); app.setName('modmind-memory-smoke-${Date.now()}'); app.setPath('userData', ${JSON.stringify(profile)}); app.setPath('logs', ${JSON.stringify(path.join(work, 'logs'))}); app.setAppPath(${JSON.stringify(root)}); require(${JSON.stringify(path.join(work, 'build/main/index.js'))});`)
const fixture = path.join(work, 'editor-harness.tsx')
const modulePath = file => file.replaceAll('\\', '/')
await writeFile(fixture, `
import React from 'react'
import { createRoot } from 'react-dom/client'
import RawEditor from '@monaco-editor/react'
import * as monaco from 'monaco-editor'
import Editor from ${JSON.stringify(modulePath(path.join(root, 'src/renderer/src/components/MonacoCodeEditor.tsx')))}
import { cloneDiagnosticDom } from ${JSON.stringify(modulePath(path.join(root, 'src/renderer/src/lib/diagnosticDom.ts')))}
const host = document.createElement('div'); host.style.cssText = 'position:fixed;inset:0;z-index:99999;background:white'; document.body.append(host)
const reactRoot = createRoot(host)
let primary = '', secondary = null, mode = 'managed'
const drafts = new Map()
const value = (file) => drafts.get(file) ?? ('file: ' + file + '\\n' + 'const repeated = 123; // memory regression\\n'.repeat(8000))
const language = file => file.endsWith('.json') ? 'json' : file.endsWith('.ts') ? 'typescript' : 'plaintext'
const render = () => reactRoot.render(<div style={{height:'100%',display:'flex'}}>{[primary, secondary].map((file,index) => file === null ? null : <div key={index} style={{height:'100%',width:secondary === null ? '100%' : '50%'}}>{mode === 'baseline' ? <RawEditor path={'memory-test:///' + file} language="plaintext" value={value(file)} /> : <Editor path={'memory-test:///' + file} language={language(file)} value={value(file)} darkMode={false} onChange={text => drafts.set(file,text)} onSave={() => {}} />}</div>)}</div>)
const editors = () => monaco.editor.getEditors().filter(editor => editor.getModel()?.uri.scheme === 'memory-test')
window.memoryHarness = {
  select(file, second = null, nextMode = 'managed') { primary = file; secondary = second; mode = nextMode; render() },
  models() { return monaco.editor.getModels().filter(model => model.uri.scheme === 'memory-test').map(model => ({uri:model.uri.toString(),first:model.getLineContent(1)})) },
  unmount() { reactRoot.unmount(); host.remove() },
  cleanBaseline() { monaco.editor.getModels().filter(model => model.uri.scheme === 'memory-test' && model.uri.path.startsWith('/baseline-')).forEach(model => model.dispose()) },
  editAndPosition() {
    const instance = editors()[0], model = instance.getModel()
    instance.executeEdits('draft-test',[{range:new monaco.Range(model.getLineCount(),1,model.getLineCount(),1),text:'UNSAVED-DRAFT'}])
    instance.setPosition({lineNumber:120,column:5}); instance.setScrollTop(2000)
    return {position:instance.getPosition(),scroll:instance.getScrollTop()}
  },
  current() { const instance = editors()[0]; return {position:instance.getPosition(),scroll:instance.getScrollTop(),tail:instance.getValue().slice(-13)} },
  activeModels() { return editors().map(instance => ({uri:instance.getModel().uri.toString(),first:instance.getModel().getLineContent(1)})) },
  undo() { editors()[0].trigger('memory-test','undo',null) },
  redo() { editors()[0].trigger('memory-test','redo',null) },
  typed(file,text) { drafts.set(file,text); primary=file; secondary=null; mode='managed'; render() },
  errors() { const model=editors()[0]?.getModel(); return model ? monaco.editor.getModelMarkers({resource:model.uri}).filter(marker=>marker.severity===monaco.MarkerSeverity.Error).map(marker=>({code:marker.code,message:marker.message})) : [] },
  dom() {
    const node = document.createElement('div'); node.innerHTML = '<div class="keep-alive-route" hidden><input value="hidden"><span>inactive</span></div><div><input value="visible"><p>complete tail</p><script>secret script</script></div>'
    const clone = cloneDiagnosticDom(node)
    return { html:clone.outerHTML, controls:Array.from(clone.querySelectorAll('input')).map(node => node.value) }
  }
}
`)
const server = await createServer({
  configFile: false, root: path.join(root, 'src/renderer'),
  publicDir: path.join(root, 'resources/renderer-public'), plugins: [react()],
  resolve: { alias: { '@renderer': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
  server: { host: '127.0.0.1', port: 0, fs: { allow: [root] }, watch: null }
})
let app
const results = { work }
try {
  await server.listen()
  const env = { ...process.env, ELECTRON_RENDERER_URL: server.resolvedUrls.local[0], MODMIND_UI_QA_OFFSCREEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [bootstrap, `--user-data-dir=${profile}`], cwd: root, env })
  const page = await app.firstWindow()
  page.setDefaultTimeout(30_000)
  await page.waitForFunction(() => Boolean(window.modmind))
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => { window.webContents.setBackgroundThrottling(false); window.hide() }))
  await page.evaluate(() => localStorage.setItem('modmind-ui-mode', 'advanced'))
  await page.evaluate(url => import(url), `/@fs/${modulePath(fixture)}`)
  const cdp = await page.context().newCDPSession(page)
  const heap = async () => { await cdp.send('HeapProfiler.collectGarbage'); return (await cdp.send('Runtime.getHeapUsage')).usedSize }
  const select = async (file, second = null, mode = 'managed') => {
    await page.evaluate(args => window.memoryHarness.select(...args), [file, second, mode])
    await page.waitForFunction(({file, second}) => {
      const models = window.memoryHarness.models()
      return models.some(model => model.first === 'file: ' + file) && (second === null || models.some(model => model.first === 'file: ' + second))
    }, { file, second })
  }
  // Reproduce the original dependency behavior with the same input size.
  await select('baseline-0.txt', null, 'baseline')
  results.baselineHeapBefore = await heap()
  for (let index = 1; index <= 24; index++) await select(`baseline-${index}.txt`, null, 'baseline')
  results.baselineRetainedModels = (await page.evaluate(() => window.memoryHarness.models())).length
  results.baselineHeapAfter = await heap()
  assert.equal(results.baselineRetainedModels, 25)
  // Switch the React component type first so the baseline editor detaches before disposing its orphans.
  await select('managed-0.txt')
  await page.evaluate(() => window.memoryHarness.cleanBaseline())
  await select('managed-warm.txt')
  results.managedHeapBefore = await heap()
  for (let index = 0; index < 60; index++) await select(`managed-${index}.txt`)
  results.managedModels = await page.evaluate(() => window.memoryHarness.models())
  results.managedHeapAfter = await heap()
  assert.equal(results.managedModels.length, 1, 'switching files must release old models')
  const beforeSwitch = await page.evaluate(() => window.memoryHarness.editAndPosition())
  await select('draft-detour.txt')
  await select('managed-59.txt')
  const afterSwitch = await page.evaluate(() => window.memoryHarness.current())
  assert.equal(afterSwitch.tail, 'UNSAVED-DRAFT')
  assert.deepEqual(afterSwitch.position, beforeSwitch.position)
  assert.equal(afterSwitch.scroll, beforeSwitch.scroll)
  results.draftAndPositionPreserved = true
  await page.evaluate(() => window.memoryHarness.undo())
  await page.waitForFunction(() => window.memoryHarness.current().tail !== 'UNSAVED-DRAFT')
  await page.evaluate(() => window.memoryHarness.redo())
  await page.waitForFunction(() => window.memoryHarness.current().tail === 'UNSAVED-DRAFT')
  results.undoAndRedoPreserved = true
  await select('shared.txt', 'shared.txt')
  const pair = await page.evaluate(() => window.memoryHarness.activeModels())
  assert.equal(pair.length, 2)
  assert.notEqual(pair[0].uri, pair[1].uri, 'two editors viewing one file must own separate models')
  await select('different.txt', 'shared.txt')
  assert.deepEqual((await page.evaluate(() => window.memoryHarness.activeModels())).map(model => model.first).sort(), ['file: different.txt', 'file: shared.txt'])
  await page.setViewportSize({ width: 1080, height: 680 })
  await page.screenshot({ path: path.join(work, 'editors-narrow.png') })
  results.dom = await page.evaluate(() => window.memoryHarness.dom())
  assert.deepEqual(results.dom.controls, ['visible'])
  assert.match(results.dom.html, /complete tail/)
  assert.doesNotMatch(results.dom.html, /inactive|secret script/)
  await page.evaluate(() => window.memoryHarness.typed('type-check.ts', 'const value: number = "wrong";'))
  await page.waitForFunction(() => window.memoryHarness.errors().some(error => String(error.code) === '2322'))
  await page.evaluate(() => window.memoryHarness.typed('type-check.ts', 'const value: number = 123;'))
  await page.waitForFunction(() => window.memoryHarness.errors().length === 0)
  await page.evaluate(() => window.memoryHarness.typed('syntax-check.json', '{"count":}'))
  await page.waitForFunction(() => window.memoryHarness.errors().length > 0)
  await page.evaluate(() => window.memoryHarness.typed('syntax-check.json', '{"count":1}'))
  await page.waitForFunction(() => window.memoryHarness.errors().length === 0)
  results.languageWorkersVerified = ['typescript', 'json']
  await page.evaluate(() => window.memoryHarness.unmount())
  await page.waitForFunction(() => window.memoryHarness.models().length === 0)
  // Real preload + IPC: all 70 pages and a >8 MiB page must reach the support ZIP intact.
  await page.evaluate(async () => {
    for (let index = 0; index < 70; index++) await window.modmind.diagnostics.savePageSnapshot({
      view: 'memory-evidence-' + index, title: 'evidence ' + index, url: location.href, capturedAt: new Date().toISOString(),
      html: '<html>' + (index === 69 ? 'x'.repeat(9 * 1024 * 1024) : 'evidence') + 'TAIL-' + index + '</html>', state: { projectPath: '', index }
    })
  })
  const archive = path.join(work, 'diagnostics.zip')
  await app.evaluate(({ dialog }, target) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: target }) }, archive)
  await page.evaluate(() => window.modmind.diagnostics.exportLogs([], {}))
  const unpacked = path.join(work, 'unpacked')
  await extractZip(archive, { dir: unpacked })
  const manifest = JSON.parse(await readFile(path.join(unpacked, 'pages/manifest.json'), 'utf8'))
  results.exportedEvidencePages = manifest.filter(page => page.view.startsWith('memory-evidence-')).length
  assert.equal(results.exportedEvidencePages, 70)
  const largePage = await readFile(path.join(unpacked, 'pages/memory-evidence-69.html'), 'utf8')
  results.exportedLargePageBytes = Buffer.byteLength(largePage)
  assert.ok(results.exportedLargePageBytes > 9 * 1024 * 1024)
  assert.match(largePage, /TAIL-69<\/html>$/)
  // Crash a real renderer and verify host-driven reload and persisted diagnostics.
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getOSProcessId())
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
  let recovered = false
  for (let attempt = 0; attempt < 100; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 200))
    recovered = await app.evaluate(async ({ BrowserWindow }, oldPid) => {
      const window = BrowserWindow.getAllWindows()[0]
      if (!window || window.webContents.isLoading() || window.webContents.getOSProcessId() === oldPid) return false
      return window.webContents.executeJavaScript('Boolean(window.modmind && document.querySelector(".tool-rail"))').catch(() => false)
    }, before).catch(() => false)
    if (recovered) break
  }
  assert.ok(recovered, 'main UI must recover from a real renderer crash')
  results.rendererCrashRecovered = recovered
  // The old renderer has gone; exporting without resubmitting pages must still recover all evidence.
  await app.evaluate(async ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('window.modmind.diagnostics.exportLogs([], {})'))
  const recoveredZip = path.join(work, 'recovered-unpacked')
  await extractZip(archive, { dir: recoveredZip })
  const recoveredManifest = JSON.parse(await readFile(path.join(recoveredZip, 'pages/manifest.json'), 'utf8'))
  results.evidencePagesAfterCrash = recoveredManifest.filter(page => page.view.startsWith('memory-evidence-')).length
  assert.equal(results.evidencePagesAfterCrash, 70)
  await writeFile(path.join(work, 'result.json'), JSON.stringify(results, null, 2))
  console.log(JSON.stringify(results, null, 2))
} catch (error) {
  await writeFile(path.join(work, 'result.json'), JSON.stringify({ ...results, error: String(error), stack: error.stack }, null, 2))
  throw error
} finally { await app?.close().catch(() => undefined); await server.close() }
