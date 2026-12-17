import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { DiagnosticPageStore, omitDiagnosticMediaData } from './diagnosticPageStore'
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

it('omits inline base64 media from stored captures and from legacy files on read', async () => {
  const { store, root } = await setup()
  const payload = Buffer.from('a fake screenshot payload for the diagnostic store').toString('base64')
  const html = `<html><body><img alt="chart" src="data:image/png;base64,${payload}"><p>after-image</p></body></html>`
  await store.save(1, snapshot('code', 'project-a', html))
  const [saved] = await read(store)
  expect(saved.html).toContain('alt="chart"')
  expect(saved.html).toContain('<p>after-image</p>')
  expect(saved.html).not.toContain(payload)
  expect(saved.html).toMatch(/modmind-omitted-media:image\/png;bytes=\d+;sha256=[0-9a-f]{16}/)
  expect(saved.state).toEqual({ projectPath: 'project-a', editorDirty: true })

  const scope = createHash('sha256').update('project-a').digest('hex')
  const directory = path.join(root, '1', scope)
  const stored = await fs.readFile(path.join(directory, 'code.json'), 'utf8')
  expect(stored).not.toContain(payload)
  await fs.writeFile(path.join(directory, 'legacy.json'), JSON.stringify(snapshot('legacy', 'project-a', html)))
  const legacy = (await read(store)).find(page => page.view === 'legacy')
  expect(legacy?.html).not.toContain(payload)
  expect(legacy?.html).toContain('<p>after-image</p>')
  expect(omitDiagnosticMediaData(html)).toBe(saved.html)
})

it('keeps literal data URLs and the following diagnostic text in text nodes and form controls', () => {
  const text = 'data:image/png;base64,QUJD\nBuild failed at line 42: error'
  const html = '<pre>' + text + '</pre><textarea>' + text + '</textarea><input value="' + text + '">'
  expect(omitDiagnosticMediaData(html)).toBe(html)
})

it('bounds media replacements to their own URLs in attributes, source lists and CSS', () => {
  const html = '<img src="data:image/png;base64,QU\nJD" srcset="data:image/png;base64,QUJD 1x, icon.png 2x">' +
    '<video poster=" data:image/jpeg;base64,QQ== " src=\'data:video/mp4;base64,QUI=\'></video>' +
    '<div style="background:url(&quot;data:image/png;base64,QUJD&quot;)">after</div>' +
    '<style>b{background:url(data:image/png;base64,QUJD)}</style><audio src=data:audio/wav;base64,QUJD></audio>' +
    '<a href="data:text/plain;base64,QUJD">download</a>'
  const result = omitDiagnosticMediaData(html)
  const marker = 'modmind-omitted-media:image/png;bytes=3;sha256=b5d4045c3f466fa9'
  expect(result).toContain('<img src="' + marker + '" srcset="' + marker + ' 1x, icon.png 2x">')
  expect(result).toContain('image/jpeg;bytes=1;')
  expect(result).toContain('video/mp4;bytes=2;')
  expect(result).toContain('url(&quot;' + marker + '&quot;)">after')
  expect(result).toContain('url(' + marker + ')}</style>')
  expect(result).toContain('audio/wav;bytes=3;')
  expect(result).toContain('href="data:text/plain;base64,QUJD"')
  expect(omitDiagnosticMediaData(result)).toBe(result)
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
