export async function openRailTools(page) {
  const menu = page.getByRole('dialog', { name: '更多工具', exact: true })
  if (!await menu.isVisible()) {
    await page.locator('.tool-rail').getByRole('button', { name: '功能', exact: true }).press('ArrowDown')
    await menu.waitFor()
  }
  return menu
}

export async function navigateRail(page, label) {
  const rail = page.locator('.tool-rail')
  if (label === '主页') {
    await rail.getByRole('button', { name: '主页', exact: true }).click()
    return
  }
  if (label === '工作台' || label === '灵感台') {
    await rail.getByRole('button', { name: '对话', exact: true }).click()
    await page.locator('#workbench-panel').getByRole('tab', { name: label === '工作台' ? '工作' : '灵感', exact: true }).click()
    return
  }
  if (label === '设置') {
    const menu = page.getByRole('dialog', { name: '账户菜单', exact: true })
    if (!await menu.isVisible()) await rail.getByRole('button', { name: '账户', exact: true }).press('ArrowDown')
    await menu.getByRole('button', { name: '设置', exact: true }).click()
    return
  }
  const menu = await openRailTools(page)
  await menu.getByRole('button', { name: label === '功能' ? '功能与下载' : label, exact: true }).click()
}

export async function navigateRailTool(page, id) {
  const surfaces = { workspace: '工作台', inspiration: '灵感台', settings: '设置' }
  if (Object.hasOwn(surfaces, id)) return navigateRail(page, surfaces[id])
  const menu = await openRailTools(page)
  await menu.locator(`button[data-tool-id=${JSON.stringify(id)}]`).click()
}
