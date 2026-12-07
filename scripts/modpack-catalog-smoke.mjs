import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'test-results', 'modpack-catalog', String(Date.now()))
await mkdir(work, { recursive: true })
const server = await createServer({
  configFile: false, root, cacheDir: path.join(work, 'vite-cache'), plugins: [react()],
  optimizeDeps: { entries: ['scripts/fixtures/modpack-catalog.html'] },
  server: { host: '127.0.0.1', port: 0, hmr: false }
})
let desktop, page
const errors = []
try {
  await server.listen()
  const url = server.resolvedUrls.local[0] + 'scripts/fixtures/modpack-catalog.html'
  const bootstrap = path.join(work, 'bootstrap.cjs')
  await writeFile(bootstrap, [
    "const { app, BrowserWindow } = require('electron')",
    "app.setPath('userData', " + JSON.stringify(path.join(work, 'profile')) + ")",
    "app.whenReady().then(() => {",
    "  const window = new BrowserWindow({ width: 1280, height: 820, useContentSize: true, show: false })",
    "  window.loadURL(" + JSON.stringify(url) + ")",
    "})"
  ].join('\n'))
  desktop = await electron.launch({ args: [bootstrap], cwd: root })
  page = await desktop.firstWindow({ timeout: 90_000 })
  page.setDefaultTimeout(12_000)
  page.on('pageerror', error => errors.push(error.message))
  const rows = page.locator('.catalog-row')
  await page.getByRole('heading', { name: '当前版本热门' }).waitFor({ timeout: 30_000 })
  await rows.filter({ hasText: 'Modrinth' }).first().waitFor()
  assert.equal(await rows.filter({ hasText: 'CurseForge' }).count(), 0)
  await page.getByText('正在读取其他来源', { exact: false }).waitFor()
  const searchCount = () => page.evaluate(() => window.catalogFixture.calls.filter(call => call[0] === 'search').length)
  const revisit = async () => {
    for (const visible of [false, true]) await page.evaluate(async visible => {
      window.dispatchEvent(new CustomEvent('catalog-visibility', { detail: visible }))
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, visible)
  }
  const firstCount = await searchCount()
  await revisit()
  assert.equal(await searchCount(), firstCount)
  await page.evaluate(() => window.catalogFixture.releaseSlow())
  await rows.filter({ hasText: 'CurseForge' }).waitFor()
  await page.waitForFunction(() => !document.querySelector('.catalog-list-header')?.textContent?.includes('正在读取其他来源'))
  await revisit()
  assert.equal(await searchCount(), firstCount)
  await page.screenshot({ path: path.join(work, '1280-light-catalog.png') })
  await page.getByRole('button', { name: '检查整包前置' }).click()
  await page.getByText('示例模组 的前置', { exact: false }).waitFor()
  await page.getByRole('button', { name: '补齐 1 项' }).click()
  await page.getByText('已补齐 1 个前置').waitFor()

  const search = page.getByRole('searchbox', { name: '搜索模组' })
  await search.fill('钠')
  await search.press('Enter')
  await page.getByRole('heading', { name: '搜索结果' }).waitFor()
  await page.waitForFunction(() => window.catalogFixture.calls.some(call => call[0] === 'search' && call[1] === 'Sodium'))
  await page.getByRole('button', { name: '下一页' }).click()
  await rows.filter({ hasText: 'Second page' }).first().waitFor()
  await page.getByRole('button', { name: '上一页' }).click()
  const sodium = rows.filter({ hasText: 'Modrinth' })
  const otherSource = rows.filter({ hasText: 'CurseForge' })
  const detail = page.locator('.catalog-detail-frame:visible')
  await sodium.click()
  await page.getByText('Fabric API', { exact: true }).waitFor()
  assert.equal(await sodium.getAttribute('aria-pressed'), 'true')
  assert.equal(await otherSource.isVisible(), true)
  assert.equal(await page.evaluate(() => window.catalogFixture.calls.some(call => call[0] === 'details')), false)
  await page.screenshot({ path: path.join(work, '1280-light-split.png') })
  await detail.getByRole('button', { name: '简介', exact: true }).click()
  await page.getByRole('heading', { name: '渲染优化' }).waitFor()
  assert.equal(await page.locator('.catalog-markdown iframe').count(), 0)
  await otherSource.click()
  assert.equal(await otherSource.getAttribute('aria-pressed'), 'true')
  assert.equal(await detail.getByRole('button', { name: '版本与前置' }).getAttribute('aria-pressed'), 'true')
  assert.equal(await search.inputValue(), '钠')
  await sodium.click()
  await page.getByText('Fabric API', { exact: true }).waitFor()
  await page.getByText('版本更新说明').click()
  await page.getByText('渲染顺序', { exact: true }).waitFor()
  const install = page.getByRole('button', { name: '加入整合包', exact: true })
  await page.evaluate(() => window.catalogFixture.holdVersion())
  await page.getByRole('button', { name: /1.1.0-beta/ }).click()
  assert.equal(await install.isEnabled(), false)
  await page.evaluate(() => window.catalogFixture.releaseVersion())
  await page.waitForFunction(() => !document.querySelector('.catalog-install .primary-button').disabled)
  await page.getByRole('button', { name: /Fabric API/ }).click()
  await page.getByRole('button', { name: '返回上一级' }).click()
  assert.equal(await page.getByRole('button', { name: /1.1.0-beta/ }).getAttribute('aria-pressed'), 'true')
  const searchesBeforeInstall = await searchCount()
  await page.evaluate(() => window.catalogFixture.holdInstall())
  await install.click()
  assert.equal(await otherSource.isEnabled(), false)
  await page.evaluate(() => window.catalogFixture.releaseInstall())
  await page.locator('.catalog-install').getByText('已校验并加入整合包 · 2 个文件').waitFor()
  assert.equal(await page.evaluate(() => window.catalogFixture.calls.find(call => call[0] === 'install' && call[1].catalogPlanId)?.[1].catalogPlanId), 'receipt-beta')
  await page.keyboard.press('Escape')
  await sodium.waitFor()
  await page.waitForFunction(() => document.activeElement?.matches('.catalog-row'))
  assert.equal(await search.inputValue(), '钠')
  await sodium.getByText('已安装').waitFor()
  assert.equal(await searchCount(), searchesBeforeInstall)

  const expireCatalog = () => page.evaluate(() => {
    const key = 'modmind.modpack.catalog.pages.v1'
    const entries = JSON.parse(localStorage.getItem(key) ?? '[]')
    for (const entry of entries) entry.time -= 6 * 60_000
    localStorage.setItem(key, JSON.stringify(entries))
  })
  await expireCatalog()
  await page.evaluate(() => window.catalogFixture.offline())
  await page.reload({ waitUntil: 'commit' })
  await page.getByText('Modrinth 显示上次结果', { exact: false }).waitFor()
  await rows.filter({ hasText: 'Modrinth' }).first().waitFor()
  await page.getByLabel('平台').selectOption('mcmod')
  await rows.filter({ hasText: '手动模组' }).click()
  await detail.getByRole('button', { name: '简介', exact: true }).click()
  await install.click()
  await page.getByRole('textbox', { name: '验证码' }).fill('ABCD')
  await page.getByRole('button', { name: '校验并下载' }).click()
  await page.locator('.catalog-install').getByText('手动模组已加入整合包').waitFor()

  await page.evaluate(() => window.catalogFixture.online())
  await page.goto(url + '?curseforge=hidden', { waitUntil: 'commit' })
  await rows.filter({ hasText: 'Modrinth' }).first().waitFor()
  assert.deepEqual(await page.getByLabel('平台').locator('option').evaluateAll(options => options.map(option => option.value)), ['all', 'modrinth', 'mcmod'])
  await expireCatalog()
  await page.goto(url + '?curseforge=unavailable', { waitUntil: 'commit' })
  const unavailableSource = page.getByRole('alert').filter({ hasText: '来源暂不可用' })
  await unavailableSource.waitFor()
  const beforeRetry = await searchCount()
  await unavailableSource.getByRole('button', { name: '重试' }).click()
  await page.waitForFunction(previous => window.catalogFixture.calls.filter(call => call[0] === 'search').length === previous + 1, beforeRetry)

  await desktop.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1080, 680))
  await page.goto(url + '?dark&curseforge=hidden', { waitUntil: 'commit' })
  await rows.filter({ hasText: 'Modrinth' }).first().waitFor()
  assert.equal(await page.locator('html').evaluate(element => getComputedStyle(element).colorScheme), 'dark')
  await page.screenshot({ path: path.join(work, '1080-dark-catalog.png') })
  await rows.filter({ hasText: 'Modrinth' }).first().click()
  await page.getByText('Fabric API', { exact: true }).waitFor()
  const listBounds = await page.locator('.catalog-scroll').boundingBox()
  const detailBounds = await page.locator('.catalog-detail').boundingBox()
  assert.ok(Math.abs(detailBounds.width - listBounds.width * 2) <= 2)
  assert.ok(Math.abs(detailBounds.x - listBounds.x - listBounds.width) <= 1)
  assert.ok(await page.locator('.catalog-scroll').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  assert.ok(await page.locator('.catalog-detail').evaluate(element => element.scrollWidth <= element.clientWidth + 1))
  assert.ok((await install.boundingBox()).y + (await install.boundingBox()).height <= 680)
  await page.screenshot({ path: path.join(work, '1080-dark-versions.png') })
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ success: true, artifacts: work, verified: ['慢平台独立返回', '整包前置检查与补齐', '中文别名和分页', '分栏直接下载', '切换模组与按需简介', '旧版本请求隔离', '前置跳转和返回', '安装与列表回读', '离线缓存', '验证码', '平台启用状态与重试', '浅色和 1080×680 深色窗口'] }))
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {})
    const body = await page.locator('body').innerText().catch(() => '')
    console.error(JSON.stringify({ body: body.slice(0, 1400), errors, artifacts: work }))
  }
  throw error
} finally {
  await desktop?.close()
  await server.close()
}
