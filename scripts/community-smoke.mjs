import { navigateRail } from './fixtures/rail-navigation.mjs'
import { _electron as electron } from 'playwright'
import { promises as fs, createWriteStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { createHash } from 'node:crypto'
import { ZipFile } from 'yazl'
import { createRequire } from 'node:module'
import path from 'node:path'
import assert from 'node:assert/strict'
const require = createRequire(import.meta.url)
const workspace = path.resolve(import.meta.dirname, '..')
const output = path.join(workspace, 'test-results/community', String(Date.now()))
const profile = path.join(output, 'profile')
await fs.mkdir(profile, { recursive: true })
// Installed files and confirmation dialogs use the production local services.
const legacyId = 'qa-overlay'
const nativeId = 'map-editor'
async function archive(name, entries) {
  const zip = new ZipFile()
  const file = path.join(output, name)
  for (const [entry, content] of Object.entries(entries)) zip.addBuffer(Buffer.from(content), entry)
  const writing = pipeline(zip.outputStream, createWriteStream(file))
  zip.end()
  await writing
  return file
}
const legacyFile = await archive('overlay.zip', {
  'manifest.json': JSON.stringify({ theme: 'pet' }),
  'plugin.json': JSON.stringify({ id: legacyId, name: '验收桌宠', description: '面板与悬浮窗', version: '1.0.0', permissions: [],
    panel: { entry: 'index.html' }, overlay: { entry: 'index.html' } }),
  'index.html': '<p>验收面板</p>'
})
const files = { 'main.cjs': 'exports.activate=()=>({})', 'renderer.js': 'window.__modmindRegisterFeature("map-editor",{})', 'renderer.css': '' }
const nativeFile = await archive('native.zip', { ...files, 'manifest.json': JSON.stringify({
  format: 'modmind-feature', apiVersion: 2, hostVersion: '1.5.0-plugintest', id: nativeId, name: '轻量地图编辑器', version: '1.0.0',
  main: 'main.cjs', renderer: 'renderer.js', style: 'renderer.css', files: Object.fromEntries(Object.entries(files).map(([name,data]) => [name,createHash('sha256').update(data).digest('hex')]))
}) })
const bootstrap = path.join(output, 'bootstrap.cjs')
await fs.writeFile(bootstrap, `const {app}=require('electron');app.setName('modmind-community-qa');app.setPath('userData',${JSON.stringify(profile)});app.setAppPath(${JSON.stringify(workspace)});global.fetch=async()=>{throw Error('Community QA offline')};require(${JSON.stringify(require.resolve('undici'))}).request=async()=>{throw Error('Community QA offline')};require(${JSON.stringify(path.join(workspace,'out/main/index.js'))});`)
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
let app, page, log = ''
const errors = [], scenarios = []
async function screenshot(name, width = 1440, dark = false) {
  await page.evaluate(darkMode => window.modmind.settings.saveAgent({ darkMode }),dark)
  await app.evaluate(({BrowserWindow},width) => { const win=BrowserWindow.getAllWindows().find(win=>win.webContents.getURL().includes('/renderer/index.html'));win.setSize(width,width===1080?680:900) },width)
  await page.waitForTimeout(180)
  await page.screenshot({path:path.join(output,name+'.png')})
  const overflowing = await page.locator('.community-browser:visible,.community-publish-dialog:visible').evaluateAll(nodes=>nodes.map(node=>({width:node.clientWidth,scroll:node.scrollWidth})).filter(size=>size.scroll>size.width+1))
  assert.equal(overflowing.length,0,'Community shell does not overflow')
}
async function checkLongWorkLayout(drawer) {
  const layout = await drawer.evaluate(dialog => {
    const summary = dialog.querySelector('.community-description')
    const text = document.createRange()
    text.selectNodeContents(summary)
    const summaryBounds = text.getBoundingClientRect()
    const buttons = dialog.querySelectorAll('.community-detail-action button')
    const gapAfterSummary = buttons[0].getBoundingClientRect().top - summaryBounds.bottom
    const gapAfterActions = dialog.querySelector('dt').getBoundingClientRect().top - buttons[buttons.length - 1].getBoundingClientRect().bottom
    const originalScroll = dialog.scrollTop
    dialog.scrollTop = dialog.scrollHeight
    const bottomVisible = dialog.lastElementChild.getBoundingClientRect().bottom <= dialog.getBoundingClientRect().bottom + 1
    const scrolled = dialog.scrollTop > 0
    dialog.scrollTop = originalScroll
    return { lines: text.getClientRects().length, gapAfterSummary, gapAfterActions, bottomVisible, scrolled }
  })
  assert.ok(layout.lines >= 4, 'The fixture summary spans several lines')
  assert.ok(layout.gapAfterSummary > 0, `Summary overlaps the action by ${-layout.gapAfterSummary}px`)
  assert.ok(layout.gapAfterActions > 0, 'Version information should follow the actions')
  assert.ok(layout.scrolled && layout.bottomVisible, 'The last section should be reachable by scrolling the drawer')
}
async function fixture(overrides = {}) {
  await app.evaluate(({ipcMain},overrides)=>{
    const state=global.communityQa ??= { mode:'ready', termsAccepted:true, downloads:0,installs:0,imports:0,publishes:0,prepared:0 }
    Object.assign(state,overrides)
    const works=[
      ['work-1','轻量地图编辑器','快速编辑与预览项目地图，支持图层和导出。','小树'],
      ['work-2','整合包诊断助手','检查依赖关系、重复模组与常见配置问题。','水桶'],
      ['work-3','像素材质工作台','用调色板与逐帧预览制作像素材质。','以太工作室'],
      ['work-4','项目笔记','把设计笔记和待办留在项目里。','柠檬'],
      ['prompt-kit','Prompt Kit · MC 提示词增强','为 ModMind 提供「项目规则落盘 + MC 开发知识注入」双通道：规则同步进 AGENTS.md/CLAUDE.md，按加载器/版本返回可溯源的开发规则，结合技术领域知识库与常见坑库，与内置 skill 协同。 · v1.2.6-beta · 全局','mumu']
    ].map(([id,name,summary,username])=>({id,name,summary,description:summary+'\n\n支持本地项目，保存后可继续编辑。\n安装后可在功能页管理。',category:'PLUGIN',reviewStatus:'VERIFIED',marketStatus:'ACTIVE',frozenUntil:null,canDownload:true,ownedByMe:false,author:{id:'author-'+id,username},latestVersion:{id:'version-'+id,version:'1.0.0',fileName:'example.zip',sizeBytes:'2359296',sha256:'a'.repeat(64),releaseNotes:'新增图层管理，改进预览与导出。'}}))
    Object.assign(works[1], { canDownload:false, downloadUnavailableReason:'CHECKSUM_UNAVAILABLE' })
    works[0].imageUrl = 'https://community-fixture.test/covers/map.png'
    works[4].description = Array.from({length:11}, (_, i) => `${i + 1}. 项目规则与工具\n根据项目类型读取开发知识，支持工作台查询、文件同步和预览。`).join('\n\n')
    works[4].latestVersion.version = '1.3.0-beta'
    works[1].imageUrl = 'https://community-fixture.test/covers/missing.png'
    Object.assign(works[2].latestVersion, { sizeBytes:String(Math.round(255.48 * 1024 ** 2)) })
    Object.assign(works[3], { canDownload:false })
    const mine={...works[0],id:'mine-1',name:'我的地图工具',ownedByMe:true,reviewStatus:'COMMUNITY',marketStatus:'HIDDEN',canDownload:false,downloadUnavailableReason:'FROZEN',frozenUntil:new Date(Date.now()+86400000).toISOString()}
    const source={sourceId:'qa-source',kind:'feature',category:'PLUGIN',packageId:'map-editor',fileName:'map-editor.mmfeature',bytes:2359296,sha256:'a'.repeat(64),draft:{name:'地图编辑器',version:'1.0.0',summary:'地图编辑与预览',description:'支持项目地图编辑与导出。',releaseNotes:'首次发布'}}
    const handle=(name,fn)=>{ipcMain.removeHandler(name);ipcMain.handle(name,fn)}
    handle('community:overview',()=>{if(state.mode==='offline')throw Error('社区暂时无法连接，请重试');return{protocolVersion:1,termsVersion:'qa-v1',termsAccepted:state.termsAccepted,canUpload:true,maxFileBytes:524288000,user:{id:'qa-account',username:'水桶'}}})
    handle('community:terms',()=>({version:'qa-v1',accepted:state.termsAccepted,sections:[{title:'发布与下载',text:'请发布你有权分享的作品。作品经认证后提供下载。'},{title:'更新与审核',text:'新版本需重新审核，上传后默认冻结 24 小时。'}]}))
    handle('community:acceptTerms',()=>{state.termsAccepted=true;return{protocolVersion:1,termsVersion:'qa-v1',termsAccepted:true,canUpload:true,maxFileBytes:524288000,user:{id:'qa-account',username:'水桶'}}})
    handle('community:list',(_event,query={})=>{if(state.mode==='list-error')throw Error('作品暂时无法读取');state.category=query.category;const items=query.scope==='mine'?[mine]:query.q?works.filter(work=>work.name.includes(query.q)):works;return{items:(query.cursor?works.map(work=>({...work,id:work.id+'-page2',name:work.name+' II'})):items).map(work=>({...work,category:query.category})),nextCursor:query.cursor||query.q||query.scope==='mine'?null:'next-page'}})
    const legacyReceipt={packageId:'qa-overlay',kind:'legacy',version:'1.0.0',versionId:'version-work-4'}
    handle('community:detail',(_event,id)=>({...((id==='mine-1'?mine:works.find(work=>work.id===id))??{...works[0],id}),category:state.category,
      installation:state.category==='PLUGIN' ? id==='work-1' ? state.receipt : id==='work-4' && state.legacyInstalled ? legacyReceipt : undefined : undefined}))
    handle('community:download',(event,id)=>{
      const bytes = Number(works.find(work=>work.id===id)?.latestVersion.sizeBytes ?? 2359296)
      state.downloads++
      event.sender.send('community:job',{phase:'downloading',completed:bytes,total:bytes})
      return {downloadId:'qa-download',workId:id,versionId:'version-'+id,kind:state.category==='PLUGIN'?'feature':'artifact',packageId:'map-editor',name:'地图编辑器',version:'1.0.0',bytes,unpackedBytes:bytes+1024}
    })
    handle('community:install',()=>{
      state.installs++
      const installation={packageId:'map-editor',kind:'feature',version:'1.0.0',versionId:'version-work-1'}
      state.receipt=installation
      return {status:'installed',kind:'feature',installation}
    })
    handle('community:installedExtensions',()=>[state.receipt,state.legacyInstalled && legacyReceipt].filter(Boolean))
    handle('community:save',()=>{state.saves=(state.saves??0)+1;return{path:'C:/Community QA/example.zip'}})
    handle('community:prepareFile',()=>{state.prepared++;return{...source,draft:{...source.draft,version:state.packageVersion??source.draft.version}}})
    handle('developer:prepareCommunity',()=>{state.prepared++;return source})
    handle('developer:importCommunity',()=>{state.imports++;return null})
    handle('community:publish',(_event,id,draft)=>{
      assertDraft(draft)
      if(state.publishMismatch){
        state.publishMismatch=false
        state.packageVersion='v1.0.1-rc.1+test'
        throw Error('发布版本须与包内版本一致（v1.0.1-rc.1+test），请核对清单后重新准备发布包')
      }
      state.publishes++
      return{...mine,name:draft.name}
    })
    function assertDraft(draft){if(!draft.description||!draft.summary)throw Error('缺少完整发布内容')}
  },overrides)
}
try {
  app=await electron.launch({args:[bootstrap,`--user-data-dir=${profile}`],cwd:workspace,env,timeout:60000})
  app.process().stdout?.on('data',chunk=>log+=chunk);app.process().stderr?.on('data',chunk=>log+=chunk)
  await app.firstWindow({timeout:60000})
  for(let n=0;n<100;n++){page=app.windows().find(win=>win.url().includes('/renderer/index.html'));if(page)break;await new Promise(resolve=>setTimeout(resolve,100))}
  assert.ok(page);page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message))
  await page.route('https://community-fixture.test/covers/**', route => route.request().url().endsWith('/map.png')
    ? route.fulfill({ contentType:'image/png', path:path.join(workspace,'resources/renderer-public/favicon.png') })
    : route.fulfill({ status:404, body:'' }))
  await page.waitForFunction(()=>!!window.modmind?.community)
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(win=>{win.webContents.setBackgroundThrottling(false);win.hide()}))
  await page.evaluate(()=>{localStorage.setItem('modmind-ui-mode','advanced');localStorage.setItem('modmind-onboarding:v1',JSON.stringify({version:1,phase:'experience',fieldIndex:0,status:'skipped'}))})
  await page.reload()
  const changelog=page.getByRole('button',{name:'关闭更新日志'});if(await changelog.isVisible().catch(()=>false))await changelog.click()
  const skip=page.getByRole('button',{name:/我是老手，直接进入/});if(await skip.isVisible().catch(()=>false))await skip.click()
  await page.locator('.project-launcher').waitFor()
  await page.getByRole('button',{name:'ModMind开发者工作台',exact:true}).click()
  await screenshot('developer-start-light-narrow',1080)
  await page.getByRole('button',{name:'从社区下载',exact:true}).click()
  await page.getByRole('heading',{name:'连接 ModMind 社区'}).waitFor();await screenshot('login-light',1080)
  scenarios.push('Fresh offline profile retains browser-login entry and retry')
  await fixture()
  await page.getByRole('button',{name:'重新检查',exact:true}).click()
  const workList = page.getByRole('region', {name:'社区作品列表'})
  const workDrawer = page.getByRole('dialog', {name:'社区作品详情'})
  const firstWork = workList.getByRole('button', {name:/轻量地图编辑器/}).first()
  await firstWork.waitFor()
  assert.equal(await workDrawer.count(),0)
  assert.equal(await workList.evaluate(el=>el.offsetWidth),await workList.locator('..').evaluate(el=>el.clientWidth))
  await firstWork.focus()
  await page.keyboard.press('Enter')
  await workDrawer.getByRole('heading',{name:'轻量地图编辑器'}).waitFor()
  await page.getByRole('button',{name:'下载并导入',exact:true}).waitFor()
  await page.waitForFunction(() => {
    const covers = document.querySelectorAll('.community-work-row.selected .community-work-icon img, .community-detail-heading .community-work-icon img')
    return covers.length === 2 && Array.from(covers).every(image => image.complete && image.naturalWidth > 0)
  })
  for (const name of ['整合包诊断助手','像素材质工作台']) {
    await page.getByRole('button',{name:new RegExp(name)}).locator('.community-work-icon svg').waitFor()
  }
  scenarios.push('API work covers render in the list and details; missing and failed images keep the fallback')
  await screenshot('community-light',1440)
  await screenshot('community-dark-narrow',1080,true)
  await page.getByRole('button',{name:'下载并导入',exact:true}).click()
  await page.waitForFunction(()=>!document.querySelector('.community-transfer'))
  assert.equal(await app.evaluate(()=>global.communityQa.imports),1)
  scenarios.push('Developer community download automatically starts independent-copy import')
  await page.getByRole('button',{name:/整合包诊断助手/}).click()
  await page.getByText('已认证',{exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'文件校验信息尚未就绪',exact:true}).isDisabled(),true)
  await page.getByRole('button',{name:/像素材质工作台/}).click()
  const largeDownload = workDrawer.getByRole('button',{name:'下载作品',exact:true})
  await workDrawer.getByText('文件较大（255.48 MiB），请留意流量。',{exact:true}).waitFor()
  assert.equal(await largeDownload.isEnabled(),true)
  await screenshot('community-large-download-dark',1080,true)
  await largeDownload.click()
  await workDrawer.getByRole('button',{name:'安装功能',exact:true}).waitFor()
  await workDrawer.getByRole('button',{name:'另存为文件',exact:true}).click()
  await page.getByText(/已保存：.*example.zip/).waitFor()
  assert.equal(await app.evaluate(()=>global.communityQa.imports),1)
  await page.getByRole('button',{name:/项目笔记/}).click()
  assert.equal(await page.getByRole('button',{name:'当前版本暂不可下载',exact:true}).isDisabled(),true)
  assert.equal(await app.evaluate(()=>global.communityQa.downloads),2)
  scenarios.push('Large downloads show their size and can start directly; checksum-missing and unavailable works stay blocked')
  await page.getByRole('button',{name:'加载更多作品',exact:true}).click()
  await page.getByRole('button',{name:/轻量地图编辑器 II/}).waitFor()
  const nextPageRow = workList.getByRole('button',{name:/项目笔记 II/})
  await nextPageRow.click()
  const scroll = await workList.evaluate(el=>el.scrollTop)
  assert.ok(scroll>0)
  await page.keyboard.press('Escape')
  await workDrawer.waitFor({state:'hidden'})
  assert.equal(await workList.evaluate(el=>el.scrollTop),scroll)
  assert.equal(await nextPageRow.evaluate(el=>el===document.activeElement),true)
  await page.getByRole('textbox',{name:'搜索社区作品'}).fill('诊断助手')
  const matchingWork = workList.getByRole('button',{name:/整合包诊断助手/})
  await page.waitForFunction(()=>document.querySelectorAll('.community-work-row').length===1)
  await matchingWork.click()
  await workDrawer.getByRole('button',{name:'关闭详情'}).click()
  await workDrawer.waitFor({state:'hidden'})
  assert.equal(await page.getByRole('textbox',{name:'搜索社区作品'}).inputValue(),'诊断助手')
  assert.equal(await matchingWork.getAttribute('aria-pressed'),'false')
  assert.equal(await matchingWork.evaluate(el=>el===document.activeElement),true)
  scenarios.push('Keyboard opens the drawer; switching, Escape and close preserve the list, scroll, filter and originating row focus')
  await page.getByRole('textbox',{name:'搜索社区作品'}).fill('不存在的作品')
  await page.getByText('没有匹配的作品',{exact:true}).waitFor()
  await page.getByRole('textbox',{name:'搜索社区作品'}).fill('')
  await page.getByRole('button',{name:/轻量地图编辑器/}).first().waitFor()
  scenarios.push('Search clears pagination; load-more and empty state work')
  await page.getByRole('tab',{name:'我的作品',exact:true}).click()
  await page.getByRole('button',{name:/我的地图工具/}).click()
  assert.equal(await page.getByRole('button',{name:'当前版本审核冻结中',exact:true}).isDisabled(),true)
  await screenshot('my-works-frozen',1080,true)
  scenarios.push('Frozen own work is visible and download remains unavailable')
  await page.getByRole('button',{name:'上传作品',exact:true}).click()
  const dialog=page.getByRole('dialog',{name:'上传社区',exact:true})
  await dialog.getByLabel('作品说明',{exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'hidden'})
  await workDrawer.getByRole('heading',{name:'我的地图工具'}).waitFor()
  await page.getByRole('button',{name:'上传作品',exact:true}).click()
  await dialog.getByLabel('作品说明',{exact:true}).waitFor()
  await screenshot('publish-dark-narrow',1080,true)
  await dialog.getByLabel('简介',{exact:true}).fill('')
  assert.equal(await dialog.getByRole('button',{name:'上传社区',exact:true}).isDisabled(),true)
  await dialog.getByLabel('简介',{exact:true}).fill('用于快速地图编辑的功能')
  await app.evaluate(()=>{global.communityQa.publishMismatch=true})
  await dialog.getByRole('button',{name:'上传社区',exact:true}).click()
  await dialog.getByRole('button',{name:'重新准备发布包',exact:true}).click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="版本号"]')?.value === 'v1.0.1-rc.1+test')
  await dialog.getByLabel('版本号',{exact:true}).evaluate(input => { if (!input.readOnly) throw Error('The package version must be read-only') })
  assert.equal(await dialog.getByLabel('版本号',{exact:true}).inputValue(),'v1.0.1-rc.1+test')
  assert.equal(await dialog.getByLabel('简介',{exact:true}).inputValue(),'用于快速地图编辑的功能')
  await dialog.getByRole('button',{name:'上传社区',exact:true}).click()
  await dialog.getByText('已提交 地图编辑器',{exact:true}).waitFor()
  assert.equal(await app.evaluate(()=>global.communityQa.publishes),1)
  await dialog.getByRole('button',{name:'完成',exact:true}).click()
  scenarios.push('Publish form recovers from a manifest version mismatch, preserves draft text and displays the frozen state')
  await fixture({mode:'list-error'})
  await page.getByRole('button',{name:'刷新社区',exact:true}).click()
  await page.getByRole('alert').filter({hasText:'作品暂时无法读取'}).waitFor()
  await screenshot('community-error',1080)
  await fixture({mode:'ready'})
  await page.getByRole('button',{name:'重新读取',exact:true}).click()
  await page.getByRole('button',{name:/我的地图工具/}).waitFor()
  scenarios.push('Failed list stays distinct from an empty directory and can retry')
  await page.getByRole('button',{name:'返回开发工程',exact:true}).click()
  await fixture({termsAccepted:false})
  await page.getByRole('button',{name:'从社区下载',exact:true}).click()
  await page.getByRole('heading',{name:'社区使用协议',exact:true}).waitFor()
  assert.equal(await page.getByRole('button',{name:'同意并继续',exact:true}).isDisabled(),true)
  await page.getByRole('checkbox',{name:'我已阅读并同意上述协议',exact:true}).check()
  await page.getByRole('button',{name:'同意并继续',exact:true}).click()
  await page.getByRole('tab',{name:'发现作品',exact:true}).waitFor()
  scenarios.push('Full terms require an explicit user checkbox and acceptance')
  await page.getByRole('button',{name:'返回开发工程',exact:true}).click()
  await page.getByRole('button',{name:'新建开发工程',exact:true}).click()
  const create=page.getByRole('dialog',{name:'新建开发工程',exact:true})
  await create.getByLabel('名称',{exact:true}).fill('社区功能开发验收')
  await create.getByLabel('包 ID',{exact:true}).fill('community-ui-qa')
  await app.evaluate(({dialog},root)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[root]})},output)
  await create.getByRole('button',{name:'选择位置并创建',exact:true}).click()
  await page.locator('.developer-file-list').waitFor()
  await screenshot('developer-toolbar-dark-narrow',1080,true)
  await page.getByRole('button',{name:'上传社区',exact:true}).click()
  await dialog.getByLabel('作品名称',{exact:true}).waitFor()
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  scenarios.push('Actual development project exposes upload and existing export actions within the minimum window')
  await page.getByRole('button',{name:'返回项目选择',exact:true}).click()
  await navigateRail(page, '功能')
  const tabs = page.getByRole('tablist', {name:'功能与下载'})
  assert.deepEqual((await tabs.getByRole('tab').allInnerTexts()).map(label=>label.replace(/\s*\d+$/,'').trim()), ['功能','工作台','我的扩展','社区'])
  const myExtensions = tabs.getByRole('tab',{name:'我的扩展'})
  await myExtensions.click()
  async function importFile(file) {
    await app.evaluate(({dialog},chosen)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosen]})},file)
    await page.getByRole('button',{name:'从文件导入',exact:true}).click()
    await page.getByRole('button',{name:'信任并安装',exact:true}).click()
  }
  await importFile(legacyFile)
  const pet = page.locator('[data-legacy-extension="qa-overlay"]')
  await pet.getByText(/全局.*本地导入/).waitFor()
  await pet.getByRole('checkbox',{name:'停用验收桌宠'}).uncheck()
  await pet.getByRole('checkbox',{name:'启用验收桌宠'}).check()
  await pet.locator('summary[aria-label="验收桌宠更多操作"]').click()
  await pet.getByRole('button',{name:'隐藏悬浮界面'}).click()
  await pet.getByRole('button',{name:'打开面板'}).click()
  await page.locator('iframe[src*="qa-overlay"]').waitFor()
  await navigateRail(page, '功能')
  await myExtensions.click()
  await importFile(nativeFile)
  await page.getByRole('button',{name:'查看轻量地图编辑器'}).waitFor()
  await screenshot('my-extensions-narrow',1080)
  await screenshot('my-extensions-dark',1440,true)
  await tabs.getByRole('tab',{name:/^功能/}).click()
  await page.getByRole('button',{name:/全部功能/}).click()
  assert.equal(await page.getByRole('button',{name:'查看轻量地图编辑器'}).count(),0)
  scenarios.push('Four peer tabs; native ZIP and legacy ZIP share the real file importer; the legacy panel, overlay and enable switch remain usable')
  await tabs.getByRole('tab',{name:'社区',exact:true}).click()
  await workList.getByRole('button',{name:/轻量地图编辑器/}).waitFor()
  assert.equal(await workDrawer.count(),0)
  await screenshot('features-community-list-narrow',1080)
  await workList.getByRole('button',{name:/像素材质工作台/}).click()
  const largeInstall = workDrawer.getByRole('button',{name:'下载安装',exact:true})
  await workDrawer.getByText('文件较大（255.48 MiB），请留意流量。',{exact:true}).waitFor()
  assert.equal(await largeInstall.isEnabled(),true)
  await screenshot('features-community-large-download',1080)
  await workDrawer.getByRole('button',{name:'关闭详情'}).click()
  await workList.getByRole('button',{name:/Prompt Kit/}).click()
  await workDrawer.getByRole('heading',{name:'本次更新'}).waitFor()
  await screenshot('features-community-long-summary-narrow',1080)
  await checkLongWorkLayout(workDrawer)
  await screenshot('features-community-long-summary-wide',1440,true)
  await checkLongWorkLayout(workDrawer)
  await workDrawer.getByRole('button',{name:'关闭详情'}).click()
  scenarios.push('Long summary text clears the install button and version information; the last section scrolls into view in both window sizes')
  await page.getByRole('button',{name:/轻量地图编辑器/}).click()
  await page.getByRole('button',{name:'下载安装',exact:true}).waitFor()
  assert.equal(await workDrawer.locator('.community-size-notice').count(),0)
  await screenshot('features-community-light-narrow',1080)
  await screenshot('features-community-dark',1440,true)
  await page.getByRole('button',{name:'下载安装',exact:true}).click()
  await page.getByText('已安装到我的扩展',{exact:true}).waitFor()
  assert.equal(await app.evaluate(()=>global.communityQa.installs),1)
  await page.getByRole('button',{name:'去管理',exact:true}).click()
  assert.equal(await myExtensions.getAttribute('aria-selected'),'true')
  const managed = page.getByRole('dialog',{name:'功能详情'})
  await managed.getByRole('heading',{name:'轻量地图编辑器'}).waitFor()
  await managed.getByText('来自社区',{exact:true}).waitFor()
  scenarios.push('Community installation opens the matching extension and displays its source')
  await fixture({legacyInstalled:true})
  await tabs.getByRole('tab',{name:'社区',exact:true}).click()
  await page.getByRole('button',{name:/项目笔记/}).click()
  await page.getByRole('button',{name:'去管理',exact:true}).click()
  await pet.getByText(/全局.*来自社区/).waitFor()
  assert.equal(await pet.evaluate(node=>node===document.activeElement),true)
  await tabs.getByRole('tab',{name:'社区',exact:true}).click()
  await page.getByRole('button',{name:/轻量地图编辑器/}).waitFor()
  assert.equal(await page.getByRole('group',{name:'作品分类'}).count(),0)
  for (const name of ['模组','整合包']) assert.equal(await page.getByRole('button',{name,exact:true}).count(),0)
  await page.getByRole('tab',{name:'我的作品',exact:true}).click()
  await page.getByRole('button',{name:/我的地图工具/}).waitFor()
  assert.equal(await app.evaluate(()=>global.communityQa.category),'PLUGIN')
  scenarios.push('Features community discovery and own works are scoped to features and studios')
  for (const name of ['media-runtime','publishing']) {
    await app.evaluate(({dialog},file)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[file]})},path.join(workspace,'feature-plugin-dist',name+'.mmfeature'))
    const pending=page.evaluate(()=>window.modmind.featurePlugins.install())
    await page.getByRole('button',{name:'信任并安装',exact:true}).click()
    await pending
  }
  const projectPath=path.join(output,'release-project')
  await fs.mkdir(path.join(projectPath,'src/main/resources'),{recursive:true})
  await fs.writeFile(path.join(projectPath,'modmind.project.json'),JSON.stringify({name:'社区发布验收',namespace:'community_qa',kind:'mod',loader:'fabric',minecraftVersion:'1.21.1',path:projectPath,createdAt:'',projectVersion:'1.4.11'}))
  await fs.writeFile(path.join(projectPath,'src/main/resources/fabric.mod.json'),JSON.stringify({schemaVersion:1,id:'community_qa',version:'1.0.0',name:'社区发布验收'}))
  await fs.writeFile(path.join(projectPath,'build.gradle'),'plugins { id "java" }\n')
  await app.evaluate(({ipcMain})=>{
    ipcMain.removeHandler('community:prepareProject')
    ipcMain.handle('community:prepareProject',()=>{global.communityQa.projectPrepared=true;return{sourceId:'qa-project',kind:'artifact',category:'MOD',fileName:'community-release.zip',bytes:2048,sha256:'a'.repeat(64),draft:{name:'社区发布验收',version:'1.0.0',summary:'用于验收社区发布入口',description:'仅用于本地界面验收',releaseNotes:'首次发布'}}})
  })
  await page.evaluate(target=>window.modmind.project.openRecent(target),projectPath)
  await page.reload()
  await navigateRail(page, '发布')
  await page.getByRole('button',{name:'上传 ModMind 社区',exact:true}).waitFor()
  await screenshot('release-entry-light',1440)
  await screenshot('release-entry-dark-narrow',1080,true)
  await page.getByRole('button',{name:'上传 ModMind 社区',exact:true}).click()
  await dialog.getByLabel('简介',{exact:true}).waitFor()
  assert.equal(await dialog.getByLabel('作品名称',{exact:true}).inputValue(),'社区发布验收')
  assert.equal(await app.evaluate(()=>global.communityQa.projectPrepared),true)
  await screenshot('release-upload-dark-narrow',1080,true)
  await dialog.getByRole('button',{name:'取消',exact:true}).click()
  scenarios.push('Actual publishing feature installs and exposes project-community upload at desktop and minimum window size')
  await navigateRail(page, '功能')
  await myExtensions.click()
  await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1})})
  await importFile(legacyFile)
  await pet.getByText(/当前项目.*本地导入/).waitFor()
  const scoped = (await page.evaluate(()=>window.modmind.plugins.list())).plugins.find(plugin=>plugin.manifest.id==='qa-overlay')
  assert.equal(scoped.scope,'project')
  assert.ok(scoped.directory.startsWith(projectPath))
  scenarios.push('Historical community receipt locates a legacy extension; same-ID project import stays in the selected project')
  assert.deepEqual(errors,[])
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({scenarios,errors,scope:'Actual Electron UI with isolated community IPC fixtures; live authenticated production transfers are separate'},null,2))
  console.log(JSON.stringify({output,scenarios},null,2))
} catch(error) {
  if(page){await page.screenshot({path:path.join(output,'failed.png')}).catch(()=>{});log+='\n'+await page.locator('body').innerText().catch(()=>'')}
  await fs.writeFile(path.join(output,'failure.log'),log+'\n'+error.stack);throw error
} finally {await fs.writeFile(path.join(output,'process.log'),log);await app?.close()}
