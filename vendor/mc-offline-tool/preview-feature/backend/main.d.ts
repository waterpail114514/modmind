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
}): Record<string, unknown>
