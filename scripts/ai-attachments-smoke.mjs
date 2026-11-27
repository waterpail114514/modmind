import { _electron as electron } from 'playwright'
import { build, createServer } from 'vite'
import { resolveConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

// Exercise both composers through real preload and IPC with an isolated build and profile.
const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'test-results', 'ai-attachments', String(Date.now()))
const profile = path.join(work, 'profile')
await mkdir(profile, { recursive: true })
const { config } = await resolveConfig({ root, build: { outDir: path.join(work, 'build') } }, 'build', 'production')
await build(config.main)
await build(config.preload)
const bootstrap = path.join(work, 'bootstrap.cjs')
await writeFile(bootstrap, `const { app } = require('electron'); app.setName('modmind-workspace-smoke-${Date.now()}'); app.setPath('userData', ${JSON.stringify(profile)}); app.setAppPath(${JSON.stringify(root)}); require(${JSON.stringify(path.join(work, 'build/main/index.js'))});`)
const server = await createServer({
  configFile: false, root: path.join(root, 'src/renderer'),
  publicDir: path.join(root, 'resources/renderer-public'), plugins: [react()],
  resolve: { alias: { '@renderer': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } },
  server: { host: '127.0.0.1', port: 0 }
})
let app
try {
  await server.listen()
  const env = { ...process.env, ELECTRON_RENDERER_URL: server.resolvedUrls.local[0], MODMIND_UI_QA_OFFSCREEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [bootstrap, `--user-data-dir=${profile}`], cwd: root, env })
  await app.firstWindow()
  let page
  for (let attempt = 0; attempt < 100; attempt++) {
    page = app.windows().find(candidate => candidate.url().startsWith(env.ELECTRON_RENDERER_URL))
    if (page) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(page, 'main renderer window must be available')
  page.on('console', message => { if (message.type() === 'error') console.error(message.text()) })
  page.setDefaultTimeout(15000)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach(window => { window.webContents.setBackgroundThrottling(false); window.hide() }))
  const actualProfile = await app.evaluate(({ app }) => app.getPath('userData'))
  assert.equal(path.resolve(actualProfile), path.resolve(profile))
  await page.waitForFunction(() => Boolean(window.modmind)).catch(async error => {
    console.error('Initialization:', page.url(), await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(window => ({ title: window.getTitle(), url: window.webContents.getURL(), preferences: window.webContents.getLastWebPreferences() }))))
    await page.screenshot({ path: path.join(work, 'initialization-error.png') })
    throw error
  })
  const projectPath = path.join(work, 'project')
  await mkdir(projectPath, { recursive: true })
  await writeFile(path.join(projectPath, 'modmind.project.json'), JSON.stringify({ name: '附件验证', namespace: 'attachment_test', kind: 'modpack', loader: 'fabric', minecraftVersion: '1.21.1', path: projectPath, createdAt: '', projectVersion: '1.4.6' }))
  await writeFile(path.join(projectPath, 'modmind.pack.json'), JSON.stringify({ version: 1, name: '附件验证', loader: 'fabric', minecraftVersion: '1.21.1', mods: [], modules: [] }))
  await page.evaluate(target => window.modmind.project.openRecent(target), projectPath)
  await page.evaluate(() => {
    localStorage.setItem('modmind-ui-mode', 'advanced')
    localStorage.setItem('modmind-onboarding:v1', JSON.stringify({ version: 1, status: 'skipped', phase: 'experience', fieldIndex: 0 }))
  })
  await page.reload()
  await page.setViewportSize({ width: 1440, height: 900 })
  const rail = page.locator('.tool-rail')
  const sidebar = page.locator('#workbench-panel')
  const navigate = async name => {
    await rail.getByRole('button', { name: '对话', exact: true }).click()
    await sidebar.getByRole('tab', { name: name === '工作台' ? '工作' : '灵感', exact: true }).click()
  }
  const source = path.join(work, 'reference.txt')
  const folder = path.join(work, 'textures')
  await writeFile(source, 'attachment reference')
  await mkdir(folder)
  await writeFile(path.join(folder, 'tile.txt'), 'nested reference')
  const cdp = await page.context().newCDPSession(page)
  const dropPaths = async (composer, files) => {
    const bounds = await composer.boundingBox()
    const event = { x: bounds.x + 25, y: bounds.y + 25, data: { items: [], files, dragOperationsMask: 1 } }
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', ...event })
    await composer.locator('.ai-attachment-drop-hint').waitFor()
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', ...event })
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', ...event })
  }
  const paste = async (textarea, count = 1) => textarea.evaluate((node, count) => {
    const data = new DataTransfer()
    for (let index = 0; index < count; index++) data.items.add(new File([new Uint8Array([137, 80, 78, 71])], `screenshot-${index}.png`, { type: 'image/png' }))
    return !node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, count)
  for (const [name, selector] of [['工作台', '.agent-composer'], ['灵感台', '.inspiration-composer']]) {
    await navigate(name)
    const composer = page.locator(`${selector}:visible`)
    const textarea = composer.locator('textarea')
    await textarea.waitFor()
    await textarea.fill('保留原有文字')
    assert.equal(await paste(textarea), true)
    await composer.getByTitle('移除 screenshot-0.png', { exact: true }).waitFor()
    assert.equal(await textarea.inputValue(), '保留原有文字')
    await dropPaths(composer, [source, folder])
    await composer.getByTitle('移除 reference.txt', { exact: true }).waitFor()
    await composer.getByTitle('移除 textures', { exact: true }).waitFor()
    assert.equal(await composer.locator('.ai-attachment-chip').count(), 3)
    assert.equal(await textarea.evaluate(node => {
      const data = new DataTransfer(); data.setData('text/plain', '普通文字')
      return node.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }), true, 'plain text keeps the default paste behavior')
    await paste(textarea, 12)
    await composer.getByTitle('移除 screenshot-11.png', { exact: true }).waitFor()
    assert.equal(await composer.locator('.ai-attachment-chip').count(), 15)
    assert.equal(await composer.getByRole('alert').count(), 0)
    await composer.getByTitle('移除 reference.txt', { exact: true }).click()
    assert.equal(await composer.locator('.ai-attachment-chip').count(), 14)
    await page.setViewportSize({ width: 1080, height: 680 })
    assert.equal(await composer.getByRole('button', { name: '发送', exact: true }).isVisible(), true)
    await page.screenshot({ path: path.join(work, `${name}-narrow.png`) })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.screenshot({ path: path.join(work, `${name}.png`) })
  }
  const { readdir, readFile } = await import('node:fs/promises')
  const stored = await readdir(path.join(projectPath, '.modmind', 'attachments'))
  assert.equal(stored.length, 30, 'both composers persist every attachment through real preload and IPC')
  for (const file of stored.filter(file => file.endsWith('reference.txt'))) assert.equal(await readFile(path.join(projectPath, '.modmind', 'attachments', file), 'utf8'), 'attachment reference')
  for (const file of stored.filter(file => file.endsWith('textures'))) assert.equal(await readFile(path.join(projectPath, '.modmind', 'attachments', file, 'tile.txt'), 'utf8'), 'nested reference')
  // Native selection and replay validation must also retain the complete batch.
  const batchSources = []
  for (let index = 0; index < 24; index++) {
    const file = path.join(work, `batch-${index}.txt`)
    await writeFile(file, `reference ${index}`)
    batchSources.push(file)
  }
  await app.evaluate(({ dialog }, files) => {
    globalThis.attachmentOriginalDialog = dialog.showOpenDialog
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: files })
  }, batchSources)
  const selected = await page.evaluate(project => window.modmind.ai.pickAttachments('files', project), projectPath)
  await app.evaluate(({ dialog }) => { dialog.showOpenDialog = globalThis.attachmentOriginalDialog })
  assert.equal(selected.length, 24)
  const validated = await page.evaluate(({ selected, project }) => window.modmind.ai.validateAttachments(selected, project), { selected, project: projectPath })
  assert.deepEqual(validated.map(item => item.path), selected.map(item => item.path))
  for (const surface of ['workspace', 'inspiration']) {
    const restored = await page.evaluate(async ({ surface, attachments, projectPath }) => {
      const api = window.modmind.conversations
      const replay = { prompt: '分析所有附件', attachments }
      const item = { id: 'attachment-user', role: 'user', kind: 'user', content: replay.prompt, time: new Date().toISOString(), replay }
      const view = surface === 'workspace' ? { timeline: [item] } : { messages: [item] }
      const conversation = await api.create(projectPath, { surface, view })
      const document = await api.read(projectPath, conversation.id)
      return (surface === 'workspace' ? document.view.timeline[0] : document.view.messages[0]).replay
    }, { surface, attachments: validated, projectPath })
    assert.deepEqual(restored.attachments, validated, `${surface} history preserves all 24 attachments`)
  }
  // Keep imports pending to exercise keyboard submission, errors and conversation changes.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('ai:importAttachments')
    ipcMain.handle('ai:importAttachments', () => new Promise((resolve, reject) => { globalThis.attachmentPending = { resolve, reject } }))
  })
  for (const [name, selector] of [['工作台', '.agent-composer'], ['灵感台', '.inspiration-composer']]) {
    await navigate(name)
    const composer = page.locator(`${selector}:visible`)
    const textarea = composer.locator('textarea')
    await paste(textarea)
    await composer.getByText('正在添加附件…', { exact: true }).waitFor()
    assert.equal(await composer.getByRole('button', { name: '发送', exact: true }).isDisabled(), true)
    await textarea.press('Enter')
    assert.equal(await textarea.inputValue(), '保留原有文字')
    await app.evaluate(() => globalThis.attachmentPending.reject(new Error('附件测试读取失败')))
    await composer.getByRole('alert').filter({ hasText: '附件测试读取失败' }).waitFor()
    await paste(textarea)
    await composer.getByText('正在添加附件…', { exact: true }).waitFor()
    await sidebar.getByRole('button', { name: name === '工作台' ? '新建工作对话' : '新建灵感对话', exact: true }).click()
    if (name === '工作台') await page.waitForFunction(() => document.querySelector('.agent-composer textarea')?.value === '')
    if (name === '灵感台') assert.equal(await textarea.inputValue(), '')
    await app.evaluate(() => globalThis.attachmentPending.resolve([{ id: 'late', name: 'late.txt', path: '.modmind/attachments/late.txt', size: 1, isImage: false }]))
    await composer.getByText('正在添加附件…', { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await composer.getByTitle('移除 late.txt', { exact: true }).count(), 0, 'late imports cannot attach to another conversation')
  }
  console.log('PASS: both composers accept more than eight attachments, preserve text and support removal at desktop and narrow widths; native selection, validation and history preserve all 24 attachments; pending imports block send and cannot cross conversations')
  console.log(work)
} finally {
  await app?.close().catch(() => undefined)
  await server.close()
}
