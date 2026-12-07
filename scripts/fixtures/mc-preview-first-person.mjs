import assert from 'node:assert/strict'
import path from 'node:path'

export async function checkFirstPerson({page, app, work, report, file}) {
  // Native pointer lock requires a focused OS window, including in Electron QA.
  await app.evaluate(({BrowserWindow})=>{
    const win=BrowserWindow.getAllWindows()[0]
    win.setSize(1080,680)
    win.show()
    win.focus()
    win.webContents.focus()
  })
  await page.locator('#importInput').setInputFiles(file)
  await page.waitForFunction(()=>window.__APP__.source.getBlocks().length>0 && document.querySelector('.mcp-host').dataset.sceneReady==='true')
  const stage = page.locator('#stage'), button = page.getByRole('button',{name:'第一人称'})
  const lock = () => page.waitForFunction(()=>{
    const root=document.querySelector('.mcp-host').shadowRoot
    return root.pointerLockElement===root.getElementById('stage') && !root.getElementById('firstPersonHint').hidden
  })
  const pose = () => page.evaluate(()=>{
    const vp=window.__APP__.vp, m=window.glMatrix.mat4.invert(window.glMatrix.mat4.create(),vp.viewMatrix())
    return {eye:[m[12],m[13],m[14]],yaw:vp.cam.yr,pitch:vp.cam.xr,dist:vp.cam.dist}
  })
  const distance = (a,b) => Math.hypot(...a.map((v,i)=>v-b[i]))
  const count = () => page.evaluate(()=>window.__APP__.source.getBlocks().length)
  const blocks=await count()
  await page.locator('#m_erase').click()
  // Start outside the front elevation with a slightly raised gaze so the test
  // distinguishes level movement from flying along the pitched view vector.
  await page.evaluate(()=>{
    const {vp,source}=window.__APP__, [width,height,depth]=source.getSize()
    const eyeY=Math.min(6.6,height/2)
    vp.lookFrom([width*.42,eyeY,depth+4],[width*.58,eyeY+1,depth*.3])
  })
  const initial=await pose()
  const grid=await page.evaluate(()=>window.__APP__.vp.grid)
  await page.waitForFunction(()=>document.hasFocus())
  await button.click()
  await lock()
  assert.deepEqual(await pose(),initial)
  assert.equal(await page.evaluate(()=>window.__APP__.vp.grid),false)
  await page.screenshot({path:path.join(work,'first-person.png')})

  const bounds=await stage.boundingBox(), x=bounds.x+bounds.width/2, y=bounds.y+bounds.height/2
  await page.mouse.move(x,y)
  const start=await pose()
  await page.mouse.move(x+40,y+18,{steps:3})
  const rotated=await pose()
  assert.ok(distance(rotated.eye,start.eye)<0.001,'Turning pivots around the eye')
  assert.notEqual(rotated.yaw,start.yaw)
  assert.notEqual(rotated.pitch,start.pitch)
  const forward=[Math.sin(rotated.yaw),0,-Math.cos(rotated.yaw)], right=[Math.cos(rotated.yaw),0,Math.sin(rotated.yaw)]
  for (const [key,axis,sign] of [['w',forward,1],['s',forward,-1],['d',right,1],['a',right,-1],['Space',[0,1,0],1],['Shift',[0,1,0],-1]]) {
    const before=(await pose()).eye
    await page.keyboard.down(key)
    try {
      await page.waitForFunction(({before,axis,sign})=>{
        const vp=window.__APP__.vp, m=window.glMatrix.mat4.invert(window.glMatrix.mat4.create(),vp.viewMatrix())
        return axis.reduce((sum,n,i)=>sum+n*(m[12+i]-before[i]),0)*sign>0.2
      },{before,axis,sign},{timeout:4000})
    } finally { await page.keyboard.up(key) }
    const after=(await pose()).eye
    if (axis[1]===0) assert.ok(Math.abs(after[1]-before[1])<0.001,'WASD stays level')
    else assert.ok(Math.hypot(after[0]-before[0],after[2]-before[2])<0.001,'Vertical movement stays on world Y')
  }
  await page.mouse.down()
  await page.mouse.up()
  await page.mouse.wheel(0,-120)
  assert.equal(await count(),blocks)
  assert.equal((await pose()).dist,initial.dist)
  const end=await pose()
  await page.keyboard.press('Escape')
  await page.waitForFunction(()=>document.pointerLockElement===null && document.querySelector('.mcp-host').shadowRoot.getElementById('firstPersonHint').hidden)
  assert.deepEqual(await pose(),end)
  assert.equal(await page.evaluate(()=>window.__APP__.vp.grid),grid)
  await page.locator('#q').fill('wasd')
  assert.deepEqual(await pose(),end)
  await button.click()
  await lock()
  await page.keyboard.down('w')
  await page.evaluate(()=>window.dispatchEvent(new Event('blur')))
  await page.waitForFunction(()=>!document.pointerLockElement)
  await page.keyboard.up('w')
  const stopped=await pose()
  await page.waitForTimeout(150)
  assert.deepEqual(await pose(),stopped)
  await button.click()
  await lock()
  await page.evaluate(()=>window.qaMount(false))
  await page.waitForFunction(()=>!document.pointerLockElement && !document.querySelector('.mcp-host'))
  await page.evaluate(()=>window.qaMount())
  await page.waitForFunction(()=>document.querySelector('.mcp-host')?.dataset.ready==='true')
  await stage.evaluate(el=>{
    el.requestPointerLock=()=>Promise.reject(new DOMException('Denied','NotAllowedError'))
  })
  await button.click()
  await page.waitForFunction(()=>document.querySelector('.mcp-host').shadowRoot.getElementById('msg').textContent.includes('重试'))
  assert.equal(await button.getAttribute('aria-pressed'),'false')
  await stage.evaluate(el=>delete el.requestPointerLock)
  await button.click()
  await lock()
  await page.keyboard.press('Escape')
  report.checks.push(`第一人称在 ${blocks} 格建筑中通过，包含原生指针锁定、原地转头、六向移动、Esc、失焦、卸载及锁定失败后的重试；1080×680 窗口`)
}
