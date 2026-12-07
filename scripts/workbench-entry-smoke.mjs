import { _electron as electron } from 'playwright'
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { navigateRail } from './fixtures/rail-navigation.mjs'

// A second checkout may be measured with --baseline=<built checkout>.
const baseline = process.argv.find(arg => arg.startsWith('--baseline='))?.slice(11)
const root = path.resolve(baseline || path.join(import.meta.dirname, '..'))
const work = await mkdtemp(path.join(os.tmpdir(), 'modmind-workbench-ui-'))
const profile = path.join(work, 'profile'), project = path.join(work, 'project')
await Promise.all([mkdir(profile), mkdir(project)])
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version
await writeFile(path.join(project, 'modmind.project.json'), JSON.stringify({ name: '工作台检查', namespace: 'ui_check', kind: 'mod', studioId: 'minecraft-mod', loader: 'fabric', minecraftVersion: '1.21.1', projectVersion: version, toolDataDirectory: '.modmind', createdAt: new Date().toISOString() }))
const boot = path.join(work, 'bootstrap.cjs')
await writeFile(boot, `const { app } = require('electron'); app.setName('ModMind QA'); app.setVersion(${JSON.stringify(version)}); app.setAppPath(${JSON.stringify(root)}); for (const name of ['home','appData','userData','desktop','downloads','documents','logs']) app.setPath(name,${JSON.stringify(profile)}); app.setAsDefaultProtocolClient = () => false; require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, CODEX_HOME: path.join(profile, 'codex') }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const started = performance.now()
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [boot, '--user-data-dir=' + profile], cwd: root, env })
const result = { work, baseline: Boolean(baseline) }
const errors = []
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(15000)
  page.on('pageerror', err => errors.push(err.message))
  const skip = page.getByRole('button', { name: '直接进入工作台', exact: true })
  await skip.click()
  const home = page.locator('.tool-rail').getByRole('button', { name: '主页', exact: true })
  await home.click()
  result.homeReadyMs = Math.round(performance.now() - started)
  result.workingSetKiB = await app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, proc) => sum + proc.memory.workingSetSize, 0))
  await page.evaluate(async project => { await window.modmind.project.openRecent(project) }, project)
  const chatStart = performance.now()
  await navigateRail(page, '工作台')
  const composer = page.locator('.agent-composer:visible')
  await composer.locator('textarea').fill('工作台检查')
  result.firstChatMs = Math.round(performance.now() - chatStart)
  if (!baseline) {
    const knowledge = composer.getByRole('button', { name: '项目知识', exact: true })
    const approval = composer.getByRole('button', { name: /^执行审批/ })
    const features = composer.getByRole('button', { name: '制作功能', exact: true })
    await approval.click()
    await page.getByRole('dialog', { name: '工作台执行审批' }).waitFor()
    await page.keyboard.press('Escape')
    await features.click()
    const smart = page.getByRole('checkbox', { name: '智能工作流' })
    await smart.waitFor()
    const before = await smart.getAttribute('aria-checked')
    await smart.click()
    await page.waitForFunction(before => document.querySelector('.workbench-feature-menu [role="checkbox"]')?.getAttribute('aria-checked') !== before, before)
    await page.keyboard.press('Escape')
    for (const size of [[1440, 900], [1080, 680]]) {
      await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setContentSize(...size), size)
      await page.waitForFunction(([width]) => Math.abs(window.innerWidth - width) <= 2, size)
      await page.mouse.move(1, 1)
      await knowledge.hover()
      await page.locator('.icon-button-hint:popover-open').filter({ hasText: '项目知识' }).waitFor()
      assert.ok(await knowledge.evaluate(el => el.closest('.agent-composer-tools') && el.getBoundingClientRect().right <= innerWidth))
      assert.ok(await approval.evaluate(el => el.closest('.agent-composer-tools')))
      await page.screenshot({ path: path.join(work, 'workspace-' + size[0] + '.png') })
      await page.getByRole('button', { name: '全屏 (F11)', exact: true }).click()
      await page.waitForFunction(() => window.modmind.app.getFullScreen())
      assert.ok(await page.locator('header.titlebar').first().isVisible())
      await page.getByRole('button', { name: '退出全屏 (F11)' }).click()
      await page.waitForFunction(async () => !(await window.modmind.app.getFullScreen()))
    }
    const rail = page.locator('#workbench-panel')
    await page.evaluate(project => window.modmind.conversations.create(project, { surface: 'workspace', title: '菜单检查' }), project)
    await page.reload()
    await navigateRail(page, '工作台')
    const thread = rail.locator('.thread-row').filter({ hasText: '菜单检查' })
    await thread.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '分区', exact: true }).hover()
    await page.getByRole('menuitem', { name: '新建分区…' }).click()
    const prompt = page.getByRole('dialog', { name: '新建分区' })
    await prompt.getByRole('textbox').fill('测试分区')
    await prompt.getByRole('button', { name: '移入分区' }).click()
    await rail.getByText('测试分区', { exact: true }).waitFor()
    await thread.click({ button: 'right' })
    await page.getByRole('menuitem', { name: '永久删除' }).click()
    const confirmation = page.getByRole('alertdialog', { name: '永久删除这条对话？' })
    await confirmation.getByRole('button', { name: '取消' }).click()
    assert.ok(await thread.isVisible())
    const image = path.join(project, 'picture.png'), texture = path.join(project, 'texture.png'), folder = path.join(project, 'samples')
    const sharp = createRequire(import.meta.url)('sharp')
    await sharp({ create: { width: 480, height: 300, channels: 4, background: '#389975' } }).png().toFile(image)
    await sharp(path.join(root, 'feature-plugins/item-editor/assets/player-slim.png')).extract({ left: 0, top: 0, width: 16, height: 16 }).png().toFile(texture)
    await mkdir(folder)
    for (const [button, file] of [['上传文件或图片', image], ['上传文件或图片', texture], ['上传文件夹', folder]]) {
      await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }) }, file)
      await composer.getByRole('button', { name: button, exact: true }).click()
    }
    await composer.getByText('samples', { exact: true }).waitFor()
    const viewer = page.locator('dialog.chat-image-lightbox[open]')
    const picture = viewer.locator('img')
    for (const [file, originalWidth, rendering] of [[image, 480, 'auto'], [texture, 16, 'pixelated']]) {
      await composer.getByRole('button', { name: '查看图片：' + path.basename(file), exact: true }).click()
      await page.waitForFunction(width => document.querySelector('dialog.chat-image-lightbox img')?.naturalWidth === width, originalWidth)
      await picture.hover()
      assert.equal(await picture.evaluate(el => getComputedStyle(el).imageRendering), rendering)
      assert.equal(await viewer.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)')
      const width = await picture.evaluate(el => el.getBoundingClientRect().width)
      await page.mouse.wheel(0, -100)
      await page.waitForFunction(width => document.querySelector('dialog.chat-image-lightbox img')?.getBoundingClientRect().width >= width * 1.2, width)
      if (file === texture) await page.screenshot({ path: path.join(work, 'texture-preview.png') })
      await page.mouse.wheel(0, 100)
      await page.waitForFunction(width => Math.abs(document.querySelector('dialog.chat-image-lightbox img').getBoundingClientRect().width - width) < 1, width)
      await page.keyboard.press('Escape')
      await viewer.waitFor({ state: 'detached' })
    }
    await navigateRail(page, '灵感台')
    const input = page.getByRole('textbox', { name: '灵感提问' })
    await input.fill('参考 https://example.org/doc，保留这句。')
    await page.locator('.draft-web-link').filter({ hasText: /^https:\/\/example\.org\/doc$/ }).waitFor()
    assert.equal(await input.inputValue(), '参考 https://example.org/doc，保留这句。')
  }
  assert.deepEqual(errors, [])
} catch (error) {
  const page = app.windows()[0]
  if (page) {
    await page.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {})
    console.error((await page.locator('body').innerText()).slice(-1700))
  }
  throw error
} finally { console.log(result); await app.close() }
