import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { _electron } from 'playwright'

// Run after building image-studio. Only move backing files from this fresh test profile.
const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'test-results/image-canvas-recovery')
await fs.mkdir(output, { recursive: true })
await build({ entryPoints: [path.join(root, 'scripts/fixtures/image-canvas-ui.tsx')], outfile: path.join(output, 'fixture.js'), bundle: true, jsx: 'automatic', define: { 'import.meta.env': '{}', 'import.meta.hot': 'undefined' } })
const html = path.join(output, 'recovery.html')
await fs.writeFile(html, '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fixture.css"><link rel="stylesheet" href="../../feature-plugin-dist/image-studio/renderer.css"><body style="margin:0"><div id="workspace"></div></body>')
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-canvas-recovery-'))
const profile = path.join(temp, 'profile')
const main = path.join(temp, 'main.cjs')
await fs.writeFile(main, `const {app,BrowserWindow,session}=require('electron');app.setPath('userData',${JSON.stringify(profile)});app.whenReady().then(()=>{session.defaultSession.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(_details,done)=>done({cancel:true}));global.win=new BrowserWindow({show:false,width:1080,height:680});win.loadFile(${JSON.stringify(html)});});`)
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
async function withPage(test) {
  const app = await _electron.launch({ args: [main], env })
  try {
    const page = await app.firstWindow()
    await page.waitForURL(pathToFileURL(html).href)
    await test(page)
  } finally { await app.close() }
}

await withPage(page => page.evaluate(async () => {
  for (const scope of ['canvas-qa', 'canvas-qa-2']) {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('modmind-open-canvas:' + scope, 1)
      request.onupgradeneeded = () => {
        for (const store of ['canvases', 'runs', 'templates']) request.result.createObjectStore(store, { keyPath: 'id' })
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    // Large incompressible values are written to separate Chromium backing files.
    const padding = new Uint8Array(512 * 1024)
    for (let i = 0; i < padding.length; i += 65536) crypto.getRandomValues(padding.subarray(i, i + 65536))
    const graph = { version: 1, nodes: [], edges: [], viewport: { x: 0, y: 0, zoom: 1 } }
    const canvas = { id: 'bad', title: '缺文件的画布', status: 'active', revision: 1, preview: { nodeCount: 0 }, graph, updatedAt: new Date().toISOString() }
    const tx = db.transaction(['canvases', 'runs', 'templates'], 'readwrite')
    tx.objectStore('canvases').put({ ...canvas, padding })
    if (scope === 'canvas-qa') {
      tx.objectStore('canvases').put({ ...canvas, id: 'healthy', title: '完好的画布' })
      tx.objectStore('runs').put({ id: 'bad-run', status: 'success', padding })
      tx.objectStore('runs').put({ id: 'abandoned', ownerId: 'old-window', canvasId: 'bad', nodeId: 'old-node', status: 'running', createdAt: '2000-01-01' })
      tx.objectStore('templates').put({ id: 'bad-template', graph, padding })
      tx.objectStore('templates').put({ id: 'healthy-template', title: '完好的模板', graph })
    }
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
    localStorage.setItem('modmind:open-canvas:active-document:v1:' + scope, 'bad')
    db.close()
  }
}))

const blobs = path.join(profile, 'IndexedDB', 'file__0.indexeddb.blob')
const files = (await fs.readdir(blobs, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile()).map(entry => path.join(entry.parentPath, entry.name))
assert.equal(files.length, 4, 'expected four out-of-line test records')
for (const [index, file] of files.entries()) await fs.rename(file, path.join(temp, 'held-' + index))

async function readStore(page, scope, store, method, key) {
  return page.evaluate(async ({ scope, store, method, key }) => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('modmind-open-canvas:' + scope)
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      const source = db.transaction(store).objectStore(store)
      const request = key === undefined ? source[method]() : source[method](key)
      return await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error) })
    } finally { db.close() }
  }, { scope, store, method, key })
}

await withPage(async page => {
  await assert.rejects(readStore(page, 'canvas-qa', 'canvases', 'getAll'), /Data lost due to missing file/)
  await page.addScriptTag({ url: 'fixture.js' })
  const menu = page.getByLabel('画布文件菜单')
  const notice = page.getByText('部分本地记录缺少文件', { exact: false })
  await notice.waitFor()
  await menu.click()
  await page.locator('.oc-file-menu').getByRole('button', { name: '我的画布', exact: true }).click()
  await page.getByRole('button', { name: /完好的画布.*当前画布/ }).waitFor()
  assert.equal(await page.getByText('缺文件的画布', { exact: true }).count(), 0)
  await page.keyboard.press('Escape')
  await menu.click()
  await page.locator('.oc-file-menu').getByRole('button', { name: '模板', exact: true }).click()
  await page.getByRole('button', { name: /完好的模板/ }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal((await readStore(page, 'canvas-qa', 'runs', 'get', 'abandoned')).status, 'canceled')
  assert.deepEqual(await readStore(page, 'canvas-qa', 'canvases', 'getAllKeys'), ['bad', 'healthy'])
  assert.equal(await page.evaluate(() => window.canvasQa.requests.length), 0)
  await page.screenshot({ path: path.join(output, 'recovered-1080.png') })

  await page.getByRole('button', { name: '切换项目' }).click()
  await notice.waitFor()
  const keys = await readStore(page, 'canvas-qa-2', 'canvases', 'getAllKeys')
  assert.ok(keys.includes('bad'))
  assert.equal(keys.length, 2)
  await page.reload()
  await page.addScriptTag({ url: 'fixture.js' })
  await notice.waitFor()
  await page.getByRole('button', { name: '切换项目' }).click()
  await notice.waitFor()
  assert.deepEqual(await readStore(page, 'canvas-qa-2', 'canvases', 'getAllKeys'), keys)
})

for (const [index, file] of files.entries()) await fs.rename(path.join(temp, 'held-' + index), file)
await withPage(async page => {
  await page.addScriptTag({ url: 'fixture.js' })
  await page.getByLabel('画布文件菜单').click()
  await page.locator('.oc-file-menu').getByRole('button', { name: '我的画布', exact: true }).click()
  await page.getByRole('button', { name: /缺文件的画布.*当前画布/ }).waitFor()
  assert.equal(await page.getByText('部分本地记录缺少文件', { exact: false }).count(), 0)
})
console.log('PASS packaged canvas recovery with missing Chromium files, orphaned task, intact templates, all canvases unreadable, reload, and file restoration.')
