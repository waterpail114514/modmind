import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'test-results/specialist-session', String(Date.now()))
await fs.mkdir(output, { recursive: true })
// Mount the shipped page and the shipped specialist row against a stubbed preload.
// No model account is used; every event comes from the fixture below.
const bundle = await build({ stdin: { resolveDir: root, loader: 'tsx', contents: `
  import React from 'react';
  import { createRoot } from 'react-dom/client';
  import SpecialistSession from './src/renderer/src/components/SpecialistSession';
  import AgentActivityList from './src/renderer/src/components/AgentActivityList';
  import { ChatProcess } from './src/renderer/src/components/ChatProcess';
  import AgentMessage from './src/renderer/src/components/AgentMessage';
  import AgentReasoning from './src/renderer/src/components/AgentReasoning';
  import { describeWorkRow, presentChat } from './src/renderer/src/chatPresentation';
  import { applyAppearance } from './src/renderer/src/theme';
  import './src/renderer/src/theme-tokens.css';
  import './src/renderer/src/styles.css';
  import './src/renderer/src/palette.css';
  import './src/renderer/src/appearance.css';
  import './src/renderer/src/workspace-chrome.css';
  const time = '2026-11-24T05:00:00.000Z';
  const events = [
    { kind:'output', payload:{ kind:'delta', content:'先确认 AeroCompat 的分发清单是否齐全。', time, streamId:'a' } },
    { kind:'output', payload:{ kind:'tool', content:'读取 src/main/AeroCompat.java', time, activity:{ kind:'file', title:'读取文件', status:'completed', startedAt:time, completedAt:time, files:[{ path:'src/main/AeroCompat.java', operation:'edit', added:4, removed:1 }] }, itemId:'f1', streamId:'t:f1' } },
    { kind:'output', payload:{ kind:'tool', content:'运行命令', time, activity:{ kind:'command', title:'运行命令', command:'rg -n "registerServer" src', status:'completed', startedAt:time, completedAt:time, output:'src/main/AeroCompat.java:41: registerServer()' }, itemId:'c1', streamId:'t:c1' } },
    { kind:'progress', payload:{ id:'p1', stage:'writing', title:'核对兼容性', detail:'跨模组查找点', status:'success', time } },
    { kind:'output', payload:{ kind:'reasoning', content:'', time, reasoning:{ phase:'completed', summary:['已确认三处注册点。'], text:[] } } },
    { kind:'output', payload:{ kind:'response', content:'## 结论\\n\\n缺少服务端分发清单，需要在 build.gradle 补一条。', time, streamId:'a' } },
    { kind:'output', payload:{ kind:'answer', content:'## 结论\\n\\n缺少服务端分发清单，需要在 build.gradle 补一条。', time, streamId:'a' } }
  ];
  const header = { taskId:'a'.repeat(64), key:'aero-compat', skill:'diagnosis', request:'核对 AeroCompat 的专服兼容性', acceptance:'给出证据与缺项', inputs:['src/main/AeroCompat.java'], outputs:[], model:'codex / deepseek-v4.1-flash', startedAt:time, finishedAt:time, phase:'completed' };
  const longParentTitle = '核对项目知识里的分发清单并处理已发现的冲突';
  const longRequest = '核对本包的服务端兼容性以及多个优化模组的交互风险';
  const specialistItem = { id:'specialist-1', kind:'tool', content:'专项调查', time, status:'done', activity:{ kind:'tool', tool:'workbench_specialist', title:'专项调查', status:'completed', startedAt:time, completedAt:time, specialist:{ taskId:header.taskId, request:header.request, skill:'diagnosis', phase:'completed', sealed:false }, detail:'aero-compat · diagnosis · codex / deepseek-v4.1-flash · 38 秒 · 输入 11123 token · 输出 792 token · ## 结论' } };
  window.modmind = { ai: { onRunElapsed(listener) { window.__clock = listener; return () => { window.__clock = undefined; }; } }, conversations: { specialistSession: async (project, taskId, offset) => {
    const gap = !!window.__gap;
    const recorded = gap ? [...events.slice(0,2), {kind:'output',payload:{kind:'warning',time,content:'这条过程记录超过剩余容量，已省略正文。',notice:{key:'specialist-trail-gap:200',detail:'回放记录缺失'},terminal:false,recoverable:true}}, ...events.slice(2)] : events;
    return { header, events:recorded.slice(offset), nextOffset:recorded.length, total:recorded.length, truncated:gap, finished:!window.__live, bytes:4096 }
  } }, project: { readImageAsset: async () => '' } };
  function Harness(){
    const [mode,setMode] = React.useState('page');
    const [expanded, setExpanded] = React.useState(true);
    const command = { id:'shell', kind:'tool', time, content:'运行命令', status:'done', activity:{ kind:'command', title:'运行命令', status:'completed', command:'gradle check' } };
    const groups = [command, specialistItem].map(item=>({ id:item.id, kind:'tool-group', items:[item] }));
    const note = { id:'note', kind:'response', time, content:'正在核对回执。' };
    groups.push({ id:'thought', kind:'thinking', time, content:'已经找到构建配置。' }, note);
    const live = mode === 'row-live';
    const runningCommand = { ...command, status:'running', activity:{ ...command.activity, status:'running' } };
    const timing = { runId:'resumed-attempt', startMs:500, endMs:500 };
    runningCommand.timing = timing;
    const liveRows = [{ id:'old-question', kind:'user', time, content:'继续' }, { id:'live-tools', kind:'tool-group', items:[runningCommand] }, { id:'live-thought', kind:'reasoning', status:'running', time, timing, reasoning:{ phase:'running', summary:[], text:['正在读取构建配置。'] } }];
    const presented = presentChat(live ? liveRows : groups, describeWorkRow).lines;
    const renderRow = row => row.kind === 'user' ? <p>{row.content}</p> : row.kind === 'response'
      ? <AgentMessage role="assistant"><p>{row.content}</p></AgentMessage>
      : row.kind === 'reasoning' ? <AgentReasoning reasoning={row.reasoning} running={live} />
      : <AgentActivityList items={row.items} onOpenFile={()=>{}} onOpenSpecialist={(id,request)=>{window.__openedSpecialist={id,request}}} />;
    window.__qa = { mode: value => setMode(value), theme: value => applyAppearance({ themePreset:'modmind', darkMode:value }) };
    return <div className="app-shell"><main className="main-content" data-view="workspace">
      { mode !== 'row' && !live
        ? <SpecialistSession projectPath="C:/p" taskId={header.taskId} title={mode === 'long' ? longRequest : undefined} parentTitle={mode === 'long' ? longParentTitle : "调研 dsh 的 AI 上下文处理实现"} conversationRail={{ expanded, onToggle: () => setExpanded(value => !value) }} onBack={()=>window.__backed=true} onOpenFile={file=>window.__openedFile=file} />
        : <section style={{padding:'40px 24px'}}>{presented.map(line => line.steps ? <ChatProcess key={line.id} line={line} renderRow={renderRow}/> : <React.Fragment key={line.id}>{renderRow(line.row)}</React.Fragment>)}<AgentMessage role="assistant"><p>核对完成。</p></AgentMessage><span className="agent-activity-list" hidden /></section> }
    </main></div>;
  }
  applyAppearance({ themePreset:'modmind', darkMode:false });
  createRoot(document.getElementById('root')).render(<Harness/>);
` }, bundle: true, write: false, outdir: output, format: 'iife', jsx: 'automatic', loader: { '.png': 'dataurl' } })

const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:0"><div id="root"></div></body></html>'
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = [], checks = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.setContent(html)
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
  await page.getByText('核对 AeroCompat 的专服兼容性', { exact: true }).waitFor()
  await page.evaluate(() => document.fonts.ready)
  // The trajectory uses the workbench transcript, so its answer and tool groups exist.
  await page.getByText('缺少服务端分发清单，需要在 build.gradle 补一条。', { exact: true }).waitFor()
  if (!await page.locator('.main-content .specialist-session .agent-conversation').count()) throw Error('Specialist trajectory is not rendered with the workbench transcript')
  if (!await page.locator('.specialist-session .agent-activity-heading').count()) throw Error('Specialist tool steps are not grouped like the main turn')
  await page.screenshot({ path: path.join(output, '01-light-1440.png') })
  // Breadcrumb leaves the page instead of opening a modal.
  await page.getByRole('button', { name: '调研 dsh 的 AI 上下文处理实现', exact: true }).click()
  if (await page.evaluate(() => window.__backed) !== true) throw Error('Breadcrumb did not return to the coordinator')
  await page.getByRole('button', { name: '收起工作台侧栏' }).click()
  await page.getByRole('button', { name: '展开工作台侧栏' }).waitFor()
  const details = page.locator('summary[aria-label="专员详情"]')
  await details.click()
  await page.locator('summary[aria-label="专员详情"][aria-expanded="true"]').waitFor()
  await page.locator('.specialist-session-details').getByText('src/main/AeroCompat.java', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.specialist-session-details').waitFor({ state: 'hidden' })
  checks.push('specialist page reuses the workbench transcript and groups tool steps identically')
  // The coordinator row opens it, and carries the receipt id.
  await page.evaluate(() => window.__qa.mode('row'))
  const process = page.locator('.chat-process')
  const toggle = process.getByRole('button', { name: '运行了命令', exact: true })
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await process.locator('.chat-process-step').count(), 0)
  await page.getByText('正在核对回执。', { exact: true }).waitFor()
  await toggle.press('Enter')
  const collaboration = process.locator(':scope > details.specialist-process')
  await collaboration.locator('summary').first().waitFor()
  if (await collaboration.evaluate(el => el.open || getComputedStyle(el).borderTopWidth !== '0px' || getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)')) throw Error('Specialist step must start folded without a card')
  const command = process.locator(':scope > .chat-process-step > button').first()
  const summary = collaboration.locator(':scope > summary')
  const [toolBox, specialistBox] = await Promise.all([command.boundingBox(), summary.boundingBox()])
  if (!toolBox || !specialistBox || toolBox.x !== specialistBox.x || Math.abs(toolBox.height - specialistBox.height) > 1) throw Error('Tool and specialist steps must align')
  const color = locator => locator.evaluate(el => getComputedStyle(el).color)
  const thoughts = process.getByRole('button', { name: '思考摘要' })
  for (const dark of [false, true]) {
    await page.evaluate(darkMode => window.__qa.theme(darkMode), dark)
    const grey = await color(page.locator('span.agent-activity-list[hidden]'))
    for (const step of [process.locator('.chat-process-toggle'), command, summary, thoughts]) {
      assert.equal(await color(step), grey)
      await step.hover()
      assert.equal(await color(step), grey)
    }
    const answerColor = await color(page.getByText('核对完成。', { exact: true }))
    assert.notEqual(answerColor, grey)
    assert.equal(await color(page.getByText('正在核对回执。', { exact: true })), answerColor)
    await command.click()
    const activity = process.locator('.agent-activity-line')
    await activity.click()
    assert.equal(await color(command), grey)
    assert.equal(await color(activity), grey)
    assert.equal(await color(process.locator('.agent-activity-detail code')), grey)
    await command.click()
    await thoughts.click()
    assert.equal(await color(process.getByText('已经找到构建配置。')), grey)
    await thoughts.click()
    await summary.click()
    const title = collaboration.locator('.specialist-title')
    await title.hover()
    assert.equal(await color(title), grey)
    await summary.click()
  }
  await page.evaluate(() => window.__qa.theme(false))
  checks.push('process labels, commentary, specialist and tool details use the local activity grey in both themes, including hover and disclosure')
  await process.locator('.chat-process-toggle').click()
  await collaboration.waitFor({ state:'hidden' })
  await process.locator('.chat-process-toggle').click()
  await page.screenshot({ path: path.join(output, '02-folded-1440.png') })
  await summary.press('Enter')
  const row = page.getByRole('button', { name: /核对 AeroCompat 的专服兼容性/ })
  await row.waitFor()
  await row.click()
  const opened = await page.evaluate(() => window.__openedSpecialist)
  if (!opened || opened.id !== 'a'.repeat(64)) throw Error('Specialist row did not hand its receipt id to the page')
  await page.screenshot({ path: path.join(output, '02-row-1440.png') })
  await page.evaluate(() => window.__qa.mode('row-live'))
  const liveToggle = process.locator('.chat-process-toggle')
  await liveToggle.getByText('进行中', { exact: true }).waitFor()
  await page.waitForFunction(() => typeof window.__clock === 'function')
  await page.evaluate(() => window.__clock([{ runId:'resumed-attempt', elapsedMs:6500 }]))
  await liveToggle.getByText('已用时 6 秒', { exact:true }).waitFor()
  await page.evaluate(() => window.__clock([{ runId:'another-attempt', elapsedMs:9167000 }]))
  await liveToggle.locator('time').waitFor({ state:'detached' })
  await page.evaluate(() => window.__clock([{ runId:'resumed-attempt', elapsedMs:6500 }]))
  await liveToggle.getByText('已用时 6 秒', { exact:true }).waitFor()
  await page.screenshot({ path:path.join(output,'02-resumed-process.png'), clip:await liveToggle.boundingBox() })
  checks.push('resumed process displays six active seconds and ignores old questions and unrelated concurrent clocks')
  await liveToggle.click()
  for (const dark of [false, true]) {
    await page.evaluate(value => window.__qa.theme(value), dark)
    const grey = await color(page.locator('span.agent-activity-list[hidden]'))
    assert.equal(await color(process.locator('.chat-process-toggle')), grey)
    const running = process.getByRole('button', { name:'正在运行命令', exact:true })
    await running.click()
    const activity = process.locator('.agent-activity-item.is-running .agent-activity-line')
    await activity.hover()
    assert.equal(await color(activity), grey)
    await running.click()
    const thinking = process.locator('.chat-process-step > button').filter({ hasText:'正在思考' })
    await thinking.click()
    const disclosure = process.locator('.agent-disclosure-header')
    await disclosure.hover()
    assert.equal(await color(disclosure), grey)
    await disclosure.click()
    await process.locator('.agent-reasoning-content summary').click()
    assert.equal(await color(process.getByText('正在读取构建配置。')), grey)
    await thinking.click()
  }
  // A failure stays on the specialist row, never in the coordinator transcript.
  await page.evaluate(() => { window.__gap = true; window.__live = true; window.__qa.mode('long') })
  await page.getByText('缺少服务端分发清单，需要在 build.gradle 补一条。', { exact: true }).waitFor()
  await page.evaluate(() => window.__qa.theme(true))
  await page.setViewportSize({ width: 1080, height: 680 })
  await page.getByRole('heading', { name: '核对本包的服务端兼容性以及多个优化模组的交互风险', exact: true }).waitFor()
  const gapNotice = page.getByText('部分过程记录缺失，当前仅显示已保存且可读取的内容。', { exact: true })
  await gapNotice.waitFor()
  await page.getByText('这条过程记录超过剩余容量，已省略正文。', { exact: true }).waitFor()
  const live = page.getByText('专员仍在工作，记录会持续更新', { exact: true })
  await live.waitFor()
  await page.evaluate(() => { window.__live = false })
  await live.waitFor({ state: 'hidden' })
  await gapNotice.waitFor()
  checks.push('an omitted event stays between real entries; the gap is visible during recording and after completion')
  await page.screenshot({ path: path.join(output, '03-dark-1080.png') })
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  if (overflow) throw Error('Horizontal overflow at minimum desktop size')
  const crumbs = await page.locator('.specialist-session-crumb [data-truncated]').evaluateAll(nodes => nodes.map(node => ({
    length: [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(node.textContent)].length,
    mask: getComputedStyle(node).maskImage
  })))
  if (crumbs.length !== 2 || crumbs.some(crumb => crumb.length !== 20 || crumb.mask === 'none')) throw Error('Long breadcrumb titles must fade at 20 characters')
  await page.getByText('专项调查 · 已完成', { exact: true }).waitFor()
  checks.push('row opens the page; dark theme and 1080x680 keep the breadcrumb and column intact')
  if (errors.length) throw Error(errors.join('\n'))
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ checks, errors }, null, 2))
  console.log(JSON.stringify({ output, checks, errors }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  throw error
} finally { await browser.close() }
