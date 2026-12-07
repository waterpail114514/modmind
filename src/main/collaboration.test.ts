import { it, expect } from 'vitest'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomUUID } from 'node:crypto'
import { createCollaborationFixture } from './__fixtures__/collaboration'
import { LINK_BLOCK_BYTES } from './linkObjects'
import { downloadActivities } from './downloadActivityService'
import type { DownloadActivity } from '../shared/types'
import { projectVersion, readLinkProjectFile, PROJECT_LINK_FORMAT } from './linkProjectFiles'
import { CollaborationObjects } from '../../feature-plugins/collaboration/src/main/collaborationObjects'
import { readAccessBundle } from '../../feature-plugins/collaboration/src/main/accessBundle'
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
    const fileObjects = [...fixture.objects.values()].filter(o => o.objectType === 'chunk').length
    await fs.writeFile(path.join(memberRoot, 'Example.java'), 'class Example { int value = 2; }')
    const sent = await job(member.service, memberRoot, { operation: 'submit', title: '数值改为 2', taskId: task.recordId })
    expect(sent.status, sent.error).toBe('succeeded')
    expect([...fixture.objects.values()].filter(o => o.objectType === 'chunk')).toHaveLength(fileObjects + 1)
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

it('overlaps bounded bucket PUTs and GETs while preserving duplicate, empty and multi-block files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-parallel-'))
  const fixture = await createCollaborationFixture(root)
  const owner = await fixture.client('owner', await project(root, 'owner'))
  const peer = await fixture.client('peer', await project(root, 'peer'))
  const activitySamples = new Map<string, DownloadActivity[]>()
  const earlierActivities = new Set(downloadActivities.snapshot().activities.map(activity => activity.id))
  const unsubscribe = downloadActivities.subscribe(({ activities }) => {
    for (const activity of activities) {
      if (earlierActivities.has(activity.id) || !['协作 · owner', '协作 · peer'].includes(activity.label)) continue
      const samples = activitySamples.get(activity.id) ?? []
      samples.push(activity)
      activitySamples.set(activity.id, samples)
    }
  })
  try {
    const small = Array.from({ length: 72 }, (_, index) => Buffer.from('small file ' + Math.max(1, index)))
    const folder = path.join(owner.root, 'assets')
    await fs.mkdir(folder)
    await Promise.all(small.map((data, index) => fs.writeFile(path.join(folder, index + '.txt'), data)))
    await fs.writeFile(path.join(folder, 'empty.txt'), '')
    const large = Buffer.concat([Buffer.alloc(LINK_BLOCK_BYTES, 17), Buffer.alloc(LINK_BLOCK_BYTES, 29), Buffer.from('last block')])
    await fs.writeFile(path.join(folder, 'large.bin'), large)
    await owner.service.command(owner.root, { operation: 'create', name: '并行传输', spaceId: 'private-owner' })
    const { bundle } = await owner.service.command(owner.root, { operation: 'invite', role: 'reader' }) as { bundle: string }
    await peer.service.command(peer.root, { operation: 'import', bundle })
    const active = { PUT: 0, GET: 0 }, peak = { PUT: 0, GET: 0 }
    const reads = new Set<string>()
    let duplicateReads = 0
    fixture.bucket.beforeTransfer = async (method, id) => {
      if ((method !== 'PUT' && method !== 'GET') || fixture.objects.get(id)?.objectType !== 'chunk') return
      if (method === 'GET' && reads.has(id)) duplicateReads++
      if (method === 'GET') reads.add(id)
      peak[method] = Math.max(peak[method], ++active[method])
      await new Promise(resolve => setTimeout(resolve, 60))
      active[method]--
    }
    const before = fixture.state.requests.length
    const published = await job(owner.service, owner.root, { operation: 'publishInitial' })
    expect(fixture.state.requests.slice(before).map(r => r.path.split('/').pop())).toEqual(['upload-session'])
    expect(published.status, published.error).toBe('succeeded')
    expect([...fixture.objects.values()].filter(item => item.objectType === 'chunk')).toHaveLength(4)
    const observe = fixture.bucket.beforeTransfer
    let cancelRequested = false
    fixture.bucket.beforeTransfer = async (method, id) => {
      if (method === 'GET' && fixture.objects.get(id)?.objectType === 'chunk' && !cancelRequested) {
        cancelRequested = true
        await peer.service.command(peer.root, { operation: 'cancel' })
      }
    }
    expect((await job(peer.service, peer.root, { operation: 'pull', confirmReplace: true })).status).toBe('cancelled')
    await expect(fs.stat(path.join(peer.root, 'assets'))).rejects.toMatchObject({ code: 'ENOENT' })
    fixture.bucket.beforeTransfer = observe
    const pulled = await job(peer.service, peer.root, { operation: 'pull', confirmReplace: true })
    expect(pulled.status, pulled.error).toBe('succeeded')
    for (const direction of ['upload', 'download']) {
      const samples = [...activitySamples.values()].find(history => history.at(-1)?.direction === direction && history.at(-1)?.status === 'completed')!
      const measured = samples.slice(samples.findIndex(activity => Boolean(activity.totalBytes)))
      const total = measured[0].totalBytes!
      expect(total).toBeGreaterThan(large.length)
      expect(measured.every(activity => activity.progressUnit === 'bytes' && activity.totalBytes === total)).toBe(true)
      expect(measured.every((activity, i) => !i || activity.downloadedBytes >= measured[i-1].downloadedBytes)).toBe(true)
      expect(measured.at(-1)?.downloadedBytes).toBe(total)
    }
    for (const direction of ['GET', 'PUT'] as const) {
      expect(peak[direction]).toBeGreaterThan(1)
      expect(peak[direction]).toBeLessThanOrEqual(8)
    }
    expect(duplicateReads).toBe(0)
    const received = path.join(peer.root, 'assets')
    for (const [index, data] of small.entries()) expect(await fs.readFile(path.join(received, index + '.txt'))).toEqual(data)
    expect((await fs.stat(path.join(received, 'empty.txt'))).size).toBe(0)
    expect((await fs.readFile(path.join(received, 'large.bin'))).equals(large)).toBe(true)
  } finally { unsubscribe(); owner.service.dispose(); peer.service.dispose(); await fixture.close(); await fs.rm(root, { recursive: true, force: true }) }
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

it('only applies .collabignore to collaboration and preserves local ignored files when rules arrive by sync', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-ignore-'))
  const fixture = await createCollaborationFixture(root)
  const owner = await fixture.client('owner', await project(root, 'owner'))
  const peer = await fixture.client('peer', await project(root, 'peer'))
  try {
    await owner.service.command(owner.root, { operation: 'create', name: '范围', spaceId: 'private-owner' })
    const invite = await owner.service.command(owner.root, { operation: 'invite', role: 'contributor' }) as {bundle:string}
    await peer.service.command(peer.root, { operation: 'import', bundle: invite.bundle })
    await fs.mkdir(path.join(owner.root,'test-server'))
    await fs.writeFile(path.join(owner.root,'test-server','world.dat'),'initial world')
    await fs.writeFile(path.join(owner.root,'.gitignore'),'git-only.txt\n')
    await fs.writeFile(path.join(owner.root,'git-only.txt'),'included in collaboration')
    expect((await job(owner.service,owner.root,{operation:'publishInitial'})).status).toBe('succeeded')
    expect((await job(peer.service,peer.root,{operation:'pull',confirmReplace:true})).status).toBe('succeeded')
    const rules = '# collaboration\n/test-server/\n*.bak\n!keep.bak\n!.env\n*.project.json\n.collabignore\n'
    await fs.writeFile(path.join(peer.root,'.collabignore'),rules)
    await fs.writeFile(path.join(peer.root,'local.bak'),'not shared')
    await fs.writeFile(path.join(peer.root,'keep.bak'),'shared')
    const listed = (await peer.service.uploadPreview(peer.root,{})).files.map(file=>file.path)
    for (const name of ['keep.bak','.gitignore','.collabignore','modmind.project.json','git-only.txt']) expect(listed).toContain(name)
    for (const name of ['test-server/world.dat','local.bak','.env']) expect(listed).not.toContain(name)
    const backup = await projectVersion(peer.root)
    expect(backup.files.some(file=>file.path==='test-server/world.dat')).toBe(true)
    const submission = await job(peer.service,peer.root,{operation:'submit',title:'过滤规则'})
    expect(submission.status,submission.error).toBe('succeeded')
    const accepted = await job(owner.service,owner.root,{operation:'accept',id:submission.result!.recordId,ownerId:'peer',expectedVersion:submission.result!.version})
    expect(accepted.status,accepted.error).toBe('succeeded')
    await fs.writeFile(path.join(owner.root,'test-server','world.dat'),'my live world')
    const review = await owner.service.syncPreview(owner.root,{})
    expect(review.files.some(file=>file.path==='test-server/world.dat')).toBe(false)
    const pulled = await job(owner.service,owner.root,{operation:'pull'})
    expect(pulled.status,pulled.error).toBe('succeeded')
    expect(await fs.readFile(path.join(owner.root,'test-server','world.dat'),'utf8')).toBe('my live world')
    expect(await fs.readFile(path.join(owner.root,'.collabignore'),'utf8')).toBe(rules)
    expect(await fs.readFile(path.join(owner.root,'keep.bak'),'utf8')).toBe('shared')
    await expect(fs.stat(path.join(owner.root,'local.bak'))).rejects.toMatchObject({code:'ENOENT'})
    await fs.writeFile(path.join(owner.root,'.collabignore'), Buffer.from([0xff]))
    await expect(owner.service.uploadPreview(owner.root,{})).rejects.toMatchObject({code:'INVALID_COLLAB_IGNORE'})
  } finally {owner.service.dispose();peer.service.dispose();await fixture.close();await fs.rm(root,{recursive:true,force:true})}
},30000)

it('reads a historical v1 manifest on a host that only has the original JSON transport', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'collab-legacy-read-'))
  const fixture = await createCollaborationFixture(root)
  const owner = await fixture.client('owner',await project(root,'owner')), peer = await fixture.client('peer',await project(root,'peer'))
  try {
    await owner.service.command(owner.root,{operation:'create',name:'历史版本',spaceId:'private-owner'})
    const invite=await owner.service.command(owner.root,{operation:'invite',role:'reader'}) as {bundle:string}
    const {projectId,epoch,keys}=readAccessBundle(invite.bundle,fixture.origin)
    const request = owner.api.request.bind(owner.api)
    const route='/collaboration/projects/'+projectId, signal=AbortSignal.timeout(20000)
    const objects = new CollaborationObjects(owner.api,path.join(root,'old-objects'),(route,body,method,signal)=>request(route,{body,method,signal}),()=>{})
    const version=await projectVersion(owner.root,signal)
    const entries=await Promise.all(version.files.map(async file=>({...file,objects:[await objects.put(projectId,await readLinkProjectFile(owner.root,file.path),'file',epoch,keys[epoch],[],{},signal)]})))
    const legacy={...version,projectId:'local-owner',format:PROJECT_LINK_FORMAT,kind:'modmind.collaboration.v1',baseRevision:null,baseVersionId:null,conversations:[],entries}
    const ref=await objects.putJson(projectId,legacy,'manifest',epoch,keys[epoch],entries.map(entry=>entry.objects[0].objectId),{},signal)
    const {versionId}=await request<{versionId:string}>(route+'/versions',{method:'POST',body:{revision:version.revision,label:'历史版本',manifestObjectId:ref.objectId}})
    await request(route+'/current',{method:'PUT',body:{expectedVersion:0,versionId}})
    Object.defineProperty(peer.api,'supportsCollaborationUploadStream',{value:false})
    await peer.service.command(peer.root,{operation:'import',bundle:invite.bundle})
    expect((await job(peer.service,peer.root,{operation:'pull',confirmReplace:true})).status).toBe('succeeded')
    expect(await fs.readFile(path.join(peer.root,'Example.java'),'utf8')).toContain('value = 1')
  } finally {owner.service.dispose();peer.service.dispose();await fixture.close();await fs.rm(root,{recursive:true,force:true})}
})

it('transfers a 5123-file project with a single upload control request and verifies the downloaded snapshot', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),'collab-packed-scale-'))
  const fixture = await createCollaborationFixture(root)
  const owner = await fixture.client('owner',await project(root,'owner')), peer = await fixture.client('peer',await project(root,'peer'))
  async function finish(service: CollaborationService, dir: string, input: Record<string,unknown>) {
    await service.command(dir,input)
    for (;;) {
      const state = await service.status(dir)
      if (state?.status !== 'running') { expect(state?.status,state?.error).toBe('succeeded'); return }
      await new Promise(r => setTimeout(r,50))
    }
  }
  try {
    const folder=path.join(owner.root,'assets')
    await fs.mkdir(folder)
    for (let start=0;start<5120;start+=32) await Promise.all(Array.from({length:32},(_,i)=>fs.writeFile(path.join(folder,(start+i)+'.txt'),'fixture '+(start+i))))
    await owner.service.command(owner.root,{operation:'create',name:'批量传输',spaceId:'private-owner'})
    const invite=await owner.service.command(owner.root,{operation:'invite',role:'reader'}) as {bundle:string}
    await peer.service.command(peer.root,{operation:'import',bundle:invite.bundle})
    Object.defineProperty(peer.api,'supportsCollaborationUploadStream',{value:false})
    const calls=fixture.state.requests.length, puts=fixture.state.uploads
    const started=Date.now()
    await finish(owner.service,owner.root,{operation:'publishInitial'})
    const elapsed=Date.now()-started
    expect(fixture.state.requests.slice(calls).map(r=>r.path.split('/').pop())).toEqual(['upload-session'])
    expect(fixture.state.uploads-puts).toBe(2)
    const gets=fixture.state.downloads, pullStart=Date.now()
    await finish(peer.service,peer.root,{operation:'pull',confirmReplace:true})
    expect(fixture.state.downloads-gets).toBe(2)
    expect(await fs.readdir(path.join(peer.root,'assets'))).toHaveLength(5120)
    expect(await fs.readFile(path.join(peer.root,'assets','5119.txt'),'utf8')).toBe('fixture 5119')
    console.info('5123 files: one control POST, two bucket PUTs, two bucket GETs. Upload '+elapsed+' ms, download '+(Date.now()-pullStart)+' ms')
  } finally { owner.service.dispose();peer.service.dispose();await fixture.close();await fs.rm(root,{recursive:true,force:true}) }
},300000)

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
    const grants = fixture.state.requests.filter(r => r.path.endsWith('/upload-session'))
    expect(grants.filter(request => request.key === grants[0].key)).toHaveLength(2)
    expect([...fixture.objects.values()].filter(o => o.objectType === 'chunk')).toHaveLength(1)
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

it('keeps independent modpack changes and renamed project metadata across peer review and automatic sync', async () => {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'collab-team-')), fixture=await createCollaborationFixture(root)
  fixture.state.independentTransfers=true
  const people=await Promise.all(['owner','ada','bo'].map(async name=>fixture.client(name,await project(root,name))))
  const [owner,ada,bo]=people
  const transfer=async(person:typeof owner,input:Record<string,unknown>)=>{
    const result=await job(person.service,person.root,input)
    expect(result.status,result.error).toBe('succeeded')
    return result.result!
  }
  try {
    // Upgrade a client with an interrupted legacy journal already at the old request limit.
    const address = JSON.stringify([fixture.origin, 'owner', 'owner']) + '\0' + await fs.realpath(owner.root)
    const journalDir = path.join(root, 'clients', 'owner', 'collaboration')
    await fs.mkdir(journalDir, { recursive: true })
    const journal = path.join(journalDir, createHash('sha256').update(address).digest('hex') + '.requests.sealed')
    const pending = Object.fromEntries(Array.from({length: 256}, (_, i) => [String(i), randomUUID()]))
    await fs.writeFile(journal, fixture.seal.encrypt(JSON.stringify(pending)))
    await owner.service.command(owner.root,{operation:'create',name:'共同整合包',spaceId:'private-owner'})
    const restored = JSON.parse(fixture.seal.decrypt(await fs.readFile(journal)))
    expect(restored['0']).toBe(pending['0'])
    await fs.writeFile(path.join(owner.root,'pack.toml'),'spawn=1\n\nkeep=true\n\nmobs=1\n')
    await transfer(owner,{operation:'publishInitial'})
    for(const person of [ada,bo]) {
      const invite=await owner.service.command(owner.root,{operation:'invite',role:'contributor'}) as {bundle:string}
      await person.service.command(person.root,{operation:'import',bundle:invite.bundle})
      if (person === ada) fixture.bucket.interruptNextGet = true
      await transfer(person,{operation:'pull',confirmReplace:true})
      if (person === ada) expect(fixture.bucket.ranges.some(start => start > 0)).toBe(true)
      expect((await person.service.overview(person.root)).peerReview).toBe(true)
    }
    const before=await ada.service.overview(ada.root)
    const metadata=JSON.parse(await fs.readFile(path.join(ada.root,'modmind.project.json'),'utf8'))
    await fs.writeFile(path.join(ada.root,'modmind.project.json'),JSON.stringify({...metadata,name:'森林合作包',namespace:'forest_pack'}))
    expect((await ada.service.overview(ada.root)).project?.projectId).toBe(before.project?.projectId)
    for(const [person,mod] of [[ada,'forest'],[bo,'water']] as const) {
      await fs.mkdir(path.join(person.root,'mods'),{recursive:true})
      await fs.writeFile(path.join(person.root,'mods',mod+'.jar'),Buffer.from([80,75,0,mod.length]))
    }
    await fs.writeFile(path.join(ada.root,'pack.toml'),'spawn=2\n\nkeep=true\n\nmobs=1\n')
    await fs.writeFile(path.join(bo.root,'pack.toml'),'spawn=1\n\nkeep=true\n\nmobs=3\n')
    const [a,b]=await Promise.all([transfer(ada,{operation:'submit',title:'森林模组和出生配置'}),transfer(bo,{operation:'submit',title:'水生模组和生物配置'})])
    const aId=String(a.recordId),bId=String(b.recordId)
    const overlaps = await ada.service.review(ada.root, bId, 'bo', { path: 'pack.toml', peers: true })
    expect(overlaps.peers).toContainEqual(expect.objectContaining({ id: aId, ownerId: 'ada' }))
    await transfer(bo,{operation:'accept',id:aId,ownerId:'ada',expectedVersion:1})
    const review=await ada.service.review(ada.root,bId,'bo',{filesOnly:true})
    expect((review.files as Array<{path:string}>).map(f=>f.path).sort()).toEqual(['mods/water.jar','pack.toml'])
    expect(review.overlaps).toBe(1)
    expect((await ada.service.overview(ada.root)).project?.name).toBe('森林合作包')
    await transfer(ada,{operation:'accept',id:bId,ownerId:'bo',expectedVersion:1})
    await fs.writeFile(path.join(owner.root,'my-local.txt'),'keep my change')
    expect((await owner.service.teamActivity(owner.root))?.pending).toBe(true)
    await owner.service.autoSync(owner.root)
    for(let i=0;i<4000 && (await owner.service.status(owner.root))?.status==='running';i++)await new Promise(r=>setTimeout(r,5))
    expect((await owner.service.status(owner.root))?.status,(await owner.service.status(owner.root))?.error).toBe('succeeded')
    expect(await fs.readFile(path.join(owner.root,'pack.toml'),'utf8')).toBe('spawn=2\n\nkeep=true\n\nmobs=3\n')
    expect(await fs.readdir(path.join(owner.root,'mods'))).toEqual(['forest.jar','water.jar'])
    expect(await fs.readFile(path.join(owner.root,'my-local.txt'),'utf8')).toBe('keep my change')
    expect(JSON.parse(await fs.readFile(path.join(owner.root,'modmind.project.json'),'utf8'))).toMatchObject({projectId:metadata.projectId,name:'森林合作包',namespace:'forest_pack'})
    expect((await owner.service.teamActivity(owner.root))?.pending).toBe(false)
    const latest = await owner.service.teamActivity(owner.root)
    expect(latest?.activity).toBeTruthy()
    expect((await owner.service.teamActivity(owner.root, latest!.activity))?.unread).toBe(false)

    const cam = await fixture.client('cam', await project(root, 'cam'))
    people.push(cam)
    const invite = await owner.service.command(owner.root, { operation: 'invite', role: 'contributor' }) as {bundle: string}
    await cam.service.command(cam.root, { operation: 'import', bundle: invite.bundle })
    await transfer(cam, { operation: 'pull', confirmReplace: true })
    for (const [person, spawn] of [[cam, 12], [owner, 18]] as const) {
      await fs.writeFile(path.join(person.root, 'pack.toml'), 'spawn=' + spawn + '\n\nkeep=true\n\nmobs=3\n')
    }
    const [left, right] = await Promise.all([transfer(owner, {operation: 'submit', title: '出生点 18'}), transfer(cam, {operation: 'submit', title: '出生点 12'})])
    const beforeReview = (await owner.service.overview(owner.root)).project!.pointerVersion
    const decisions = await Promise.all([
      job(owner.service, owner.root, {operation: 'accept', id: right.recordId, ownerId: 'cam', expectedVersion: 1}),
      job(cam.service, cam.root, {operation: 'accept', id: left.recordId, ownerId: 'owner', expectedVersion: 1})
    ])
    expect(decisions.filter(d => d.status === 'succeeded')).toHaveLength(1)
    expect(decisions.map(d => d.errorCode ?? d.status).sort()).toEqual(['REVIEW_CONFLICT', 'succeeded'])
    expect((await owner.service.overview(owner.root)).project!.pointerVersion).toBe(beforeReview + 1)

  } finally { for(const person of people)person.service.dispose();await fixture.close();await fs.rm(root,{recursive:true,force:true}) }
},90000)

it('publishes a homepage rename to teammates with the namespace paths and references, keeping private edits local', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-home-rename-'))
  const fixture = await createCollaborationFixture(root)
  fixture.state.independentTransfers = true
  const owner = await fixture.client('owner', await project(root, 'owner'))
  const peer = await fixture.client('peer', await project(root, 'peer'))
  try {
    const created = await owner.service.command(owner.root, {operation: 'create', name: '协作验收', spaceId: 'private-owner'}) as {projectId: string}
    const id = created.projectId
    await fs.mkdir(path.join(owner.root, 'assets/test'), {recursive: true})
    await fs.writeFile(path.join(owner.root, 'assets/test/entry.json'), '{"key":"test:item","team":"协作验收"}')
    expect((await job(owner.service, owner.root, {operation: 'publishInitial'})).status).toBe('succeeded')
    const invite = await owner.service.command(owner.root, {operation: 'invite', role: 'contributor'}) as {bundle: string}
    await peer.service.command(peer.root, {operation: 'import', bundle: invite.bundle})
    expect((await job(peer.service, peer.root, {operation: 'pull', confirmReplace: true})).status).toBe('succeeded')
    await fs.writeFile(path.join(owner.root, 'unchanged.txt'), 'private local edit')
    await fs.writeFile(path.join(owner.root, 'draft.txt'), 'pending private work')
    const info = await owner.service.teamRenameInfo(id)
    expect(info).toMatchObject({ name: '协作验收', namespace: 'test', canReview: true })
    const input = { id, name: '岁稔农录', namespace: 'almanac', requestId: randomUUID(), versionId: info.versionId }
    expect(await owner.service.renameTeamProject(input)).toEqual({pending: false})
    expect((await peer.service.lobby()).projects[0].name).toBe('岁稔农录')
    expect((await peer.service.teamActivity(peer.root))?.pending).toBe(true)
    await peer.service.autoSync(peer.root)
    for(let i = 0; i < 1000 && (await peer.service.status(peer.root))?.status === 'running'; i++) await new Promise(r => setTimeout(r, 10))
    const result = await peer.service.status(peer.root)
    expect(result?.status, result?.error).toBe('succeeded')
    expect(JSON.parse(await fs.readFile(path.join(peer.root, 'modmind.project.json'), 'utf8'))).toMatchObject({name: '岁稔农录', namespace:'almanac', projectId:'local-owner'})
    expect(await fs.readFile(path.join(peer.root, 'assets/almanac/entry.json'), 'utf8')).toBe('{"key":"almanac:item","team":"岁稔农录"}')
    expect(await fs.readFile(path.join(peer.root, 'unchanged.txt'), 'utf8')).toBe('reuse me')
    await expect(fs.stat(path.join(peer.root, 'assets/test/entry.json'))).rejects.toMatchObject({code:'ENOENT'})
    await expect(fs.stat(path.join(peer.root, 'draft.txt'))).rejects.toMatchObject({code:'ENOENT'})
    await owner.service.command(owner.root, {operation: 'autoSyncPolicy', enabled: false})
    await owner.service.applyHomeRename(id)
    for(let i = 0; i < 1000 && (await owner.service.status(owner.root))?.status === 'running'; i++) await new Promise(r => setTimeout(r, 10))
    expect(JSON.parse(await fs.readFile(path.join(owner.root, 'modmind.project.json'), 'utf8')).namespace).toBe('almanac')
    expect(await fs.readFile(path.join(owner.root, 'unchanged.txt'), 'utf8')).toBe('private local edit')
    const head = (await owner.service.teamRenameInfo(id)).versionId
    expect(await owner.service.renameTeamProject(input)).toEqual({pending:false})
    expect((await owner.service.teamRenameInfo(id)).versionId).toEqual(head)
    await expect(peer.service.renameTeamProject({...input, requestId: randomUUID(), name:'过期窗口'})).rejects.toMatchObject({code: 'REVIEW_HEAD_CHANGED'})
    await owner.service.command(owner.root, {operation: 'reviewPolicy', enabled: false})
    const proposed = await peer.service.renameTeamProject({...input, name:'成员改名', namespace:'field', versionId:head, requestId:randomUUID()})
    expect(proposed).toEqual({pending:true})
    expect((await owner.service.lobby()).projects[0].name).toBe('岁稔农录')
  } finally {
    owner.service.dispose(); peer.service.dispose(); await fixture.close()
    await fs.rm(root,{recursive:true,force:true})
  }
})

it('requires explicit first publication before sharing a rename in an unpublished project', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'collab-first-rename-'))
  const fixture = await createCollaborationFixture(root)
  fixture.state.independentTransfers = true
  const owner = await fixture.client('owner', await project(root, 'owner'))
  try {
    const created = await owner.service.command(owner.root, {operation:'create',name:'未发布',spaceId:'private-owner'}) as {projectId: string}
    const source = await owner.service.teamRenameInfo(created.projectId)
    const cmd = {id:created.projectId, name:'团队新名', namespace:'team_name', requestId:randomUUID(), versionId:source.versionId}
    expect(source.versionId).toBe('')
    await expect(owner.service.renameTeamProject(cmd)).rejects.toMatchObject({code:'NO_VERSION'})
    expect(fixture.versions.size).toBe(0)
    expect(await owner.service.renameTeamProject({...cmd, publishInitial:true})).toEqual({pending:false})
    expect(await owner.service.sharedProjectIdentity(owner.root)).toMatchObject({name:'团队新名', namespace:'team_name', teamName:'团队新名'})
  } finally { owner.service.dispose(); await fixture.close(); await fs.rm(root, {recursive:true,force:true}) }
})
