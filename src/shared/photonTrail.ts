import { CatmullRomCurve3, Vector3 } from 'three'

export type Point = [number, number, number]
export interface Trail {
  points: Point[]
  startWidth: number
  endWidth: number
  color: string
  duration: number
  persistence: number
}
export interface TrailFile { id: string; trail: Trail; revision: string; outputs: Record<OutputFormat, string | null> }
export type OutputFormat = 'fx' | 'fxproj'

export function defaultTrail(): Trail {
  return { points: [[-1.2, .65, -.45], [-.75, 1.55, -.23], [.32, 1.65, .24], [1.25, .65, .55]],
    startWidth: .04, endWidth: .20, color: '#76ddf0', duration: 12, persistence: 5 }
}

function between(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

export function parseTrail(value: unknown): Trail {
  if (!value || typeof value !== 'object') throw new Error('缺少刀轨参数')
  const t = value as Trail
  if (!Array.isArray(t.points) || t.points.length < 2 || t.points.length > 16 ||
      !t.points.every(p => Array.isArray(p) && p.length === 3 && p.every(n => between(n, -16, 16)))) {
    throw new Error('需要 2 至 16 个控制点，每个坐标在 −16 至 16 格之间')
  }
  if (t.points.some((p, i) => i > 0 && Math.hypot(...p.map((n, j) => n-t.points[i-1][j])) < .001)) throw new Error('相邻控制点需要分开')
  if (!between(t.startWidth, .01, 2) || !between(t.endWidth, .01, 2)) throw new Error('宽度应在 0.01 至 2 格之间')
  if (!Number.isInteger(t.duration) || !between(t.duration, 2, 200) || !Number.isInteger(t.persistence) || !between(t.persistence, 1, 80)) throw new Error('挥动时长应为 2 至 200 tick，残留为 1 至 80 tick')
  if (typeof t.color !== 'string' || !/^#[\da-f]{6}$/i.test(t.color)) throw new Error('颜色使用 #RRGGBB')
  return { points: t.points.map(p => [...p]), startWidth: t.startWidth, endWidth: t.endWidth, duration: t.duration, persistence: t.persistence, color: t.color.toLowerCase() }
}

export function segments(trail: Trail) {
  const curve = new CatmullRomCurve3(trail.points.map(p => new Vector3(...p)))
  const n = Math.min(80, (trail.points.length - 1) * 6)
  const samples = curve.getSpacedPoints(n)
  return samples.slice(0, -1).map((a, i) => ({
    start: a.toArray() as Point, end: samples[i + 1].toArray() as Point,
    width: trail.startWidth + (trail.endWidth - trail.startWidth) * (i + .5) / n,
    delay: Math.round(i / (n - 1) * (trail.duration - 1))
  }))
}
