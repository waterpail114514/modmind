import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { _electron as electron } from 'playwright'
import { setTimeout as delay } from 'node:timers/promises'
import { checkSidebar } from './sidebar-prototype-smoke.mjs'
import { createDeveloperAgent } from './developer-agent-fixture.mjs'

const root = path.resolve(import.meta.dirname, '..')
const work = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-conversation-qa-'))
const profile = path.join(work, 'profile')
const fixture = path.join(work, 'agent')
const { executable, audit } = await createDeveloperAgent(fixture, { conversationProbe: true, editMarkers: ['D', 'E', 'H', 'I'] })
const projects = [path.join(work, 'project-a'), path.join(work, 'project-b')]
const bootstrap = path.join(work, 'bootstrap.cjs')
await fs.mkdir(profile, { recursive: true })
for (const project of projects) {
  await fs.mkdir(path.join(project, 'src/main/resources'), { recursive: true })
  await fs.writeFile(path.join(project, 'modmind.project.json'), JSON.stringify({ name: path.basename(project), namespace: 'qa', kind: 'mod', studioId: 'minecraft-mod', loader: 'fabric', minecraftVersion: '1.21.1', path: project, createdAt: new Date().toISOString(), projectVersion: '1.1.3' }))
  await fs.writeFile(path.join(project, 'src/main/resources/fabric.mod.json'), JSON.stringify({ schemaVersion: 1, id: 'qa', version: '1', name: 'QA' }))
}
await fs.writeFile(bootstrap, `const {app}=require('electron');app.setName('modmind-conversation-qa');app.setPath('userData',${JSON.stringify(profile)});for(const name of ['desktop','documents','downloads']) app.setPath(name,app.getPath('userData')); app.setAppPath(${JSON.stringify(root)});require(${JSON.stringify(path.join(root,'out/main/index.js'))});`)
const env = { ...process.env, MODMIND_UI_QA_OFFSCREEN: '1', CODEX_HOME: path.join(work, 'codex-home') }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
let app, page
console.log('QA directory', work)
async function start() {
  app = await electron.launch({ args: [bootstrap, '--disable-lcd-text', '--user-data-dir=' + profile], cwd: root, env })
  page = await app.firstWindow()
  page.on('pageerror', error => console.error('renderer', error.message))
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => Boolean(window.modmind?.ai))
}
async function waitFor(check, label, ms = 60000) {
  const deadline = Date.now() + ms
  while (!await check()) { if (Date.now() >= deadline) throw Error('Timed out: ' + label); await delay(120) }
}
async function begin(project, name, write = false, surface = 'workspace', id = 'ws-qa-' + name.toLowerCase(), turnId = 'turn-' + name) {
  await page.evaluate(async ({ project, name, id, write, surface, turnId }) => {
    const api = window.modmind
    const doc = await api.conversations.read(project, id) ?? await api.conversations.create(project, { id, surface, title: name })
    window.__qaJobs ??= {}
    window.__qaJobs[name] = { state: 'pending' }
    void api.ai.createCode('CONCURRENCY_' + name, 'test-' + name, 'codex', 'standard', {
      projectPath: project, conversationId: id, generation: doc.generation, turnId, sessionScope: surface + '/' + id, surface,
      workbenchPhase: write || surface === 'inspiration' ? undefined : 'discussion'
    }).then(value => window.__qaJobs[name] = { state: 'done', value: value.finalResponse }, error => window.__qaJobs[name] = { state: 'error', error: String(error) })
  }, { project, id, name, write, surface, turnId })
  return id
}
const release = name => fs.writeFile(path.join(fixture, 'CONCURRENCY_' + name + '.release'), '')
const started = async name => {
  const data = await fs.readFile(audit, 'utf8').catch(() => '')
  return data.includes('"marker":"CONCURRENCY_' + name + '"')
}
const snapshot = project => page.evaluate(p => window.modmind.ai.getProjectTaskState(p), project)
const jobs = () => page.evaluate(() => window.__qaJobs)
async function checkRecoveryStop(project) {
  const id = 'ws-qa-recovery-stop', taskId = 'qa-stop', snapshotId = 'snapshot-qa-stop'
  const data = path.join(project, '.modmind')
  const saved = path.join(data, 'snapshots', snapshotId)
  const marker = 'src/main/resources/in-progress.txt'
  const createdAt = new Date().toISOString()
  await fs.mkdir(path.join(saved, 'files', 'src/main/resources'), { recursive: true })
  await fs.mkdir(path.join(data, 'active-ai-tasks'), { recursive: true })
  await fs.writeFile(path.join(project, marker), 'partial edit')
  await fs.writeFile(path.join(saved, 'files', marker), 'original')
  await fs.writeFile(path.join(saved, 'snapshot.json'), JSON.stringify({ id: snapshotId, taskId, label: 'stop', createdAt, fileCount: 1 }))
  const checkpoint = path.join(data, 'active-ai-tasks', createHash('sha256').update(taskId).digest('hex') + '.json')
  await fs.writeFile(checkpoint, JSON.stringify({ prompt: 'CONCURRENCY_STOP', projectPath: project, taskId, snapshotId,
    conversationId: id, sessionScope: 'workspace/' + id, backend: 'codex', startedAt: createdAt, lifecycle: 'running', changedFiles: [marker], state: { todo: [] } }))
  await page.evaluate(async ({ project, id }) => {
    await window.modmind.conversations.create(project, { id, surface: 'workspace', title: '停止恢复验证' })
    localStorage.setItem('modmind-selected-chat:' + project, id)
  }, { project, id })
  // Hold one file in the isolated fixture so Stop always lands during recovery preparation.
  await app.evaluate((_electron, target) => {
    const fs = process.getBuiltinModule('fs/promises'), read = fs.readFile
    let release
    const held = new Promise(resolve => { release = resolve })
    globalThis.__qaRecoveryReads = 0
    fs.readFile = async function (file, ...args) {
      if (file === target) { globalThis.__qaRecoveryReads++; await held }
      return read.call(this, file, ...args)
    }
    globalThis.__qaReleaseRecovery = () => { fs.readFile = read; release() }
  }, path.join(saved, 'files', marker))
  try {
    await page.reload()
    await page.locator('.tool-rail').getByRole('button', { name: '对话', exact: true }).click()
    await page.getByRole('tab', { name: '工作', exact: true }).click()
    await page.locator('.thread-row[data-thread="' + id + '"]').click()
    const stop = page.getByRole('button', { name: '停止任务', exact: true })
    const resume = page.getByRole('button', { name: '继续未完成的任务', exact: true })
    const recovery = () => page.evaluate(({ project, id }) => window.modmind.ai.getRecovery(project, id), { project, id })
    await waitFor(() => app.evaluate(() => globalThis.__qaRecoveryReads > 0), 'automatic recovery preparing')
    await stop.click()
    await resume.waitFor()
    assert.equal((await recovery()).lifecycle, 'paused')
    const request = { snapshotId, contextRevision: 0, automatic: true, requestId: 'late-automatic' }
    await assert.rejects(page.evaluate(({ project, id, request }) => window.modmind.ai.resumeRecovery(project, id, undefined, undefined, request), { project, id, request }), /恢复状态已变更/)
    await page.reload()
    await resume.waitFor()
    assert.equal((await recovery()).retry.category, 'cancelled')
    await resume.click()
    await waitFor(() => app.evaluate(() => globalThis.__qaRecoveryReads === 2), 'manual recovery preparing')
    await stop.click()
    await resume.waitFor()
    assert.equal((await recovery()).lifecycle, 'paused')
    assert.equal((await snapshot(project)).runs.length, 0)
    assert.equal(await fs.readFile(path.join(project, marker), 'utf8'), 'partial edit')
    const retrying = JSON.parse(await fs.readFile(checkpoint, 'utf8'))
    retrying.lifecycle = 'waiting_retry'
    retrying.recovery = { category: 'connection', attempt: 1, message: '重试', nextAttemptAt: new Date(Date.now() + 60_000).toISOString() }
    await fs.writeFile(checkpoint, JSON.stringify(retrying))
    const immediate = await page.evaluate(async ({ project, id, request }) => {
      const ai = window.modmind.ai
      const attempt = ai.resumeRecovery(project, id, undefined, undefined, request).then(() => 'completed', () => 'stopped')
      const duplicate = ai.resumeRecovery(project, id, undefined, undefined, { ...request, requestId: 'duplicate-retry' }).then(() => '', error => String(error))
      const stop = await ai.cancelCode(request.requestId, project, id)
      return { outcome: await attempt, status: stop.status, duplicate: await duplicate }
    }, { project, id, request: { ...request, requestId: 'stop-during-admission' } })
    assert.equal(immediate.outcome, 'stopped')
    assert.equal(immediate.status, 'stopped')
    assert.match(immediate.duplicate, /恢复状态已变更/)
    assert.equal((await recovery()).lifecycle, 'paused')
  } finally { await app.evaluate(() => globalThis.__qaReleaseRecovery()) }
  await page.getByRole('button', { name: '继续未完成的任务', exact: true }).click()
  await waitFor(() => started('STOP'), 'explicitly resumed agent started')
  await release('STOP')
  await waitFor(async () => !(await snapshot(project)).runs.some(run => run.conversationId === id), 'manual recovery completed')
  assert.equal((await page.evaluate(({ project, id }) => window.modmind.ai.getRecovery(project, id), { project, id })).pending, false)
  console.log('PASS automatic recovery, Stop during preparation, stale retry, reload, repeated Stop, immediate cancellation and manual completion')
}

async function runChecks() {
  await start()
  await page.evaluate(() => localStorage.setItem('modmind-onboarding:v1', JSON.stringify({version:1,status:'skipped',phase:'experience',fieldIndex:0})))
  await page.reload()
  const conversationsOnly = process.argv.includes('--conversations-only')
  const recoveryOnly = process.argv.includes('--recovery-stop-only')
  await page.evaluate(async ({ executable, projects, recoveryOnly }) => {
    await window.modmind.settings.saveAgent({ codingBackend: 'codex', smartWorkflow: false, allowAutomaticFeatureInstall: false, externalAgents: { codex: { mode: 'local', executable, model: 'test-model' } } })
    if (!recoveryOnly) await window.modmind.project.openRecent(projects[1])
    await window.modmind.project.openRecent(projects[0])
  }, { executable, projects, recoveryOnly })
  const [a, b] = projects
  if (recoveryOnly) return checkRecoveryStop(a)
  await page.reload()
  const toolbar = page.locator('.tool-rail')
  await toolbar.getByRole('button', { name: '对话', exact: true }).click()
  await page.getByRole('tab', { name: '灵感', exact: true }).click()
  const inspiration = page.getByRole('textbox', { name: '灵感提问' })
  const inspirationHome = toolbar.getByRole('button', { name: '主页', exact: true })
  const recent = page.locator('.recent-project-main').filter({ hasText: path.basename(a) })
  await inspiration.fill('导航往返草稿')
  await inspirationHome.click()
  await recent.click()
  assert.equal(await inspiration.inputValue(), '导航往返草稿')
  await inspiration.fill('CONCURRENCY_NAV')
  await inspiration.press('Enter')
  await waitFor(() => started('NAV'), 'inspiration started')
  await inspirationHome.click()
  await recent.click()
  await inspiration.waitFor()
  assert.equal((await snapshot(a)).runs.length, 1)
  await release('NAV')
  await waitFor(async () => !(await snapshot(a)).runs.length, 'inspiration completed')
  await page.getByText('完成 CONCURRENCY_NAV', { exact: true }).waitFor()
  assert.equal(await page.getByText(/上次灵感回答在完成前中断/).count(), 0)
  console.log('PASS inspiration draft and active turn survive Home → Recent Project')
  await inspiration.fill('项目 A 的灵感草稿')
  await inspirationHome.click()
  await page.locator('.recent-project-main').filter({ hasText: path.basename(b) }).click()
  await page.waitForFunction(async name => {
    const project = await window.modmind.project.current()
    const main = document.querySelector('main.main-content')
    return project?.name === name && main?.getAttribute('data-view') === 'workspace' && !main.hidden
  }, path.basename(b))
  const workspaceTab = page.getByRole('tab', { name: '工作', exact: true })
  await workspaceTab.click()
  await page.getByRole('textbox', { name: '发送给 AI 的消息' }).waitFor()
  await inspirationHome.click()
  await recent.click()
  await inspiration.waitFor()
  assert.equal(await inspiration.inputValue(), '项目 A 的灵感草稿')
  await inspiration.fill('')
  console.log('PASS Recent Project restores the chat surface for each project')
  await workspaceTab.click()
  if (!conversationsOnly) await checkSidebar(app, page, projects, work, waitFor)
  const composer = page.getByRole('textbox', {name:'发送给 AI 的消息'})
  const createDiscussion = async name => {
    const previous = await page.locator('.thread-row[aria-current=true]').evaluateAll(rows => rows[0]?.getAttribute('data-thread') ?? null)
    await toolbar.getByRole('button', {name:'对话',exact:true}).click({button:'right'})
    await page.getByRole('menuitem',{name:'新建只读讨论'}).click()
    await page.waitForFunction(previous=>{
      const id=document.querySelector('.thread-row[aria-current=true]')?.getAttribute('data-thread')
      return id && id!==previous && document.querySelector('.agent-conversation-title')?.textContent.includes('新的对话') && !document.querySelector('.agent-composer textarea')?.disabled
    },previous)
    await composer.fill('CONCURRENCY_' + name)
    await page.getByRole('button',{name:'发送',exact:true}).click()
    await waitFor(() => started(name), 'composer native ' + name)
  }
  await createDiscussion('UI1')
  const uiOne = (await snapshot(a)).runs[0].conversationId
  await createDiscussion('UI2')
  assert.equal((await snapshot(a)).runs.length,2)
  await page.getByRole('button',{name:'停止任务',exact:true}).click()
  await waitFor(async () => (await snapshot(a)).runs.length === 1, 'composer cancel targeted')
  assert.equal((await snapshot(a)).runs[0].conversationId,uiOne)
  await release('UI1')
  await waitFor(async () => !(await snapshot(a)).runs.length, 'background composer finished')
  console.log('PASS two normal composers and target-only Stop')
  const sourceThread = page.locator('.thread-row[data-thread=' + JSON.stringify(uiOne) + ']')
  await sourceThread.click()
  const originalMessage = page.locator('article.agent-message-row.user').filter({ has: page.getByText('CONCURRENCY_UI1', { exact: true }) })
  await originalMessage.hover()
  await originalMessage.getByRole('button', { name: '编辑并重新发送', exact: true }).click()
  await page.getByRole('button', { name: '继续编辑', exact: true }).click()
  assert.equal(await composer.inputValue(), 'CONCURRENCY_UI1')
  await composer.fill('CONCURRENCY_EDIT')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  await waitFor(() => started('EDIT'), 'edited turn starts in the fork')
  const edited = (await snapshot(a)).runs[0]
  assert.notEqual(edited.conversationId, uiOne)
  const fork = await page.evaluate(({ a, id }) => window.modmind.conversations.read(a, id), { a, id: edited.conversationId })
  assert.equal(fork.parent.conversationId, uiOne)
  await release('EDIT')
  await waitFor(async () => !(await snapshot(a)).runs.length, 'edited turn completed')
  await page.getByText('完成 CONCURRENCY_EDIT', { exact: true }).waitFor()
  const parent = await page.evaluate(({ a, id }) => window.modmind.conversations.historyPage(a, id), { a, id: uiOne })
  assert.ok(parent.items.some(item => item.kind === 'user' && item.content === 'CONCURRENCY_UI1'))
  assert.ok(parent.items.every(item => item.content !== 'CONCURRENCY_EDIT'))
  console.log('PASS editing starts a new branch and keeps its parent history')
  const aid = await begin(a, 'A'), bid = await begin(a, 'B')
  await waitFor(async () => await started('A') && await started('B'), 'two native attempts in one project')
  assert.equal((await snapshot(a)).runs.length, 2)
  await begin(b, 'C', false, 'inspiration')
  await waitFor(() => started('C'), 'second project')
  const panel = page.locator('#workbench-panel')
  const focusRunning = async (project, conversationId) => {
    const group = panel.locator('section[data-project-path=' + JSON.stringify(project) + ']')
    const row = group.locator('[data-thread=' + JSON.stringify(conversationId) + ']')
    await row.click()
    await waitFor(async () => (await row.getAttribute('aria-current')) === 'true'
      && await page.evaluate(async p => (await window.modmind.project.current())?.path === p, project), 'focus running ' + conversationId)
  }
  await focusRunning(a, aid)
  await panel.getByRole('tab', { name: '灵感', exact: true }).click()
  await focusRunning(b, 'ws-qa-c')
  await panel.getByRole('tab', { name: '工作', exact: true }).click()
  await focusRunning(a, aid)
  assert.equal((await snapshot(a)).runs.length, 2)
  assert.equal((await snapshot(b)).runs.length, 1)
  const summary = await page.evaluate(({a,bid})=>window.modmind.conversations.archive(a, bid, true), {a,bid})
  assert.ok(summary.archived)
  assert.deepEqual((await snapshot(a)).runs.map(run => run.conversationId), [aid])
  assert.equal((await snapshot(b)).runs.length, 1)
  const queued = 'queued-00000000-0000-4000-8000-000000000001'
  await page.evaluate(async ({a,aid,queued}) => {
    const doc = await window.modmind.conversations.read(a, aid)
    const add = () => window.modmind.ai.followups(a, aid, doc.generation, 'add', {id:queued,text:'CONCURRENCY_NEXT'})
    await Promise.all([add(),add()])
    const rows = await window.modmind.ai.followups(a, aid, doc.generation, 'list')
    if(rows.length !== 1) throw Error('duplicate durable queue entries')
  },{a,aid,queued})
  await Promise.all([release('A'), release('C'), release('NEXT')])
  await waitFor(() => started('NEXT'), 'background follow-up started once')
  await waitFor(async () => !(await snapshot(a)).runs.length, 'inbox drained')
  assert.equal((await fs.readFile(audit,'utf8')).split('"marker":"CONCURRENCY_NEXT"').length - 1, 1)
  await waitFor(async () => (await jobs()).A.state === 'done' && (await jobs()).C.state === 'done', 'independent answers')
  await begin(a, 'D', true)
  await waitFor(async () => (await snapshot(a)).runs.some(run => run.conversationId === 'ws-qa-d' && run.status === 'running'), 'writer')
  await begin(b, 'F', true)
  const reader = await begin(a, 'G')
  await waitFor(async () => await started('D') && await started('F') && await started('G'), 'native writers in separate projects alongside a reader')
  const eid = await begin(a, 'E', true)
  await waitFor(() => started('E'), 'second writer started alongside D')
  const scopedState = () => page.evaluate(({a,eid})=>window.modmind.ai.getProjectTaskState(a,eid), {a,eid})
  assert.deepEqual((await scopedState()).runs.map(run => run.conversationId), [eid])
  await begin(a, 'E2', true, 'workspace', eid)
  await waitFor(async () => (await scopedState()).runs.some(run => run.sessionId === 'test-E2' && run.status === 'queued'), 'next turn of E waits')
  await page.evaluate(({a,eid})=>window.modmind.ai.cancelCode('test-E2',a,eid), {a,eid})
  assert.equal(await started('E2'), false)
  await page.evaluate(({a,eid})=>window.modmind.ai.cancelCode('test-E',a,eid), {a,eid})
  assert.equal((await snapshot(a)).runs.find(run => run.conversationId === 'ws-qa-d').status, 'running')
  assert.ok(await page.evaluate(({a,eid})=>window.modmind.ai.restoreRecovery(eid,a), {a,eid}))
  const markerPath = name => path.join(a,'src/main/resources','qa-' + name + '.txt')
  await assert.rejects(fs.access(markerPath('E')), {code:'ENOENT'})
  assert.equal(await fs.readFile(markerPath('D'),'utf8'), 'D')
  await page.evaluate(a=>window.modmind.ai.cancelCode('test-D',a,'ws-qa-d'),a)
  assert.equal((await snapshot(b)).runs[0].status, 'running')
  assert.deepEqual((await snapshot(a)).runs.map(row => row.conversationId), [reader])
  await release('G')
  await page.evaluate(b=>window.modmind.ai.cancelCode('test-F',b,'ws-qa-f'),b)
  await waitFor(async () => !(await snapshot(a)).runs.length && !(await snapshot(b)).runs.length, 'stops settled')
  console.log('PASS cross-project native writers alongside a same-project reader')
  console.log('PASS same-project native writers, scoped turn queue and rollback while sibling runs')
  const owners = await Promise.all(['H', 'I'].map(name => begin(a, name, true, 'workspace', 'ws-qa-' + name, 'same-turn-id')))
  await waitFor(async () => await started('H') && await started('I'), 'writers with matching turn IDs')
  await Promise.all([release('H'), release('I')])
  await waitFor(async () => !(await snapshot(a)).runs.length, 'both writer reports saved')
  for (const [index, name] of ['H', 'I'].entries()) {
    assert.equal((await jobs())[name].state, 'done')
    const owner = owners[index]
    const reportDir = path.join(a, '.modmind', 'conversation-reports', createHash('sha256').update(owner).digest('hex'))
    const report = JSON.parse(await fs.readFile(path.join(reportDir, 'last-ai-change.json'), 'utf8'))
    assert.equal(report.conversationId, owner)
    assert.equal(report.turnId, 'same-turn-id')
    assert.deepEqual(report.files.map(file => file.path), ['src/main/resources/qa-' + name + '.txt'])
  }
  const creation = JSON.parse(await fs.readFile(path.join(a, '.modmind', 'creation', 'state.json'), 'utf8'))
  assert.equal(new Set(creation.tasks.filter(task => owners.includes(task.conversationId)).map(task => task.id)).size, 2)
  console.log('PASS same turn ID in separate chats, isolated file reports and task records')
  await toolbar.getByRole('button', { name: '对话', exact: true }).click({button:'right'})
  await page.getByRole('menuitem', { name: '新建灵感对话' }).click()
  const ideaComposer = page.getByRole('textbox', { name: '灵感提问' })
  await ideaComposer.fill('CONCURRENCY_IDEA1')
  await ideaComposer.press('Enter')
  await waitFor(() => started('IDEA1'), 'first inspiration composer')
  const firstIdea = (await snapshot(a)).runs[0].conversationId
  await page.getByRole('main').getByRole('button', { name: '新建灵感对话', exact: true }).click()
  await ideaComposer.fill('CONCURRENCY_IDEA2')
  await ideaComposer.press('Enter')
  await waitFor(() => started('IDEA2'), 'second inspiration composer')
  assert.equal((await snapshot(a)).runs.length, 2)
  await page.getByRole('button', { name: '停止任务', exact: true }).click()
  await waitFor(async () => (await snapshot(a)).runs.length === 1, 'second inspiration stopped')
  assert.equal((await snapshot(a)).runs[0].conversationId, firstIdea)
  await ideaComposer.fill('第二条灵感对话的草稿')
  await release('IDEA1')
  await waitFor(async () => !(await snapshot(a)).runs.length, 'background inspiration finished')
  assert.equal(await ideaComposer.inputValue(), '第二条灵感对话的草稿')
  console.log('PASS two inspiration composers, targeted stop and foreground draft')
  await panel.getByRole('tab', {name:'工作',exact:true}).click()
  const rail = page.locator('.tool-rail')
  const home = rail.getByRole('button',{name:'主页',exact:true})
  await home.hover()
  await page.getByRole('tooltip').filter({hasText:'主页'}).waitFor()
  await rail.getByRole('button',{name:'对话',exact:true}).click()
  const row = panel.locator('section[data-project-path=' + JSON.stringify(a) + '] .thread-row[data-thread=' + JSON.stringify(aid) + ']')
  await row.hover()
  await page.getByRole('tooltip').filter({hasText:'project-a'}).waitFor()
  await row.click({button:'right'})
  await page.getByRole('menuitem',{name:'置顶',exact:true}).click()
  await page.setViewportSize({width:1080,height:680})
  await page.screenshot({path:path.join(work,'sidebar-narrow.png')})
  const dataDir = path.join(a, '.modmind')
  for (const [owner, legacy] of [[aid, true], [reader, false]]) {
    const taskId = 'recovery-' + owner, snapshotId = 'snapshot-' + owner
    const manifest = { id: snapshotId, taskId, label: owner, fileCount: 0, createdAt: new Date().toISOString() }
    const checkpoint = { prompt: 'qa', projectPath: a, taskId, snapshotId, conversationId: owner, sessionScope: 'workspace/' + owner, startedAt: new Date().toISOString(), state: {}, lifecycle: 'paused', changedFiles: [] }
    const dir = path.join(dataDir, 'snapshots', snapshotId)
    await fs.mkdir(dir, {recursive:true})
    await fs.writeFile(path.join(dir,'snapshot.json'), JSON.stringify(manifest))
    await fs.mkdir(path.join(dataDir,'active-ai-tasks'), {recursive:true})
    const target = legacy ? path.join(dataDir,'active-ai-task.json') : path.join(dataDir,'active-ai-tasks',createHash('sha256').update(taskId).digest('hex') + '.json')
    await fs.writeFile(target, JSON.stringify(checkpoint))
  }
  await app.close()
  await start()
  const stored = await page.evaluate(p => window.modmind.conversations.list(p, undefined, true), a)
  assert.ok(stored.find(row => row.id === bid)?.archived)
  assert.ok(stored.find(row => row.id === aid)?.pinned)
  await page.evaluate(async ({a,aid,reader}) => {
    const api = window.modmind.ai
    const [one,two] = await Promise.all([api.getRecovery(a,aid), api.getRecovery(a,reader)])
    if (one.conversationId !== aid || two.conversationId !== reader || !one.pending || !two.pending) throw Error('recovery owners')
    await api.createCode('取消当前任务', 'drop-recovery', 'codex', 'standard', { projectPath:a, conversationId:aid, sessionScope:'workspace/' + aid })
    if ((await api.getRecovery(a,aid)).pending || !(await api.getRecovery(a,reader)).pending) throw Error('discard changed an unrelated recovery')
  },{a,aid,reader})
  await fs.access(path.join(dataDir, 'active-ai-task.json.migrated'))
  console.log('PASS two persisted checkpoints, legacy migration, scoped discard')
  console.log('PASS rail hover, row hover, context menu, narrow viewport, restart')
  await checkRecoveryStop(a)
}

try {
  await runChecks()
} catch (error) {
  if (page && !page.isClosed()) {
    console.error('Task results',JSON.stringify((await jobs()) ?? {}).slice(0,1600))
    await page.screenshot({path:path.join(work,'failure.png')}).catch(()=>{})
    console.error('Visible controls', (await page.locator('body').innerText()).slice(-1400))
  }
  throw error
} finally { if (app) await app.close().catch(()=>{}) }
