import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { createCollaborationFixture } from '../../../../src/main/__fixtures__/collaboration'
import type { CollaborationService } from './collaborationService'
import { syncSelections } from './syncReview'
import type { SyncRow } from '../../components/syncReviewTypes'

async function job(service: CollaborationService, root: string, input: Record<string, unknown>) {
  await service.command(root, input)
  for (let n = 0; n < 1500; n++) {
    const status = await service.status(root)
    if (status && status.status !== 'running') return status
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw Error('Collaboration transfer timeout')
}

it('reviews a stale submission locally, protects intervening edits, and submits the approved merge against the new cloud version', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'modmind-sync-review-'))
  const fixture = await createCollaborationFixture(root)
  const ownerRoot = path.join(root, 'owner'), memberRoot = path.join(root, 'member')
  const filename = 'tuning.txt', removed = 'old.txt'
  const base = 'radius=2\r\n\r\nmode=fast\r\n', cloud = 'radius=2\r\n\r\nmode=safe\r\n', local = 'radius=4\r\n\r\nmode=fast\r\n'
  for (const directory of [ownerRoot, memberRoot]) {
    await mkdir(directory)
    await writeFile(path.join(directory, 'modmind.project.json'), JSON.stringify({ projectId: 'review-fixture', name: 'Review', path: directory }))
    await writeFile(path.join(directory, filename), base)
    await writeFile(path.join(directory, removed), 'will be removed')
  }
  const owner = (await fixture.client('owner', ownerRoot)).service, member = (await fixture.client('member', memberRoot)).service
  try {
    await owner.command(ownerRoot, { operation: 'create', name: '本机审查', spaceId: 'private-owner' })
    const invite = await owner.command(ownerRoot, { operation: 'invite', role: 'contributor', recipientUserId: 'member' }) as { bundle: string }
    await member.command(memberRoot, { operation: 'import', bundle: invite.bundle })
    expect((await job(owner, ownerRoot, { operation: 'publishInitial' })).status).toBe('succeeded')
    expect((await job(member, memberRoot, { operation: 'pull', confirmReplace: true })).status).toBe('succeeded')
    const synced = await member.syncStatus(memberRoot)
    expect(synced?.baseVersionId).toBe(synced?.currentVersionId)

    await writeFile(path.join(ownerRoot, filename), cloud)
    await rm(path.join(ownerRoot, removed))
    const sent = await job(owner, ownerRoot, { operation: 'submit', title: '团队修改' })
    expect(sent.status, sent.error).toBe('succeeded')
    expect((await job(owner, ownerRoot, { operation: 'accept', id: sent.result?.recordId, ownerId: 'owner', expectedVersion: sent.result?.version })).status).toBe('succeeded')
    const beforeStatus = fixture.state.requests.length
    const pending = await member.syncStatus(memberRoot)
    expect(pending?.baseVersionId).toBe(synced?.baseVersionId)
    expect(pending?.currentVersionId).not.toBe(pending?.baseVersionId)
    expect(fixture.state.requests.slice(beforeStatus)).toMatchObject([{ path: '/api/link/v1/collaboration/projects/' + pending?.projectId, method: 'GET' }])

    await writeFile(path.join(memberRoot, filename), local)
    await writeFile(path.join(memberRoot, 'local.txt'), 'local new file')
    await mkdir(path.join(memberRoot, 'run'))
    await writeFile(path.join(memberRoot, 'run', 'save.dat'), 'overnight save')
    const beforePreview = fixture.blobs.size
    expect((await job(member, memberRoot, { operation: 'submit', title: '本机修改' })).errorCode).toBe('SYNC_REVIEW_REQUIRED')
    let page = await member.syncPreview(memberRoot, {})
    expect(page).toMatchObject({ baseKnown: true, total: 3, conflicts: 1, files: [
      { path: 'local.txt', kind: 'local' }, { path: removed, kind: 'cloud', cloud: null }, { path: filename, kind: 'conflict' }
    ] })
    const file = await member.syncFile(memberRoot, { reviewId: page.reviewId, path: filename })
    expect(file).toMatchObject({ base: { text: base }, local: { text: local, changedLines: [0] }, cloud: { text: cloud, changedLines: [2] }, merged: 'radius=4\r\n\r\nmode=safe\r\n' })
    expect(fixture.blobs.size).toBe(beforePreview)
    expect(await readFile(path.join(memberRoot, filename), 'utf8')).toBe(local)
    expect((await job(member, memberRoot, { operation: 'applySyncReview', reviewId: page.reviewId, choices: [] })).errorCode).toBe('SYNC_CHOICES_REQUIRED')

    const choices = [{ path: filename, source: 'text', text: file.merged }]
    await writeFile(path.join(memberRoot, 'local.txt'), 'local edit during review')
    expect((await job(member, memberRoot, { operation: 'applySyncReview', reviewId: page.reviewId, choices })).errorCode).toBe('SYNC_REVIEW_STALE')
    expect(await readFile(path.join(memberRoot, removed), 'utf8')).toBe('will be removed')
    page = await member.syncPreview(memberRoot, {})
    const applied = await job(member, memberRoot, { operation: 'applySyncReview', reviewId: page.reviewId, choices })
    expect(applied.status, applied.error).toBe('succeeded')
    expect(applied.result).toMatchObject({ projectChanged: true, localChanges: true })
    expect(await member.syncStatus(memberRoot)).toMatchObject({ baseVersionId: pending?.currentVersionId })
    expect(await readFile(path.join(memberRoot, filename), 'utf8')).toBe(file.merged)
    expect(await readFile(path.join(memberRoot, 'local.txt'), 'utf8')).toBe('local edit during review')
    expect(await readFile(path.join(memberRoot, 'run', 'save.dat'), 'utf8')).toBe('overnight save')
    await expect(readFile(path.join(memberRoot, removed))).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await readFile(path.join(String(applied.result?.recovery), 'before', filename), 'utf8')).toBe(local)
    expect(await readFile(path.join(String(applied.result?.recovery), 'before', removed), 'utf8')).toBe('will be removed')
    expect(fixture.blobs.size).toBe(beforePreview)
    const submitted = await job(member, memberRoot, { operation: 'submit', title: '已审查的本机修改' })
    expect(submitted.status, submitted.error).toBe('succeeded')
    expect(await owner.review(ownerRoot, String(submitted.result?.recordId), 'member')).toMatchObject({ stale: false })
  } finally {
    owner.dispose(); member.dispose(); await fixture.close(); await rm(root, { recursive: true, force: true })
  }
}, 60000)

it('applies the batch choice across pages and preserves explicit choices and nonconflicting defaults', () => {
  const conflicts: SyncRow[] = Array.from({ length: 84 }, (_, index) => ({
    path: `changes/${index}.txt`, kind: 'conflict', base: true, local: 21, cloud: index === 83 ? null : 24
  }))
  const rows: SyncRow[] = [...conflicts, { path: 'cloud-only.txt', kind: 'cloud', base: true, local: 17, cloud: 26 }]
  const choices = [{ path: conflicts[0].path, source: 'text', text: 'merge' }]
  expect(() => syncSelections(rows, choices)).toThrow('请先处理所有冲突文件')
  expect(() => syncSelections(rows, choices, 'text')).toThrow('批量冲突选择无效')
  for (const side of ['local', 'cloud']) {
    const result = syncSelections(rows, choices, side)
    expect(result.size).toBe(84)
    expect(result.get(conflicts[0].path)).toEqual(choices[0])
    expect(result.get(conflicts[83].path)).toEqual({ path: conflicts[83].path, source: side })
    expect(result.has('cloud-only.txt')).toBe(false)
  }
})
