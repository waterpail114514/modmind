import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import sharp from 'sharp'
import { expect, it } from 'vitest'
import { specialistFile } from './workbenchSpecialists'

it('recolors the embedded model texture and its declared game PNG together, preserving UV and alpha', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-model-texture-'))
  try {
    const original = await sharp(Buffer.from([190, 115, 55, 255, 23, 20, 15, 0]), { raw: { width: 2, height: 1, channels: 4 } }).png().toBuffer()
    const geometry = [{ faces: { north: { uv: [0, 0, 2, 1], texture: 0 } } }]
    const source = JSON.stringify({ elements: geometry, textures: [{ source: 'data:image/png;base64,' + original.toString('base64') }] })
    await fs.writeFile(path.join(root, 'club.bbmodel'), source)
    const order = { key: 'recolor', skill: 'modmind-blockbench-modeling', request: '', acceptance: '', inputs: ['club.bbmodel'], outputs: ['club.bbmodel', 'game.png'] }
    const input = { operation: 'model-texture', path: 'club.bbmodel', texturePath: 'game.png', color: '#368aff' }
    const call = (args = input) => specialistFile(order, root, args, new AbortController().signal)
    await expect(call({ ...input, texturePath: 'other.png' })).rejects.toThrow('PNG')
    await expect(call()).resolves.toMatchObject({ saved: true, width: 2, height: 1, transparent: 1 })
    const saved = await fs.readFile(path.join(root, 'game.png'))
    const model = JSON.parse(await fs.readFile(path.join(root, 'club.bbmodel'), 'utf8'))
    expect(model.elements).toEqual(geometry)
    expect(model.textures[0].source).toBe('data:image/png;base64,' + saved.toString('base64'))
    const pixels = await sharp(saved).ensureAlpha().raw().toBuffer()
    expect(pixels[2]).toBeGreaterThan(pixels[0])
    expect([pixels[3], pixels[7]]).toEqual([255, 0])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
