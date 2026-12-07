import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { _electron as electron } from 'playwright'
import { navigateRail } from './fixtures/rail-navigation.mjs'

const root = path.resolve(import.meta.dirname, '..')
const built = path.resolve(root, process.argv[2] ?? 'out')
const work = await mkdtemp(path.join(os.tmpdir(), 'modmind-history-isolation-'))
const profile = path.join(work, 'profile')
const projectA = path.join(work, 'project-a')
const projectB = path.join(work, 'project-b')
await mkdir(profile)
for (const project of [projectA, projectB]) {
  await mkdir(project)
  await writeFile(path.join(project, 'modmind.project.json'), JSON.stringify({
    name: path.basename(project), namespace: 'qa', kind: 'mod', studioId: 'minecraft-mod',
    loader: 'fabric', minecraftVersion: '1.21.1', path: project, createdAt: new Date().toISOString()
  }))
}
const bootstrap = path.join(work, 'bootstrap.cjs')
await writeFile(bootstrap, `
const { app, ipcMain } = require('electron')
app.setName('ModMind history isolation QA')
app.setAppPath(${JSON.stringify(root)})
for (const name of ['home', 'appData', 'userData', 'desktop', 'downloads', 'documents', 'logs']) app.setPath(name, ${JSON.stringify(profile)})
app.setAsDefaultProtocolClient = () => false
const handle = ipcMain.handle.bind(ipcMain)
globalThis.historyReads = []
globalThis.historyCursors = []
ipcMain.handle = (channel, listener) => handle(channel, async (...args) => {
  if (channel === 'conversations:historyPage') {
    globalThis.historyReads.push([args[1], args[2]])
    globalThis.historyCursors.push(args[3] ?? {})
    if (globalThis.delayAfter !== undefined && args[3]?.after === globalThis.delayAfter) await new Promise(resolve => { globalThis.releaseDelay = resolve })
    if (globalThis.failAfter !== undefined && args[3]?.after === globalThis.failAfter) {
      delete globalThis.failAfter
      throw new Error('QA history read interrupted')
    }
    if (args[2] === 'ws-branch') await new Promise(resolve => setTimeout(resolve, 200))
  }
  return listener(...args)
})
require(${JSON.stringify(path.join(built, 'main', 'index.js'))})
`)
const env = { ...process.env, APPDATA: profile, LOCALAPPDATA: profile, MODMIND_UI_QA_OFFSCREEN: '1' }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ executablePath: createRequire(import.meta.url)('electron'), args: [bootstrap, '--user-data-dir=' + profile], cwd: root, env })

try {
  const page = await app.firstWindow()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(15000)
  await page.waitForFunction(() => Boolean(window.modmind?.conversations))
  await page.evaluate(async ({ projectA, projectB }) => {
    const { conversations, project } = window.modmind
    const row = (id, content, sequence) => ({ id, kind: 'answer', content, sequence, time: '2026-01-01T00:00:00Z' })
    localStorage.setItem('modmind-onboarding:v1', JSON.stringify({ version: 1, status: 'skipped', phase: 'experience', fieldIndex: 0 }))
    await project.openRecent(projectB)
    await conversations.create(projectB, { id: 'workspace', surface: 'workspace', title: '项目 B 原对话', view: { timeline: [row('b0', 'PROJECT_B_ONLY')] } })
    await project.openRecent(projectA)
    await conversations.create(projectA, { id: 'workspace', surface: 'workspace', title: '项目 A 原对话', view: {
      timeline: Array.from({ length: 480 }, (_, index) => ({ ...row('a' + index, 'PROJECT_A_PARENT_' + index, index + 1), kind: index % 2 ? 'answer' : 'user' }))
    } })
    const branch = await conversations.fork(projectA, { id: 'ws-branch', sourceConversationId: 'workspace', title: '项目 A 分支', view: {} })
    await conversations.saveProjection(projectA, branch.id, branch.generation, { timeline: [row('branch', 'PROJECT_A_BRANCH_ONLY')] })
    localStorage.setItem('modmind-selected-chat:' + projectA, 'workspace')
  }, { projectA, projectB })
  await page.reload()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080, 680))
  await navigateRail(page, '工作台')
  const parent = page.getByText('PROJECT_A_PARENT_479', { exact: true })
  const branch = page.getByText('PROJECT_A_BRANCH_ONLY', { exact: true })
  const otherProject = page.getByText('PROJECT_B_ONLY', { exact: true })
  const thread = (project, id) => page.locator('section[data-project-path=' + JSON.stringify(project) + '] .thread-row[data-thread=' + JSON.stringify(id) + ']')
  const showProject = async (projectPath, id) => {
    const entry = thread(projectPath, id)
    if (!await entry.isVisible()) await page.getByRole('button', { name: path.basename(projectPath), exact: true }).click()
    await entry.click()
    await page.waitForFunction(({ projectPath, id }) => [...document.querySelectorAll('.thread-row[aria-current=true]')].some(row =>
      row.closest('section')?.getAttribute('data-project-path') === projectPath && row.getAttribute('data-thread') === id
    ), { projectPath, id })
  }

  await parent.waitFor()
  const outline = page.getByRole('navigation', { name: '对话定位' })
  const marks = outline.locator('.outline-marks')
  const mark = n => outline.getByRole('button', { name: '定位：PROJECT_A_PARENT_' + n, exact: true })
  const body = page.locator('.agent-conversation-region')
  const expectRowOnScreen = id => page.waitForFunction(id => {
    const node = document.querySelector('[data-history-row="' + id + '"]')
    const area = node?.closest('.agent-conversation')?.getBoundingClientRect()
    const rect = node?.getBoundingClientRect()
    return area && rect && rect.top < area.bottom - 4 && rect.bottom > area.top + 4
  }, id)
  // Browse only the rail while the body stays on the newest page.
  await mark(478).focus()
  await mark(478).press('Home')
  await mark(0).waitFor()
  assert.equal(await body.getAttribute('data-history-window-start'), '380')
  assert.ok(await marks.getByRole('button').count() <= 22)
  await app.evaluate(() => { globalThis.historyCursors.length = 0 })
  await mark(0).click()
  await expectRowOnScreen('a0')
  assert.deepEqual(await app.evaluate(() => globalThis.historyCursors.map(c => c.after)), [0])
  await page.mouse.move(1, 1)
  await mark(0).hover()
  await outline.getByRole('button', { name: '收藏此轮' }).click()
  await page.getByRole('button', { name: '一键到底' }).click()
  await expectRowOnScreen('a479')
  await outline.getByRole('button', { name: '只看收藏' }).click()
  await mark(0).click()
  await expectRowOnScreen('a0')
  await outline.getByRole('button', { name: '只看收藏' }).click()
  await app.evaluate(({ BrowserWindow }, projectPath) => {
    BrowserWindow.getAllWindows()[0].webContents.send('conversations:remoteUser', {
      projectPath, surface: 'workspace', record: { conversationId: 'workspace', generation: 0, sequence: 481,
        eventId: 'qa-new-user', kind: 'user', turnId: 'qa-live-turn', time: new Date().toISOString(), payload: { prompt: 'LIVE_QUESTION_480' } }
    })
  }, projectA)
  await marks.evaluate(el => { el.scrollTop = el.scrollHeight })
  await outline.getByRole('button', { name: '定位：LIVE_QUESTION_480' }).waitFor()
  assert.equal(await body.getAttribute('data-history-window-start'), '0')
  await marks.evaluate(el => { el.scrollTop = 206 * 19 })
  await mark(412).click()
  await expectRowOnScreen('a412')
  assert.equal(await body.getAttribute('data-history-window-start'), '380')
  await page.waitForFunction(() => document.querySelector('.outline-marks [aria-current="true"]')?.getAttribute('aria-label') === '定位：PROJECT_A_PARENT_412')
  await page.getByRole('button', { name: '一键到底' }).click()
  await expectRowOnScreen('a479')
  // Last click wins even if the earlier read completes later.
  await marks.evaluate(el => { el.scrollTop = 60 * 19 })
  await mark(120).waitFor()
  await app.evaluate(() => { globalThis.delayAfter = 120; globalThis.failAfter = 122 })
  await mark(120).click()
  await mark(122).click()
  const retry = body.getByRole('button', { name: '重试', exact: true })
  await retry.click()
  await expectRowOnScreen('a122')
  await app.evaluate(() => { globalThis.releaseDelay() })
  await delay(300)
  assert.equal(await body.getAttribute('data-history-window-start'), '122')
  await page.getByRole('button', { name: '一键到底' }).click()
  await expectRowOnScreen('a479')

  await showProject(projectB, 'workspace')
  await otherProject.waitFor()
  await app.evaluate(() => { globalThis.historyReads.length = 0 })
  await showProject(projectA, 'ws-branch')
  await branch.waitFor()
  assert.deepEqual(await app.evaluate(() => globalThis.historyReads), [[projectA, 'ws-branch']])
  await app.evaluate(({ BrowserWindow }, projectPath) => {
    const target = BrowserWindow.getAllWindows()[0].webContents
    const output = (conversationId, content) => ({
      projectPath, conversationId, kind: 'answer', content, time: new Date().toISOString(), turnId: 'turn-' + conversationId
    })
    target.send('ai:output', output('workspace', 'BACKGROUND_PARENT_REPLY'))
    target.send('ai:output', output('ws-branch', 'FOREGROUND_BRANCH_REPLY'))
  }, projectA)
  await page.getByText('FOREGROUND_BRANCH_REPLY', { exact: true }).waitFor()
  assert.equal(await page.getByText('BACKGROUND_PARENT_REPLY', { exact: true }).count(), 0)
  const snapshot = path.join(projectA, '.modmind', 'conversations-v2', 'ws-branch.json')
  const deadline = Date.now() + 10000
  let savedRows = []
  while (Date.now() < deadline) {
    const raw = await readFile(snapshot, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    if (raw) savedRows = JSON.parse(raw).view.timeline.map(row => row.content)
    if (savedRows.includes('FOREGROUND_BRANCH_REPLY')) break
    await delay(50)
  }
  assert.equal(await parent.count(), 0)
  assert.equal(await otherProject.count(), 0)
  assert.deepEqual(savedRows, ['PROJECT_A_BRANCH_ONLY', 'FOREGROUND_BRANCH_REPLY'])

  await showProject(projectA, 'workspace')
  await parent.waitFor()
  await showProject(projectA, 'ws-branch')
  await branch.waitFor()
  assert.equal(await parent.count(), 0)
  assert.deepEqual(errors, [])
  console.log('PASS 240-turn outline, live updates, bookmarks, retry, rapid jumps and project/thread isolation at 1080×680')
} finally {
  await app.close()
}
