import { it, expect } from 'vitest'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createCollaborationFixture } from './__fixtures__/collaboration'
import type { CollaborationService } from '../../feature-plugins/collaboration/src/main/collaborationService'
import type { CollaborationRecord } from '../shared/collaboration'

async function job(service: CollaborationService, root: string, input: Record<string, unknown>) {
  await service.command(root, input)
  for (let n = 0; n < 3000; n++) { const result = await service.status(root); if (result?.status !== 'running') return result!; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw Error('Collaboration transfer timeout')
}
async function project(root: string, name: string) { const dir = path.join(root, name); await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, 'modmind.project.json'), JSON.stringify({ projectId: 'local-' + name, name: '协作验收', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'test', createdAt: '', path: dir })); await fs.writeFile(path.join(dir, 'Example.java'), 'class Example { int value = 1; }'); await fs.writeFile(path.join(dir, 'unchanged.txt'), 'reuse me'); await fs.writeFile(path.join(dir, '.env'), 'SECRET_PRIVATE'); return dir }

it('runs owner/member review, incremental bucket storage, shared knowledge and CAS through actual HTTP', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-contract-')), fixture = await createCollaborationFixture(root)
  const ownerRoot = await project(root, 'owner'), memberRoot = await project(root, 'member'), readerRoot = await project(root, 'reader')
  const owner = await fixture.client('owner', ownerRoot), member = await fixture.client('member', memberRoot), reader = await fixture.client('reader', readerRoot)
  try {
    expect((await owner.service.overview(ownerRoot)).spaces).toHaveLength(1)
    await owner.service.command(ownerRoot, { operation: 'create', name: '协作项目', spaceId: 'private-owner' })
    const invitation = await owner.service.command(ownerRoot, { operation: 'invite', role: 'contributor', recipientUserId: 'member' }) as { bundle: string }
    await member.service.command(memberRoot, { operation: 'import', bundle: invitation.bundle })
    await expect(reader.service.command(readerRoot, { operation: 'import', bundle: invitation.bundle })).rejects.toMatchObject({ code: 'INVITATION_USED' })
    const readerInvite = await owner.service.command(ownerRoot, { operation: 'invite', role: 'reader' }) as { bundle: string }
    await reader.service.command(readerRoot, { operation: 'import', bundle: readerInvite.bundle })
    expect((await job(owner.service, ownerRoot, { operation: 'publishInitial' })).status).toBe('succeeded')
    expect((await job(member.service, memberRoot, { operation: 'pull' })).errorCode).toBe('CONFIRM_REQUIRED')
    expect((await job(member.service, memberRoot, { operation: 'pull', confirmReplace: true })).status).toBe('succeeded')
    expect(await fs.readFile(path.join(memberRoot, '.env'), 'utf8')).toBe('SECRET_PRIVATE')
    const task = await owner.service.command(ownerRoot, { operation: 'task', title: '修复数值', goal: '值改成 2', acceptance: '源文件包含 value = 2', assigneeId: 'member' }) as any
    await member.service.command(memberRoot, { operation: 'progress', id: task.recordId, status: 'doing' })
    expect((await owner.service.overview(ownerRoot)).tasks[0].status).toBe('doing')
    await expect(member.service.command(memberRoot, { operation: 'knowledge', title: 'x', body: 'x' })).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    const proposal = await member.service.command(memberRoot, { operation: 'proposeKnowledge', title: '团队约定', body: '所有数字通过验收后接收' }) as any
    expect(await owner.service.knowledge(ownerRoot)).toHaveLength(0)
    await owner.service.command(ownerRoot, { operation: 'decision', id: proposal.recordId, ownerId: 'member', expectedVersion: proposal.version, decision: 'accept' })
    expect((await member.service.knowledge(memberRoot))[0].content).toBe('所有数字通过验收后接收')
    const viewWithNote = await member.service.overview(memberRoot), note = viewWithNote.knowledge[0]
    expect(note).toMatchObject({ modifiedById: 'owner', state: { authorId: 'member' } })
    const storedNote = [...fixture.records.values()].find(record => record.recordId === note.recordId)
    delete storedNote.state.authorId
    expect(await member.service.detail(memberRoot, note.recordId, 'shared')).toMatchObject({ state: { authorId: 'member' } })
    const edit = { mode: 'submit', kind: 'knowledge', title: '团队约定', body: '记录验证结果', knowledgeId: note.recordId, knowledgeVersion: note.version }
    await expect(reader.service.submit(readerRoot, edit)).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    const revision = await member.service.submit(memberRoot, edit) as typeof note
    const reviewRevision = { operation: 'decision', id: revision.recordId, ownerId: 'member', expectedVersion: revision.version }
    await expect(member.service.command(memberRoot, { ...reviewRevision, decision: 'accept' })).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    await owner.service.command(ownerRoot, { ...reviewRevision, decision: 'accept' })
    const revised = (await member.service.overview(memberRoot)).knowledge[0]
    expect(revised).toMatchObject({ recordId: note.recordId, state: { authorId: 'member' }, content: { body: '记录验证结果' } })
    const remove = { operation: 'deleteKnowledge', id: note.recordId, expectedScope: viewWithNote.project!.projectId, expectedVersion: revised.version }
    await expect(member.service.command(memberRoot, remove)).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    await expect(owner.service.command(ownerRoot, { ...remove, expectedVersion: note.version })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    await expect(owner.service.command(ownerRoot, { ...remove, expectedScope: 'another-project' })).rejects.toMatchObject({ code: 'PROJECT_CHANGED' })
    expect(await owner.service.command(ownerRoot, remove)).toMatchObject({ deleted: true, id: note.recordId })
    expect(await owner.service.knowledge(ownerRoot)).toHaveLength(0)
    expect((await reader.service.overview(readerRoot)).knowledge).toHaveLength(0)
    expect([...fixture.records.values()].find(record => record.recordId === note.recordId)).toMatchObject({ deleted: true, objectIds: [] })
    await expect(member.service.submit(memberRoot, edit)).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const result = await member.service.submit(memberRoot, { mode: 'submit', kind: 'result', title: '结果待补充', body: '初次验证', taskId: task.recordId }) as typeof note
    expect((await owner.service.overview(ownerRoot)).tasks[0].status).toBe('review')
    await owner.service.command(ownerRoot, { operation: 'decision', decision: 'reject', id: result.recordId, ownerId: 'member', expectedVersion: result.version, comment: '请提交文件改动' })
    expect((await member.service.overview(memberRoot)).tasks[0].status).toBe('doing')
    await expect(owner.service.command(ownerRoot, { operation: 'task', id: task.recordId, expectedVersion: 0, title: 'stale', goal: 'goal', acceptance: 'acceptance' })).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { currentVersion: 1 } })
    const fileObjects = [...fixture.objects.values()].filter(o => o.objectType === 'file').length
    await fs.writeFile(path.join(memberRoot, 'Example.java'), 'class Example { int value = 2; }')
    const sent = await job(member.service, memberRoot, { operation: 'submit', title: '数值改为 2', taskId: task.recordId })
    expect(sent.status, sent.error).toBe('succeeded')
    expect([...fixture.objects.values()].filter(o => o.objectType === 'file')).toHaveLength(fileObjects + 1)
    const review = await owner.service.review(ownerRoot, String(sent.result!.recordId), 'member')
    expect(review.stale).toBe(false); expect((review.excerpts as any[])[0]).toMatchObject({ before: 'class Example { int value = 1; }', after: 'class Example { int value = 2; }' })
    fixture.state.failCurrent = true
    expect((await job(owner.service, ownerRoot, { operation: 'accept', id: sent.result!.recordId, ownerId: 'member', expectedVersion: sent.result!.version })).errorCode).toBe('VERSION_CONFLICT')
    fixture.state.failCurrent = false
    const receiving = (await owner.service.overview(ownerRoot)).decisions.find(d => d.state.targetId === sent.result!.recordId)
    expect(receiving?.state.decision).toBe('receiving')
    await expect(owner.service.command(ownerRoot, { operation: 'decision', decision: 'reject', id: sent.result!.recordId, ownerId: 'member', expectedVersion: sent.result!.version })).rejects.toMatchObject({ code: 'ALREADY_REVIEWED' })
    expect((await job(owner.service, ownerRoot, { operation: 'accept', id: sent.result!.recordId, ownerId: 'member', expectedVersion: sent.result!.version })).status).toBe('succeeded')
    expect((await owner.service.overview(ownerRoot)).tasks[0].status).toBe('done')
    expect((await owner.service.overview(ownerRoot)).tasks[0].state.authorId).toBe('member')
    expect((await job(owner.service, ownerRoot, { operation: 'pull' })).status).toBe('succeeded')
    expect(await fs.readFile(path.join(ownerRoot, 'Example.java'), 'utf8')).toContain('value = 2')
    expect((await job(member.service, memberRoot, { operation: 'pull' })).status).toBe('succeeded')
    expect((await job(reader.service, readerRoot, { operation: 'submit' })).errorCode).toBe('PROJECT_PERMISSION_DENIED')
    fixture.state.offline = true
    expect((await owner.service.overview(ownerRoot)).offline).toBe(true)
    fixture.state.offline = false
    const overview = await owner.service.overview(ownerRoot), memberId = overview.members.find(m => m.accountId === 'member')!.memberId
    await owner.service.command(ownerRoot, { operation: 'removeMember', id: memberId })
    await expect(member.service.overview(memberRoot)).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    expect((await reader.service.overview(readerRoot)).keyReady).toBe(false)
    const update = await owner.service.command(ownerRoot, { operation: 'keyBundle' }) as { bundle: string }
    await reader.service.command(readerRoot, { operation: 'import', bundle: update.bundle })
    expect((await reader.service.overview(readerRoot)).keyReady).toBe(true)
    expect(fixture.state.bucketCredentialLeaks).toBe(0)
    expect(fixture.state.requests.every(r => r.bytes <= 8192)).toBe(true)
    expect(fixture.state.requests.some(r => r.method === 'PATCH')).toBe(false)
    expect([...fixture.records.values()].every(record => /^application\/vnd\.modmind\.collaboration\.[a-z-]+\.v1\+json$/.test(record.contentType))).toBe(true)
    for (const blob of fixture.blobs.values()) { expect(blob.subarray(0, 4).toString()).toBe('MML1'); expect(blob.includes(Buffer.from('SECRET_PRIVATE'))).toBe(false); expect(blob.includes(Buffer.from('class Example'))).toBe(false) }
  } finally { owner.service.dispose(); member.service.dispose(); reader.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 60000)

it('resolves competing task claims, rejects unassigned writes and preserves the claimant when the result is approved', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-claim-')), fixture = await createCollaborationFixture(root)
  const owner = await fixture.client('owner', await project(root, 'owner'))
  const member = await fixture.client('member', await project(root, 'member'))
  const reader = await fixture.client('reader', await project(root, 'reader'))
  try {
    await owner.service.command(owner.root, { operation: 'create', name: '协作认领', spaceId: 'private-owner' })
    for (const [client, role] of [[member, 'contributor'], [reader, 'reader']] as const) {
      const { bundle } = await owner.service.command(owner.root, { operation: 'invite', role }) as { bundle: string }
      await client.service.command(client.root, { operation: 'import', bundle })
    }
    const task = await owner.service.command(owner.root, { operation: 'task', title: '待认领', goal: '实现功能', acceptance: '验证结果' }) as CollaborationRecord
    const claim = { operation: 'claimTask', id: task.recordId, expectedVersion: task.version }
    await expect(reader.service.command(reader.root, claim)).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    await expect(member.service.command(member.root, { ...claim, expectedVersion: task.version + 1 })).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    const candidates = [member, owner]
    await Promise.allSettled(candidates.map(client => client.service.command(client.root, claim)))
    const [observed] = (await reader.service.overview(reader.root)).tasks
    expect(['member', 'owner']).toContain(observed.assigneeId)
    const [winner, loser] = observed.assigneeId === 'member' ? candidates : [...candidates].reverse()
    await expect(loser.service.command(loser.root, claim)).rejects.toMatchObject({ code: 'TASK_ALREADY_ASSIGNED' })
    await expect(winner.service.command(winner.root, claim)).resolves.toMatchObject({ assigneeId: observed.assigneeId })
    await winner.service.command(winner.root, { operation: 'progress', id: task.recordId, status: 'doing' })
    expect((await reader.service.overview(reader.root)).tasks[0].status).toBe('doing')
    const result = await winner.service.submit(winner.root, { mode: 'submit', kind: 'result', title: '完成', body: '已验证', taskId: task.recordId }) as CollaborationRecord
    expect((await owner.service.overview(owner.root)).tasks[0].status).toBe('review')
    await owner.service.command(owner.root, { operation: 'decision', decision: 'accept', id: result.recordId, ownerId: result.ownerId, expectedVersion: result.version })
    expect((await reader.service.overview(reader.root)).tasks[0]).toMatchObject({ status: 'done', assigneeId: observed.assigneeId, state: { authorId: observed.assigneeId } })
  } finally { for (const client of [owner, member, reader]) client.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30000)

it('rejects bucket corruption, quota failure and local edits without changing project files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-failure-')), fixture = await createCollaborationFixture(root), ownerRoot = await project(root, 'owner'), peerRoot = await project(root, 'peer')
  const owner = await fixture.client('owner', ownerRoot), peer = await fixture.client('peer', peerRoot)
  try {
    await owner.service.command(ownerRoot, { operation: 'create', name: '错误验收', spaceId: 'private-owner' })
    fixture.state.quotaExceeded = true
    expect((await job(owner.service, ownerRoot, { operation: 'publishInitial' })).errorCode).toBe('STORAGE_QUOTA_EXCEEDED')
    fixture.state.quotaExceeded = false
    expect((await job(owner.service, ownerRoot, { operation: 'publishInitial' })).status).toBe('succeeded')
    const invite = await owner.service.command(ownerRoot, { operation: 'invite', role: 'contributor' }) as any
    await peer.service.command(peerRoot, { operation: 'import', bundle: invite.bundle })
    fixture.state.corrupt = true
    expect((await job(peer.service, peerRoot, { operation: 'pull', confirmReplace: true })).errorCode).toBe('INVALID_OBJECT')
    expect(await fs.readFile(path.join(peerRoot, 'Example.java'), 'utf8')).toContain('value = 1')
    fixture.state.corrupt = false
    expect((await job(peer.service, peerRoot, { operation: 'pull', confirmReplace: true })).status).toBe('succeeded')
    await fs.writeFile(path.join(peerRoot, 'Example.java'), 'local unsaved change')
    expect((await job(peer.service, peerRoot, { operation: 'pull' })).errorCode).toBe('LOCAL_CHANGES')
    expect(await fs.readFile(path.join(peerRoot, 'Example.java'), 'utf8')).toBe('local unsaved change')
  } finally { owner.service.dispose(); peer.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 30000)

it('replays an uncertain upload grant with the same idempotency key, isolates account changes and cancels safely', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-retry-')), fixture = await createCollaborationFixture(root), directory = await project(root, 'owner')
  const owner = await fixture.client('owner', directory)
  try {
    fixture.state.keyPolicyWriteBlocked = true
    const pending = await owner.service.command(directory, { operation: 'create', name: '恢复验收', spaceId: 'private-owner' }) as { projectId: string }
    expect(pending).toMatchObject({ initializing: true, warning: expect.stringContaining('OWNER_WRITE_LIMIT') })
    expect((await owner.service.overview(directory)).initializing).toBe(true)
    expect(await owner.service.command(directory, { operation: 'create', name: '恢复验收', spaceId: 'private-owner' })).toMatchObject({ projectId: pending.projectId, initializing: true })
    expect(fixture.projects.size).toBe(1)
    fixture.state.keyPolicyWriteBlocked = false
    await owner.service.command(directory, { operation: 'initialize' })
    await expect(owner.service.command(directory, { operation: 'initialize' })).resolves.toMatchObject({ initialized: true })
    expect((await owner.service.overview(directory)).keyReady).toBe(true)
    fixture.state.dropGrantOnce = true
    const result = await job(owner.service, directory, { operation: 'publishInitial' })
    expect(result.status, result.error).toBe('succeeded')
    const grants = fixture.state.requests.filter(r => r.path.endsWith('/objects/upload-grants'))
    expect(grants[0].key).toBe(grants[1].key)
    expect([...fixture.objects.values()].filter(o => o.objectType === 'file')).toHaveLength(3)
    await owner.service.command(directory, { operation: 'submit', title: '取消这次提交' })
    await owner.service.command(directory, { operation: 'cancel' })
    for (let i = 0; i < 100; i++) { if ((await owner.service.status(directory))?.status !== 'running') break; await new Promise(resolve => setTimeout(resolve, 5)) }
    expect((await owner.service.status(directory))?.status).toBe('cancelled')
    expect((await owner.service.overview(directory)).submissions).toHaveLength(0)
    await owner.api.logout()
    expect((await owner.service.overview(directory)).connected).toBe(false)
    await expect(owner.service.detail(directory, 'key-policy', 'shared')).rejects.toMatchObject({ code: 'NOT_ENROLLED' })
  } finally { owner.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 15000)

it('repairs persisted unfinished creation after restart, validates MIME types and reads legacy records', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-initialize-')), fixture = await createCollaborationFixture(root), directory = await project(root, 'owner')
  let owner = await fixture.client('owner', directory)
  try {
    fixture.state.keyPolicyWriteBlocked = true
    const created = await owner.service.command(directory, { operation: 'create', name: '旧版未完成项目', spaceId: 'private-owner' }) as { projectId: string }
    owner.service.dispose()
    owner = await fixture.client('owner', directory)
    expect((await owner.service.overview(directory)).project?.projectId).toBe(created.projectId)
    fixture.state.keyPolicyWriteBlocked = false
    const route = '/collaboration/projects/' + created.projectId + '/records/key-policy'
    await expect(owner.api.request(route, { method: 'PUT', body: { scope: 'shared', expectedVersion: 0, contentType: 'modmind.collaboration.key-policy.v1', state: { epoch: 'old-type' }, objectIds: [] } })).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await owner.service.command(directory, { operation: 'initialize' })
    const view = await owner.service.overview(directory)
    expect(view).toMatchObject({ initializing: false, keyReady: true })
    expect(fixture.projects.size).toBe(1)
    const policy = [...fixture.records.values()].find(r => r.recordId === 'key-policy')
    expect(policy.contentType).toBe('application/vnd.modmind.collaboration.key-policy.v1+json')
    expect(policy.version).toBe(1)
    const task = await owner.service.command(directory, { operation: 'task', title: '旧记录', goal: '保留历史任务', acceptance: '可以读取' }) as { recordId: string }
    const stored = [...fixture.records.values()].find(r => r.recordId === task.recordId)
    stored.contentType = 'modmind.collaboration.task.v1'
    expect((await owner.service.overview(directory)).tasks[0].recordId).toBe(task.recordId)
    expect((await owner.service.detail(directory, task.recordId, 'shared')).content?.goal).toBe('保留历史任务')
    policy.state.epoch = 'different-key-epoch'
    await expect(owner.service.command(directory, { operation: 'initialize' })).rejects.toMatchObject({ code: 'PROJECT_KEY_REQUIRED' })
    expect(policy.version).toBe(1)
  } finally { owner.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
}, 15000)
