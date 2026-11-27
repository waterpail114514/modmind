import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { _electron as electron } from 'playwright'

const root = path.resolve(import.meta.dirname, '..')
async function verifyQueue(output, app) {
  const { build } = await import('esbuild')
  const module = path.resolve(root, 'src/renderer/src/components/WorkbenchFollowups.tsx')
  const { outputFiles } = await build({ bundle: true, write: false, platform: 'browser',
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: root, loader: 'tsx', contents: `
      import React,{useState} from 'react'
      import {createRoot} from 'react-dom/client'
      import {useWorkbenchFollowups} from ${JSON.stringify(module)}
      window.scope='one'
      window.ready=false
      window.accept=false
      window.sent=[]
      function Probe(){
        const [,update]=useState(0)
        const queue=useWorkbenchFollowups(window.scope,true,window.ready,true,async (turn,accept)=>{
          window.sent.push(turn)
          if(!window.accept) throw Error('start failed')
          accept()
        })
        window.driver={queue,refresh:()=>update(n=>n+1)}
        return <div>{queue.entries.map(item=><p key={item.id}>{item.text}</p>)}</div>
      }
      createRoot(document.getElementById('root')).render(<Probe/>)
    ` } })
  await writeFile(path.join(output,'queue.js'), outputFiles[0].contents)
  const html = path.join(output,'queue.html')
  await writeFile(html, '<div id="root"></div><script src="queue.js"></script>')
  const nextWindow = app.waitForEvent('window')
  await app.evaluate(({BrowserWindow}, html) => {
    const window = new BrowserWindow({show:false, webPreferences:{backgroundThrottling:false}})
    void window.loadFile(html)
  }, html)
  const view = await nextWindow
  const ready = () => view.waitForFunction(() => Boolean(window.driver))
  await ready()
  await view.evaluate(() => {
    window.driver.queue.enqueue('先改配方', [{id:'ref',name:'原图.png',path:'gallery/reference.png',size:123,isImage:true}])
    window.driver.queue.enqueue('保留说明', [])
  })
  await view.waitForFunction(() => window.driver.queue.entries.length === 2)
  await view.reload()
  await ready()
  await view.evaluate(() => { window.scope='other'; window.ready=true; window.driver.refresh() })
  await view.waitForFunction(() => window.driver.queue.entries.length === 0)
  assert.deepEqual(await view.evaluate(() => window.sent), [])
  await view.evaluate(() => { window.scope='one'; window.driver.refresh() })
  await view.waitForFunction(() => window.sent.length === 1)
  assert.equal(await view.evaluate(() => window.driver.queue.entries.length),2)
  await view.evaluate(() => { window.accept=true; window.driver.queue.retry() })
  await view.waitForFunction(() => window.driver.queue.entries.length === 0)
  const turns = await view.evaluate(() => window.sent)
  assert.deepEqual(turns.map(item => item.text), ['先改配方','先改配方','保留说明'])
  assert.equal(turns[0].id, turns[1].id)
  assert.equal(turns[1].attachments[0].name, '原图.png')
}

const output = path.join(root, 'test-results', 'smart-workflow', String(Date.now()))
const profile = path.join(output, 'profile')
const documents = path.join(output, 'documents')
await Promise.all([mkdir(profile, { recursive: true }), mkdir(documents, { recursive: true })])
const bootstrap = path.join(output, 'app.cjs')
await writeFile(bootstrap, `const {app}=require('electron');app.setName('modmind-workflow-smoke');app.setPath('userData',${JSON.stringify(profile)});app.setPath('documents',${JSON.stringify(documents)});app.setAppPath(${JSON.stringify(root)});require(${JSON.stringify(path.join(root,'out/main/index.js'))})`)
const env = { ...process.env, CODEX_HOME: path.join(output,'native') }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
const app = await electron.launch({ args: [bootstrap, '--user-data-dir='+profile], cwd: root, env })
try {
  await app.firstWindow()
  let page
  for (let i=0;i<100 && !page;i++) {
    page = app.windows().find(p => p.url().includes('/renderer/index.html'))
    if (!page) await new Promise(resolve => setTimeout(resolve,100))
  }
  assert.ok(page)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await app.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(w => { w.hide(); w.webContents.setBackgroundThrottling(false) }))
  await page.setViewportSize({ width:1080, height:680 })
  const prefs = () => page.evaluate(() => window.modmind.settings.getAgent())
  const expectStored = async (key,value) => {
    for (let i=0;i<50;i++) {
      if ((await prefs())[key] === value) return
      await new Promise(resolve => setTimeout(resolve,100))
    }
    assert.equal((await prefs())[key],value)
  }
  assert.equal(JSON.parse(await readFile(path.join(profile,'settings.json'),'utf8')).workbenchModelMode, 'managed')
  assert.equal((await prefs()).smartWorkflow, true)
  assert.equal((await prefs()).workbenchModelMode, 'managed')
  const composer = page.locator('.agent-composer .composer-ai-pill')
  const dialog = page.getByRole('dialog',{name:'模型与思考强度'})
  const tier = (parent,name) => parent.getByRole('button',{name:'切换到 ModMind-GPT-'+name,exact:true})
  await composer.click()
  await tier(dialog,'快速').press('Enter')
  await expectStored('workbenchTier','quick')
  // Only the provider catalog and line activation are simulated. Both selectors and settings storage are production code.
  await app.evaluate(({ipcMain}) => {
    const models = ['gpt-6.2-sol','gpt-6.1-sol','gemini-4-carbon','deepseek-v4.1-flash','gemini-4-hydrogen','gpt-6.2-astra'].map(id => ({id,available:true,modelEvidence:'verified',routeCurrent:true,account:'secondary',group:'74',billing:'quota'}))
    models.push({...models[3],account:'trial:free',group:null,billing:'free'})
    let defaults = { ...models[0],model:models[0].id,account:'ls',group:'100086',reasoningLevel:'auto',fastMode:false }
    let workspace
    let refuse = true
    const catalog = () => ({protocolVersion:2,connected:true,canSwitch:true,models,currentModel:defaults.model,billing:'quota',stale:false,selectionRequired:defaults.account==='ls',providers:[{account:'secondary',label:'已连接供应商',kind:'paid'}],bindings:{workspace}})
    const handle = (name,fn) => { ipcMain.removeHandler(name); ipcMain.handle(name,fn) }
    handle('device:getState',()=>({status:'connected',configured:true,username:'catalog-test',siteUrl:'https://fixture.invalid',billing:'quota'}))
    handle('device:getAiPreferences',()=>defaults)
    handle('device:getModelCatalog',catalog)
    handle('device:selectModel',(_event,model,selection)=>{
      if(refuse){refuse=false;return {status:'failed',message:'测试线路不可用',catalog:catalog()}}
      const next={model,account:selection.account,group:selection.group,billing:'quota',reasoningLevel:'auto'}
      if(selection.scope==='workspace') workspace=next
      else {defaults={...defaults,...next};workspace=undefined}
      return {status:'ok',catalog:catalog(),...(selection.scope==='workspace'?{selection:next}:{preferences:defaults})}
    })
  })
  await page.reload()
  await composer.click()
  const expectedManual = ['gpt-6.2-astra','gemini-4-hydrogen','gpt-6.2-sol','deepseek-v4.1-flash']
  const listedModels = parent => parent.locator('[data-model-id]').evaluateAll(rows => rows.map(row => row.dataset.modelId))
  await dialog.locator('[data-model-id="gpt-6.2-astra"]').waitFor()
  assert.deepEqual(await listedModels(dialog),expectedManual)
  assert.equal(await dialog.locator('[data-model-id="deepseek-v4.1-flash"] [aria-label="免费版"]').count(),1)
  const astra = dialog.locator('[data-model-id="gpt-6.2-astra"] .model-catalog-title')
  await astra.click()
  await dialog.locator('.model-catalog-error').waitFor()
  assert.equal((await prefs()).workbenchModelMode,'managed')
  await page.screenshot({ path:path.join(output,'composer-error.png') })
  await tier(dialog,'均衡').click()
  await expectStored('workbenchTier','balanced')
  await composer.click()
  assert.deepEqual(await dialog.locator('[data-workbench-tier] .model-catalog-title strong').allTextContents(),['ModMind-GPT-快速','ModMind-GPT-均衡','ModMind-GPT-精工'])
  assert.equal(await dialog.locator('[data-workbench-tier] .model-catalog-description').count(),3)
  assert.equal(await dialog.locator('.model-catalog-error').count(),0)
  await page.screenshot({ path:path.join(output,'composer.png') })
  await astra.click()
  await expectStored('workbenchModelMode','manual')
  await dialog.waitFor({state:'hidden'})
  const skip = page.getByRole('button',{name:'直接进入工作台'})
  await skip.waitFor({state:'visible',timeout:3500}).then(() => skip.click(), () => {})
  await page.getByRole('button',{name:'设置',exact:true}).click()
  await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'AI 与图像',exact:true}).click()
  const settings = page.locator('#settings-ai')
  const toggle = settings.getByRole('switch',{name:'智能工作流'})
  assert.equal(await settings.getByLabel('工作台模型调度').count(),0)
  await settings.locator('.quota-model-current').filter({hasText:/astra/i}).waitFor()
  await settings.getByText('请重新选择模型',{exact:true}).waitFor()
  assert.deepEqual(await settings.locator('.model-catalog-item').evaluateAll(rows => rows.slice(0,3).map(row=>row.dataset.workbenchTier)),['quick','balanced','craft'])
  assert.deepEqual(await listedModels(settings),expectedManual)
  await settings.getByRole('button',{name:'Gemini',exact:true}).click()
  assert.ok((await listedModels(settings)).includes('gemini-4-carbon'))
  await settings.getByRole('button',{name:'推荐',exact:true}).click()
  assert.match(await settings.locator('[data-model-id="gpt-6.2-astra"] .model-catalog-description').innerText(),/复杂推理/)
  await tier(settings,'均衡').click()
  await expectStored('workbenchModelMode','managed')
  assert.equal(await settings.getByText('请重新选择模型',{exact:true}).count(),0)
  assert.equal(await toggle.isChecked(),true)
  await page.screenshot({path:path.join(output,'settings-default.png')})
  await tier(settings,'快速').click()
  await expectStored('workbenchTier','quick')
  await toggle.focus(); await toggle.press('Space')
  await expectStored('smartWorkflow',false)
  await settings.locator('[data-model-id="gpt-6.2-sol"] .quota-model-switch').click()
  await expectStored('workbenchModelMode','manual')
  assert.equal((await prefs()).workbenchTier, 'quick')
  await settings.getByRole('searchbox',{name:'搜索模型'}).fill('modmind-gpt-精工')
  assert.equal(await tier(settings,'均衡').count(),0)
  await tier(settings,'精工').click()
  await settings.getByRole('searchbox',{name:'搜索模型'}).fill('')
  await expectStored('workbenchTier','craft')
  for (const darkMode of [false,true]) {
    await page.evaluate(darkMode => window.modmind.settings.saveAgent({darkMode}),darkMode)
    await page.reload()
    if (!await toggle.isVisible()) {
      await page.getByRole('button',{name:'设置',exact:true}).click()
      await page.getByRole('navigation',{name:'设置分类'}).getByRole('button',{name:'AI 与图像',exact:true}).click()
    }
    await toggle.waitFor()
    assert.equal(await toggle.isChecked(),false)
    assert.equal(await tier(settings,'精工').getAttribute('aria-current'),'true')
    await tier(settings,'精工').scrollIntoViewIfNeeded()
    assert.ok(await page.locator('.main-content').evaluate(n => n.scrollWidth <= n.clientWidth+1))
    await page.screenshot({path:path.join(output, darkMode ? 'settings-dark.png':'settings-light.png')})
  }
  const stored = JSON.parse(await readFile(path.join(profile,'settings.json'),'utf8'))
  assert.equal(stored.workbenchModelMode,'managed')
  assert.equal(stored.smartWorkflow,false)
  if (await expert.locator('input').isChecked()) await expert.click()
  await composer.waitFor()
  assert.match(await composer.innerText(), /ModMind-GPT-精工/)
  await composer.click()
  assert.equal(await tier(dialog,'精工').getAttribute('aria-current'),'true')
  await page.keyboard.press('Escape')
  await app.evaluate(({ipcMain}) => {
    const sent=globalThis.workbenchSmokeSend={legacyPrepareCalls:0,requests:[]}
    ipcMain.removeHandler('beginner-codex:prepare')
    ipcMain.handle('beginner-codex:prepare',()=>{ sent.legacyPrepareCalls++; throw new Error('旧供应商不可用，请重新选择') })
    ipcMain.removeHandler('ai:createCode')
    ipcMain.handle('ai:createCode',(_event,_prompt,_session,backend,_profile,options)=>{
      sent.requests.push({backend,options})
      return {summary:'',tasks:[],files:[],tests:[],warnings:[],changedFiles:[],intent:'informational'}
    })
  })
  const input = page.getByRole('textbox',{name:'创作需求'}).or(page.getByRole('textbox',{name:'发送给 AI 的消息'}))
  await input.fill('把已有配方的产量改成 4')
  await input.press('Enter')
  await page.getByText('AI 已完成回答，项目未发生修改',{exact:true}).waitFor()
  const sent=await app.evaluate(()=>globalThis.workbenchSmokeSend)
  assert.equal(sent.legacyPrepareCalls,0)
  assert.equal(sent.requests.length,1)
  assert.equal(sent.requests[0].backend,'quota')
  assert.equal(sent.requests[0].options.routingRequest,'把已有配方的产量改成 4')
  assert.equal(sent.requests[0].options.modelSelection,undefined)
  assert.deepEqual(errors,[])
  await verifyQueue(output, app)
  console.log('Desktop tier selection with a stale binding, managed send, keyboard navigation, persistence, followup replay with attachments and narrow light/dark views passed.', output)
} finally { await app.close() }
