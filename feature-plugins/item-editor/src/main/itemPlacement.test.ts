import { afterEach, expect, it } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs/promises'
import type { ProjectInfo } from '../../../../src/shared/types'
import { readPlacement, readWearablePlacement } from './itemPlacement'
import { saveItemPlacement, saveManagedItem, removeManagedItem } from './itemEditorService'
import { identity, slotPose } from '../../placement'

const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root,{recursive:true,force:true}) })
async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'item-placement-')); roots.push(root)
  const project: ProjectInfo = { path:root,name:'剑',namespace:'sample',kind:'mod',loader:'fabric',minecraftVersion:'1.21.1',createdAt:'' }
  const item = { id:'blade', name:'剑', englishName:'Blade', kind:'item' as const, texture:'sample:item/blade', stackSize:1,durability:100 }
  await fs.mkdir(path.join(root,'src/main/resources'),{recursive:true})
  await fs.writeFile(path.join(root,'src/main/resources/fabric.mod.json'),'{"id":"sample"}')
  await saveManagedItem(project,{ revision:0,item })
  const file = path.join(root,'src/main/resources/assets/sample/models/item/blade.json')
  return { project,item,file }
}
it('saves placement and fields atomically and preserves custom geometry and independent slots',async () => {
  const { project,item,file }=await fixture()
  const model = { parent:'item/handheld', elements:[{ from:[0,0,0],to:[1,16,1] }], display:{ gui:{scale:[.4,.4,.4]} } }
  await fs.writeFile(file,JSON.stringify(model))
  const {state} = await readPlacement(project,item.id)
  expect(slotPose(state.slots,'thirdperson_righthand').rotation).toEqual([0,-90,55])
  const pose = { ...identity, translation:[1,3,4] as [number,number,number] }
  await saveManagedItem(project,{ revision:1,item:{ ...item,name:'太刀'},placement:{ baseline:state.baseline, slots:{ firstperson_righthand:pose } } })
  expect(JSON.parse(await fs.readFile(file,'utf8'))).toEqual({ ...model,display:{...model.display,firstperson_righthand:pose,firstperson_lefthand:slotPose(state.slots,'firstperson_lefthand')} })
  const updated = await saveManagedItem(project,{ revision:2,item:{ ...item,name:'新名称'} })
  expect(updated.revision).toBe(3)
  await expect(saveItemPlacement(project,item.id,3,{ baseline:state.baseline, slots:{gui:identity} })).rejects.toThrow('已变化')
  const current = (await readPlacement(project,item.id)).state
  await expect(saveItemPlacement(project,item.id,3,{ baseline:current.baseline,slots:{gui:{ ...identity,scale:[5,1,1] }} })).rejects.toThrow('超出范围')
  await expect(readPlacement(project,'minecraft:stick')).rejects.toThrow()
  await expect(readPlacement(project,'../blade')).rejects.toThrow()
})
it('retains display when changing a managed texture and safely removes the managed item',async () => {
  const {project,item,file}=await fixture()
  const {state}=await readPlacement(project,item.id)
  await saveItemPlacement(project,item.id,1,{baseline:state.baseline,slots:{gui:identity}})
  await saveManagedItem(project,{revision:2,item:{ ...item,texture:'sample:item/other' }})
  expect(JSON.parse(await fs.readFile(file,'utf8'))).toMatchObject({textures:{layer0:'sample:item/other'},display:{gui:identity}})
  await removeManagedItem(project,item.id,3)
  await expect(fs.access(file)).rejects.toThrow()
})
it('refuses shared or conditional modern model definitions and detects parent changes',async () => {
  const {project,item,file}=await fixture()
  const dir = path.dirname(file)
  await fs.writeFile(file,JSON.stringify({parent:'sample:item/base'}))
  const parent = path.join(dir,'base.json')
  await fs.writeFile(parent,'{"display":{"gui":{"scale":[1,1,1]}}}')
  const {state}=await readPlacement(project,item.id)
  await fs.writeFile(parent,'{"display":{"gui":{"scale":[2,2,2]}}}')
  await expect(saveItemPlacement(project,item.id,1,{baseline:state.baseline,slots:{gui:identity}})).rejects.toThrow('已变化')
  await expect(readPlacement({...project,minecraftVersion:'26.3'},item.id)).rejects.toThrow('动态或共享')
})

it('stores torso fittings independently of Java display, including shared models, and checks both files on a mixed save',async () => {
  const {project,item,file} = await fixture()
  const definition = {...project,minecraftVersion:'26.3'}
  const definitions = path.join(project.path,'src/main/resources/assets/sample/items')
  await fs.mkdir(definitions,{recursive:true})
  await fs.writeFile(path.join(definitions,'blade.json'),JSON.stringify({model:{type:'minecraft:model',model:'sample:item/shared'}}))
  const original = await fs.readFile(file,'utf8')
  const initial = await readWearablePlacement(definition,item.id)
  const pose = {...identity, translation:[0,2,1] as [number,number,number]}
  await expect(readPlacement(definition,item.id)).rejects.toThrow('共享模型')
  await saveItemPlacement(definition,item.id,1,{baseline:initial.baseline, slots:{back:pose}})
  expect(await fs.readFile(file,'utf8')).toBe(original)
  const worn = await readWearablePlacement(project,item.id)
  const {state} = await readPlacement(project,item.id)
  await expect(saveItemPlacement(project,item.id,2,{baseline:state.baseline,wearableBaseline:initial.baseline,slots:{gui:pose,chest:pose}})).rejects.toThrow('试戴参数已变化')
  expect(await fs.readFile(file,'utf8')).toBe(original)
  await saveItemPlacement(project,item.id,2,{baseline:state.baseline,wearableBaseline:worn.baseline,slots:{gui:pose,chest:pose}})
  expect(JSON.parse(await fs.readFile(file,'utf8')).display).toEqual({gui:pose})
  expect((await readWearablePlacement(project,item.id)).slots).toEqual({back:pose,chest:pose})
  await removeManagedItem(project,item.id,3)
  await expect(fs.access(path.join(project.path,worn.file))).rejects.toThrow()
})
