import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const root = path.resolve(import.meta.dirname, '..')
const work = path.join(root, 'test-results/project-library', String(Date.now()))
const profile = path.join(work, 'profile')
const original = path.join(work, 'original')
const moved = path.join(work, 'moved')
const wrong = path.join(work, 'wrong')
const destination = path.join(work, 'destination')
const archive = path.join(work, 'fixture.modmind-backup.zip')
const metadata = { name: 'Project fixture', kind: 'mod', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'fixture',
  createdAt: '2026-01-01T00:00:00.000Z', projectVersion: '1.4.7', projectId: 'fixture-project-identity' }
const note = { id: 'fixture-note', title: 'Fixture knowledge', content: 'Preserve on disk', updatedAt: '2026-01-01' }
const noteFile = project => path.join(profile, 'inspiration-knowledge', createHash('sha256').update(process.platform === 'win32' ? project.toLowerCase() : project).digest('hex') + '.json')
for (const folder of [profile, original, wrong, destination, path.dirname(noteFile(original))]) await mkdir(folder, { recursive: true })
await writeFile(path.join(profile, 'recent-projects.json'), JSON.stringify([{ path: original }]))
await writeFile(path.join(original, 'modmind.project.json'), JSON.stringify({ ...metadata, path: original }))
await writeFile(path.join(original, 'settings.gradle'), `rootProject.projectDir = file(${JSON.stringify(original)})`)
await writeFile(path.join(wrong, 'modmind.project.json'), JSON.stringify({ ...metadata, path: wrong, projectId: 'different-project-identity' }))
await writeFile(noteFile(original), JSON.stringify([note]))

const bootstrap = path.join(work, 'bootstrap.cjs')
await writeFile(bootstrap, `const {app,dialog,shell}=require('electron');
app.setName('modmind-project-library-smoke');
app.setPath('userData',${JSON.stringify(profile)});
app.setPath('documents',${JSON.stringify(work)});
app.setAppPath(${JSON.stringify(root)});
globalThis.projectLibrarySelections=[];
dialog.showOpenDialog=async()=>{const next=globalThis.projectLibrarySelections.shift(); return {canceled:!next,filePaths:next?[next]:[]} };
dialog.showSaveDialog=async()=>({canceled:false,filePath:${JSON.stringify(archive)}});
shell.showItemInFolder=target=>{ globalThis.revealedProject=target };
require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ cwd: root, args: [bootstrap], env })
try {
  const page = await app.firstWindow()
  const originalRow = page.locator('.recent-project-row', { hasText: metadata.name })
  const menu = page.getByRole('menu', { name: /项目操作/ })
  const choose = (...selections) => app.evaluate((_electron, items) => { globalThis.projectLibrarySelections.push(...items) }, selections)
  const openMenu = async row => { await row.click({ button: 'right' }); await menu.waitFor() }
  const action = name => menu.getByRole('menuitem', { name, exact: true }).click()
  const rowAt = projectPath => page.locator('.recent-project-row').filter({ has: page.getByText(projectPath, { exact: true }) })
  const awaitProject = async projectPath => rowAt(projectPath).waitFor()
  await page.waitForFunction(() => Boolean(window.modmind))
  await page.evaluate(() => {
    localStorage.setItem('modmind-ui-mode', 'advanced')
    localStorage.setItem('modmind-onboarding:v1', JSON.stringify({ version: 1, status: 'skipped', phase: 'experience', fieldIndex: 0 }))
  })
  await page.reload()
  await page.locator('#app-loading').waitFor({ state: 'hidden' })
  await app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0]
    window.setSize(1080, 680)
    window.webContents.setBackgroundThrottling(false)
  })

  const library = await page.evaluate(() => window.modmind.project.listLibrary())
  assert.ok(library.some(row => row.project?.projectId === metadata.projectId))
  const conversation = await page.evaluate(projectPath => window.modmind.conversations.create(projectPath, { surface: 'workspace', title: 'Fixture history' }), original)
  const verifyConversation = async projectPath => {
    const histories = await page.evaluate(target => window.modmind.conversations.list(target, 'workspace'), projectPath)
    assert.ok(histories.some(item => item.id === conversation.id && item.title === 'Fixture history'))
  }
  await openMenu(originalRow)
  await menu.getByRole('menuitem', { name: '上传到云端', exact: true }).waitFor()
  const bounds = await menu.boundingBox()
  const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport.width && bounds.y + bounds.height <= viewport.height)
  await page.keyboard.press('End')
  assert.match(await page.evaluate(() => document.activeElement.textContent), /删除本地项目/)
  await page.screenshot({ path: path.join(work, 'project-menu-narrow.png') })
  await page.keyboard.press('Escape')
  assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /更多项目操作/)

  await originalRow.getByRole('button', { name: /更多项目操作/ }).click()
  await action('置顶项目')
  await originalRow.getByLabel('已置顶').waitFor()
  await page.reload()
  await originalRow.getByLabel('已置顶').waitFor()
  await openMenu(originalRow)
  await action('在文件管理器中显示')
  assert.equal(await app.evaluate(() => globalThis.revealedProject), original)

  await rename(original, moved)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("window.dispatchEvent(new Event('focus'))"))
  await originalRow.getByText('路径不可用').waitFor()
  await openMenu(originalRow)
  assert.deepEqual(await menu.getByRole('menuitem').allTextContents(), ['重新定位项目…', '复制旧路径', '解除关联（保留文件）'])
  await choose(wrong)
  await action('重新定位项目…')
  await page.getByRole('alert').filter({ hasText: '身份不同' }).waitFor()
  await choose(moved)
  await originalRow.getByRole('button', { name: /路径不可用/ }).click()
  await page.getByRole('button', { name: '更新项目位置' }).click()
  await awaitProject(moved)
  await originalRow.getByText(moved, { exact: true }).waitFor()
  assert.deepEqual(JSON.parse(await readFile(noteFile(moved), 'utf8')), [note])
  await verifyConversation(moved)
  await originalRow.getByLabel('已置顶').waitFor()
  await openMenu(originalRow)
  await action('检查项目…')
  await page.getByRole('dialog', { name: '项目检查结果' }).getByText('仍引用旧项目路径', { exact: false }).waitFor()
  await page.getByRole('button', { name: '完成', exact: true }).click()

  await choose(destination)
  await openMenu(originalRow)
  await action('迁移项目到…')
  await page.getByRole('button', { name: '迁移项目', exact: true }).click()
  const migrated = path.join(destination, path.basename(moved))
  await awaitProject(migrated)
  await originalRow.getByText(migrated, { exact: true }).waitFor()
  assert.equal(JSON.parse(await readFile(path.join(moved, 'modmind.project.json'), 'utf8')).projectId, metadata.projectId)
  assert.deepEqual(JSON.parse(await readFile(noteFile(migrated), 'utf8')), [note])

  await choose(destination)
  await openMenu(originalRow)
  await action('复制为新项目…')
  const duplicate = path.join(destination, path.basename(moved) + '-copy')
  await awaitProject(duplicate)
  assert.notEqual(JSON.parse(await readFile(path.join(duplicate, 'modmind.project.json'), 'utf8')).projectId, metadata.projectId)
  const migratedRow = rowAt(migrated)
  await openMenu(migratedRow)
  await action('导出项目备份…')
  await page.getByRole('status').filter({ hasText: '备份已保存到' }).waitFor()
  await choose(archive, destination)
  await page.getByRole('button', { name: '导入项目或恢复备份', exact: false }).click()
  await page.getByRole('button', { name: '恢复 ModMind 项目备份' }).click()
  const restored = path.join(destination, metadata.name)
  await awaitProject(restored)
  await page.getByRole('status').filter({ hasText: '项目已恢复到' }).waitFor()
  assert.deepEqual(JSON.parse(await readFile(noteFile(restored), 'utf8')), [note])
  await verifyConversation(restored)
  const copiedRow = rowAt(duplicate)
  await openMenu(copiedRow)
  await action('解除关联（保留文件）')
  await copiedRow.waitFor({ state: 'detached' })
  assert.ok(await readFile(path.join(duplicate, 'modmind.project.json'), 'utf8'))
  console.log(`Project library smoke passed: ${work}`)
} finally {
  await app.close()
}
