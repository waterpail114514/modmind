import { _electron as electron } from 'playwright'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

// Real renderer and account dialog, hidden isolated profile; no account or inference requests.
const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'test-results/quota-charge', String(Date.now()))
const profile = path.join(work, 'profile')
await mkdir(profile, { recursive: true })
const bootstrap = path.join(work, 'bootstrap.cjs')
await writeFile(bootstrap, `const {app,ipcMain}=require('electron');app.disableHardwareAcceleration();app.setName('modmind-quota-charge-smoke');app.setPath('userData',${JSON.stringify(profile)});app.setAppPath(${JSON.stringify(root)});require(${JSON.stringify(path.join(root,'out/main/index.js'))});`)
const server = await createServer({ configFile: false, root: path.join(root, 'src/renderer'), publicDir: path.join(root, 'resources/renderer-public'), plugins: [react()],
  resolve: { alias: { '@renderer': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, server: { host: '127.0.0.1', port: 0 } })
let app, page
const checks = [], errors = []
try {
  await server.listen()
  const env = { ...process.env, ELECTRON_RENDERER_URL: server.resolvedUrls.local[0], MODMIND_UI_QA_OFFSCREEN: '1' }
  delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [bootstrap, `--user-data-dir=${profile}`], cwd: root, env })
  await app.firstWindow()
  for (let attempt = 0; attempt < 100; attempt++) {
    page = app.windows().find(item => item.url().startsWith(env.ELECTRON_RENDERER_URL))
    if (page) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(page)
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForFunction(() => Boolean(window.modmind))
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const state = { status: 'connected', configured: true, siteUrl: 'https://quota.example', username: 'quota-test', billing: 'quota', balanceCents: '500093' }
    for (const name of ['device:getState', 'device:refreshUsage']) {
      ipcMain.removeHandler(name); ipcMain.handle(name, () => state)
    }
    BrowserWindow.getAllWindows().forEach(window => { window.hide(); window.webContents.setBackgroundThrottling(false); window.webContents.send('device:state', state) })
  })
  await page.reload()
  await page.getByRole('button', { name: '账户', exact: true }).press('Enter')
  await page.getByRole('dialog', { name: '账户菜单' }).getByRole('button', { name: '账号与设备', exact: true }).click()
  const balanceAmount = page.locator('.hosted-dialog-balance strong').filter({ hasText: '◈5000.93' })
  await balanceAmount.waitFor()
  assert.equal((await balanceAmount.innerText()).includes('¥'), false)
  checks.push('The sidebar opens the account dialog, which displays ◈5000.93 without a currency sign')
  for (const dark of [false, true]) {
    await page.evaluate(value => window.modmind.settings.saveAgent({ darkMode: value }), dark)
    for (const [width, height] of [[1440, 900], [1080, 680]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http:')).setSize(...size), [width, height])
      await page.waitForTimeout(150)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      const box = await balanceAmount.boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height)
      const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http:')).webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG().toString('base64'))
      await writeFile(path.join(work, `balance-${dark ? 'dark' : 'light'}-${width}.png`), Buffer.from(png, 'base64'))
    }
  }
  checks.push('Account dialog fits 1440×900 and 1080×680 in light and dark themes')
  assert.deepEqual(errors, [])
  await writeFile(path.join(work, 'report.json'), JSON.stringify({ status: 'passed', checks, errors }, null, 2))
  console.log(JSON.stringify({ status: 'passed', work, checks }))
} catch (error) {
  if (page) await page.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {})
  console.error(JSON.stringify({ status: 'failed', work, message: error.message, errors }))
  throw error
} finally {
  if (app) { await app.evaluate(({ app }) => app.exit(0)).catch(() => {}); await app.close().catch(() => {}) }
  await server.close()
}
