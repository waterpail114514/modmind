import { Box3, BufferGeometry, DoubleSide, Float32BufferAttribute, Matrix4, Ray, Triangle, Vector3, type Mesh } from 'three'
import { MeshBVH } from 'three-mesh-bvh'

type Point = [number, number, number]
interface Element { uuid: string; name: string; visibility?: boolean; mesh?: Mesh }
interface Part {
  id: number; element: string; name: string; shell: number; closed: boolean
  points: Vector3[]; indices: number[]; triangleIds: number[]; tree: MeshBVH; bounds: Box3
}
interface Finding {
  a: number; b: number
  crossings: number; contacts: number; inside: number; buriedEdges: number; throughEdges: number
  buriedSample?: { inner: number; outer: number; start: Point; end: Point; length: number; middleOfEdge: boolean }
  bounds: Box3; samples: Point[]; rows: string[]
}
export interface GeometryEvidence { index: string; locations: string }

const identity = new Matrix4()
const direction = new Vector3(0.86953219, 0.43827184, 0.123719).normalize()
const tieBreakDirections = [new Vector3(-0.41, 0.71, 0.57).normalize(), new Vector3(0.23, -0.61, 0.76).normalize()]
const coordinate = (p: Vector3): Point => [p.x, p.y, p.z].map(n => Number(n.toPrecision(9))) as Point
const vertices = (t: Triangle) => [t.a, t.b, t.c]
const edgeKey = (a: number, b: number) => a < b ? a + ':' + b : b + ':' + a

// The editor supplies the rendered triangles, including group transforms, rotated cubes and inflation.
// Weld UV seams before finding edge-connected shells. Containment only uses closed shells.
function shells(element: Element, parts: Part[], modelSpace: Matrix4, remaining: number) {
  const mesh = element.mesh
  if (!mesh || element.visibility === false) return 0
  for (let parent: typeof mesh.parent = mesh; parent; parent = parent.parent) if (!parent.visible) return 0
  const geometry = mesh.geometry, positions = geometry.getAttribute('position')
  if (!positions) return 0
  const start = geometry.drawRange.start
  const end = Math.min(geometry.index?.count ?? positions.count, start + geometry.drawRange.count)
  if ((end - start) / 3 > remaining) throw new RangeError('triangle-limit')
  mesh.updateWorldMatrix(true, false)
  const transform = new Matrix4().multiplyMatrices(modelSpace, mesh.matrixWorld)
  const points: Vector3[] = [], ids = new Map<string, number>()
  const triangles: number[][] = [], triangleIds: number[] = [], roots: number[] = []
  const edges = new Map<string, { first: number; count: number }>()
  function root(i: number): number {
    while (roots[i] !== i) { roots[i] = roots[roots[i]]; i = roots[i] }
    return i
  }
  let degenerate = 0
  for (let i = start; i + 2 < end; i += 3) {
    const face = [0, 1, 2].map(k => {
      const p = new Vector3().fromBufferAttribute(positions, geometry.index?.getX(i + k) ?? i + k)
      const key = p.toArray().join(',')
      let id = ids.get(key)
      if (id === undefined) {
        id = points.length
        ids.set(key, id)
        points.push(p.applyMatrix4(transform))
      }
      return id
    })
    const triangle = new Triangle(...face.map(k => points[k]) as [Vector3, Vector3, Vector3])
    if (!(triangle.getArea() > 0)) { degenerate++; continue }
    const f = triangles.length
    triangles.push(face); triangleIds.push(i / 3); roots.push(f)
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(face[k], face[(k + 1) % 3]), edge = edges.get(key)
      if (edge) { roots[root(f)] = root(edge.first); edge.count++ }
      else edges.set(key, { first: f, count: 1 })
    }
  }
  const groups = new Map<number, number[]>()
  triangles.forEach((_, f) => {
    const id = root(f)
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(f)
  })
  let shell = 0
  for (const faces of groups.values()) {
    const indices: number[] = [], local = new Map<number, number>(), unique: Vector3[] = []
    let closed = true
    for (const f of faces) {
      const face = triangles[f]
      for (let k = 0; k < 3; k++) {
        const id = face[k]
        if (!local.has(id)) { local.set(id, unique.length); unique.push(points[id]) }
        indices.push(local.get(id)!)
        if (edges.get(edgeKey(id, face[(k + 1) % 3]))!.count !== 2) closed = false
      }
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(unique.flatMap(p => p.toArray()), 3)); g.setIndex(indices)
    const tree = new MeshBVH(g, { indirect: true })
    parts.push({ id: parts.length, element: element.uuid, name: element.name, shell: ++shell, closed,
      points: unique, indices, triangleIds: faces.map(f => triangleIds[f]), tree, bounds: tree.getBoundingBox(new Box3()) })
  }
  return degenerate
}

// On a common plane the intersection can be a polygon. Clip it explicitly because the BVH
// triangle test only provides an intersection segment for noncoplanar triangles.
function clippedPoints(a: Triangle, b: Triangle, normal: Vector3, distances: number[], coplanar: boolean, eps: number) {
  const av = vertices(a), bv = vertices(b)
  let polygon = coplanar ? av : av.filter((_, i) => Math.abs(distances[i]) <= eps)
  if (!coplanar) for (let i = 0; i < 3; i++) {
    const j = (i + 1) % 3, d = distances[i], next = distances[j]
    if (d > eps && next < -eps || d < -eps && next > eps) polygon.push(av[i].clone().lerp(av[j], d / (d - next)))
  }
  for (let i = 0; i < 3 && polygon.length; i++) {
    const edge = bv[i], inward = new Vector3().subVectors(bv[(i + 1) % 3], edge).cross(normal).negate().normalize()
    const distance = (p: Vector3) => inward.dot(p) - inward.dot(edge)
    const output: Vector3[] = []
    let previous = polygon.at(-1)!, d = distance(previous)
    for (const p of polygon) {
      const current = distance(p)
      if (d > eps && current < -eps || d < -eps && current > eps) output.push(previous.clone().lerp(p, d / (d - current)))
      if (current >= -eps) output.push(p)
      previous = p; d = current
    }
    polygon = output
  }
  return polygon.filter((p, i) => !polygon.slice(0, i).some(q => q.distanceToSquared(p) <= eps * eps))
}

function isInside(p: Vector3, part: Part, eps: number) {
  if (!part.bounds.containsPoint(p)) return false
  const nearest = part.tree.closestPointToPoint(p, undefined, eps, eps)
  if (nearest && nearest.distance <= eps) return false
  const cast = (axis: Vector3) => part.tree.raycast(new Ray(p, axis), DoubleSide).sort((a,b) => a.distance-b.distance)
  const parity = (hits: ReturnType<typeof cast>) => hits.filter((h,i) => !i || h.distance - hits[i-1].distance > eps).length % 2
  const hits = cast(direction), first = parity(hits)
  if (hits.some(h => h.barycoord && Math.min(h.barycoord.x,h.barycoord.y,h.barycoord.z) < 1e-7)) {
    return first + parity(cast(tieBreakDirections[0])) + parity(cast(tieBreakDirections[1])) >= 2
  }
  return first === 1
}

export function inspectModelIntersections(elements: Element[], modelSpace = new Matrix4()): GeometryEvidence {
  const parts: Part[] = [], findings: Finding[] = []
  let tested = 0, savedPoints = 0, triangles = 0, degenerate = 0, stopped: string | undefined
  const limit = (reason: string): never => { throw new RangeError(reason) }
  const deadline = Date.now() + 25_000
  function budget() {
    if (++tested > 8_000_000) limit('comparison-limit')
    if ((tested & 1023) === 0 && Date.now() > deadline) limit('time-limit')
  }
  try {
    for (const element of elements) {
      const start = parts.length
      degenerate += shells(element, parts, modelSpace, 250_000 - triangles)
      for (let i = start; i < parts.length; i++) triangles += parts[i].triangleIds.length
      if (parts.length > 8192) limit('part-limit')
    }
    const sorted = [...parts].sort((a, b) => a.bounds.min.x - b.bounds.min.x)
    for (let i = 0; i < sorted.length; i++) for (let j = i; j < sorted.length; j++) {
      const a = sorted[i], b = sorted[j], same = a === b
      if (b.bounds.min.x > a.bounds.max.x) break
      budget()
      if (!a.bounds.intersectsBox(b.bounds)) continue
      const f: Finding = { a: a.id, b: b.id, crossings: 0, contacts: 0, inside: 0, buriedEdges: 0, throughEdges: 0, bounds: new Box3(), samples: [], rows: [] }
      const eps = Math.max(1e-9, Math.min(a.bounds.getSize(new Vector3()).length(), b.bounds.getSize(new Vector3()).length()) * 1e-8)
      function save(kind: 'crossings' | 'contacts' | 'inside' | 'buriedEdges', ids: number[], points: Vector3[]) {
        if (savedPoints + points.length > 140_000) limit('location-limit')
        if (!f.rows.length) {
          if (findings.length >= 10_000) limit('pair-limit')
          findings.push(f)
        }
        savedPoints += points.length; f[kind]++
        points.forEach(p => f.bounds.expandByPoint(p))
        const coords = points.map(coordinate)
        if (f.samples.length < 2) f.samples.push(coords[0])
        f.rows.push(JSON.stringify([kind, ids, coords, [a.id,b.id]]) + '\n')
      }
      const cutA = new Set<number>(), cutB = new Set<number>()
      function intersect(ta: Triangle, tb: Triangle, af: number, bf: number) {
        if (same && af >= bf) return false
        const n = tb.getNormal(new Vector3()), otherNormal = ta.getNormal(new Vector3())
        const distances = vertices(ta).map(p => n.dot(p) - n.dot(tb.a))
        const coplanar = distances.every(d => Math.abs(d) <= eps)
        const points = clippedPoints(ta, tb, n, distances, coplanar, eps)
        if (!points.length) return false
        if (same) {
          // Ordinary shared edges and vertices are part of a continuous surface.
          const shared = vertices(ta).filter(p => vertices(tb).some(q => p.distanceToSquared(q) <= eps * eps))
          if (shared.length < 3 && points.every(p => shared.some(q => p.distanceToSquared(q) <= eps * eps))) return false
        }
        const straddles = (ds: number[]) => Math.min(...ds) < -eps && Math.max(...ds) > eps
        const crossing = !coplanar && points.length > 1 && straddles(distances) && straddles(vertices(tb).map(p => otherNormal.dot(p) - otherNormal.dot(ta.a)))
        if (crossing && !same) { cutA.add(af); cutB.add(bf) }
        save(crossing ? 'crossings' : 'contacts', [a.triangleIds[af], b.triangleIds[bf]], points)
        return false
      }
      // Let the library unwind its traversal stacks normally, including on cancellation or limits.
      let traversalError: unknown
      a.tree.bvhcast(b.tree, identity, { intersectsTriangles(ta, tb, ai, bi) {
        try {
          budget()
          return ta.intersectsTriangle(tb, null, true) && intersect(ta, tb, ai, bi)
        } catch (error) { traversalError = error; return true }
      } })
      if (traversalError) throw traversalError
      if (same) continue
      for (const [inner, outer] of [[a, b], [b, a]]) {
        if (!outer.closed) continue
        // An edge can enter and leave a solid even when both of its endpoints lie outside.
        const seen = new Set<string>()
        for (const t of inner === a ? cutA : cutB) for (let k = 0; k < 3; k++) {
          const u = inner.indices[t * 3 + k], v = inner.indices[t * 3 + (k + 1) % 3], key = edgeKey(u, v)
          if (seen.has(key)) continue
          seen.add(key); budget()
          const from = inner.points[u], along = new Vector3().subVectors(inner.points[v], from)
          const length = along.length()
          if (length <= eps) continue
          const ray = new Ray(from, along.divideScalar(length))
          const cuts = [0, ...outer.tree.raycast(ray, DoubleSide, 0, length).map(hit => hit.distance), length].sort((x,y) => x-y)
          for (let n = 1; n < cuts.length; n++) {
            const lo = cuts[n-1], hi = cuts[n]
            if (hi-lo <= eps || !isInside(ray.at((lo+hi)/2, new Vector3()), outer, eps)) continue
            const start = ray.at(lo, new Vector3()), end = ray.at(hi, new Vector3())
            const middleOfEdge = lo > eps && hi < length-eps
            save('buriedEdges', [inner.id, outer.id, inner.triangleIds[t]], [start, end])
            if (middleOfEdge) f.throughEdges++
            const previous = f.buriedSample
            if (!previous || middleOfEdge && !previous.middleOfEdge || middleOfEdge === previous.middleOfEdge && hi-lo > previous.length) {
              f.buriedSample = { inner: inner.id, outer: outer.id, start: coordinate(start), end: coordinate(end), length: hi-lo, middleOfEdge }
            }
          }
        }
        let found = false
        for (const p of inner.points) {
          budget()
          if (isInside(p, outer, eps)) { save('inside', [inner.id, outer.id], [p]); found = true }
        }
        // Aligned solids can overlap with every vertex lying on a boundary.
        if (!found && !f.crossings) for (let t = 0; t < inner.indices.length; t += 3) {
          budget()
          const p = new Vector3()
          for (let k = 0; k < 3; k++) p.add(inner.points[inner.indices[t + k]])
          p.multiplyScalar(1 / 3)
          if (isInside(p, outer, eps)) { save('inside', [inner.id, outer.id], [p]); break }
        }
      }
    }
  } catch (e) {
    if (!(e instanceof RangeError) || !['comparison-limit','time-limit','location-limit','triangle-limit','part-limit','pair-limit'].includes(e.message)) throw e
    stopped = e.message
  }
  const index = [JSON.stringify({ schema: 1, complete: !stopped && !degenerate, stopped, ignoredDegenerateTriangles: degenerate,
    space: 'Blockbench model XYZ, static visible cubes and meshes', triangles, shells: parts.length, pairs: findings.length,
    locationFile: findings.length ? 'geometry-locations.jsonl' : null,
    layout: 'Each location row is [kind, ids, XYZ points, shell pair]. Surface ids are rendered triangle indices; inside ids are inner and outer shells; buriedEdges also names the inner triangle and supplies two segment endpoints. throughEdges counts buried segments with both ends strictly inside the span of the original edge. Offsets are UTF-16 character positions. Assembly intent needs review.' })]
  const chunks: string[] = []
  let offset = 0
  for (const f of findings.sort((a,b) => Number(b.throughEdges > 0) - Number(a.throughEdges > 0) || Number(b.crossings > 0) - Number(a.crossings > 0) || Number(b.inside > 0) - Number(a.inside > 0))) {
    const data = f.rows.join('')
    if (!data) continue
    const which = (id: number) => { const p = parts[id]; return { id, uuid: p.element, name: p.name, shell: p.shell, closed: p.closed } }
    index.push(JSON.stringify({ a: which(f.a), b: which(f.b), crossings: f.crossings, contacts: f.contacts, inside: f.inside, buriedEdges: f.buriedEdges, throughEdges: f.throughEdges, buriedSample: f.buriedSample,
      min: coordinate(f.bounds.min), max: coordinate(f.bounds.max), samples: f.samples, offset, length: data.length }))
    chunks.push(data); offset += data.length
  }
  return { index: index.join('\n'), locations: chunks.join('') }
}

export function inspectEditorScene() {
  const editor = globalThis as unknown as { Cube: { all: Element[] }; Mesh: { all: Element[] }; Project: { model_3d?: Mesh } }
  const scene = editor.Project.model_3d
  scene?.updateWorldMatrix(true, false)
  return inspectModelIntersections([...editor.Cube.all, ...editor.Mesh.all], scene ? new Matrix4().copy(scene.matrixWorld).invert() : identity)
}
