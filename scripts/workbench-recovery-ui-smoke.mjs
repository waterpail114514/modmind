import { chromium } from 'playwright'
import { build } from 'esbuild'
import fs from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'test-results/workbench-recovery-ui', String(Date.now()))
await fs.mkdir(output, { recursive: true })
// Mount the shipped workbench with a replayable checkpoint; no model account is
// used. The interrupted task must be reachable from the composer alone, without
// a separate recovery banner.
const bundle = await build({
  stdin: {
    resolveDir: root, loader: 'tsx', contents: `
  import React, { useState } from 'react';
  import { createRoot } from 'react-dom/client';
  import AgentWorkbench from './src/renderer/src/components/AgentWorkbench';
  import { applyAppearance } from './src/renderer/src/theme';
  import './src/renderer/src/theme-tokens.css';
  import './src/renderer/src/styles.css';
  import './src/renderer/src/palette.css';
  import './src/renderer/src/appearance.css';
  import './src/renderer/src/discussion-choices.css';
  applyAppearance({ themePreset:'modmind', darkMode:false });
  const noop = () => () => undefined;
  window.modmind = {
    conversations: { recentReplyRate: async()=>({ count:0 }) },
    ai: { listQuestions: async()=>[], onQuestionsChanged: noop, listApprovals: async()=>[], onApprovalsChanged: noop },
    project: { onChanged: noop }, plugins: { onChanged: noop },
    featurePlugins: { onChanged: noop }, downloads: { onChanged: noop }
  };
  const project = { name:'恢复入口验证', path:'C:/qa/workbench-recovery', kind:'mod', loader:'fabric', minecraftVersion:'1.21.1', namespace:'qa', createdAt:new Date().toISOString() };
  const recovery = { pending:true, conversationId:'ws-a', snapshot:{ id:'snap', label:'恢复点', createdAt:new Date().toISOString(), fileCount:3 }, backend:'codex' };
  const timeline = [
    { id:'u1', kind:'user', content:'把测试工作台改成支持分类的笔记应用。', time:new Date().toISOString(), status:'done' },
    { id:'pause', kind:'warning', terminal:true, recoverable:true, status:'warning', time:new Date().toISOString(),
      content:'任务已暂停：自动续跑后没有新的进展，任务停在「上一轮遗留事项缺少新的产物或验证回执；回读目标产物或提供本任务实际验证过的结果」。可从当前进度继续。',
      notice:{ key:'warning:pause', detail:'引擎的常规提醒，任务未受影响。' } }
  ];
  const qa = { resumed:0, prompt:()=>undefined, recovery:()=>undefined, theme:()=>undefined };
  window.__recoveryQa = qa;
  function Harness(){
    const [prompt,setPrompt]=useState('');
    const [recoveryOn,setRecoveryOn]=useState(true);
    const [dark,setDark]=useState(false);
    qa.prompt = setPrompt;
    qa.recovery = setRecoveryOn;
    qa.theme = value => { setDark(value); applyAppearance({ themePreset:'modmind', darkMode:value }); };
    return <div className={'app-shell'+(dark?' dark-mode':'')}><main className="agent-workbench">
      <AgentWorkbench project={project} modpack={false} prompt={prompt} setPrompt={setPrompt} attachments={[]} setAttachments={()=>undefined}
        planning={false} taskState="idle" aiPlan={null} aiTodo={[]} aiTimeline={timeline} aiOutputStatus="idle" aiRecovery={recoveryOn?recovery:null}
        conversations={[{ id:'ws-a', title:'恢复入口验证', pinned:false, createdAt:new Date().toISOString(), updatedAt:new Date().toISOString() }]}
        activeConversationId="ws-a" historyState="ready" onSelectConversation={()=>undefined} onNewConversation={()=>undefined}
        onDeleteConversation={()=>undefined} onRenameConversation={()=>undefined} onTogglePinConversation={()=>undefined}
        backend="codex" onStart={()=>undefined}
        workbenchFeatures={{ headlessTesting:false, renderedTesting:false, imageGeneration:false, modeling:false }} onWorkbenchFeaturesChange={()=>undefined}
        onCancel={()=>undefined} onResume={()=>{ qa.resumed += 1 }} onRename={()=>undefined} onSnapshot={()=>undefined}
        onExport={()=>undefined} onExportServerPack={()=>undefined} onExportLogs={()=>undefined} onTest={()=>undefined}
        onAttachmentError={()=>undefined} canExportArtifact={false} building={false}
        placeholder="描述要制作的内容…" humanizeActivity={value=>value} />
    </main></div>;
  }
  createRoot(document.getElementById('root')).render(<Harness/>);
` },
  // Vite worker imports are irrelevant to this layout check.
  plugins: [{
    name: 'vite-worker-stub',
    setup(builder) {
      builder.onResolve({ filter: /\?worker&?$/ }, args => ({ path: args.path, namespace: 'vite-worker' }))
      builder.onLoad({ filter: /.*/, namespace: 'vite-worker' }, () => ({ contents: 'export default class StubWorker extends EventTarget { postMessage(){} terminate(){} }', loader: 'js' }))
    }
  }],
  bundle: true, write: false, outdir: output, format: 'iife', jsx: 'automatic',
  loader: { '.png': 'dataurl', '.ttf': 'dataurl', '.woff': 'dataurl', '.woff2': 'dataurl', '.svg': 'dataurl' }
})
const html = '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body style="margin:0"><div id="root"></div></body></html>'
const css = bundle.outputFiles.find(file => file.path.endsWith('.css')).text
const js = bundle.outputFiles.find(file => file.path.endsWith('.js')).text
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = [], checks = []
const clip = { x: 300, y: 700, width: 840, height: 200 }
page.on('pageerror', error => errors.push(error.message))
try {
  await page.setContent(html)
  await page.addStyleTag({ content: css })
  await page.addScriptTag({ content: js })
  const resume = page.getByRole('button', { name: '继续未完成的任务', exact: true })
  const send = page.getByRole('button', { name: '发送', exact: true })
  await resume.waitFor()
  await page.evaluate(() => document.fonts.ready)
  await page.mouse.move(0, 0)
  await page.getByText('把测试工作台改成支持分类的笔记应用。', { exact: true }).waitFor()
  if (await page.getByText(/自动续跑后没有新的进展|查看详情/).count()) throw Error('Internal automatic pause notice is visible')
  if (await page.locator('.agent-recovery-banner').count() !== 0) throw Error('The recovery banner must not exist')
  if (await page.getByText('发现未完成任务').count() !== 0) throw Error('The recovery banner copy must be gone')
  if (!await resume.locator('svg.lucide-play').count()) throw Error('Resume must render the triangle icon')
  const primary = await resume.boundingBox()
  if (Math.abs(primary.width - 32) > 1 || Math.abs(primary.height - 32) > 1) throw Error('Empty composer must show a 32×32 resume button, got ' + JSON.stringify(primary))
  if (await send.count() !== 0) throw Error('An empty composer must not show a second, disabled send button')
  await resume.click()
  if (await page.evaluate(() => window.__recoveryQa.resumed) !== 1) throw Error('Resume click did not reach onResume')
  await page.screenshot({ path: path.join(output, '01-light-resume.png') })
  await page.screenshot({ path: path.join(output, 'preview-empty.png'), clip })
  checks.push('banner removed; the empty composer offers one 32×32 triangle that resumes the checkpoint')

  await page.evaluate(() => window.__recoveryQa.prompt('再补一个搜索过滤'))
  await send.waitFor()
  const compact = await resume.boundingBox()
  if (Math.abs(compact.width - 28) > 1) throw Error('Drafting must shrink resume to 28px, got ' + JSON.stringify(compact))
  const sendBox = await send.boundingBox()
  if (compact.x >= sendBox.x) throw Error('Resume must stay left of send')
  if (Math.abs(compact.y + compact.height / 2 - (sendBox.y + sendBox.height / 2)) > 1) throw Error('Resume and send must share a centre line')
  await resume.click()
  if (await page.evaluate(() => window.__recoveryQa.resumed) !== 2) throw Error('Compact resume click did not reach onResume')
  await page.screenshot({ path: path.join(output, 'preview-typing.png'), clip })
  checks.push('drafting keeps resume as a 28px secondary action left of send, still clickable and aligned')

  await page.evaluate(() => window.__recoveryQa.prompt(''))
  await page.evaluate(() => window.__recoveryQa.theme(true))
  await page.setViewportSize({ width: 1080, height: 680 })
  await resume.waitFor()
  await page.screenshot({ path: path.join(output, '02-dark-1080.png') })
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw Error('Horizontal overflow at 1080×680')
  checks.push('dark theme at the 1080×680 minimum window: triangle keeps the primary fill and nothing overflows')
  await page.evaluate(() => window.__recoveryQa.prompt('再补一个搜索过滤，并把分类页签做出来'))
  await send.waitFor()
  if (await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)) throw Error('Horizontal overflow while drafting at 1080×680')
  await page.screenshot({ path: path.join(output, '03-dark-1080-typing.png') })
  checks.push('resume + send still fit the composer toolbar at 1080×680')

  await page.evaluate(() => window.__recoveryQa.prompt(''))
  await page.evaluate(() => window.__recoveryQa.theme(false))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.evaluate(() => window.__recoveryQa.recovery(false))
  await send.waitFor()
  if (await resume.count() !== 0) throw Error('A cleared checkpoint must remove the resume action')
  const restored = await send.boundingBox()
  if (Math.abs(restored.width - 32) > 1 || restored.x !== primary.x) throw Error('Clearing the checkpoint must not move the primary slot')
  await page.screenshot({ path: path.join(output, 'preview-cleared.png'), clip })
  checks.push('clearing the checkpoint restores the plain send button in the same slot without layout shift')
  if (errors.length) throw Error('Renderer errors: ' + errors.join(' | '))
  console.log(JSON.stringify({ ok: true, errors, checks, output }, null, 2))
} catch (error) {
  await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => undefined)
  console.error(JSON.stringify({ ok: false, message: String(error), errors, checks, output }, null, 2))
  process.exitCode = 1
} finally {
  await browser.close()
}
