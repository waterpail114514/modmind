import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {parentPort, workerData} from 'node:worker_threads'
import {loadForma} from 'forma-3d/edge'
import type {BlockbenchVector3} from '../../../../src/shared/blockbench'
import type {FormaMesh} from './formaMeshes'

// Forma triangulates concave caps and cutouts in its binary STL export.
// Weld identical corners so Blockbench edits a connected mesh.
function readTriangles(bytes: Uint8Array): FormaMesh {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const count = data.readUInt32LE(80)
  if (!count || count > 8192 || data.length !== 84 + count * 50) throw new Error('Invalid or oversized Forma triangle data')
  const points: BlockbenchVector3[] = []
  const faces: number[][] = []
  const indices = new Map<string, number>()
  for (let i = 0; i < count; i++) {
    const face: number[] = []
    for (let j = 0; j < 3; j++) {
      const offset = 84 + i * 50 + 12 + j * 12
      // Rotate Z-up to Y-up without reflecting face winding.
      const point: BlockbenchVector3 = [data.readFloatLE(offset), data.readFloatLE(offset + 8), -data.readFloatLE(offset + 4)]
      const key = point.join(',')
      let index = indices.get(key)
      if (index === undefined) {
        index = points.length
        indices.set(key, index)
        points.push(point)
      }
      face.push(index)
    }
    if (new Set(face).size !== 3) throw new Error('Forma geometry collapsed at export precision')
    faces.push(face)
  }
  return {points, faces}
}

async function run() {
  const engine = await loadForma(await readFile(path.join(__dirname, 'forma.wasm')))
  const meshes: FormaMesh[] = []
  for (const {id, code} of workerData) {
    const session = engine.createSession()
    try {
      session.eval(code, {strict: true})
      const stats = session.invariants()
      if (stats.verts > 4096 || stats.tris > 8192) throw new Error('Blockbench allows 4096 vertices and 8192 triangles per mesh. Reduce segments or split parts.')
      const mesh = readTriangles(session.exportBytes('stl'))
      if (mesh.points.length !== stats.verts || mesh.faces.length !== stats.tris) throw new Error('Topology changed during Forma export')
      meshes.push(mesh)
    } catch (error) {
      throw new Error(`Forma (${id}): ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      session.free()
    }
  }
  parentPort!.postMessage(meshes)
}

void run().catch(error => parentPort!.postMessage({error: error.message}))
