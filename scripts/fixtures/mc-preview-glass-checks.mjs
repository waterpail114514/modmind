import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { writeSchem } from '../../vendor/mc-offline-tool/preview/api.mjs'

export async function checkGlass({ page, app, project, work, glassClient, report }) {
  const names = ['stone', 'glass', 'red_stained_glass', 'blue_stained_glass', 'tinted_glass']
  const palette = names.map(name => ({ Name: 'minecraft:' + name, Properties: {} }))
  const blocks = []
  // Every bottom window has a stone backing. Top windows reveal the canvas.
  // Columns 4 and 5 reverse the same two colors across a chunk boundary.
  const windows = [[], [1], [2], [3], [3,2], [2,3], [4], [3,2]]
  windows.forEach((materials, x) => {
    blocks.push({ pos: [x,0,14], state: 0 })
    for (let y = 0; y < 2; y++) materials.forEach((state, i) => {
      blocks.push({ pos: [x,y,(x === 7 ? 16 : 15) + i], state })
    })
  })
  const building = { size:[8,2,18], palette, blocks, dataVersion:3465 }
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1080,680))
  await page.mouse.move(0,0)
  for (const source of glassClient ? ['schematic','client'] : ['schematic']) {
    if (source === 'client') await fs.copyFile(glassClient, path.join(project,'client.jar'))
    const name = 'glass-' + source
    const file = path.join(work, name + '.schem')
    await fs.writeFile(file, writeSchem(building))
    await page.locator('#importInput').setInputFiles(file)
    await page.waitForFunction(name => {
      const host = document.querySelector('.mcp-host')
      return host.dataset.sceneReady === 'true' && host.shadowRoot.querySelector('#projName').textContent === name
    }, name)
    const scene = await page.evaluate(async states => {
      const result = await window.modmind.featurePlugins.invoke('mc-building','preview:scene',{
        projectPath:document.querySelector('.mcp-host').dataset.projectPath, states,
      })
      return { source: result.resourceSource, flags: result.flags, missing: result.missing }
    }, palette.map(p => p.Name))
    assert.equal(scene.source, source)
    assert.deepEqual(new Set(scene.flags.transparent), new Set(palette.slice(2).map(p => p.Name)))
    assert.deepEqual(scene.missing, [])
    assert.equal(await page.locator('#resourceStatus').isVisible(), false)
    await page.locator('#fileHead').click()
    assert.equal(await page.locator('#resourceStatus').isVisible(), source === 'schematic')
    await page.locator('#fileHead').click()

    const sample = async (mode, back = false) => {
      await page.evaluate(mode => window.qaTheme(mode), mode)
      return page.evaluate(back => {
        const { vp } = window.__APP__
        vp.setAngles(back ? Math.PI : 0, 0, { animate:false })
        vp.setGrid(false)
        const gl = vp.gl, canvas = gl.canvas, target = vp.cam.target
        const pixel = (x,y) => {
          vp.cam.target = [x+.5,y+.56,16]
          vp.draw()
          const rgba = new Uint8Array(4)
          gl.readPixels(Math.floor(canvas.width/2),Math.floor(canvas.height/2),1,1,gl.RGBA,gl.UNSIGNED_BYTE,rgba)
          return [...rgba].slice(0,3)
        }
        const samples = [0,1].map(y => Array.from({length:8}, (_,x) => pixel(x,y)))
        vp.cam.target = target
        vp.draw()
        return samples
      }, back)
    }
    const light = await sample('light')
    await page.screenshot({path:path.join(work,name+'-light-1080.png')})
    const dark = await sample('dark')
    await page.screenshot({path:path.join(work,name+'-dark-1080.png')})
    const delta = (a,b) => a.reduce((sum,v,i) => sum+Math.abs(v-b[i]),0)
    const changes = dark[1].map((rgb,x) => delta(rgb,light[1][x]))
    const sky = changes[0]
    assert.ok(sky > 200 && Math.abs(changes[1]-sky) < 5, 'clear glass transmits the background')
    assert.ok(dark[0].every((rgb,x) => delta(rgb,light[0][x]) <= 3), 'stone stays visible behind each glass')
    for (const x of [2,3,6]) assert.ok(changes[x] > 10 && changes[x] < sky-10, 'single colored pane transmits some background')
    assert.ok(changes[4] < Math.min(changes[2],changes[3])-5 && changes[4] > 3, 'both layers contribute')
    const redMinusBlue = rgb => rgb[0]-rgb[2]
    assert.ok(redMinusBlue(dark[1][4]) > redMinusBlue(dark[1][5])+5, 'front color dominates')
    const reverse = await sample('dark',true)
    assert.ok(redMinusBlue(reverse[1][4])+5 < redMinusBlue(reverse[1][5]), 'orbit reverses the blend order')
    assert.ok(redMinusBlue(dark[1][7]) > redMinusBlue(dark[1][5])+5 &&
      redMinusBlue(reverse[1][7])+5 < redMinusBlue(reverse[1][5]), 'orbit reverses the order within one chunk')
    await page.evaluate(() => { const {vp}=window.__APP__;vp.setAngles(0,1.4,{animate:false});vp.setLayerLimit(0) })
    await page.waitForFunction(() => window.__APP__.vp.capInfo.has)
    await page.evaluate(() => window.__APP__.vp.draw())
    assert.equal(await page.evaluate(() => window.__APP__.vp.gl.getError()),0)
    report.checks.push(source + '：普通、染色和遮光玻璃，实心背板、跨区块及同区块叠色、旋转视角、分层与深浅主题')
  }
}
