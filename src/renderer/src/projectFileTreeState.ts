import type { FileNode } from '../../shared/types'
import { BudgetedCache } from './lib/budgetedCache'

type FolderListing = { nodes: FileNode[]; expires: number }
const FOLDER_FRESH_MS = 2 * 60_000

export class ProjectFileTreeState {
  readonly expanded = new Set(['src', 'src/main', 'src/main/java', 'docs'])
  scrollTop = 0
  private readonly folders = new BudgetedCache<string, FolderListing>(4 * 1024 * 1024, 256,
    entry => entry.nodes.reduce((bytes, node) => bytes + 96 + 2 * (node.path.length + node.name.length), 0))
  private readonly pending = new Map<string, Promise<FileNode[]>>()

  cached(directory: string, revision: number) {
    return this.folders.get(revision + ':' + directory)?.nodes
  }

  load(directory: string, revision: number, read: () => Promise<FileNode[]>): Promise<FileNode[]> {
    const key = revision + ':' + directory
    const cached = this.folders.get(key)
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.nodes)
    const existing = this.pending.get(key)
    if (existing) return existing
    const request = read().then(nodes => {
      this.folders.set(key, { nodes, expires: Date.now() + FOLDER_FRESH_MS })
      return nodes
    }).finally(() => this.pending.delete(key))
    this.pending.set(key, request)
    return request
  }
}
