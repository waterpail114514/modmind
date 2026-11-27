import { fabricSnapshot } from './minecraftExperimentalTargets'

export type PackFormat = readonly [major: number, minor: number]
export type MinecraftPackKind = 'data' | 'resource'

// Exact release formats from mcmeta's client version.json extraction, summary revision
// 57e8a153dcaf7ae81b31c1f44f13b1dd64094c59. Columns are data major/minor, resource major/minor.
const formats: Record<string, readonly [number, number, number, number]> = {
  '1.13': [4, 0, 4, 0],
  '1.13.1': [4, 0, 4, 0],
  '1.13.2': [4, 0, 4, 0],
  '1.14': [4, 0, 4, 0],
  '1.14.1': [4, 0, 4, 0],
  '1.14.2': [4, 0, 4, 0],
  '1.14.3': [4, 0, 4, 0],
  '1.14.4': [4, 0, 4, 0],
  '1.15': [5, 0, 5, 0],
  '1.15.1': [5, 0, 5, 0],
  '1.15.2': [5, 0, 5, 0],
  '1.16': [5, 0, 5, 0],
  '1.16.1': [5, 0, 5, 0],
  '1.16.2': [6, 0, 6, 0],
  '1.16.3': [6, 0, 6, 0],
  '1.16.4': [6, 0, 6, 0],
  '1.16.5': [6, 0, 6, 0],
  '1.17': [7, 0, 7, 0],
  '1.17.1': [7, 0, 7, 0],
  '1.18': [8, 0, 8, 0],
  '1.18.1': [8, 0, 8, 0],
  '1.18.2': [9, 0, 8, 0],
  '1.19': [10, 0, 9, 0],
  '1.19.1': [10, 0, 9, 0],
  '1.19.2': [10, 0, 9, 0],
  '1.19.3': [10, 0, 12, 0],
  '1.19.4': [12, 0, 13, 0],
  '1.20': [15, 0, 15, 0],
  '1.20.1': [15, 0, 15, 0],
  '1.20.2': [18, 0, 18, 0],
  '1.20.3': [26, 0, 22, 0],
  '1.20.4': [26, 0, 22, 0],
  '1.20.5': [41, 0, 32, 0],
  '1.20.6': [41, 0, 32, 0],
  '1.21': [48, 0, 34, 0],
  '1.21.1': [48, 0, 34, 0],
  '1.21.2': [57, 0, 42, 0],
  '1.21.3': [57, 0, 42, 0],
  '1.21.4': [61, 0, 46, 0],
  '1.21.5': [71, 0, 55, 0],
  '1.21.6': [80, 0, 63, 0],
  '1.21.7': [81, 0, 64, 0],
  '1.21.8': [81, 0, 64, 0],
  '1.21.9': [88, 0, 69, 0],
  '1.21.10': [88, 0, 69, 0],
  '1.21.11': [94, 1, 75, 0],
  '26.1': [101, 1, 84, 0],
  '26.1.1': [101, 1, 84, 0],
  '26.1.2': [101, 1, 84, 0],
  '26.2': [107, 1, 88, 0],
  '26.3': [121, 0, 97, 1],
  [fabricSnapshot.game]: fabricSnapshot.packFormats
}

export function minecraftPackFormat(version: string, kind: MinecraftPackKind): PackFormat | null {
  const row = Object.prototype.hasOwnProperty.call(formats, version) ? formats[version] : undefined
  if (row) return kind === 'data' ? [row[0], row[1]] : [row[2], row[3]]
  if (kind === 'data') return null
  if (/^1\.(?:6\.[1-4]|7\.[2-9]|7\.10|8(?:\.[1-9])?)$/.test(version)) return [1, 0]
  if (/^1\.(?:9(?:\.[1-4])?|10(?:\.[12])?)$/.test(version)) return [2, 0]
  if (/^1\.(?:11|12)(?:\.[12])?$/.test(version)) return [3, 0]
  return null
}

export function packUsesFormatRange(format: PackFormat, kind: MinecraftPackKind): boolean {
  return format[0] >= (kind === 'data' ? 82 : 65)
}

export function createPackMetadata(kind: MinecraftPackKind, format: PackFormat, description: string): Record<string, unknown> {
  return packUsesFormatRange(format, kind)
    ? { description, min_format: format, max_format: format }
    : { description, pack_format: format[0] }
}

const integer = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0 && Number(value) <= 0x7fffffff
const compare = (left: PackFormat, right: PackFormat): number => left[0] - right[0] || left[1] - right[1]

function readBound(value: unknown, upper: boolean): PackFormat | null {
  const parts: unknown[] = Array.isArray(value) ? value : [value]
  if (parts.length < 1 || parts.length > 2 || !integer(parts[0])) return null
  if (parts.length === 1) return [parts[0], upper ? 0x7fffffff : 0]
  if (parts[1] !== 0 && !integer(parts[1])) return null
  return [parts[0], Number(parts[1])]
}

function readLegacyRange(value: unknown): readonly [number, number] | null {
  const range = typeof value === 'number' ? [value, value]
    : Array.isArray(value) ? value
      : value && typeof value === 'object' ? [(value as Record<string, unknown>).min_inclusive, (value as Record<string, unknown>).max_inclusive] : []
  return range.length === 2 && integer(range[0]) && integer(range[1]) && range[0] <= range[1] ? [range[0], range[1]] : null
}

export function checkPackMetadata(pack: unknown, kind: MinecraftPackKind, target?: PackFormat | null): 'valid' | 'mismatch' | 'invalid' {
  if (!pack || typeof pack !== 'object' || Array.isArray(pack) || !Object.prototype.hasOwnProperty.call(pack, 'description')) return 'invalid'
  const metadata = pack as Record<string, unknown>
  const legacy = metadata.pack_format
  const supported = readLegacyRange(metadata.supported_formats)
  if (legacy !== undefined && !integer(legacy)) return 'invalid'
  if (metadata.supported_formats !== undefined && (!supported || !integer(legacy) || legacy < supported[0] || legacy > supported[1])) return 'invalid'
  if (metadata.min_format !== undefined || metadata.max_format !== undefined) {
    const min = readBound(metadata.min_format, false), max = readBound(metadata.max_format, true)
    if (!min || !max || compare(min, max) > 0) return 'invalid'
    if (packUsesFormatRange(min, kind) ? supported !== null : supported === null) return 'invalid'
    if (!target || packUsesFormatRange(target, kind)) return target && (compare(min, target) > 0 || compare(max, target) < 0) ? 'mismatch' : 'valid'
  }
  if (!integer(legacy)) return 'invalid'
  if (!target) return 'valid'
  if (packUsesFormatRange(target, kind)) return 'mismatch'
  if (supported && target[0] >= 18) {
    return supported[0] <= target[0] && target[0] <= supported[1] ? 'valid' : 'mismatch'
  }
  return legacy === target[0] ? 'valid' : 'mismatch'
}
