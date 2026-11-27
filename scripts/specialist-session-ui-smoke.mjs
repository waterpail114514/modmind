import { chromium } from 'playwright'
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
  import { applyAppearance } from './src/renderer/src/theme';
  import './src/renderer/src/theme-tokens.css';
  import './src/renderer/src/styles.css';
  import './src/renderer/src/palette.css';
  import './src/renderer/src/appearance.css';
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
  const specialistItem = { id:'specialist-1', kind:'tool', content:'专项调查', time, status:'done', activity:{ kind:'tool', tool:'workbench_specialist', title:'专项调查', status:'completed', startedAt:time, completedAt:time, specialist:{ taskId:header.taskId, request:header.request, skill:'diagnosis', phase:'completed', sealed:false }, detail:'aero-compat · diagnosis · codex / deepseek-v4.1-flash · 38 秒 · 输入 11123 token · 输出 792 token · ## 结论' } };
  window.modmind = { conversations: { specialistSession: async (project, taskId, offset) => {
    const gap = !!window.__gap;
    const recorded = gap ? [...events.slice(0,2), {kind:'output',payload:{kind:'warning',time,content:'这条过程记录超过剩余容量，已省略正文。',notice:{key:'specialist-trail-gap:200',detail:'回放记录缺失'},terminal:false,recoverable:true}}, ...events.slice(2)] : events;
    return { header, events:recorded.slice(offset), nextOffset:recorded.length, total:recorded.length, truncated:gap, finished:!window.__live, bytes:4096 }
  } }, project: { readImageAsset: async () => '' } };
  function Harness(){
    const [mode,setMode] = React.useState('page');
    window.__qa = { mode: value => setMode(value), theme: value => applyAppearance({ themePreset:'modmind', darkMode:value }) };
    return <div className="app-shell"><main className="main-content" data-view="workspace">
      { mode === 'page'
        ? <SpecialistSession projectPath="C:/p" taskId={header.taskId} parentTitle="调研 dsh 的 AI 上下文处理实现" onBack={()=>window.__backed=true} onOpenFile={file=>window.__openedFile=file} />
        : <section style={{padding:'40px 24px'}}><AgentActivityList items={[specialistItem]} onOpenFile={()=>{}} onOpenSpecialist={(id,request)=>{window.__openedSpecialist={id,request}}} /></section> }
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
  checks.push('specialist page reuses the workbench transcript and groups tool steps identically')
  // The coordinator row opens it, and carries the receipt id.
  await page.evaluate(() => window.__qa.mode('row'))
  const row = page.getByRole('button', { name: /核对 AeroCompat 的专服兼容性/ })
  await row.waitFor()
  await row.click()
  const opened = await page.evaluate(() => window.__openedSpecialist)
  if (!opened || opened.id !== 'a'.repeat(64)) throw Error('Specialist row did not hand its receipt id to the page')
  await page.screenshot({ path: path.join(output, '02-row-1440.png') })
  // A failure stays on the specialist row, never in the coordinator transcript.
  await page.evaluate(() => { window.__gap = true; window.__live = true; window.__qa.mode('page') })
  await page.getByText('缺少服务端分发清单，需要在 build.gradle 补一条。', { exact: true }).waitFor()
  await page.evaluate(() => window.__qa.theme(true))
  await page.setViewportSize({ width: 1080, height: 680 })
  await page.getByText('核对 AeroCompat 的专服兼容性', { exact: true }).waitFor()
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
  const crumbs = await page.locator('.specialist-crumb-current').innerText()
  if (crumbs !== '核对 AeroCompat 的专服兼容性') throw Error('Breadcrumb lost the specialist request')
  checks.push('row opens the page; dark theme and 1080x680 keep the breadcrumb and column intact')
  if (errors.length) throw Error(errors.join('\n'))
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ checks, errors }, null, 2))
  console.log(JSON.stringify({ output, checks, errors }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {})
  throw error
} finally { await browser.close() }
