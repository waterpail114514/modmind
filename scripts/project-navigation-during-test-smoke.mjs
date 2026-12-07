import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { navigateRail } from './fixtures/rail-navigation.mjs'

const root = path.resolve(import.meta.dirname, '..')
const built = path.resolve(root, process.argv[2] ?? 'out')
const work = await mkdtemp(path.join(os.tmpdir(), 'modmind-test-navigation-'))
const profile = path.join(work, 'profile')
const projectA = path.join(work, 'forest')
const projectB = path.join(work, 'harbor')
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version
for (const [directory, name] of [[projectA, '林地工坊'], [projectB, '海港地图']]) {
  await mkdir(directory)
  await writeFile(path.join(directory, 'modmind.project.json'), JSON.stringify({
    name, path: directory, namespace: path.basename(directory), loader: 'fabric', kind: 'mod',
    studioId: 'minecraft-mod', minecraftVersion: '1.21.1', projectVersion: version, createdAt: new Date().toISOString()
  }))
}
for (const id of ['testing', 'server-pack-runtime', 'server-pack-runtime-data']) {
  await cp(path.join(root, 'feature-plugin-dist', id), path.join(profile, 'feature-plugins', id), { recursive: true })
}
const boot = path.join(work, 'bootstrap.cjs')
await writeFile(boot, `
const { app } = require('electron')
app.setName('ModMind navigation QA')
app.setAppPath(${JSON.stringify(root)})
for (const name of ['home', 'appData', 'userData', 'desktop', 'downloads', 'documents', 'logs']) app.setPath(name, ${JSON.stringify(profile)})
app.setAsDefaultProtocolClient = () => false
globalThis.navHost = require(${JSON.stringify(path.join(built, 'main/index.js'))}).nativeFeatureHost
`)
const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, MODMIND_UI_QA_OFFSCREEN: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [boot, '--user-data-dir=' + profile], cwd: root, env })
const page = await app.firstWindow()
page.setDefaultTimeout(18000)
async function expectForeground(directory) {
  await page.waitForFunction(directory => document.querySelector('.group-head[aria-current="location"]')?.closest('.project-group')?.getAttribute('data-project-path') === directory, directory)
  assert.equal(await page.evaluate(async () => (await window.modmind.project.current()).path), directory)
}
try {
  await page.waitForFunction(() => Boolean(window.modmind?.project))
  await page.evaluate(async ([a, b]) => {
    const { project, conversations } = window.modmind
    localStorage.setItem('modmind-onboarding:v1', JSON.stringify({ version: 1, status: 'skipped', phase: 'experience', fieldIndex: 0 }))
    await project.openRecent(b)
    await conversations.create(b, { id: 'ws-harbor', surface: 'workspace', title: '码头布局' })
    await project.openRecent(a)
    for (const [i, title] of ['检查合成配方', '木材纹理', '林地小屋', '调整树苗掉率', '树冠配色', '补充物品描述', '检查模型'].entries()) {
      await conversations.create(a, { id: 'ws-forest-' + i, surface: 'workspace', title })
    }
  }, [projectA, projectB])
  await page.reload()
  await navigateRail(page, '工作台')
  const group = page.locator('.project-group').filter({ has: page.getByRole('button', { name: '林地工坊', exact: true }) })
  const forestHead = group.locator('.group-head')
  const harborHead = page.getByRole('button', { name: '海港地图', exact: true })
  const harbor = page.getByRole('button', { name: '码头布局', exact: true })
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'true')
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'false')
  assert.equal(await harbor.count(), 0)
  const toggle = group.locator('.more-threads')
  await toggle.waitFor()
  const visible = await group.locator('.thread-row').count()
  const label = await toggle.innerText()
  await toggle.press('Enter')
  const total = await group.locator('.thread-row').count()
  assert.equal(label, '还有 ' + (total - visible) + ' 条对话')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  await toggle.press('Space')
  assert.equal(await group.locator('.thread-row').count(), visible)
  for (const [width, height, darkMode] of [[1440, 900, false], [1080, 680, true]]) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), [width, height])
    await page.evaluate(darkMode => window.dispatchEvent(new StorageEvent('storage', {
      key: 'modmind-appearance:v1', newValue: JSON.stringify({ themePreset: 'neutral', darkMode })
    })), darkMode)
    await page.waitForFunction(({ width, darkMode }) => innerWidth === width && document.documentElement.dataset.themeMode === (darkMode ? 'dark' : 'light') && !document.documentElement.dataset.themeTransitioning, { width, darkMode })
    await page.mouse.move(1, 1)
    await toggle.evaluate(el => el.blur())
    await group.screenshot({ path: path.join(work, 'threads-' + width + '.png') })
  }

  const panel = page.locator('#workbench-panel')
  await panel.screenshot({ path: path.join(work, 'initial-project-groups.png') })
  const search = panel.getByRole('button', { name: '搜索对话' })
  await search.click()
  await panel.getByRole('searchbox').fill('码头')
  await harbor.waitFor()
  await harborHead.click()
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'false')
  await harborHead.click()
  await harbor.click()
  await search.click()
  await expectForeground(projectB)
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'false')
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'true')
  await group.locator('.thread-row').first().click()
  await expectForeground(projectA)
  await harborHead.click()
  await forestHead.click()
  await panel.getByRole('tab', { name: '灵感', exact: true }).click()
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'false')
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'true')
  await navigateRail(page, '主页')
  await navigateRail(page, '工作台')
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'false')
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'true')
  await forestHead.click()

  // Pause only the game-resource step. IPC, ownership, the runtime's busy state,
  // project notifications and the sidebar all use their production implementations.
  await app.evaluate(() => {
    const runtime = globalThis.navHost().featurePluginService.service('testing').minecraftRuntime
    runtime.prepareInternal = async function () {
      this.requireProject()
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Navigation test did not release preparation')), 45000)
        globalThis.finishPreparation = () => { clearTimeout(timeout); resolve() }
      })
      globalThis.completedIn = this.requireProject().path
      return this.getState()
    }
  })
  await page.evaluate(() => { window.qaPreparation = window.modmind.minecraft.prepare() })
  assert.equal(await page.evaluate(async () => (await window.modmind.minecraft.getState()).projectPath), projectA)
  assert.equal(await app.evaluate(() => globalThis.navHost().featurePluginService.service('testing').minecraftRuntime.isBusy()), true)
  await harbor.click()
  await expectForeground(projectB)
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'true')
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'true')
  await assert.rejects(() => page.evaluate(() => window.modmind.minecraft.stop()), /切回该项目管理/)
  assert.equal(await app.evaluate(() => globalThis.navHost().featurePluginService.service('testing').minecraftRuntime.isBusy()), true)
  await page.evaluate(() => window.modmind.mcpBridge.setEnabled(true))
  const bridge = await page.evaluate(() => window.modmind.mcpBridge.getState())
  const { command, args, env: mcpEnv } = JSON.parse(await readFile(bridge.mcpConfigPath, 'utf8')).mcpServers.modmind
  const response = await new Promise((resolve, reject) => {
    const mcp = execFile(command, args, { env: { ...env, ...mcpEnv }, timeout: 20000, windowsHide: true },
      (error, stdout) => error ? reject(error) : resolve(stdout))
    mcp.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
      name: 'modmind_projects', arguments: { operation: 'select', path: projectA }
    } }) + '\n')
  })
  const reply = response.trim().split(/\r?\n/).map(line => JSON.parse(line)).find(message => message.id === 1)
  assert.ok(reply?.result && !reply.result.isError, response)
  await expectForeground(projectA)
  await harbor.click()
  await expectForeground(projectB)
  await app.evaluate(() => globalThis.finishPreparation())
  assert.equal(await page.evaluate(async () => (await window.qaPreparation).projectPath), projectA)
  assert.equal(await app.evaluate(() => globalThis.completedIn), projectA)
  await group.locator('.thread-row').first().click()
  await expectForeground(projectA)

  const manifest = path.join(projectB, 'modmind.project.json')
  await rename(manifest, manifest + '.offline')
  await harbor.click()
  const alert = page.locator('.navigation-error')
  await alert.waitFor()
  assert.match(await alert.innerText(), /项目路径不可用/)
  assert.doesNotMatch(await alert.innerText(), /Error|openRecent/)
  await alert.screenshot({ path: path.join(work, 'navigation-error.png') })
  await alert.getByRole('button', { name: '关闭提示' }).click()
  await rename(manifest + '.offline', manifest)
  await harbor.click()
  await expectForeground(projectB)
  await page.reload()
  await navigateRail(page, '工作台')
  await expectForeground(projectB)
  assert.equal(await harborHead.getAttribute('aria-expanded'), 'true')
  assert.equal(await forestHead.getAttribute('aria-expanded'), 'false')
  console.log('Passed project navigation, preparation ownership, project folding, search and error recovery.', work)
} catch (error) {
  console.error('Navigation QA failed.', work)
  await page.screenshot({ path: path.join(work, 'failure.png') }).catch(() => undefined)
  throw error
} finally {
  await app.evaluate(() => globalThis.finishPreparation?.()).catch(() => undefined)
  await app.close()
}
