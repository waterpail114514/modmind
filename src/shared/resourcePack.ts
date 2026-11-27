import type { FtbQuestIconResult } from './types'
import { createPackMetadata, minecraftPackFormat } from './minecraftPackFormats'

export type ResourceCategory = 'all' | 'image' | 'model' | 'audio' | 'language' | 'font' | 'other'
export function resourceCategory(file: string): Exclude<ResourceCategory, 'all'> {
  if (/\.(?:png(?:\.mcmeta)?|jpe?g|webp|gif)$/i.test(file)) return 'image'
  if (/\.bbmodel$/i.test(file) || /(?:^|\/)models\/.+\.json$/i.test(file)) return 'model'
  if (/\.(?:ogg|mp3|wav)$/i.test(file) || /(?:^|\/)sounds\.json$/i.test(file)) return 'audio'
  if (/(?:^|\/)lang\//.test(file)) return 'language'
  if (/(?:^|\/)font\//.test(file) || /\.(?:ttf|otf)$/i.test(file)) return 'font'
  return 'other'
}

export interface ResourceModelPreview {
  icon: FtbQuestIconResult | null
  reason: string
  sources: string[]
  localReferences?: string[]
}

export interface ResourceImageTarget {
  projectPath: string
  id: string
  file: string
  baseline: string
  dataUrl: string
}

export interface ResourceFileContent {
  text?: string
  dataUrl?: string
  baseline: string
  readOnly?: boolean
  unsupported?: string
  size?: number
}

export interface ResourcePackInfo {
  id: string
  path: string
  origin?: 'project' | 'installed'
  readOnly?: boolean
  error?: string
  name: string
  description: string
  packFormat: number | null
  files: Array<{ path: string; size: number; kind: 'image' | 'text' | 'audio' | 'binary' }>
}
export interface ResourcePackIssue { severity: 'error' | 'warning'; path: string; message: string }
export interface ResourcePackValidation { success: boolean; checked: number; issues: ResourcePackIssue[] }
export interface ResourcePackCreate { name: string; description: string; packFormat: number }
export interface ResourcePackApi {
  list: (projectPath: string) => Promise<ResourcePackInfo[]>
  create: (projectPath: string, input: ResourcePackCreate) => Promise<ResourcePackInfo>
  import: (projectPath: string, directory?: boolean) => Promise<ResourcePackInfo | null>
  makeEditable: (projectPath: string, id: string) => Promise<ResourcePackInfo>
  read: (projectPath: string, id: string, file: string) => Promise<ResourceFileContent>
  previewModel: (projectPath: string, id: string, file: string) => Promise<ResourceModelPreview>
  thumbnail: (projectPath: string, id: string, file: string) => Promise<string>
  openModel: (projectPath: string, id: string, file: string) => Promise<import('./modelSource').ResourceModelTarget>
  saveModel: (target: import('./modelSource').ResourceModelTarget) => Promise<string>
  write: (projectPath: string, id: string, file: string, content: string, baseline: string | null) => Promise<ResourcePackInfo>
  importAssets: (projectPath: string, id: string, directory: string) => Promise<ResourcePackInfo | null>
  removeFile: (projectPath: string, id: string, file: string, baseline: string) => Promise<ResourcePackInfo>
  validate: (projectPath: string, id: string) => Promise<ResourcePackValidation>
  export: (projectPath: string, id: string) => Promise<string | null>
  deploy: (projectPath: string, id: string) => Promise<{ path: string; message: string }>
}

export function suggestedResourcePackFormat(version: string): number | null {
  return minecraftPackFormat(version, 'resource')?.[0] ?? null
}

export function resourcePackMetadata(version: string, format: number, description: string): { pack: Record<string, unknown> } {
  const target = minecraftPackFormat(version, 'resource')
  return { pack: createPackMetadata('resource', target?.[0] === format ? target : [format, 0], description) }
}

export function resourcePackFormatMajor(pack: Record<string, unknown> | undefined): number | null {
  const value = pack?.min_format ?? pack?.pack_format
  const major = Array.isArray(value) ? value[0] : value
  return Number.isInteger(major) && Number(major) > 0 ? Number(major) : null
}
