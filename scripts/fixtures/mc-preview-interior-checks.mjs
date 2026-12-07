import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { decode } from '../../vendor/mc-offline-tool/src/png.mjs'

function livingRoom() {
  const fill = (from,to,block) => ({op:'fill',from,to,block:'minecraft:'+block})
  return [
    fill([0,0,0],[10,0,10],'spruce_planks'), fill([0,5,0],[10,5,10],'birch_planks'),
    fill([0,1,0],[10,4,0],'smooth_sandstone'), fill([0,1,10],[10,4,10],'smooth_sandstone'),
    fill([0,1,1],[0,4,9],'smooth_sandstone'), fill([10,1,1],[10,4,9],'smooth_sandstone'),
    {op:'clear',from:[5,1,10],to:[5,3,10]},
    fill([0,2,3],[0,3,7],'glass'), fill([10,2,3],[10,3,7],'glass'),
    fill([1,1,0],[1,4,0],'stripped_spruce_log[axis=y]'), fill([9,1,0],[9,4,0],'stripped_spruce_log[axis=y]'),
    fill([0,5,3],[10,5,3],'stripped_spruce_log[axis=x]'),
    fill([0,5,7],[10,5,7],'stripped_spruce_log[axis=x]'),
    fill([1,1,1],[2,3,1],'bookshelf'), fill([8,1,1],[9,3,1],'bookshelf'),
    fill([4,1,2],[6,1,2],'spruce_stairs[facing=north,half=bottom,shape=straight,waterlogged=false]'),
    fill([3,1,2],[3,1,2],'stripped_spruce_log[axis=y]'), fill([7,1,2],[7,1,2],'stripped_spruce_log[axis=y]'),
    fill([4,3,0],[6,3,0],'cyan_terracotta'), fill([5,3,0],[5,3,0],'orange_terracotta'),
    fill([3,1,4],[7,1,6],'red_carpet'), fill([4,1,4],[6,1,4],'oak_slab[type=bottom,waterlogged=false]'),
    fill([8,1,3],[8,1,3],'azalea'), fill([2,4,3],[2,4,3],'lantern[hanging=true,waterlogged=false]'),
    fill([8,4,3],[8,4,3],'lantern[hanging=true,waterlogged=false]')
  ]
}

export async function checkInterior({call,page,app,project,work,report}) {
  const {id} = JSON.parse((await call('edit',{name:'门廊客厅',size:[11,6,11],operations:livingRoom()}))[0].text)
  const position = [5.5,2.6,8.5]
  const camera = {position,lookAt:[5.5,1.9,2.5]}
  const reverse = {position,lookAt:[5.5,2.6,9.5]}
  const read = async (camera,expectedRevision=1,share=false,resolution) => {
    const args = {id,camera,expectedRevision,resolution}
    const result = share
      ? await call('capture_for_reply',{...args,caption:'客厅[门口]'})
      : await call('capture',args)
    const meta = JSON.parse(result.find(item=>item.type==='text').text)
    assert.equal(meta.view,'camera')
    assert.deepEqual(meta.camera,camera)
    assert.equal(meta.revision,expectedRevision)
    return {meta,bytes:Buffer.from(result.find(item=>item.type==='image').data,'base64')}
  }
  const [front,back] = await Promise.all([read(camera),read(reverse)])
  assert.ok(!front.bytes.equals(back.bytes))
  assert.ok(!front.meta.renderWarnings.some(line=>line.includes('相机所在格')))
  const lowered = await read({position:[5.5,1.3,8.5],lookAt:camera.lookAt})
  assert.ok(!front.bytes.equals(lowered.bytes))
  const down = await read({position,lookAt:[position[0],0,position[2]]})
  assert.ok(!front.bytes.equals(down.bytes))
  const blocked = await read({position:[1.5,2.6,0.5],lookAt:camera.lookAt})
  assert.ok(blocked.meta.renderWarnings.some(line=>line.includes('相机所在格')))
  const directory = path.join(project,'.modmind/mc-preview/screenshots',id)
  await assert.rejects(fs.access(directory),{code:'ENOENT'})
  const shared = await read(camera,1,true)
  assert.deepEqual(shared.bytes,front.bytes)
  assert.deepEqual(await fs.readFile(path.join(project,shared.meta.path)),front.bytes)
  const repeated = await read(camera,1,true)
  assert.equal(shared.meta.path,repeated.meta.path)
  assert.deepEqual(await fs.readdir(directory),[path.basename(shared.meta.path)])

  await fs.writeFile(path.join(work,'interior-doorway.png'),shared.bytes)
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(1080,680))
  await page.evaluate(content=>window.qaReply(content),shared.meta.replyMarkdown)
  const card = page.locator('.reply-image-card')
  await page.waitForFunction(()=>document.querySelector('.reply-image-card img')?.naturalWidth===768)
  assert.equal(await card.locator('img').getAttribute('src'),'data:image/png;base64,'+shared.bytes.toString('base64'))
  assert.equal(await card.locator('img').getAttribute('alt'),'客厅[门口]')
  await card.click()
  const lightbox = page.getByRole('dialog',{name:'查看图片：客厅[门口]'})
  await lightbox.waitFor()
  await page.screenshot({path:path.join(work,'interior-workbench.png')})
  await page.keyboard.press('Escape')
  await lightbox.waitFor({state:'detached'})

  const detail = await read(camera,1,false,'high')
  const sharedDetail = await read(camera,1,true,'high')
  assert.deepEqual(detail.bytes,sharedDetail.bytes)
  assert.deepEqual(await fs.readFile(path.join(project,sharedDetail.meta.path)),detail.bytes)
  assert.notEqual(sharedDetail.meta.path,shared.meta.path)
  const {width,height} = decode(detail.bytes)
  assert.deepEqual([width,height],[1536,1152])
  report.checks.push('同一修订和机位可取 1536×1152 PNG，高清回复文件与只读回图一致')

  // A new partition crosses the line of sight only when looking toward the sofa.
  await call('edit',{id,expectedRevision:1,operations:[{op:'fill',from:[4,1,3],to:[6,4,3],block:'minecraft:spruce_planks'}]})
  const changed = await read(camera,2)
  const a = decode(front.bytes), b = decode(changed.bytes)
  let changedPixels = 0
  for (let y=250;y<325;y++) for (let x=350;x<420;x++) {
    const i=(y*a.width+x)*4
    if (a.data[i]!==b.data[i] || a.data[i+1]!==b.data[i+1] || a.data[i+2]!==b.data[i+2]) changedPixels++
  }
  assert.ok(changedPixels>500,'Partition should cover the center of the requested view')
  assert.deepEqual((await read(reverse,2)).bytes,back.bytes)
  report.checks.push('室内站位、相反朝向、垂直俯视、方块内提示与前后遮挡像素验证通过')
  report.checks.push('同一张 MCP 截图保存至项目，1080 窗口的工作台图片卡片可读取、放大并关闭，重复取图复用文件')
}
