import { it, expect } from 'vitest'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCollaborationFixture } from '../../../../src/main/__fixtures__/collaboration'
import { PROJECT_MANIFEST } from '../../../../src/main/linkProjectFiles'
import { reserveProjectDirectory } from '../../../../src/main/projectStorage'
import { CollaborationService } from './collaborationService'
import { readAccessBundle } from './accessBundle'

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
    expect(invite.bundle).toMatch(/^modmind-collab:\/\/join\/#2\./)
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
    const legacyBundle = 'modmind-collab://join/#' + Buffer.from(JSON.stringify({ site: fixture.origin, ...readAccessBundle(reader.bundle, fixture.origin) })).toString('base64url')
    expect(reader.bundle.length).toBeLessThan(legacyBundle.length)
    const readerLocal = await late.service.join(legacyBundle, allocate)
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

    const newDevice = await fixture.client('peer', '', 'peer-new-device')
    try {
      expect(await newDevice.service.lobby()).toMatchObject({ projects: [{ projectId: waiting.projectId, role: 'reader' }], localProjects: [] })
      await peer.service.shareDeviceRecovery([waiting.path])
      await expect(newDevice.service.join(undefined, allocate, waiting.projectId)).rejects.toMatchObject({ code: 'DEVICE_RECOVERY_PENDING' })
      await expect(newDevice.service.join(bundle, allocate, 'a'.repeat(32))).rejects.toMatchObject({ code: 'PROJECT_CHANGED' })
      for (const invitation of fixture.invitations.values()) invitation.expiresAt = new Date(0).toISOString()
      const restore = await newDevice.service.join(bundle, allocate, waiting.projectId)
      expect(restore.path).not.toBe(waiting.path)
      expect(await fs.readFile(path.join(restore.path, 'forest.txt'), 'utf8')).toBe('正式版本')
      expect(await fs.readFile(path.join(waiting.path, 'forest.txt'), 'utf8')).toBe('工作中')
      expect(fixture.state.requests.filter(req => req.account === 'peer' && req.path.endsWith('/invitations/accept'))).toHaveLength(1)
      const recovery = await peer.service.command(waiting.path, { operation: 'recoveryBundle' }) as { bundle: string }
      expect(readAccessBundle(recovery.bundle, fixture.origin)).toMatchObject({ projectId: waiting.projectId, token: undefined })
      await expect(stranger.service.join(recovery.bundle, allocate, waiting.projectId)).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' })
      expect((await newDevice.service.join(recovery.bundle, allocate, waiting.projectId)).path).toBe(restore.path)
      const unrelated = await fixture.client('unrelated', '', 'unrelated-device')
      try {
        const { bundle: secondInvite } = await owner.service.command(source, { operation: 'invite', role: 'reader' }) as { bundle: string }
        await unrelated.service.join(secondInvite, allocate)
        const removed = (await owner.service.overview(source)).members.find(member => member.accountId === 'unrelated')!
        await owner.service.command(source, { operation: 'removeMember', id: removed.memberId })
        await expect(newDevice.service.join(recovery.bundle, allocate, waiting.projectId)).rejects.toMatchObject({ code: 'PROJECT_KEY_REQUIRED' })
        const updated = await owner.service.command(source, { operation: 'keyBundle' }) as { bundle: string }
        expect((await newDevice.service.join(updated.bundle, allocate, waiting.projectId)).path).toBe(restore.path)
      } finally { unrelated.service.dispose() }
    } finally { newDevice.service.dispose() }
  } finally {
    owner.service.dispose(); peer.service.dispose(); restarted.dispose(); stranger.service.dispose()
    await fixture.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})

it('recovers a new collaborator device with an encrypted package bound to its account and device key', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-device-recovery-'))
  const fixture = await createCollaborationFixture(root)
  const allocate = (name: string) => reserveProjectDirectory(path.join(root, 'projects'), name)
  const source = await allocate('自动恢复项目')
  await fs.writeFile(path.join(source, PROJECT_MANIFEST), JSON.stringify({ projectId: 'recovery', name: '自动恢复项目', loader: 'fabric', minecraftVersion: '1.21.1' }))
  await fs.writeFile(path.join(source, 'test.txt'), 'published')
  const owner = await fixture.client('owner', source)
  const old = await fixture.client('member', '', 'member-old')
  const next = await fixture.client('member', '', 'member-new')
  const stranger = await fixture.client('stranger', '', 'stranger-new')
  try {
    const { projectId } = await owner.service.command(source, { operation: 'create', name: '自动恢复项目', spaceId: 'private-owner' }) as { projectId: string }
    await owner.service.command(source, { operation: 'publishInitial' })
    await expect.poll(async () => (await owner.service.status(source))?.status).toBe('succeeded')
    const { bundle } = await owner.service.command(source, { operation: 'invite', role: 'contributor' }) as { bundle: string }
    const original = await old.service.join(bundle, allocate)
    await fs.writeFile(path.join(original.path, 'test.txt'), 'unsubmitted')
    const recent: string[] = []
    const remember = async (root: string) => { recent.push(root) }
    await expect(next.service.join(undefined, allocate, projectId)).rejects.toMatchObject({ code: 'DEVICE_RECOVERY_PENDING' })
    expect(await next.service.restoreRecentProjects([], allocate, remember)).toEqual({ recovered: 0 })
    expect(recent).toHaveLength(0)
    await old.service.shareDeviceRecovery([])
    const recovery = [...fixture.records.values()].filter(record => record.contentType.includes('.device-recovery.'))
    expect(recovery).toHaveLength(1)
    expect(recovery[0]).toMatchObject({ ownerId: 'member', state: { sourceDeviceId: 'member-old', targetDeviceId: 'member-new' } })
    const ciphertext = fixture.blobs.get(recovery[0].objectIds[0])!
    expect(ciphertext.subarray(0, 4).toString()).toBe('MML1')
    expect(ciphertext.includes(Buffer.from(bundle))).toBe(false)
    await expect(stranger.service.join(undefined, allocate, projectId)).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' })
    fixture.state.corrupt = true
    expect(await next.service.restoreRecentProjects([], allocate, remember)).toEqual({ recovered: 0 })
    fixture.state.corrupt = false
    let firstPath: string | undefined
    await expect(next.service.restoreRecentProjects([], allocate, async root => {
      firstPath = root
      throw new Error('最近项目写入失败')
    })).rejects.toThrow('最近项目写入失败')
    expect(await next.service.restoreRecentProjects([], allocate, remember)).toEqual({ recovered: 1 })
    expect(recent).toEqual([firstPath])
    const [restored] = recent
    expect(await fs.readFile(path.join(restored, 'test.txt'), 'utf8')).toBe('published')
    expect(await fs.readFile(path.join(original.path, 'test.txt'), 'utf8')).toBe('unsubmitted')
    expect((await next.service.join(undefined, allocate, projectId)).path).toBe(restored)
    expect(await next.service.restoreRecentProjects([], allocate, remember)).toEqual({ recovered: 0 })
    expect(await old.service.restoreRecentProjects([original.path], allocate, remember)).toEqual({ recovered: 0 })
    expect(fixture.state.requests.filter(item => item.account === 'member' && item.path.endsWith('/invitations/accept'))).toHaveLength(1)
    const late = await fixture.client('member', '', 'member-late')
    try {
      fixture.devices.get('member')!.find(device => device.deviceId === 'member-old')!.revokedAt = new Date().toISOString()
      await expect(late.service.join(undefined, allocate, projectId)).rejects.toMatchObject({ code: 'DEVICE_RECOVERY_PENDING' })
      await next.service.shareDeviceRecovery([])
      expect(await late.service.join(undefined, allocate, projectId)).toMatchObject({ projectId, warning: undefined })
    } finally { late.service.dispose() }
  } finally {
    for (const client of [owner, old, next, stranger]) client.service.dispose()
    await fixture.close(); await fs.rm(root, { recursive: true, force: true })
  }
})

it('recovers a renamed workspace after restart and reconnects an unindexed local project without changing its files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-reconnect-'))
  const fixture = await createCollaborationFixture(root)
  const original = path.join(root, 'old-folder'), moved = path.join(root, 'new-folder'), detached = path.join(root, 'detached')
  await fs.mkdir(original)
  const metadata = { projectId: 'stable-local-id', name: '农业', namespace: 'farming', loader: 'fabric', minecraftVersion: '1.21.1' }
  await fs.writeFile(path.join(original, PROJECT_MANIFEST), JSON.stringify(metadata))
  const owner = await fixture.client('owner', original)
  const directory = path.join(root, 'clients', 'owner', 'collaboration')
  const restarted = new CollaborationService(owner.api, directory)
  try {
    const {projectId} = await owner.service.command(original, {operation: 'create', name: '农业团队', spaceId: 'private-owner'}) as {projectId: string}
    const list = await owner.service.lobby()
    expect(list.localProjects).toContainEqual(expect.objectContaining({projectId, path: await fs.realpath(original)}))
    owner.service.dispose()
    await fs.rename(original, moved)
    await fs.writeFile(path.join(moved, PROJECT_MANIFEST), JSON.stringify({...metadata, name: '岁稔农录', namespace: 'almanac_of_tilled_seasons'}))
    await fs.writeFile(path.join(moved, 'draft.txt'), '未上传的改动')
    expect((await restarted.overview(moved)).project?.projectId).toBe(projectId)
    expect((await restarted.lobby()).localProjects).toContainEqual(expect.objectContaining({projectId, path: await fs.realpath(moved)}))
    await fs.mkdir(detached)
    await fs.writeFile(path.join(detached, PROJECT_MANIFEST), JSON.stringify({...metadata, name: '新名称', namespace: 'new_namespace'}))
    expect((await restarted.overview(detached)).project).toBeFalsy()
    await fs.writeFile(path.join(detached, 'draft.txt'), 'keep')
    await restarted.command(detached, {operation: 'reconnect', id: projectId})
    expect((await restarted.overview(detached)).project?.projectId).toBe(projectId)
    expect(await fs.readFile(path.join(detached, 'draft.txt'), 'utf8')).toBe('keep')
    expect((await restarted.overview(detached)).baseVersionId).toBeFalsy()
    expect(fixture.projects.size).toBe(1)
    expect((await restarted.lobby()).projects).toHaveLength(1)
    const fresh = await fixture.client('fresh', detached)
    try {
      expect((await fresh.service.lobby()).projects).toHaveLength(0)
      const invitation = await restarted.command(moved, { operation: 'invite', role: 'contributor', recipientUserId: 'fresh' }) as {bundle: string}
      await fresh.service.command(detached, { operation: 'reconnect', bundle: invitation.bundle })
      expect((await fresh.service.overview(detached)).project?.projectId).toBe(projectId)
      expect(await fs.readFile(path.join(detached, 'draft.txt'), 'utf8')).toBe('keep')
    } finally { fresh.service.dispose() }

  } finally {
    restarted.dispose(); owner.service.dispose(); await fixture.close()
    await fs.rm(root, {recursive: true, force: true})
  }
})

it('detaches the local binding so the project can create or link another collaboration', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-detach-'))
  const fixture = await createCollaborationFixture(root, await fs.readFile(path.resolve('src/renderer/src/assets/authors/waterpail.webp')))
  const allocate = (name: string) => reserveProjectDirectory(path.join(root, 'projects'), name)
  const source = await allocate('甲项目')
  const [owner] = await Promise.all(['owner'].map(id => fixture.client(id, source)))
  try {
    await owner.service.command(source, { operation: 'create', name: '甲项目', spaceId: 'private-owner' })
    const first = (await owner.service.overview(source)).project!
    await expect(owner.service.command(source, { operation: 'detach' })).resolves.toMatchObject({ projectId: first.projectId, detached: true })
    const after = await owner.service.overview(source)
    expect(after.project).toBeUndefined()
    expect(after.projects.some(project => project.projectId === first.projectId)).toBe(true)
    await expect(owner.service.command(source, { operation: 'reconnect', id: first.projectId })).resolves.toMatchObject({ projectId: first.projectId })
    await owner.service.command(source, { operation: 'detach' })
    await expect(owner.service.command(source, { operation: 'detach' })).rejects.toMatchObject({ code: 'NOT_LINKED' })
    await expect(owner.service.command(source, { operation: 'create', name: '乙项目', spaceId: 'private-owner' })).resolves.toMatchObject({ initializing: false })
  } finally {
    owner.service.dispose(); await fixture.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})
