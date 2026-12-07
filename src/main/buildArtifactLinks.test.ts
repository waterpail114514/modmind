import { it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { artifactHash } from './creationBuildEvidence'
import { buildArtifactList, resolveBuildArtifact } from './buildArtifactLinks'
import type { CreationBuild } from '../shared/creationFeedback'

it('recovers a legacy test-copy receipt only from a unique matching Gradle output', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-legacy-result-'))
  try {
    const installed = path.join(root, '.modmind', 'minecraft', 'mods', 'modmind-current-project.jar')
    await fs.mkdir(path.dirname(installed), { recursive: true })
    await fs.writeFile(installed, 'first version')
    const receipt: CreationBuild = { id: 'build', taskId: 'turn', status: 'built', path: installed,
      sha256: await artifactHash(installed), createdAt: '', configurationHash: '' }
    expect(await buildArtifactList(root, [receipt])).toEqual([])
    expect(await resolveBuildArtifact(root, [receipt], receipt.id)).toBeUndefined()

    const directory = path.join(root, 'build', 'libs')
    const original = path.join(directory, 'my-mod-1.0.jar')
    await fs.mkdir(directory, { recursive: true })
    await fs.copyFile(installed, original)
    await fs.copyFile(installed, path.join(directory, 'my-mod-1.0-sources.jar'))
    await fs.writeFile(installed, 'second version')
    await fs.copyFile(installed, path.join(directory, 'my-mod-2.0.jar'))
    expect(await buildArtifactList(root, [receipt])).toMatchObject([{ id: receipt.id, path: 'build/libs/my-mod-1.0.jar' }])
    expect(await resolveBuildArtifact(root, [receipt], receipt.id)).toBe(await fs.realpath(original))

    await fs.copyFile(original, path.join(directory, 'same-content.jar'))
    expect(await buildArtifactList(root, [receipt])).toEqual([])
    expect(await resolveBuildArtifact(root, [receipt], receipt.id)).toBeUndefined()
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('links the successful retry to its own turn and refuses replaced or out-of-project files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-build-result-'))
  try {
    const file = path.join(root, 'my mod.jar')
    await fs.writeFile(file, 'jar fixture')
    const ok: CreationBuild = { id: 'b', taskId: 't', runId: 'r', status: 'built', path: file, sha256: await artifactHash(file), createdAt: '', configurationHash: '' }
    const failed: CreationBuild = { ...ok, id: 'a', status: 'failed', path: '' }
    expect(await buildArtifactList(root, [failed, ok])).toEqual([{ id: 'b', turnId: 't', runId: 'r', path: 'my mod.jar', size: 11, sha256: ok.sha256 }])
    expect(await buildArtifactList(root, [ok, failed])).toEqual([])
    expect(await buildArtifactList(root, [{ ...ok, path: path.resolve(root, '../other.jar') }])).toEqual([])
    expect(await resolveBuildArtifact(root, [ok], 'b')).toBe(await fs.realpath(file))
    await fs.writeFile(file, 'new fixture')
    const newer: CreationBuild = { ...ok, id: 'c', taskId: 'next-turn', runId: 'next-run', sha256: await artifactHash(file) }
    const builds = [ok, newer]
    expect((await buildArtifactList(root, builds)).map(link => link.id)).toEqual(['c'])
    expect(await resolveBuildArtifact(root, builds, 'b')).toBeUndefined()
    expect(await resolveBuildArtifact(root, builds, 'c')).toBe(await fs.realpath(file))
    await fs.rename(file, path.join(root, 'moved.jar'))
    expect(await buildArtifactList(root, builds)).toEqual([])
    expect(await resolveBuildArtifact(root, builds, 'c')).toBeUndefined()
    await fs.mkdir(file)
    expect(await buildArtifactList(root, builds)).toEqual([])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
