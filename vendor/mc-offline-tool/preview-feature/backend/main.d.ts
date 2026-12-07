import type { VanillaItem, createItemSearch } from '../../../../src/shared/itemEditor'

export function activate(options?: {
  vanillaItems: (projectPath: string) => Promise<VanillaItem[]>
  vanillaResources: (projectPath: string) => Promise<{
    version: string
    client: { file: string; fingerprint: string } | null
    catalog: VanillaItem[]
    dataVersion?: number
  }>
  createItemSearch: typeof createItemSearch
}): Record<string, unknown> & {
  preview_scene(input: {projectPath: string; states: string[]}): Promise<{dataVersion?: number; resourceSource?: string}>
  preview_export(input: {format: string; build?: unknown; allowLossy?: boolean}): {filename: string; dataBase64: string; materials: unknown[]}
}
