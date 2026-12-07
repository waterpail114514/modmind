import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Mesh } from 'three'
import { describe, expect, it } from 'vitest'
import { inspectModelIntersections } from '../../feature-plugins/model-studio/src/main/modelIntersections'

const element = (name: string, mesh: Mesh) => ({ uuid: name, name, mesh })
function check(...parts: ReturnType<typeof element>[]) {
  const { index, locations } = inspectModelIntersections(parts)
  const [header, ...pairs] = index.split('\n').map(line => JSON.parse(line))
  expect(header.complete).toBe(true)
  return pairs.map(p => ({ ...p, rows: locations.slice(p.offset, p.offset + p.length).trim().split('\n').map(line => JSON.parse(line)) }))
}
function surface(points: number[]) {
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(points, 3))
  return new Mesh(geometry)
}
describe('static mesh intersections', () => {
  it('reports the crossing segment in transformed model coordinates', () => {
    const a = surface([-2,0,-1, 2,0,-1, 0,0,2]), b = surface([0,-1,0, 0,1,0, 0,0,1])
    const group = new Group()
    group.add(a, b); group.position.set(10, 4, 0); group.rotation.y = Math.PI / 2
    const pairs = check(element('sheet', a), element('blade', b))
    expect(pairs).toHaveLength(1)
    expect(pairs[0]).toMatchObject({ crossings: 1, inside: 0, a: { closed: false } })
    const points = pairs[0].rows[0][2]
    expect(points.map((p: number[]) => p[0]).sort((x: number,y: number) => x-y)).toEqual([10,11])
    expect(points.every((p: number[]) => p[1] === 4 && Math.abs(p[2]) < 1e-6)).toBe(true)
  })
  it('separates contact from penetration and excludes adjacent faces and hidden parts', () => {
    const a = new Mesh(new BoxGeometry(2,2,2)), b = a.clone()
    b.position.x = 2
    const pairs = check(element('a',a), element('b',b))
    expect(pairs).toHaveLength(1)
    expect(pairs[0]).toMatchObject({ inside: 0, crossings: 0 })
    expect(pairs[0].contacts).toBeGreaterThan(0)
    expect(pairs[0].rows.flatMap((row: any[]) => row[2]).every((p: number[]) => p[0] === 1)).toBe(true)
    b.position.x = 2.1
    expect(check(element('a',a), element('b',b))).toHaveLength(0)
    b.position.x = 0; b.visible = false
    expect(check(element('a',a), element('b',b))).toHaveLength(0)
  })
  it('finds full enclosure and overlapping aligned solids without a transverse surface crossing', () => {
    const box = new Mesh(new BoxGeometry(4,4,4)), inner = new Mesh(new BoxGeometry(2,2,2))
    const enclosed = check(element('casing',box), element('insert',inner))
    expect(enclosed).toHaveLength(1)
    expect(enclosed[0]).toMatchObject({ crossings: 0, contacts: 0, inside: 8 })
    const shifted = box.clone()
    shifted.position.x = 3
    expect(check(element('a',box), element('b',shifted))[0].inside).toBeGreaterThan(0)
  })
  it('finds intersecting shells within one editable mesh', () => {
    const mesh = surface([-2,0,-1, 2,0,-1, 0,0,2, 0,-1,0, 0,1,0, 0,0,1])
    expect(check(element('joined', mesh))).toMatchObject([{ a: { uuid: 'joined' }, b: { uuid: 'joined' }, crossings: 1 }])
  })
  it('returns both ends of a buried edge even when the original vertices are outside', () => {
    const sheet = surface([-3,0,0, 3,0,0, -3,0,0.4])
    const box = new Mesh(new BoxGeometry(2,2,2))
    const [pair] = check(element('strip',sheet), element('case',box))
    expect(pair.throughEdges).toBeGreaterThan(0)
    expect(pair.buriedSample.middleOfEdge).toBe(true)
    expect(pair.rows.some(([kind,,points]: [string, unknown, number[][]]) =>
      kind === 'buriedEdges' && points.every(p => Math.abs(Math.abs(p[0])-1) < 1e-6 && Math.abs(p[2]) < 1e-6))).toBe(true)
  })
})
