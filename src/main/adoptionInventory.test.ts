import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildAdoptionInventory, copyAdoptionInventory, inventoryIsCurrent } from './adoptionInventory'

describe('complete project adoption copies', () => {
  let temp: string, source: string, destination: string
  const signal = new AbortController().signal
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-adoption-'))
    source = path.join(temp, 'source')
    destination = path.join(temp, 'destination')
    await fs.mkdir(destination)
    for (const dir of ['module/.modmind', '.github', '.modmind', 'empty']) {
      await fs.mkdir(path.join(source,dir), {recursive:true})
    }
    for (const file of ['build.gradle', 'module/.modmind/chat', '.github/workflow', '.modmind/root-history']) {
      await fs.writeFile(path.join(source,file), file)
    }
  })
  afterEach(async () => { await fs.rm(temp, {recursive:true,force:true}) })
  it('keeps hidden files and empty directories, and includes nested histories', async () => {
    const inventory = await buildAdoptionInventory(source)
    const counts: number[] = []
    await copyAdoptionInventory(inventory, destination, signal, p => counts.push(p.bytes))
    expect(counts.at(-1)).toBe(inventory.bytes)
    expect(await fs.readdir(path.join(destination,'empty'))).toEqual([])
    expect(await fs.readFile(path.join(destination,'.github','workflow'),'utf8')).toBe('.github/workflow')
    expect(await fs.readFile(path.join(destination,'.modmind','root-history'),'utf8')).toBe('.modmind/root-history')
    expect(await fs.readFile(path.join(destination,'module','.modmind','chat'),'utf8')).toBe('module/.modmind/chat')
  })
  it('invalidates a cached plan when build inputs or directory membership change', async () => {
    const original = await buildAdoptionInventory(source)
    expect(await inventoryIsCurrent(original)).toBe(true)
    await fs.writeFile(path.join(source,'build.gradle'), 'changed build target')
    expect(await inventoryIsCurrent(original)).toBe(false)
    const current = await buildAdoptionInventory(source)
    await fs.writeFile(path.join(source,'empty','new.txt'), 'new source')
    expect(await inventoryIsCurrent(current)).toBe(false)
  })
  it('honors cancellation before any writes', async () => {
    const plan = await buildAdoptionInventory(source)
    const controller = new AbortController()
    controller.abort()
    await expect(copyAdoptionInventory(plan,destination,controller.signal,()=>{})).rejects.toThrow()
    expect(await fs.readdir(destination)).toEqual([])
  })
})
