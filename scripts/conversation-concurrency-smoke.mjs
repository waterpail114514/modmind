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
const { executable, audit } = await createDeveloperAgent(fixture, { conversationProbe: true })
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
async function begin(project, name, write = false, surface = 'workspace') {
  const id = 'ws-qa-' + name.toLowerCase()
  await page.evaluate(async ({ project, name, id, write, surface }) => {
    const api = window.modmind
    const doc = await api.conversations.create(project, { id, surface, title: name })
    window.__qaJobs ??= {}
    window.__qaJobs[name] = { state: 'pending' }
    void api.ai.createCode('CONCURRENCY_' + name, 'test-' + name, 'codex', 'standard', {
      projectPath: project, conversationId: id, generation: doc.generation, turnId: 'turn-' + name, sessionScope: surface + '/' + id, surface,
      workbenchPhase: write || surface === 'inspiration' ? undefined : 'discussion'
    }).then(value => window.__qaJobs[name] = { state: 'done', value: value.finalResponse }, error => window.__qaJobs[name] = { state: 'error', error: String(error) })
  }, { project, id, name, write, surface })
  return id
}
const release = name => fs.writeFile(path.join(fixture, 'CONCURRENCY_' + name + '.release'), '')
const started = async name => {
  const data = await fs.readFile(audit, 'utf8').catch(() => '')
  return data.includes('"marker":"CONCURRENCY_' + name + '"')
}
const snapshot = project => page.evaluate(p => window.modmind.ai.getProjectTaskState(p), project)
const jobs = () => page.evaluate(() => window.__qaJobs)
try {
  await start()
  await page.evaluate(() => localStorage.setItem('modmind-onboarding:v1', JSON.stringify({version:1,status:'skipped',phase:'experience',fieldIndex:0})))
  await page.reload()
  await page.evaluate(async ({ executable, path }) => {
    await window.modmind.settings.saveAgent({ codingBackend: 'codex', smartWorkflow: false, allowAutomaticFeatureInstall: false, externalAgents: { codex: { mode: 'local', executable, model: 'test-model' } } })
    await window.modmind.project.openRecent(path)
  }, { executable, path: projects[0] })
  const [a, b] = projects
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
  await page.getByRole('tab', { name: '工作', exact: true }).click()
  console.log('PASS inspiration draft and active turn survive Home → Recent Project')
  await checkSidebar(app,page,projects,work,waitFor)
  const composer = page.getByRole('textbox', {name:'发送给 AI 的消息'})
  const createDiscussion = async name => {
    const previous = await page.locator('.thread-row[aria-current=true]').getAttribute('data-thread').catch(()=>null)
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
  await waitFor(async () => (await snapshot(a)).runs.some(run => run.conversationId === eid && run.status === 'queued'), 'writer queued')
  await page.evaluate(({a,eid})=>window.modmind.ai.cancelCode('test-E',a,eid), {a,eid})
  assert.equal(await started('E'), false)
  await page.evaluate(a=>window.modmind.ai.cancelCode('test-D',a,'ws-qa-d'),a)
  assert.equal((await snapshot(b)).runs[0].status, 'running')
  assert.deepEqual((await snapshot(a)).runs.map(row => row.conversationId), [reader])
  await release('G')
  await page.evaluate(b=>window.modmind.ai.cancelCode('test-F',b,'ws-qa-f'),b)
  await waitFor(async () => !(await snapshot(a)).runs.length && !(await snapshot(b)).runs.length, 'stops settled')
  console.log('PASS cross-project native writers alongside a same-project reader')
  console.log('PASS same-project readers, cross-project reader, targeted archive, writer queue cancellation')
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
} catch (error) {
  if (page && !page.isClosed()) {
    console.error('Task results',JSON.stringify((await jobs()) ?? {}).slice(0,1600))
    await page.screenshot({path:path.join(work,'failure.png')}).catch(()=>{})
    console.error('Visible controls', (await page.locator('body').innerText()).slice(-1400))
  }
  throw error
} finally { if (app) await app.close().catch(()=>{}) }
