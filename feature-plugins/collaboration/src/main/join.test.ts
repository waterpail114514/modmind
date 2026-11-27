import { it, expect } from 'vitest'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCollaborationFixture } from '../../../../src/main/__fixtures__/collaboration'
import { PROJECT_MANIFEST } from '../../../../src/main/linkProjectFiles'
import { reserveProjectDirectory } from '../../../../src/main/projectStorage'
import { CollaborationService } from './collaborationService'

it('redeems a group link concurrently, revokes its remaining seats and reads encrypted member photos without member URLs', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-group-'))
  const fixture = await createCollaborationFixture(root, await fs.readFile(path.resolve('src/renderer/src/assets/authors/waterpail.webp')))
  fixture.state.accountPhotos = true
  fixture.state.memberPhotos = false
  fixture.state.avatars.set('/avatars/bob.webp', await fs.readFile(path.resolve('src/renderer/src/assets/authors/lemon.webp')))
  const allocate = (name: string) => reserveProjectDirectory(path.join(root, 'projects'), name)
  const source = await allocate('群项目')
  const [owner, a, b, late] = await Promise.all(['owner', 'alice', 'bob', 'late'].map(id => fixture.client(id, source)))
  try {
    await owner.service.command(source, { operation: 'create', name: '群项目', spaceId: 'private-owner' })
    const invite = await owner.service.command(source, { operation: 'invite', role: 'contributor', capacity: 2 }) as { bundle: string; invitationId: string }
    expect(invite.bundle).toMatch(/^modmind-collab:\/\/join\/#/)
    const [alice, bob] = await Promise.all([a.service.join(invite.bundle, allocate), b.service.join(invite.bundle, allocate)])
    expect(alice.path).not.toBe(bob.path)
    expect((await a.service.join(invite.bundle, allocate)).path).toBe(alice.path)
    await expect(late.service.join(invite.bundle, allocate)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' })
    const members = (await owner.service.overview(source)).members
    expect(members.find(m => m.accountId === 'bob')).toMatchObject({ avatarUrl: null, photoObjectId: expect.any(String) })
    const bobPhoto = await owner.service.memberPhoto(source, 'bob')
    expect(bobPhoto).toMatch(/^data:image\/webp;base64,/)
    expect(bobPhoto).not.toBe(await owner.service.memberPhoto(source, 'owner'))
    const uploads = fixture.state.uploads
    await a.service.syncMemberPhotos(alice.path)
    expect(fixture.state.uploads).toBe(uploads)
    const reader = await owner.service.command(source, { operation: 'invite', role: 'reader', capacity: 5 }) as typeof invite
    const readerLocal = await late.service.join(reader.bundle, allocate)
    await late.service.syncMemberPhotos(readerLocal.path)
    expect(fixture.state.requests.some(r => r.account === 'late' && r.path.includes('upload-grants'))).toBe(false)
    await expect(owner.service.command(source, { operation: 'invitations' })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ invitationId: reader.invitationId, remaining: 4 })]))
    await owner.service.command(source, { operation: 'revokeInvitation', id: reader.invitationId })
    await expect(owner.service.command(source, { operation: 'invitations' })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ invitationId: reader.invitationId, remaining: 0, state: 'revoked' })]))
    const outsider = await fixture.client('outsider', source)
    try { await expect(outsider.service.join(reader.bundle, allocate)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' }) } finally { outsider.service.dispose() }
    fixture.state.memberPhotos = true
    await owner.service.syncMemberPhotos(source)
    await b.service.overview(bob.path)
    expect(await b.service.memberPhoto(bob.path, 'late')).toMatch(/^data:image\/webp;base64,/)
    const next = await owner.service.command(source, { operation: 'invite', role: 'reader', capacity: 5 }) as typeof invite
    const [firstPhone, secondPhone] = await Promise.all(['phone-1', 'phone-2'].map(device => fixture.client('same-account', source, device)))
    try {
      await Promise.all([firstPhone.service.join(next.bundle, allocate), secondPhone.service.join(next.bundle, allocate)])
      await expect(owner.service.command(source, { operation: 'invitations' })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ invitationId: next.invitationId, remaining: 4 })]))
      const joined = (await owner.service.overview(source)).members.find(m => m.accountId === 'same-account')!
      await owner.service.command(source, { operation: 'removeMember', id: joined.memberId })
      await expect(firstPhone.service.join(next.bundle, allocate)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' })
      const expiring = await owner.service.command(source, { operation: 'invite', role: 'reader', capacity: 2 }) as typeof invite
      for (const invitation of fixture.invitations.values()) invitation.expiresAt = new Date(0).toISOString()
      await expect(firstPhone.service.join(expiring.bundle, allocate)).rejects.toMatchObject({ code: 'INVITATION_UNAVAILABLE' })
    } finally { firstPhone.service.dispose(); secondPhone.service.dispose() }
    expect(fixture.state.bucketCredentialLeaks).toBe(0)
    for (const blob of fixture.blobs.values()) expect(blob.toString('ascii', 0, 4)).toBe('MML1')
  } finally {
    for (const client of [owner, a, b, late]) client.service.dispose()
    await fixture.close(); await fs.rm(root, { recursive: true, force: true })
  }
})

it('joins without an open project, resumes a one-use invitation and preserves other local projects', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-join-'))
  const fixture = await createCollaborationFixture(root)
  const destination = path.join(root, 'projects')
  const allocate = (name: string) => reserveProjectDirectory(destination, name)
  const source = await allocate('同名项目')
  await fs.writeFile(path.join(source, PROJECT_MANIFEST), JSON.stringify({ projectId: 'forest', name: '同名项目', loader: 'fabric', minecraftVersion: '1.21.1' }))
  await fs.writeFile(path.join(source, 'forest.txt'), '正式版本')
  const owner = await fixture.client('owner', source), peer = await fixture.client('peer', ''), stranger = await fixture.client('stranger', '')
  const state = path.join(root, 'clients', 'peer', 'collaboration')
  const restarted = new CollaborationService(peer.api, state)
  try {
    expect(await peer.service.lobby()).toMatchObject({ enabled: true, projects: [] })
    await owner.service.command(source, { operation: 'create', name: '同名项目', spaceId: 'private-owner' })
    const { bundle } = await owner.service.command(source, { operation: 'invite', role: 'reader', recipientUserId: 'peer' }) as { bundle: string }
    await expect(peer.service.join('invalid', allocate)).rejects.toMatchObject({ code: 'INVALID_INPUT' })
    await expect(stranger.service.join(bundle, allocate)).rejects.toMatchObject({ code: 'PROJECT_PERMISSION_DENIED' })
    await expect(peer.service.join(bundle, async () => { throw Error('目录不可写') })).rejects.toThrow('目录不可写')
    expect(await fs.readdir(destination)).toEqual(['同名项目'])
    const waiting = await peer.service.join(bundle, allocate)
    expect(waiting).toMatchObject({ waitingForVersion: true, path: await fs.realpath(path.join(destination, '同名项目-2')) })
    expect(await peer.service.lobby()).toMatchObject({ localProjects: [{ path: waiting.path }] })
    expect(await peer.service.overview(waiting.path)).toMatchObject({ project: { role: 'reader' }, keyReady: true })
    await owner.service.command(source, { operation: 'publishInitial' })
    await expect.poll(async () => (await owner.service.status(source))?.status).toBe('succeeded')
    await fs.writeFile(path.join(waiting.path, 'notes.txt'), '我的资料')
    const conflict = await restarted.join(bundle, allocate)
    expect(conflict.path).toBe(waiting.path)
    expect(conflict.warning).toContain('本机有未提交修改')
    expect(await fs.readFile(path.join(waiting.path, 'notes.txt'), 'utf8')).toBe('我的资料')
    await fs.unlink(path.join(waiting.path, 'notes.txt'))
    fixture.state.corrupt = true
    expect((await restarted.join(bundle, allocate)).warning).toContain('首次同步未完成')
    fixture.state.corrupt = false
    expect(await restarted.join(bundle, allocate)).toMatchObject({ path: waiting.path, warning: undefined, waitingForVersion: false })
    expect(await fs.readFile(path.join(waiting.path, 'forest.txt'), 'utf8')).toBe('正式版本')
    expect(JSON.parse(await fs.readFile(path.join(waiting.path, PROJECT_MANIFEST), 'utf8')).projectId).toBe('forest')
    await fs.writeFile(path.join(waiting.path, 'forest.txt'), '工作中')
    expect((await restarted.join(bundle, allocate)).path).toBe(waiting.path)
    expect(await fs.readFile(path.join(waiting.path, 'forest.txt'), 'utf8')).toBe('工作中')
    expect(await fs.readFile(path.join(source, 'forest.txt'), 'utf8')).toBe('正式版本')
    expect((await fs.readdir(destination)).filter(name => !name.startsWith('.'))).toHaveLength(2)
  } finally {
    owner.service.dispose(); peer.service.dispose(); restarted.dispose(); stranger.service.dispose()
    await fixture.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})
