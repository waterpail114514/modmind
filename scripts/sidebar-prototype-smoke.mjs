import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import utils from 'playwright-core/lib/utilsBundle'
const { PNG } = utils

export async function checkSidebar(app, page, projects, work, waitFor) {
  const [a, b] = projects
  await page.evaluate(async ([a, b]) => {
    for (const p of [b, a]) {
      await window.modmind.project.openRecent(p)
      for (const [id, surface, title] of [
        ['ws-same', 'workspace', '共享名称'],
        ['ws-compare', 'workspace', '另一段对话'],
        ['idea-same', 'inspiration', '灵感记录'],
      ])
        await window.modmind.conversations.create(p, { id, surface, title })
    }
  }, projects)
  await page.reload()
  const rail = page.locator('.tool-rail'),
    panel = page.locator('#workbench-panel')
  await rail.getByRole('button', { name: '对话', exact: true }).click()
  const group = (p) => panel.locator('section[data-project-path=' + JSON.stringify(p) + ']')
  const chat = (p, title) => group(p).getByRole('button', { name: title, exact: true })
  const current = () => page.evaluate(async () => (await window.modmind.project.current())?.path)
  const selected = (p, id) =>
    panel
      .locator('[data-project-path]')
      .evaluateAll(
        (nodes, [p, id]) =>
          nodes.some(
            (n) => n.dataset.projectPath === p && n.querySelector('[aria-current=true]')?.dataset.thread === id,
          ),
        [p, id],
      )
  await chat(a, '共享名称').click()
  await waitFor(() => selected(a, 'ws-same'), 'initial thread')
  const bHead = group(b).locator('.group-head')
  assert.equal(await bHead.getAttribute('aria-expanded'), 'false')
  await bHead.click()
  assert.equal(await bHead.getAttribute('aria-expanded'), 'true')
  assert.equal(await current(), a)
  await chat(b, '共享名称').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '置顶', exact: true }).click()
  await waitFor(
    () => page.evaluate(async (p) => (await window.modmind.conversations.read(p, 'ws-same')).pinned, b),
    'pin background row',
  )
  assert.equal(await current(), a)
  assert.ok(!(await page.evaluate(async (p) => (await window.modmind.conversations.read(p, 'ws-same')).pinned, a)))
  const composer = page.getByRole('textbox', { name: '发送给 AI 的消息' })
  await composer.fill('项目 A 的草稿')
  await chat(b, '共享名称').click()
  await waitFor(async () => (await current()) === b && (await selected(b, 'ws-same')), 'silent target B')
  await page.waitForFunction(
    () =>
      !document.querySelector('.agent-composer textarea')?.disabled &&
      document.querySelector('.agent-conversation-title')?.textContent.includes('共享名称'),
  )
  await composer.fill('项目 B 的草稿')
  await chat(a, '共享名称').click()
  await waitFor(
    async () =>
      (await current()) === a && (await selected(a, 'ws-same')) && (await composer.inputValue()) === '项目 A 的草稿',
    'return draft A',
  )
  await chat(b, '共享名称').click()
  await waitFor(
    async () => (await selected(b, 'ws-same')) && (await composer.inputValue()) === '项目 B 的草稿',
    'return draft B',
  )
  await panel.getByRole('tab', { name: '灵感' }).click()
  await chat(a, '灵感记录').click()
  await waitFor(async () => (await current()) === a && (await selected(a, 'idea-same')), 'cross-project inspiration')
  await panel.getByRole('tab', { name: '工作', exact: true }).click()
  await panel.getByRole('button', { name: '搜索对话' }).click()
  await panel.getByRole('searchbox').fill('project-b')
  await waitFor(async () => (await panel.locator('section').count()) === 1, 'filter by project')
  await panel.getByRole('button', { name: '搜索对话' }).click()
  await chat(b, '另一段对话').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '归档', exact: true }).click()
  await waitFor(async () => (await chat(b, '另一段对话').count()) === 0, 'archive background chat')
  assert.equal(await current(), a)
  await panel.getByRole('button', { name: '已归档', exact: true }).click()
  await chat(b, '另一段对话').click()
  await page.getByRole('menuitem', { name: '恢复到对话列表' }).click()
  await panel.getByRole('button', { name: '返回当前对话列表' }).click()
  await chat(b, '另一段对话').waitFor()
  const toolsButton = rail.getByRole('button', { name: '功能', exact: true })
  const toolsMenu = page.getByRole('dialog', { name: '更多工具' })
  await toolsButton.hover()
  await toolsMenu.waitFor()
  assert.equal(await toolsMenu.getByRole('button', { name: /管理插件|管理侧栏布局/ }).count(), 0)
  await toolsMenu.getByRole('button', { name: '取消固定代码' }).click()
  assert.equal(await rail.getByRole('button', { name: '代码', exact: true }).count(), 0)
  await toolsMenu.getByRole('button', { name: '固定代码', exact: true }).click()
  const added = toolsMenu.getByRole('button', { name: '固定构建与导出', exact: true })
  if (await added.count()) await added.click()
  await rail.getByRole('button', { name: '账户', exact: true }).hover()
  const account = page.getByRole('dialog', { name: '账户菜单' })
  await account.getByRole('button', { name: '设置', exact: true }).hover()
  await page.waitForTimeout(240)
  assert.ok(await account.isVisible())
  const accountClip = await account.evaluate(el => {
    const box = el.getBoundingClientRect()
    const y = Math.max(0, Math.floor(box.top) - 8)
    return { x: 0, y, width: Math.min(innerWidth, Math.ceil(box.right) + 8), height: innerHeight - y }
  })
  await page.screenshot({ clip: accountClip, path: path.join(work, 'account-hover.png') })
  await page.mouse.move(650, 320)
  await account.waitFor({ state: 'hidden' })
  const accountButton = rail.getByRole('button', { name: '账户', exact: true })
  await accountButton.focus()
  await accountButton.press('ArrowDown')
  assert.ok(await account.evaluate(el => el.contains(document.activeElement)))
  await page.keyboard.press('Escape')
  await account.waitFor({ state: 'hidden' })
  assert.ok(await accountButton.evaluate(el => el === document.activeElement))
  const pins = rail.locator('#pinned-rail-nav button')
  assert.ok((await pins.count()) >= 2)
  const before = await pins.evaluateAll((buttons) => buttons.map((b) => b.getAttribute('aria-label')))
  await pins.nth(0).dragTo(pins.nth(1), { targetPosition: { x: 16, y: 29 } })
  await waitFor(async () => (await pins.first().getAttribute('aria-label')) === before[1], 'drag to reorder')
  await page.reload()
  await toolsButton.waitFor()
  assert.equal(await pins.first().getAttribute('aria-label'), before[1])
  await rail.getByRole('button', { name: '对话', exact: true }).click()
  await page.getByRole('button', { name: '收起工作台侧栏' }).click()
  await panel.waitFor({ state: 'detached' })
  await rail.getByRole('button', { name: '对话', exact: true }).click()
  await chat(a, '共享名称').click()
  await waitFor(() => selected(a, 'ws-same'), 'restore selection')
  const nextWindow = app.waitForEvent('window')
  await app.evaluate(async ({ BrowserWindow }, html) => {
    const win = new BrowserWindow({
      show: false,
      frame: false,
      webPreferences: { offscreen: true, nodeIntegration: false, contextIsolation: true },
    })
    await win.loadFile(html)
  }, path.resolve('prototypes/modmind-sidebar.html'))
  const reference = await nextWindow
  const data = await page.evaluate(() => ({
    groups: [...document.querySelectorAll('.project-group')].map((el) => ({
      name: el.querySelector('.group-head .truncate').textContent,
      selected: el.querySelector('.group-head').getAttribute('aria-current') === 'location',
      rows: [...el.querySelectorAll('.thread-row')].map((row) => ({
        id: row.dataset.thread,
        title: row.querySelector('.truncate').textContent,
        pinned: !!row.querySelector('.lucide-pin'),
        selected: row.getAttribute('aria-current') === 'true',
      })),
    })),
    pins: [...document.querySelectorAll('#pinned-rail-nav button')].map((b) => b.getAttribute('aria-label')),
  }))
  // Only fixture content is matched. The reference keeps its own DOM, CSS and navigation code.
  await reference.evaluate(({ groups, pins }) => {
    projectList.splice(
      0,
      projectList.length,
      ...groups.map((g, i) => ({ id: 'p' + i, name: g.name, type: 'mod', threads: g.rows, ideas: [] })),
    )
    state.project = projectList[groups.findIndex((g) => g.selected)]
    state.thread = state.project.threads.find((t) => t.selected) ?? state.project.threads[0]
    state.pins = new Set(
      pins.map((label) => Object.keys(tools).find((id) => tools[id].label === label)).filter(Boolean),
    )
    render()
  }, data)
  const results = []
  try {
    for (const mode of ['light', 'dark'])
      for (const width of [1080, 1440]) {
        if ((await page.evaluate(() => document.documentElement.dataset.themeMode)) !== mode) {
          await rail.getByRole('button', { name: '账户', exact: true }).hover()
          await page
            .getByRole('dialog', { name: '账户菜单' })
            .getByRole('button', { name: mode === 'dark' ? '切换深色模式' : '切换浅色模式' })
            .click()
          await page.waitForFunction((mode) => document.documentElement.dataset.themeMode === mode, mode)
        }
        await reference.evaluate((mode) => applyTheme(mode), mode)
        for (const tab of [page, reference]) {
          await tab.setViewportSize({ width, height: 780 })
          await tab.evaluate(() => document.activeElement.blur())
          await tab.mouse.move(width - 45, 730)
        }
        await page.waitForTimeout(180)
        const boxes = async (tab) =>
          tab.evaluate(() =>
            Object.fromEntries(
              [
                '.tool-rail',
                '.rail-button',
                '.workbench-panel',
                '.panel-head',
                '.panel-tabs',
                '.group-head',
                '.thread-row',
                '.archive-switch',
              ].map((selector) => {
                const box = document.querySelector(selector).getBoundingClientRect()
                return [selector, [box.x, box.y, box.width, box.height]]
              }),
            ),
          )
        const actual = await boxes(page),
          expected = await boxes(reference)
        const clip = {
          x: actual['.workbench-panel'][0],
          y: actual['.workbench-panel'][1],
          width: actual['.workbench-panel'][2],
          height: actual['.workbench-panel'][3],
        }
        const pics = await Promise.all(
          [page, reference].map((tab, i) =>
            tab.screenshot({ clip, path: path.join(work, `${i ? 'reference' : 'application'}-${mode}-${width}.png`) }),
          ),
        )
        const [left, right] = pics.map((bytes) => PNG.sync.read(bytes))
        let different = 0
        for (let i = 0; i < left.data.length; i += 4)
          if ([0, 1, 2].some((k) => Math.abs(left.data[i + k] - right.data[i + k]) > 3)) different++
        results.push({ mode, width, actual, expected, different, pixels: left.width * left.height })
      }
    await fs.writeFile(path.join(work, 'sidebar-comparison.json'), JSON.stringify(results, null, 2))
    for (const tab of [page, reference]) {
      assert.equal(await tab.locator('.group-dot').count(), 0)
      assert.equal(await tab.locator('.group-head[aria-current="location"]').count(), 1)
    }
    for (const result of results) {
      console.log('Sidebar comparison', result.mode, result.width, result.different, '/', result.pixels)
      for (const [key, box] of Object.entries(result.actual))
        for (let i = 0; i < 4; i++)
          assert.ok(Math.abs(box[i] - result.expected[key][i]) <= 0.5, `${key} geometry ${JSON.stringify(result)}`)
      assert.ok(result.different / result.pixels < 0.01, 'Sidebar screenshot differs by more than 1%')
    }
  } finally {
    await reference.close()
  }
  console.log(
    'PASS same-name cross-project selection, independent drafts, inspiration, search, scoped context actions, pins, menus, size and theme comparison',
  )
}
