import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import type { QuotaModelCatalog } from '../shared/quotaModels'
import type { ProjectInfo } from '../shared/types'
import { workflowPreferences, type WorkbenchTier } from '../shared/smartWorkflow'
import type { CreationState } from '../shared/creationFeedback'
import { managedWorkbenchSelection, planWorkbenchTurn, workbenchDelegation, repeatedSemanticFailure, requestsEditableDraft, isModpackInstallRequest, continuesModpackInstall, workflowRequestText } from './smartWorkflow'
import { WorkbenchSpecialists, specialistFile, inspectModelDraft, appendSpecialistTrail, findSpecialistSession, readSpecialistSession, specialistTrailPath, MAX_BATCH_ORDERS, MAX_PARALLEL_SPECIALISTS } from './workbenchSpecialists'
import { CreationFeedbackService } from './creationFeedbackService'

const roots: string[] = []
async function fixture() { const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-specialist-')); roots.push(root); return root }
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) })
const models = ['gpt-6.1-terra','gpt-6.2-sol','gpt-6.2-astra']
const catalog = { connected: true, canSwitch: true, billing: 'quota', currentRoute: { account: 'ls', group: '100086' },
  models: models.map(id => ({ id, account: 'ls', billing: 'quota', group: '100086', available: true, modelEvidence: 'verified', routeCurrent: true })) } as QuotaModelCatalog
it('routes three tiers on the verified paid connection and limits escalation to the running route', () => {
  const plan = planWorkbenchTurn('把已有配方的产量改成 4', { kind: 'mod' }, ['minecraft-content-assets'])
  expect(plan).toMatchObject({ skill: 'minecraft-content-assets', small: true })
  const tiers: WorkbenchTier[] = ['quick', 'balanced', 'craft']
  expect(tiers.map(tier => managedWorkbenchSelection(catalog, tier, plan)?.selection.model)).toEqual(models)
  expect(managedWorkbenchSelection(catalog, 'quick', { ...plan, concurrency: true })?.selection.model).toBe(models[2])
  const free = { model: 'fixed', billing: 'free', reasoningLevel: 'high' } as const
  expect(managedWorkbenchSelection(catalog, 'craft', plan, free)).toBeUndefined()
  expect(managedWorkbenchSelection({ ...catalog, stale: true }, 'craft', plan)?.current).toBe(true)
  expect(workflowPreferences({})).toEqual({ smartWorkflow: true, workbenchTier: 'balanced', workbenchModelMode: 'managed' })
  expect(workflowPreferences({ smartWorkflow: false }, true).workbenchModelMode).toBe('manual')
})

it('ignores stale manual preferences and falls back to a verified, switchable paid route', () => {
  const plan = planWorkbenchTurn('把已有配方的产量改成 4', { kind: 'mod' }, [])
  const secondary = { ...catalog.models[1], account: 'secondary', group: '74' }
  const ls = { ...catalog.models[2], routeCurrent: false }
  const routes = { ...catalog, selectionRequired: true, models: [secondary, ls] }
  expect(managedWorkbenchSelection(routes, 'craft', plan)).toMatchObject({ current: true, selection: { account: 'secondary', model: models[1] } })
  const fallback = { ...routes, models: [{ ...secondary, id: 'gemini-3.8-flash' }, ls] }
  expect(managedWorkbenchSelection(fallback, 'craft', plan)).toMatchObject({ current: false, selection: { account: 'ls', model: models[2] } })
  expect(managedWorkbenchSelection(fallback, 'craft', plan, { model: models[1], account: 'secondary', group: '74', reasoningLevel: 'auto' })).toBeUndefined()
  expect(managedWorkbenchSelection({ ...fallback, canSwitch: false }, 'craft', plan)).toBeUndefined()
  expect(managedWorkbenchSelection({ ...fallback, stale: true }, 'craft', plan)).toBeUndefined()
  expect(managedWorkbenchSelection({ ...fallback, recoveryRequired: true }, 'craft', plan)).toBeUndefined()
  expect(managedWorkbenchSelection({ ...fallback, models: [{ ...ls, modelEvidence: 'unknown' }] }, 'craft', plan)).toBeUndefined()
})

it('requires receipts for detailed modeling and dedicated-server compatibility, and sends value changes to a specialist', () => {
  const skills = ['minecraft-content-assets', 'modmind-blockbench-modeling', 'minecraft-addon-development', 'minecraft-combat-animation']
  const route = (request: string, enabled = skills) => workbenchDelegation(request, { kind: 'mod' }, enabled).requiredSkills
  expect(route(workflowRequestText('做一个模型\n\nUSER ATTACHMENTS\n- reference.png (image, 18 KB)'))).toEqual(['modmind-blockbench-modeling'])
  expect(route(workflowRequestText('把配方产量改为 4\n\nUSER ATTACHMENTS\n- server.log (file, 8 KB)\nJEI 兼容性与专服侧别'))).toEqual(['minecraft-content-assets'])
  expect(route('参考图精细建模怎么做？')).toEqual([])
  expect(route('按照参考图做精细建模')).toEqual(['modmind-blockbench-modeling'])
  expect(route('照参考图精细建模，同时做战斗动画')).toEqual(['modmind-blockbench-modeling', 'minecraft-combat-animation'])
  expect(route('核对 JEI 兼容性与专服侧别，再整合版本锁')).toEqual(['diagnosis'])
  expect(route('委派专员修改配方产量')).toEqual(['minecraft-content-assets'])
  // A value change still runs in a specialist; only discussion and service routes stay with the coordinator.
  expect(route('将配方产量改成 4')).toEqual(['minecraft-content-assets'])
  expect(route('只讨论如何按参考图精细建模')).toEqual([])
  expect(route('请问 JEI 有哪些专服兼容问题')).toEqual([])
  expect(route('按照参考图精细建模', [])).toEqual([])
})

it('requires production specialists while preserving the short edit and live service routes', () => {
  const skills = ['minecraft-mod-development', 'minecraft-content-assets', 'modmind-image-assets', 'headless-minecraft-testing']
  const route = (request: string) => workbenchDelegation(request, { kind: 'mod' }, skills)
  expect(route('做一个物品并给它生成图标')).toEqual({ coordinator: true, requiredSkills: ['minecraft-mod-development', 'modmind-image-assets'], lightSkills: [] })
  expect(route('做一个物品和图标')).toEqual({ coordinator: true, requiredSkills: ['minecraft-mod-development', 'modmind-image-assets'], lightSkills: [] })
  expect(route('重构冷却逻辑，再加一个物品')).toEqual({ coordinator: true, requiredSkills: ['minecraft-mod-development'], lightSkills: [] })
  // A value change still runs in a specialist, so the coordinator only keeps the receipt.
  expect(route('把配方产量改成 4')).toEqual({ coordinator: true, requiredSkills: ['minecraft-content-assets'], lightSkills: ['minecraft-content-assets'] })
  expect(route('请问配方是什么，然后做一个物品')).toEqual({ coordinator: true, requiredSkills: ['minecraft-mod-development'], lightSkills: [] })
  expect(route('不要做贴图和图标，只改配方产量到 4').requiredSkills).toEqual(['minecraft-content-assets'])
  expect(route('运行无头测试')).toEqual({ coordinator: false, requiredSkills: [], lightSkills: [] })
  expect(route('只讨论物品怎么设计')).toEqual({ coordinator: true, requiredSkills: [], lightSkills: [] })
  expect(() => route('做一个物品，不用专员')).toThrow('关闭「智能工作流」')
})

it('decomposes whole-pack authoring without claiming isolated live operations or decoration', () => {
  const skills = ['minecraft-modpack-authoring', 'modmind-image-assets', 'headless-minecraft-testing']
  const route = (request: string) => workbenchDelegation(request, { kind: 'modpack' }, skills)
  for (const request of ['做个整合包', '帮我制作一个轻量冒险整合包', '做一个包含地图探索的整合包', 'Create a custom Minecraft modpack', 'Build a space-themed modpack']) {
    expect(route(request)).toEqual({ coordinator: true, requiredSkills: ['diagnosis'], lightSkills: [], prepareModpack: true })
  }
  expect(route('做个整合包，另外制作一张图标').requiredSkills).toEqual(['diagnosis', 'modmind-image-assets'])
  expect(route('做个整合包，排查模组的专服兼容性').requiredSkills).toEqual(['diagnosis'])
  expect(route('做个整合包，另外编写 KubeJS 任务脚本').requiredSkills).toEqual(['diagnosis', 'minecraft-modpack-authoring'])
  expect(route('帮我调整整合包的配置').requiredSkills).toEqual(['minecraft-modpack-authoring'])
  for (const request of ['为整合包做无头测试', '安装清单中的模组', '做个整合包的图标', '制作整合包介绍', '做个整合包方案', '帮我设计一个整合包，只要清单，先别安装', 'Create a custom modpack icon', 'Make a logo for a modpack', '只讨论如何做个整合包', '不要做整合包，画图标']) {
    expect(route(request).prepareModpack).toBeUndefined()
  }
  expect(workbenchDelegation('做个整合包', { kind: 'modpack' }, []).prepareModpack).toBeUndefined()
})

it('writes only assigned project files, preserves competing edits and reports partial writes after cancellation', async () => {
  const root = await fixture(), owner = new AbortController()
  const first = 'recipe.json', second = 'settings.toml'
  await fs.writeFile(path.join(root, first), '{"count":1}')
  const skill = 'minecraft-content-assets'
  const task = { operation: 'start', key: 'craft', skill, request: '调整配方和配置', acceptance: '回读两个文件', inputs: [], outputs: [first, second] }
  let entered!: () => void, continueRun!: () => void
  const written = new Promise<void>(resolve => { entered = resolve })
  const resume = new Promise<void>(resolve => { continueRun = resolve })
  const service = new WorkbenchSpecialists(root, 'project-writes', 'turn', 'fixture', [skill], owner.signal, async (order, stage, signal) => {
    const write = (file: string, value: string) => specialistFile(order, stage, { operation: 'write', path: file, content: value }, signal)
    await expect(write(first, '{')).rejects.toThrow()
    await write(first, '{"count":2}')
    await write(first, '{"count":3}')
    entered()
    await resume
    await expect(write(first, '{"count":4}')).rejects.toThrow('其他操作修改')
    owner.abort()
    await write(second, 'enabled = true')
    return { summary: 'finished' }
  }, vi.fn())
  const { taskId } = await service.call(task) as { taskId: string }
  try {
    await written
    expect(await fs.readFile(path.join(root, first), 'utf8')).toBe('{"count":3}')
    await expect(service.call({ ...task, key: 'other' })).rejects.toThrow('已有负责人')
    await fs.writeFile(path.join(root, first), '{"user":true}')
  } finally { continueRun() }
  await service.settle()
  await service.close()
  expect(await fs.readFile(path.join(root, first), 'utf8')).toBe('{"user":true}')
  await expect(fs.stat(path.join(root, second))).rejects.toHaveProperty('code', 'ENOENT')
  const restored = new WorkbenchSpecialists(root, 'project-writes', 'turn', 'fixture', [skill], new AbortController().signal, vi.fn(), vi.fn())
  const receipt = await restored.call({ operation: 'get', taskId }) as { originalsDirectory: string }
  expect(receipt).toMatchObject({ fileMode: 'project', status: 'interrupted', files: [first] })
  expect(await fs.readFile(path.join(root, receipt.originalsDirectory, first), 'utf8')).toBe('{"count":1}')
  await expect(restored.call({ ...task, skill: 'diagnosis', fileMode: 'project', outputs: [] })).rejects.toThrow('直接写项目')
  await restored.close()
})

it('keeps explicitly requested draft work out of the live project until accepted', async () => {
  const root = await fixture(), file = 'recipe.json', skill = 'minecraft-content-assets'
  const service = new WorkbenchSpecialists(root, 'draft', 'turn', 'fixture', [skill], new AbortController().signal, async (order, stage, signal) => {
    await specialistFile(order, stage, { operation: 'write', path: file, content: '{"count":3}' }, signal)
    await expect(fs.stat(path.join(root, file))).rejects.toHaveProperty('code', 'ENOENT')
    return { summary: '候选配方', draftOnly: true }
  }, vi.fn())
  const { taskId } = await service.call({ operation: 'start', key: 'preview', skill, fileMode: 'draft', request: '只要草稿', acceptance: '供预览', inputs: [], outputs: [file] }) as { taskId: string }
  await service.settle()
  expect(await service.call({ operation: 'get', taskId })).toMatchObject({ fileMode: 'draft', status: 'draft', files: [] })
  await expect(fs.stat(path.join(root, file))).rejects.toHaveProperty('code', 'ENOENT')
  await service.close()
})

it('resumes an interrupted project edit with the first file already on disk', async () => {
  const root = await fixture(), stop = new AbortController(), skill = 'minecraft-modpack-authoring'
  const files = ['overrides/config/pack.toml', 'overrides/kubejs/server_scripts/quests.js']
  const first = new WorkbenchSpecialists(root, 'resume', 'turn', 'fixture', [skill], stop.signal, async (order, stage, signal) => {
    await specialistFile(order, stage, { operation: 'write', path: files[0], content: 'count = 2' }, signal)
    stop.abort()
    signal.throwIfAborted()
    return { summary: '' }
  }, vi.fn())
  const { taskId } = await first.call({ operation: 'start', key: 'pack', skill, request: '配置任务脚本', acceptance: '保存两项', inputs: [], outputs: files }) as { taskId: string }
  await first.settle()
  await first.close()
  const restored = new WorkbenchSpecialists(root, 'resume', 'turn', 'fixture', [skill], new AbortController().signal, async (order, stage, signal) => {
    expect(await specialistFile(order, stage, { operation: 'read', path: files[0] }, signal)).toMatchObject({ text: 'count = 2' })
    await specialistFile(order, stage, { operation: 'write', path: files[1], content: '// quests' }, signal)
    return { summary: '两项已保存' }
  }, vi.fn())
  await restored.call({ operation: 'resume', taskId })
  await restored.settle()
  expect(await restored.call({ operation: 'get', taskId })).toMatchObject({ status: 'completed', files })
  expect(await fs.readFile(path.join(root, files[1]), 'utf8')).toBe('// quests')
  await restored.close()
})

it('keeps an install request anchored across a feedback turn in the same conversation', async () => {
  const project = { path: await fixture(), kind: 'modpack' } as ProjectInfo
  const creation = new CreationFeedbackService(project)
  const request = '项目知识里的对外分发清单，帮忙落地并解决冲突，尽量不要删模组'
  expect(isModpackInstallRequest(request)).toBe(true)
  expect(workbenchDelegation(request, project, ['minecraft-modpack-authoring'])).toEqual({ coordinator: false, requiredSkills: [], lightSkills: [] })
  expect(continuesModpackInstall('让你落地，然后你返回一句尚未完成，是什么意思')).toBe(true)
  expect(continuesModpackInstall('让你落地，但先别安装')).toBe(false)
  expect(isModpackInstallRequest('只看安装清单')).toBe(false)
  await creation.begin('original', request, 'chat')
  await creation.finish('original', { status: 'failed', changedFiles: [], buildVerified: false, runtimeVerified: false, warnings: [] })
  await creation.begin('feedback', '让你落地，是什么意思', 'chat')
  expect(await creation.pendingModpackInstall('chat', 'feedback')).toBe(request)
  expect(await creation.pendingModpackInstall('another')).toBeUndefined()
})

const order = { operation: 'start', key: 'lamp', skill: 'model', inputs: ['reference.txt'], outputs: ['lamp.bbmodel'], request: '建模', acceptance: '可编辑' }
it('publishes only declared assets, keeps a reopenable checkpoint, resumes followups and deduplicates replay', async () => {
  const root = await fixture()
  await fs.writeFile(path.join(root, 'reference.txt'), 'match the reference')
  const execute = vi.fn(async (_order, stage: string) => {
    expect(await fs.readFile(path.join(stage,'reference.txt'), 'utf8')).toBe('match the reference')
    const target = path.join(stage, 'lamp.bbmodel')
    const prior = await fs.readFile(target, 'utf8').then(JSON.parse).catch(() => ({ elements: [] }))
    prior.elements.push({ name: 'part', from: [0,0,0], to: [2,3,4] })
    await fs.writeFile(target, JSON.stringify(prior))
    await fs.writeFile(path.join(stage, 'unclaimed.txt'), 'scratch')
    return { summary: '已存草稿' }
  })
  const owner = (turn: string) => new WorkbenchSpecialists(root, 'conversation/0',turn,'sol',['model'],new AbortController().signal,execute, vi.fn())
  const first = owner('turn1')
  const started = await first.call(order) as { taskId: string }
  await first.settle()
  const result = await first.call({ operation: 'get', taskId: started.taskId })
  expect(result).toMatchObject({ status: 'completed', files: ['lamp.bbmodel'] })
  const restored = owner('turn1')
  await restored.restoreTurn()
  expect(restored.delivery('恢复完成')).toContain('modmind-model:')
  expect(first.delivery('完成')).toContain('modmind-model:')
  await expect(fs.stat(path.join(root,'unclaimed.txt'))).rejects.toThrow()
  await owner('turn1').call(order)
  expect(execute).toHaveBeenCalledTimes(1)
  const followup = owner('turn2')
  await followup.call({ ...order, request: '加一个部件' }); await followup.settle()
  expect(JSON.parse(await fs.readFile(path.join(root,'lamp.bbmodel'), 'utf8')).elements).toHaveLength(2)
  await first.close(); await followup.close()
})
it('preserves a concurrent user edit, rejects traversal and keeps a conflict draft', async () => {
  const root = await fixture()
  await fs.writeFile(path.join(root, 'reference.txt'), 'inputs')
  await fs.writeFile(path.join(root, 'lamp.bbmodel'), '{}')
  const service = new WorkbenchSpecialists(root,'chat','turn','sol',['model'],new AbortController().signal,async (_,stage) => {
    await fs.writeFile(path.join(stage,'lamp.bbmodel'),'{"elements":[{"from":[0,0,0],"to":[1,2,3]}]}')
    await fs.writeFile(path.join(root,'lamp.bbmodel'),'user edit')
    return { summary: 'done' }
  },vi.fn())
  await expect(service.call({ ...order, outputs: ['../outside'] })).rejects.toThrow()
  await expect(service.call({ ...order, skill: 'diagnosis' })).rejects.toThrow()
  const start = await service.call(order) as {taskId: string}
  await service.settle()
  const result = await service.call({ operation: 'get', taskId: start.taskId }) as { status: string; draftDirectory: string; error?: string }
  expect(service.delivery('继续调整')).not.toContain('源文件已被修改')
  expect(result.status).toBe('ready'); expect(result.error).toContain('源文件已被修改')
  expect(await fs.readFile(path.join(root,result.draftDirectory,'lamp.bbmodel'),'utf8')).toContain('elements')
  expect(await fs.readFile(path.join(root,'lamp.bbmodel'),'utf8')).toBe('user edit')
  await fs.writeFile(path.join(root, 'lamp.bbmodel'), '{}')
  await service.call({ operation: 'resume', taskId: start.taskId }); await service.settle()
  expect(await service.call({ operation: 'get', taskId: start.taskId })).toMatchObject({ status: 'completed', error: undefined })
  await service.close()
})
it('roundtrips a long tool response including a long single-line file by offset', async () => {
  const service = new CreationFeedbackService({ path: await fixture() } as ProjectInfo)
  const original = { items: ['林'.repeat(18013)] }
  const result = await service.compactToolResult('project_search',original) as {receiptId: string}
  let next: number | null = 0, text = ''
  do { const part = await service.readToolReceipt({ id: result.receiptId, offset: next, limit: 7000 }); text += part.text; next = part.nextOffset } while (next !== null)
  expect(JSON.parse(text)).toEqual(original)
  expect(await service.compactToolResult('apply_edits',original)).toBe(original)
  const input = [{ type:'message',role:'user',content:original.items[0] }, ...['a','b','c'].flatMap(call_id => [
    { type:'function_call',call_id,name:'exec_command' }, { type:'function_call_output',call_id,output:original.items[0] }
  ])]
  const resultHistory = await service.compactToolHistory(input)
  expect(resultHistory[0]).toEqual(input[0])
  expect(resultHistory.slice(-4)).toEqual(input.slice(-4))
  const indexed = JSON.parse((resultHistory[2] as {output:string}).output)
  expect((await service.readToolReceipt({id:indexed.receiptId,limit:100})).text).toHaveLength(100)
})
it('limits specialist MCP reads and writes to the declared files and keeps the interrupted draft', async () => {
  const root = await fixture()
  await fs.writeFile(path.join(root,'reference.txt'),'reference')
  const controller = new AbortController()
  let wrote!: () => void
  const written = new Promise<void>(resolve => { wrote = resolve })
  const task = new WorkbenchSpecialists(root,'scope','turn','sol',['model'],controller.signal,async (order, stage, signal) => {
    const skill = path.join(root, 'skill')
    await fs.mkdir(path.join(skill,'references'), {recursive:true})
    await fs.writeFile(path.join(skill,'references','quality.md'),'验收方法')
    expect(await specialistFile(order,stage,{operation:'read',path:'skill:references/quality.md'},signal,skill)).toHaveProperty('text','验收方法')
    await expect(specialistFile(order,stage,{operation:'read',path:'skill:references/../reference.txt'},signal,skill)).rejects.toThrow()
    expect(await specialistFile(order, stage, { operation:'read',path:'reference.txt' },signal)).toHaveProperty('text','reference')
    await expect(specialistFile(order, stage, { operation:'write',path:'reference.txt',content:'overwrite' },signal)).rejects.toThrow()
    await expect(specialistFile(order, stage, { operation:'read',path:'../foreign' },signal)).rejects.toThrow()
    await specialistFile(order,stage,{operation:'write',path:'lamp.bbmodel',content:'{"elements":[{"from":[0,0,0],"to":[1,2,3]}]}'},signal)
    wrote()
    await new Promise(resolve => signal.addEventListener('abort',resolve,{once:true})); signal.throwIfAborted()
    return {summary:'unused'}
  },vi.fn())
  const start = await task.call(order) as { taskId:string }
  await written
  controller.abort()
  await task.close()
  expect(await fs.readFile(path.join(root,'reference.txt'),'utf8')).toBe('reference')
  await expect(fs.stat(path.join(root,'lamp.bbmodel'))).rejects.toThrow()
  const resumed = new WorkbenchSpecialists(root,'scope','next','sol',['model'],new AbortController().signal,async (_,stage) => {
    expect(await fs.readFile(path.join(stage,'lamp.bbmodel'),'utf8')).toContain('elements')
    return {summary:'checked'}
  },vi.fn())
  await resumed.call({operation:'resume',taskId:start.taskId}); await resumed.settle()
  expect(await fs.readFile(path.join(root,'lamp.bbmodel'),'utf8')).toContain('elements')
  await resumed.close()
})

it('forwards a supplement to the original specialist and returns its acknowledgement and final receipt', async () => {
  const root = await fixture()
  let open!: () => void, finish!: () => void
  const ready = new Promise<void>(resolve => { open = resolve })
  const done = new Promise<void>(resolve => { finish = resolve })
  const received = vi.fn(async (_message: string) => {})
  const service = new WorkbenchSpecialists(root, 'messages', 'turn', 'fixture', [], new AbortController().signal, async order => {
    await ready
    const release = order.bindInput!(received)
    try { await done; return { summary: '已核对透明度' } }
    finally { release() }
  }, vi.fn())
  try {
    const { taskId } = await service.call({ operation: 'start', key: 'club', skill: 'diagnosis', request: '检查模型', acceptance: '回传结果', inputs: [], outputs: [] }) as { taskId: string }
    const input = { operation: 'message', taskId, message: '保留透明度' }
    await expect(service.call(input)).resolves.toMatchObject({ message: { status: 'pending' } })
    open()
    await vi.waitFor(() => expect(received).toHaveBeenCalledWith(expect.stringContaining('保留透明度')))
    await expect(service.call(input)).resolves.toMatchObject({ message: { status: 'received' } })
    expect(received).toHaveBeenCalledTimes(1)
    const time = new Date().toISOString()
    service.recordTrail(taskId, { kind: 'output', payload: { kind: 'tool', content: '读取模型', time,
      activity: { kind: 'tool', title: '读取模型', status: 'completed', startedAt: time } } })
    await expect(service.call({ operation: 'get', taskId, waitMs: 0 })).resolves.toMatchObject({
      status: 'running', progress: { stage: '读取模型', lastSuccess: '读取模型' }
    })
    finish(); await service.settle()
    expect(await service.collectUnread()).toContain('已核对透明度')
    expect(await service.collectUnread()).toBeUndefined()
    const trail = await service.readSession(taskId)
    expect(trail?.events.filter(event => event.kind === 'output' && event.payload.content === '已收到主代理补充')).toHaveLength(1)
    await expect(service.call({ operation: 'get', taskId })).resolves.toMatchObject({ status: 'completed', messages: [{ text: '保留透明度', status: 'received' }] })
    await expect(service.call(input)).rejects.toThrow('工单')
  } finally { open(); finish(); await service.close() }
})

it('reveals two independent diagnostic conclusions together and reuses both receipts on replay', async () => {
  const root = await fixture()
  await fs.writeFile(path.join(root, 'reference.txt'), 'same evidence')
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  const execute = vi.fn(async (item, stage: string) => {
    expect(await fs.readFile(path.join(stage, 'reference.txt'), 'utf8')).toBe('same evidence')
    if (item.key.endsWith(' B')) await waiting
    return { summary: '判断 ' + item.key }
  })
  const activity = vi.fn()
  const task = new WorkbenchSpecialists(root, 'chat', 'turn', 'sol', [], new AbortController().signal, execute, activity)
  const pair = { operation: 'diagnose-pair', key: '存档', inputs: ['reference.txt'], request: '排查读档异常', acceptance: '提供证据位置' }
  try {
    const started = await task.call(pair) as {taskId: string}[]
    const first = await task.call({ operation: 'get', taskId: started[0].taskId })
    expect(first, JSON.stringify(first)).toMatchObject({ status: 'completed', sealed: true, summary: undefined })
    const pending = await task.call({ operation: 'list' }) as {status: string; summary?: string; sealed?: boolean}[]
    expect(pending.map(r => r.status).sort()).toEqual(['completed','running'])
    expect(pending.every(r => r.sealed && !r.summary)).toBe(true)
    expect(JSON.stringify(activity.mock.calls)).not.toContain('判断 存档 A')
    finish(); await task.settle()
    expect(JSON.stringify(activity.mock.calls)).toContain('判断 存档 A')
    const rows = await task.call(pair) as {summary: string}[]
    expect(rows.map(r => r.summary)).toEqual(['判断 存档 A','判断 存档 B'])
    expect(execute).toHaveBeenCalledTimes(2)
  } finally { finish(); await task.close() }
})

it('checkpoints native editor geometry before the specialist finishes and preserves later explicit edits', async () => {
  const root = await fixture()
  await fs.writeFile(path.join(root, 'reference.txt'), 'model')
  const cube = (height: number) => JSON.stringify({ elements: [{ from: [0,0,0], to: [1,height,1] }] })
  const service: WorkbenchSpecialists = new WorkbenchSpecialists(root,'scope','turn','sol',['model'],new AbortController().signal,async (_,stage,signal,_model,checkpoint) => {
    expect(await checkpoint({file:'lamp.bbmodel',content:cube(2)})).toEqual(['lamp.bbmodel'])
    const [receipt] = await service.call({operation:'list'}) as { status: string; draftDirectory: string }[]
    expect(receipt.status).toBe('running')
    expect(await fs.readFile(path.join(root,receipt.draftDirectory,'lamp.bbmodel'),'utf8')).toBe(cube(2))
    await specialistFile(order,stage,{operation:'write',path:'lamp.bbmodel',content:cube(3)},signal)
    await checkpoint({ file:'lamp.bbmodel', content:cube(4) })
    expect(await fs.readFile(path.join(stage,'lamp.bbmodel'),'utf8')).toBe(cube(3))
    return { summary:'已重开' }
  },vi.fn())
  await service.call(order); await service.settle()
  expect(await fs.readFile(path.join(root,'lamp.bbmodel'),'utf8')).toBe(cube(3))
  await service.close()
})

it('opts in to an editable first draft and keeps explicit visual review and final delivery with the worker', () => {
  expect(requestsEditableDraft('先交第一版可编辑的 Blockbench 草稿，这一轮到草稿即可。')).toBe(true)
  expect(requestsEditableDraft('只要一个建模初稿，顺便把配方产量改为 3')).toBe(true)
  expect(requestsEditableDraft('Just an editable draft please')).toBe(true)
  for (const request of ['制作成品', '不能只交草稿，给我成品', '先交草稿，然后精修成品', '只要初稿，同时提供三视图']) {
    expect(requestsEditableDraft(request)).toBe(false)
  }
})

it('publishes a reopened new first draft even when the worker never sends a final message', async () => {
  const root = await fixture()
  const file = 'lamp.bbmodel'
  const data = JSON.stringify({ elements: [{ from: [0,0,0], to: [2,10,2] }] })
  const service = new WorkbenchSpecialists(root,'draft-chat','turn','sol',['modmind-blockbench-modeling'],new AbortController().signal,
    async (_order,_directory,signal,_model,checkpoint) => {
      await checkpoint({file, content:data})
      expect(signal.aborted).toBe(false)
      await checkpoint(undefined,inspectModelDraft(file, 'outdated model'))
      expect(signal.aborted).toBe(false)
      await checkpoint(undefined,inspectModelDraft(file, data))
      signal.throwIfAborted()
      throw Error('expected the host to stop this worker')
    }, vi.fn(),true)
  const assignment = { ...order, skill:'modmind-blockbench-modeling', inputs:[], finishTurn:true }
  const {taskId} = await service.call(assignment) as {taskId:string}
  const receipt = await service.call({operation:'get',taskId})
  expect(receipt).toMatchObject({status:'completed', modelCards:['[lamp.bbmodel](modmind-model:?path=lamp.bbmodel)']})
  expect(await fs.readFile(path.join(root,file),'utf8')).toBe(data)
  expect(service.delivery('已保存 lamp.bbmodel')).toContain('](modmind-model:')
  expect(service.delivery('[打开](modmind-model:?path=lamp.bbmodel)').match(/modmind-model:/g)).toHaveLength(1)
  await service.close()
})

it('resumes an interrupted first draft from its receipt after a restart without launching another worker', async () => {
  const root = await fixture()
  const file = 'lamp.bbmodel'
  const skill = 'modmind-blockbench-modeling'
  const original = new WorkbenchSpecialists(root,'scope','old-turn','sol',[skill],new AbortController().signal,
    async (_order,_stage,_signal,_model,checkpoint) => {
      await checkpoint({file,content:JSON.stringify({elements:[{ from:[0,0,0], to:[2,4,2] }]})})
      throw Error('Connection ended')
    },vi.fn())
  const {taskId} = await original.call({...order, inputs:[], skill}) as {taskId:string}
  await original.settle()
  await original.close()
  const worker = vi.fn(async () => { throw Error('unexpected second run') })
  const restored = new WorkbenchSpecialists(root,'scope','new-turn','sol',[skill],new AbortController().signal,worker,vi.fn(),true)
  await restored.call({operation:'resume', taskId, finishTurn:true})
  await restored.settle()
  expect(worker).not.toHaveBeenCalled()
  expect((await restored.call({operation:'get',taskId}))).toMatchObject({status:'completed',files:[file]})
  await restored.close()
})

it.each(['existing','multi','empty','conflict','cancel'])('preserves draft handling for %s', async mode => {
  const root = await fixture()
  const file = 'lamp.bbmodel'
  const data = JSON.stringify({ elements: [{ from: [0,0,0], to: [2,10,2] }] })
  const original = JSON.stringify({ elements: [{ from:[0,0,0], to:[1,1,1] }] })
  if (mode === 'existing') await fs.writeFile(path.join(root,file),original)
  const owner = new AbortController()
  const service = new WorkbenchSpecialists(root,'scope','turn','sol',['modmind-blockbench-modeling'],owner.signal,
    async (_order,stage,signal,_model,checkpoint) => {
      if (mode === 'conflict') await fs.writeFile(path.join(root,file),original)
      if (mode === 'multi') await fs.writeFile(path.join(stage,'notes.txt'),'stage notes')
      const source = mode==='empty'?'{"elements":[{}]}':data
      await checkpoint({file,content:source},inspectModelDraft(file, source))
      if (mode === 'cancel') owner.abort()
      signal.throwIfAborted()
      return { summary:'等待验收', draftOnly:true }
    },vi.fn(),true)
  const {taskId} = await service.call({ ...order, skill:'modmind-blockbench-modeling', inputs:[],outputs:mode==='multi'?[file,'notes.txt']:[file] }) as {taskId:string}
  await service.settle()
  expect(await fs.readFile(path.join(root,file),'utf8').catch(()=>undefined)).toBe(['existing','conflict'].includes(mode)?original:undefined)
  if (mode !== 'cancel') expect(await service.call({ operation:'get',taskId })).toMatchObject({status:mode==='conflict'?'ready':'draft'})
  await service.close()
})

it('records each specialist trajectory beside its receipt and pages it after a restart', async () => {
  const root = await fixture()
  const service = new WorkbenchSpecialists(root,'scope','turn','sol',['diagnosis'],new AbortController().signal,
    async (order) => {
      await appendSpecialistTrail(root, order.id, { kind: 'output', payload: { kind: 'delta', content: '核对兼容性', time: '2026-01-01T00:00:01Z', streamId: 'a' } })
      await appendSpecialistTrail(root, order.id, { kind: 'progress', payload: { id: 'p', stage: 'writing', title: '读取源码', detail: 'AeroCompat.java', status: 'running', time: '2026-01-01T00:00:02Z' } })
      await appendSpecialistTrail(root, order.id, { kind: 'output', payload: { kind: 'response', content: '## 结论\n\n缺少分发清单', time: '2026-01-01T00:00:03Z', streamId: 'a' } })
      return { summary: '## 结论' }
    }, vi.fn())
  const { taskId } = await service.call({ ...order, skill: 'diagnosis', inputs: [], outputs: [] }) as { taskId: string }
  await service.settle()
  const live = await service.readSession(taskId)
  expect(live).toMatchObject({ header: { taskId, skill: 'diagnosis' }, total: 3, finished: true, truncated: false })
  expect(live!.events.map(event => event.kind === 'output' ? event.payload.kind : event.payload.stage)).toEqual(['delta', 'writing', 'response'])
  // Paging is by event offset, never by a re-read of the whole file.
  expect((await service.readSession(taskId, 1, 1))!.events).toHaveLength(1)
  await service.close()
  // A restart has no live class instance; the page still resolves from the receipt.
  const restored = await findSpecialistSession(root, taskId)
  expect(restored).toMatchObject({ header: { taskId, phase: 'completed' }, total: 3, finished: true })
  expect(await findSpecialistSession(root, 'a'.repeat(64))).toBeUndefined()
})

it('stops recording a trajectory at its size budget instead of truncating the receipt', async () => {
  const root = await fixture()
  const id = 'b'.repeat(64)
  const chunk = 'x'.repeat(60_000)
  for (let index = 0; index < 40; index += 1) {
    await appendSpecialistTrail(root, id, { kind: 'output', payload: { kind: 'response', content: chunk, time: '2026-01-01T00:00:00Z' } })
  }
  const size = (await fs.stat(path.join(root, '.modmind', 'specialists', 'sessions', id + '.jsonl'))).size
  expect(size).toBeLessThanOrEqual(2 * 1024 * 1024)
  expect(size).toBeGreaterThan(0)
})

it('keeps the position of an omitted event, a later tail and the gap flag after reopening', async () => {
  const root = await fixture()
  const service = new WorkbenchSpecialists(root,'scope','turn','fixture',[],new AbortController().signal,
    async order => {
      for (const content of ['a'.repeat(1_100_000), 'b'.repeat(1_100_000), '最后的回执']) {
        service.recordTrail(order.id, { kind: 'output', payload: { kind: 'response', content, time: '2026-11-24' } })
      }
      return { summary: '保留完整交付摘要' }
    }, vi.fn())
  const { taskId } = await service.call({ ...order, skill: 'diagnosis', inputs: [], outputs: [] }) as { taskId: string }
  await service.settle()
  const first = await service.readSession(taskId, 0, 1)
  expect(first).toMatchObject({ truncated: true, total: 3, nextOffset: 1, finished: true })
  await service.close()
  const rest = await findSpecialistSession(root, taskId, 1, 2)
  expect(rest).toMatchObject({ truncated: true, total: 3, nextOffset: 3, header: { summary: '保留完整交付摘要' },
    events: [{ payload: { kind: 'warning', content: expect.stringContaining('省略') } }, { payload: { content: '最后的回执' } }] })
  expect(rest!.bytes).toBeLessThanOrEqual(2 * 1024 * 1024)
})

it('records a gap even when a full legacy trajectory has no room for the inline marker', async () => {
  const root = await fixture()
  const taskId = 'a'.repeat(64)
  const file = specialistTrailPath(root, taskId)
  const header = { taskId, key: 'test', skill: 'diagnosis', request: 'test', acceptance: '', inputs: [], outputs: [], model: 'fixture', startedAt: '', phase: 'completed' as const }
  const entry = (content: string) => ({ kind: 'output' as const, payload: { kind: 'response' as const, content, time: '2026-11-24' } })
  const capacity = 2 * 1024 * 1024
  const content = 'x'.repeat(capacity - Buffer.byteLength(JSON.stringify(entry('')) + '\n'))
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify(entry(content)) + '\n')
  expect(await readSpecialistSession(root, taskId, header, true, 1)).toMatchObject({ bytes: capacity, truncated: false, total: 1 })
  await appendSpecialistTrail(root, taskId, entry('overflow'))
  expect(await readSpecialistSession(root, taskId, header, true, 1)).toMatchObject({ bytes: capacity, truncated: true, total: 1, events: [] })
})

it('requires a repeated semantic failure after an actual source change before escalating', () => {  const state: CreationState = { revision: 1, requirements: [], logs: [], tasks: [],
    builds: ['a','b'].map(id => ({ id, path: '.', createdAt: '2', configurationHash: 'forge', sourceHash: id, status: 'built' })),
    checks: ['a','b'].map(id => ({ id, buildId: id, stage: 'interaction', passed: false, detail: '共享库存不同步', createdAt: '2' })) }
  expect(repeatedSemanticFailure(state, ['a','b'], '1')).toBe(true)
  expect(repeatedSemanticFailure(state, ['a','a'], '1')).toBe(false)
  expect(repeatedSemanticFailure(state, ['a','b'], '3')).toBe(false)
  state.builds[1].sourceHash = 'a'
  expect(repeatedSemanticFailure(state, ['a','b'], '1')).toBe(false)
})

it('blocks a coordinator finish that never dispatched the planned domains', async () => {
  const root = await fixture()
  const service = new WorkbenchSpecialists(root, 'dispatch', 'turn', 'sol', ['minecraft-mod-development', 'minecraft-content-assets'],
    new AbortController().signal, async (_order, stage) => {
      await fs.writeFile(path.join(stage, 'out.json'), '{}')
      return { summary: '已交付' }
    }, vi.fn())
  const planned = ['minecraft-mod-development', 'minecraft-content-assets']
  expect(service.missingDispatches(planned)).toEqual(planned)
  expect(() => service.assertDispatched(planned)).toThrow('minecraft-mod-development、minecraft-content-assets 还没有派出')
  try {
    await service.call({ operation: 'start', key: 'item', skill: planned[0], request: '做一个物品', acceptance: '可编译', inputs: [], outputs: ['out.json'] })
    await service.settle()
    // A dispatched domain counts even before its receipt is read; the unfinished one still blocks.
    expect(service.missingDispatches(planned)).toEqual(['minecraft-content-assets'])
    expect(() => service.assertDispatched(planned)).toThrow('minecraft-content-assets 还没有派出')
    await service.call({ operation: 'start', key: 'recipe', skill: planned[1], light: true, request: '配方产量改为 4', acceptance: '产量为 4', inputs: [], outputs: ['out.json'] })
    await service.settle()
    expect(() => service.assertDispatched(planned)).not.toThrow()
  } finally { await service.close() }
})

it('starts a batch of orders in one call and rejects oversized batches', async () => {
  const root = await fixture()
  const seen: string[] = []
  const service = new WorkbenchSpecialists(root, 'batch', 'turn', 'sol', ['minecraft-content-assets'], new AbortController().signal,
    async (order, stage) => {
      seen.push(order.key)
      await fs.writeFile(path.join(stage, order.outputs[0]), JSON.stringify({ key: order.key }))
      return { summary: '完成 ' + order.key }
    }, vi.fn())
  const order = (key: string) => ({ key, skill: 'minecraft-content-assets', request: '改配方 ' + key, acceptance: '产量正确', inputs: [], outputs: [key + '.json'] })
  try {
    const started = await service.call({ operation: 'batch', orders: [order('a'), order('b'), order('c')] }) as { taskId: string }[]
    expect(started.map(receipt => receipt.taskId)).toHaveLength(3)
    await service.settle()
    expect(seen.sort()).toEqual(['a', 'b', 'c'])
    for (const receipt of started) expect(await service.call({ operation: 'get', taskId: receipt.taskId })).toMatchObject({ status: 'completed' })
    await expect(service.call({ operation: 'batch', orders: Array.from({ length: MAX_BATCH_ORDERS + 1 }, (_, index) => order('x' + index)) })).rejects.toThrow('一次最多派发')
    await expect(service.call({ operation: 'batch', orders: [] })).rejects.toThrow('批量派工需要至少一项工作')
  } finally { await service.close() }
})

it('queues orders beyond the parallel limit instead of failing the dispatch', async () => {
  const root = await fixture()
  let active = 0
  let peak = 0
  const service = new WorkbenchSpecialists(root, 'queue', 'turn', 'sol', ['minecraft-content-assets'], new AbortController().signal,
    async (order, stage) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise(resolve => setTimeout(resolve, 20))
      active -= 1
      await fs.writeFile(path.join(stage, order.outputs[0]), JSON.stringify({ key: order.key }))
      return { summary: order.key }
    }, vi.fn())
  const orders = Array.from({ length: MAX_PARALLEL_SPECIALISTS + 2 }, (_, index) => ({
    key: 'q' + index, skill: 'minecraft-content-assets', request: '改配方 ' + index, acceptance: '正确', inputs: [], outputs: ['q' + index + '.json']
  }))
  try {
    const started = await service.call({ operation: 'batch', orders }) as { taskId: string; status: string }[]
    // Every order is accepted at once; the extra ones wait for a slot rather than erroring.
    expect(started).toHaveLength(MAX_PARALLEL_SPECIALISTS + 2)
    expect(started.some(receipt => receipt.status === 'queued')).toBe(true)
    await service.settle()
    expect(peak).toBeLessThanOrEqual(MAX_PARALLEL_SPECIALISTS)
    for (const receipt of started) expect(await service.call({ operation: 'get', taskId: receipt.taskId })).toMatchObject({ status: 'completed' })
  } finally { await service.close() }
})

