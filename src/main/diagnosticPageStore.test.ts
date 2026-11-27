import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DiagnosticPageStore } from './diagnosticPageStore'
import type { DiagnosticPageSnapshot } from '../shared/types'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => fs.rm(root, { recursive: true, force: true }))) })
async function setup(): Promise<{ store: DiagnosticPageStore; root: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-diagnostic-pages-'))
  roots.push(root)
  return { root, store: new DiagnosticPageStore(root) }
}
const snapshot = (view = 'code', projectPath = 'project-a', html = '<html>complete evidence</html>'): DiagnosticPageSnapshot => ({
  view, title: view, url: 'file:///index.html', capturedAt: new Date().toISOString(), html, state: { projectPath, editorDirty: true }
})
async function read(store: DiagnosticPageStore, owner = 1, project = 'project-a'): Promise<DiagnosticPageSnapshot[]> {
  const result: DiagnosticPageSnapshot[] = []
  for await (const page of store.read(owner, project)) result.push(page)
  return result
}

it('round-trips a page larger than the old 8 MiB cutoff with its end and state intact', async () => {
  const { store, root } = await setup()
  const page = snapshot('code', 'project-a', `<html>${'e'.repeat(9 * 1024 * 1024)}END-OF-EVIDENCE</html>`)
  await store.save(1, page)
  expect(await read(new DiagnosticPageStore(root))).toEqual([page])
})

it('flushes pending captures and exports every visited page, isolated by window and project', async () => {
  const { store } = await setup()
  const writes = Array.from({ length: 70 }, (_, index) => store.save(1, snapshot(`page-${index}`)))
  writes.push(store.save(2, snapshot('other-window')), store.save(1, snapshot('other-project', 'project-b')))
  const pages = await read(store)
  await Promise.all(writes)
  expect(pages).toHaveLength(70)
  expect(pages.every(page => page.view.startsWith('page-'))).toBe(true)
  expect(await read(store, 2)).toEqual([expect.objectContaining({ view: 'other-window' })])
  expect(await read(store, 1, 'project-b')).toEqual([expect.objectContaining({ view: 'other-project' })])
  expect(await read(store, 1, 'empty-project')).toEqual([])
})

it('serializes updates to a page without retaining stale snapshots after the latest write', async () => {
  const { store } = await setup()
  await Promise.all(Array.from({ length: 20 }, (_, index) => store.save(1, snapshot('code', 'project-a', `revision-${index}`))))
  expect(await read(store)).toEqual([expect.objectContaining({ html: 'revision-19' })])
  await expect(store.save(1, snapshot('../outside'))).rejects.toThrow('无效')
})

it('reports a disk failure and can retry after the storage becomes writable', async () => {
  const { root } = await setup()
  const target = path.join(root, 'blocked')
  await fs.writeFile(target, 'not a directory')
  const store = new DiagnosticPageStore(target)
  await expect(store.save(1, snapshot())).rejects.toThrow()
  await fs.unlink(target)
  const page = snapshot()
  await store.save(1, page)
  expect(await read(store)).toEqual([page])
})
