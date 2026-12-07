import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'test-results', 'inspiration-choices')
await mkdir(output, { recursive: true })
const bundle = await build({
  absWorkingDir: root, entryPoints: ['scripts/fixtures/inspiration-choices.jsx'], bundle: true,
  outdir: output, write: false, jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'empty', '.webp': 'empty', '.svg': 'empty' }
})
const browser = await chromium.launch({ executablePath: chromium.executablePath() })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.setContent('<html lang="zh-CN" data-theme-preset="modmind" data-theme-mode="light"><div id="root"></div></html>')
  await page.addStyleTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.css')).text })
  await page.addStyleTag({ content: '#sample { box-sizing: border-box; width: min(760px, calc(100vw - 370px)); padding: 22px; background: var(--theme-surface); }' })
  await page.addScriptTag({ content: bundle.outputFiles.find(file => file.path.endsWith('.js')).text })
  const q = { text: '30% 推进上限的基准怎么定？', blocking: true, options: [
    { label: '峰值硬 0 + 零风不钳', reason: '平静期正常自航，峰值期完全停止自航。' },
    { label: '只修零风不钳', reason: '平静期恢复自航，峰值期保留平日 30% 的弱推进。' },
    { label: '保持现状', reason: '沿用现有推进规则，零风时的推进上限为 0。' }
  ] }
  const rate = '让峰值的加料消耗速率提高到平时的 2–3 倍。'
  const queue = '允许玩家提前备料，通过投料线自动供给。'
  const open = async (input, props) => {
    await page.evaluate(([value, overrides]) => window.showChoices(value, overrides), [input, props])
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  }
  const sent = () => page.evaluate(() => window.sent)
  const submit = page.locator('.workbench-question-send')
  const check = name => page.getByRole('checkbox', { name, exact: true })
  const option = text => page.locator('.workbench-question-options label').filter({ hasText: text })
  const inputs = { questions: [q], suggestions: [{ text: rate }] }
  await open(inputs)
  assert.ok(await submit.isDisabled())
  await check(rate).check()
  assert.deepEqual(await sent(), [])
  await option('保持现状').click()
  await page.mouse.move(0, 0)
  await page.locator('#sample').screenshot({ path: path.join(output, 'inspiration-choices.png') })
  await submit.click()
  assert.deepEqual(await sent(), [q.text + '\n我的选择：保持现状\n\n采用建议：' + rate])

  await page.setViewportSize({ width: 1080, height: 680 })
  await page.evaluate(() => document.documentElement.dataset.themeMode = 'dark')
  await open({ questions: [q, { text: '选一种颜色？', blocking: false }], suggestions: [{ text: rate }, { text: queue }] })
  await page.locator('.workbench-question-write-in').click()
  await page.getByRole('textbox').fill('采用前两个选项中的第一个')
  await check(queue).check()
  await check(rate).check()
  await submit.click()
  await check(rate).uncheck()
  await page.getByRole('button', { name: '上一题' }).click()
  assert.equal(await page.getByRole('textbox').inputValue(), '采用前两个选项中的第一个')
  assert.ok(await check(queue).isChecked())
  assert.ok(!await check(rate).isChecked())
  await page.locator('#sample').screenshot({ path: path.join(output, 'narrow-dark.png') })
  await submit.click()
  assert.ok(await submit.evaluate(el => el.getBoundingClientRect().right <= innerWidth))
  await submit.click()
  const [combined] = await sent()
  assert.ok(combined.includes('备选：1.') && combined.includes('我的选择：采用前两个选项中的第一个'))
  assert.ok(combined.endsWith('采用建议：' + queue) && !combined.includes(rate))

  await open(inputs)
  await check(rate).check()
  await page.getByRole('button', { name: '仅提交建议' }).click()
  assert.deepEqual(await sent(), ['采用建议：' + rate])
  await open({ suggestions: [{ text: rate }, { text: queue }] })
  assert.ok(await submit.isDisabled())
  await check(queue).focus()
  await page.keyboard.press('Space')
  await check(rate).check()
  await page.evaluate(() => { window.failNextSend = true })
  await submit.click()
  await page.getByRole('alert').waitFor()
  assert.deepEqual(await sent(), [])
  assert.ok(await check(queue).isChecked())
  await submit.click()
  assert.deepEqual(await sent(), ['采用建议：' + rate + '\n\n采用建议：' + queue])
  await open({ questions: [q] })
  await option('保持现状').click()
  await submit.click()
  assert.deepEqual(await sent(), [q.text + '\n我的选择：保持现状'])
  for (const props of [{ latest: false }, { busy: true }]) {
    await open(inputs, props)
    assert.equal(await submit.count(), 0)
  }
  assert.deepEqual(errors, [])
  console.log('Verified combined choices, standalone suggestions, deselection, paging, retry, keyboard and narrow layout.')
} finally {
  await browser.close()
}
