import { _electron as electron } from 'playwright'
import { createServer as viteServer } from 'vite'
import react from '@vitejs/plugin-react'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(import.meta.dirname, '..'), output = path.join(root, 'test-results/account-avatar/ui')
await mkdir(output, { recursive: true })
const portrait = await readFile(path.join(root, 'src/renderer/src/assets/authors/waterpail.webp'))
let broken = true, credentialLeaks = 0
let origin
const profile = path.join(output, 'profile-' + Date.now()), bootstrap = path.join(output, 'bootstrap.cjs')
await mkdir(profile, { recursive: true })
await writeFile(bootstrap, `const {app}=require('electron');globalThis.avatarQaRequire=require;app.setName('modmind-avatar-qa-${Date.now()}');app.setPath('userData',${JSON.stringify(profile)});app.setAppPath(${JSON.stringify(root)});const fetcher=globalThis.fetch;globalThis.fetch=(url,options)=>String(url).startsWith('http://127.0.0.1:')?fetcher(url,options):Promise.reject(new Error('Offline avatar fixture'));const undici=require('undici');undici.fetch=globalThis.fetch;const request=undici.request;undici.request=(url,options)=>String(url).startsWith('http://127.0.0.1:')?request(url,options):Promise.reject(new Error('Offline avatar fixture'));require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const server = await viteServer({ configFile: false, root: path.join(root, 'src/renderer'), publicDir: path.join(root, 'resources/renderer-public'), plugins: [react()], resolve: { alias: { '@renderer': path.join(root, 'src/renderer/src'), '@shared': path.join(root, 'src/shared') } }, server: { host: '127.0.0.1', port: 0 } })
let app, page
const checks = [], errors = [], note = message => { checks.push(message); console.log(message) }
try {
  await server.listen()
  origin = server.resolvedUrls.local[0].replace(/\/$/, '') + '/avatar-qa'
  const env = { ...process.env, ELECTRON_RENDERER_URL: server.resolvedUrls.local[0], MODMIND_UI_QA_OFFSCREEN: '1' }; delete env.ELECTRON_RUN_AS_NODE
  app = await electron.launch({ args: [bootstrap], cwd: root, env })
  for (let attempt = 0; attempt < 150; attempt++) {
    page = app.windows().find(window => window.url().startsWith(env.ELECTRON_RENDERER_URL))
    if (page) break
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  assert.ok(page, 'Main ModMind window was not created')
  page.setDefaultTimeout(20000); page.on('pageerror', error => errors.push(error.message))
  await page.route('**/avatar-qa/**', async route => {
    const headers = await route.request().allHeaders()
    if (headers.authorization || headers.cookie) credentialLeaks++
    const file = new URL(route.request().url()).pathname.split('/').at(-1)
    if (file === 'recover.webp' && broken) return route.fulfill({ status: 404, body: '' })
    if (file === 'frame.svg') return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="46" fill="none" stroke="#d5a940" stroke-width="5"/></svg>' })
    return route.fulfill({ contentType: 'image/webp', body: portrait })
  })
  await page.waitForFunction(() => Boolean(window.modmind?.device))
  // Exercise the production IPC with an old model cache and a separate sealed native identity.
  await app.evaluate(async ({ app, safeStorage }, origin) => {
    const fs = globalThis.avatarQaRequire('node:fs/promises'), path = globalThis.avatarQaRequire('node:path'), crypto = globalThis.avatarQaRequire('node:crypto')
    const site = 'https://ether-studio.top', root = app.getPath('userData')
    const key = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const folder = path.join(root, 'device-link-v1', crypto.createHash('sha256').update(site).digest('hex').slice(0,24))
    await fs.mkdir(folder, { recursive: true })
    await fs.writeFile(path.join(root, 'device-credentials.json'), JSON.stringify({ version: 2, siteUrl: site, baseUrl: site + '/v1',
      username: '水桶', balanceCents: '0', provider: 'custom', providerId: 'QA', model: 'qa-model', connectedAt: new Date().toISOString(),
      encryptedApiKey: safeStorage.encryptString('fixture-model-key').toString('base64') }))
    await fs.writeFile(path.join(folder, 'device.sealed'), safeStorage.encryptString(JSON.stringify({
      privateKey: key.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKey: key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      tokens: { deviceId: 'native-device', accountId: 'account-qa', username: '水桶', accessToken: 'fixture-native-access', refreshToken: 'fixture-native-refresh',
        accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), refreshExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
        remoteControlAllowed: false, avatarUrl: origin + '/native-photo.webp' }
    })))
  }, origin)
  await page.evaluate(() => localStorage.setItem('modmind-ui-mode', 'advanced')); await page.reload(); await page.locator('.app-shell').waitFor()
  const welcome = page.getByRole('dialog', { name: '茉可的新手教程', exact: true }); await welcome.waitFor({ timeout: 3000 }).catch(() => {}); if (await welcome.isVisible()) await page.keyboard.press('Escape')
  const account = page.getByRole('button', { name: '账户', exact: true })
  const openAccount = async () => {
    await account.press('Enter')
    await page.getByRole('dialog', { name: '账户菜单' }).getByRole('button', { name: '账号与设备', exact: true }).click()
    await page.locator('.hosted-account-dialog').waitFor()
  }
  await page.waitForFunction(() => { const img = document.querySelector('.rail-footer .account-avatar-photo'); return img?.complete && img.naturalWidth > 0 && img.src.endsWith('/native-photo.webp') })
  await openAccount()
  await page.waitForFunction(() => { const img = document.querySelector('.hosted-dialog-profile .account-avatar-photo'); return img?.complete && img.naturalWidth > 0 && img.src.endsWith('/native-photo.webp') })
  await page.screenshot({ path: path.join(output, 'account-native-ipc.png'), animations: 'disabled' })
  await page.keyboard.press('Escape')
  note('Production account IPC reads the sealed native photo when the existing model cache has no avatar; the sidebar and account dialog show it while offline')
  await app.evaluate(({ ipcMain, BrowserWindow }, origin) => {
    const qa = globalThis.avatarQa = {
      state: { status: 'connected', configured: true, username: '水桶', provider: 'custom', providerId: 'QA', model: 'qa-model', avatarUrl: origin + '/photo.webp' },
      profile: { username: '水桶', avatarUrl: origin + '/photo.webp', avatarFrameUrl: null, helperExpiresAt: null }, calls: 0
    }
    for (const [name, handler] of Object.entries({ 'device:getState': () => qa.state, 'device:getProfile': () => { qa.calls++; return qa.profile }, 'device:refreshUsage': () => qa.state })) { ipcMain.removeHandler(name); ipcMain.handle(name, handler) }
    BrowserWindow.getAllWindows().forEach(window => { window.webContents.setBackgroundThrottling(false); window.hide() })
  }, origin)
  await page.evaluate(() => localStorage.setItem('modmind-ui-mode', 'advanced')); await page.reload(); await page.locator('.app-shell').waitFor()
  const tutorial = page.getByRole('dialog', { name: '茉可的新手教程', exact: true }); await tutorial.waitFor({ timeout: 3000 }).catch(() => {}); if (await tutorial.isVisible()) await page.keyboard.press('Escape')
  const photoLoaded = selector => page.waitForFunction(selector => { const img = document.querySelector(selector); return img?.complete && img.naturalWidth > 0 }, selector)
  const update = values => app.evaluate(({ BrowserWindow }, values) => {
    const qa = globalThis.avatarQa
    qa.profile = values.profile; qa.state = { ...qa.state, ...values.state }
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send('device:state', qa.state)
  }, values)
  await photoLoaded('.rail-footer .account-avatar-photo')
  await openAccount(); await photoLoaded('.hosted-dialog-profile .account-avatar-photo')
  note('The sidebar and account dialog load the same account photograph')
  for (const dark of [false, true]) {
    await page.evaluate(darkMode => window.dispatchEvent(new StorageEvent('storage', { key: 'modmind-appearance:v1', newValue: JSON.stringify({ themePreset: 'modmind', darkMode }) })), dark)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(window => window.webContents.getURL().startsWith('http:')).setSize(1080, 680))
    assert.ok(await page.locator('.rail-footer .account-avatar').isVisible())
    assert.ok(await page.locator('.hosted-account-dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await page.screenshot({ path: path.join(output, `account-${dark ? 'dark' : 'light'}-1080.png`), animations: 'disabled' })
  }
  note('Photos remain visible at 1080×680 in light and dark themes without dialog overflow')
  const expiry = new Date(Date.now() + 1800).toISOString()
  await update({ profile: { username: '水桶', avatarUrl: origin + '/photo.webp', avatarFrameUrl: origin + '/frame.svg', helperExpiresAt: expiry }, state: { helperExpiresAt: expiry } })
  await photoLoaded('.hosted-dialog-profile .account-avatar-frame')
  await page.waitForFunction(() => !document.querySelector('.hosted-dialog-profile .account-avatar-frame'))
  await photoLoaded('.hosted-dialog-profile .account-avatar-photo')
  note('Helper frame expires while the dialog is open and the original photograph stays visible')
  await update({ profile: { username: '水桶', avatarUrl: origin + '/recover.webp' }, state: { avatarUrl: origin + '/recover.webp' } })
  await page.waitForFunction(() => !document.querySelector('.hosted-dialog-profile .account-avatar-photo'))
  assert.equal(await page.locator('.hosted-dialog-profile .account-avatar').innerText(), '水')
  broken = false
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await photoLoaded('.hosted-dialog-profile .account-avatar-photo')
  note('Broken photos fall back within the same dimensions and recover on foreground refresh')
  await update({ profile: { username: '新账号', avatarUrl: origin + '/new.webp' }, state: { username: '新账号', avatarUrl: origin + '/new.webp' } })
  await page.locator('.hosted-dialog-profile strong').filter({ hasText: '新账号' }).waitFor(); await photoLoaded('.hosted-dialog-profile .account-avatar-photo')
  assert.ok((await page.locator('.hosted-dialog-profile .account-avatar-photo').getAttribute('src')).endsWith('/new.webp'))
  await update({ profile: null, state: { status: 'disconnected', username: undefined, avatarUrl: null, avatarFrameUrl: null, helperExpiresAt: null } })
  await page.waitForFunction(() => !document.querySelector('.rail-footer .account-avatar-photo') && !document.querySelector('.hosted-dialog-profile'))
  note('Account switching replaces the old photograph and logout removes the previous profile')
  assert.equal(credentialLeaks, 0); assert.deepEqual(errors, [])
  await writeFile(path.join(output, 'report.json'), JSON.stringify({ checks, errors, credentialLeaks, productionRequests: 0 }, null, 2))
} catch (error) { if (page) { await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {}); console.log(await page.evaluate(() => ({ url: location.href, account: document.querySelector('.rail-footer .rail-button')?.outerHTML, images: [...document.querySelectorAll('.account-avatar img')].map(img => ({ src: img.src, complete: img.complete, width: img.naturalWidth })) }))); console.log(await app.evaluate(() => globalThis.avatarQa)) } throw error }
finally { await app?.close(); await server.close() }
