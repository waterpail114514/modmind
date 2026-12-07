import {copyFile, mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {build} from 'esbuild'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import type {AdvancedAssetProgram} from '../shared/advancedAsset'
import {compileAdvancedAssetVariants, prepareFormaMeshes} from '../../feature-plugins/model-studio/src/main/advancedAssetCompiler'

const ring = 'ring = cyl(8,5,segs=6) | cut(cyl(3,12,segs=32))'
function program(code = ring): AdvancedAssetProgram {
  return {
    version: 1, metadata: {name: 'Collar'},
    model: {format: 'free', primitives: [{id: 'collar', type: 'forma', code, center: [0, 4, 0]}]}
  }
}

describe('bundled Forma geometry', () => {
  let directory: string
  let worker: string
  beforeAll(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'modmind-forma-'))
    worker = path.join(directory, 'worker.cjs')
    await build({
      entryPoints: ['feature-plugins/model-studio/src/main/formaWorker.ts'],
      outfile: worker, bundle: true, platform: 'node', format: 'cjs'
    })
    await copyFile('node_modules/forma-3d/wasm/forma.wasm', path.join(directory, 'forma.wasm'))
  })
  afterAll(async () => {
    if (directory) await rm(directory, {recursive: true, force: true})
  })

  it('keeps the bore open and welds a closed surface with one through hole', async () => {
    const input = program()
    const meshes = await prepareFormaMeshes(input, worker)
    const {points, faces} = meshes.get(ring)!
    const edges = new Map<string, number>()
    for (const face of faces) {
      for (const [i, a] of face.entries()) {
        const b = face[(i + 1) % face.length]
        const edge = [Math.min(a, b), Math.max(a, b)].join(':')
        edges.set(edge, (edges.get(edge) ?? 0) + 1)
      }
    }
    expect(new Set(edges.values())).toEqual(new Set([2]))
    expect(points.length - edges.size + faces.length).toBe(0)
    expect(Math.min(...points.map(([x, , z]) => Math.hypot(x, z)))).toBeCloseTo(3)
    const [candidate] = compileAdvancedAssetVariants(input, meshes)
    expect(candidate.diagnostics).toEqual([])
    expect(candidate.summary).toMatchObject({vertices: 76, faces: 152, meshes: 1})
    expect(candidate.actions).toContainEqual(expect.objectContaining({type: 'auto-unwrap-mesh', meshName: 'collar_mesh'}))
  })

  it('reuses identical solids and places mixed mesh types at their origins exactly once', async () => {
    const code = 'p = box(2,4,6) | bevel(vertical,0.2,segs=2)'
    const input = program(code)
    input.model.primitives.push(
      {id: 'spare', type: 'forma', code, unitScale: 0.5, center: [5, 4, 0]},
      {id: 'body', type: 'cylinder', height: 6, radius: 2, center: [0, 4, 0]},
      {id: 'core', type: 'sphere', radius: 2, center: [0, 7, 0]}
    )
    input.variants = [{id: 'compact', scale: 0.5}]
    const meshes = await prepareFormaMeshes(input, worker)
    expect(meshes.size).toBe(1)
    const [base, compact] = compileAdvancedAssetVariants(input, meshes)
    const parts = base.actions.filter(action => action.type === 'add-mesh')
    expect(parts.map(part => part.origin)).toEqual([[0, 4, 0], [5, 4, 0], [0, 4, 0], [0, 7, 0]])
    expect(parts.map(part => Math.max(...Object.values(part.vertices).map(v => v[1])))).toEqual([3, 1.5, 3, 2])
    const small = compact.actions.find(action => action.type === 'add-mesh')
    expect(small?.origin).toEqual([0, 2, 0])
    expect(Math.max(...Object.values(small!.vertices).map(v => v[1]))).toBe(1.5)
  })

  it('rejects invalid programs, incompatible formats and cancelled jobs before applying edits', async () => {
    await expect(prepareFormaMeshes(program('a = nope(2)'), worker)).rejects.toThrow(/Forma \(collar\)/)
    expect(() => prepareFormaMeshes(program(' '.repeat(4)), worker)).toThrow(/Forma Pipe/)
    const input = program()
    input.model.format = 'bedrock'
    expect(() => prepareFormaMeshes(input, worker)).toThrow(/free/)
    await expect(prepareFormaMeshes(program(), worker, AbortSignal.abort(new Error('cancelled')))).rejects.toThrow('cancelled')
    input.model.primitives = [{type: 'cube', id: 'body', size: [2, 2, 2]}]
    await expect(prepareFormaMeshes(input, 'missing-worker')).resolves.toEqual(new Map())
  })
})
