import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { Byte, Float, Int, encode } from 'ftbq-nbt'
import { segments, type OutputFormat, type Point, type Trail } from '../../../../src/shared/photonTrail'

const floats = (v: number[]) => v.map(value => new Float(value))
const rootId = '00000000-0000-0000-0000-000000000000'

// Photon 2.2.11, MC 1.21.1. Each chord is a native BeamEmitter. Both the
// preview and export consume the same arc-length samples and tick intervals.
export interface BeamSegment { start: Point; end: Point; width: number; delay: number }
export function beamObject(name:string, uuid:string, parent:string, {start,end,width,delay}:BeamSegment, duration:number, color:string) {
    return { type: 'beam_emitter', data: { version: new Int(2), name,
      transform: { id: uuid, _parentId: parent, localPosition: floats(start), localRotation: floats([0,0,0,1]), localScale: floats([1,1,1]) },
      config: { end: floats(end.map((v, axis) => v - start[axis])), duration: new Int(duration), startDelay: new Int(delay),
        // Beam widths extend on both sides of the centerline. Use the center strip
        // of Photon's laser material so its transparent tips do not repeat at every joint.
        looping: new Byte(0), width: { type: 'constant', data: { number: new Float(width / 2) } },
        uvAnimation: { _enable: new Byte(1), tiles: new Int32Array([9,1]),
          startFrame: { type: 'constant', data: { number: new Float(4) } } },
        color: { type: 'color', data: { number: new Int((0xff000000 | parseInt(color.slice(1),16))) } } }
    } }
}
export function photonBytes(id: string, trail: Trail, format: OutputFormat): Buffer {
  const objects = segments(trail).map((segment, i) => {
    const hex = createHash('sha256').update(id + '/' + i).digest('hex')
    const uuid = [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'8'+hex.slice(17,20),hex.slice(20,32)].join('-')
    return beamObject(id+'_'+(i+1),uuid,rootId,segment,trail.persistence,trail.color)
  })
  const fx = { fxData: { fxObjects: objects } }
  const version = new Int(5)
  if (format === 'fxproj') return encode('', { meta: { name: 'fx_project', suffix: '.fxproj', version: '5.0', version_num: version }, data: { fx } })
  return gzipSync(encode('', { version, ...fx }))
}

