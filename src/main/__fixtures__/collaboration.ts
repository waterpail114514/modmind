import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import * as fs from 'node:fs/promises'
import path from 'node:path'
import { LinkApi } from '../linkApi'
import { CollaborationService } from '../../../feature-plugins/collaboration/src/main/collaborationService'

/** Exact-contract HTTP/bucket fixture. No production account, storage or quota is used. */
export async function createCollaborationFixture(root: string, avatar?: Buffer, avatarOrigin?: string) {
  await fs.mkdir(root, { recursive: true })
  const secret = randomBytes(32), seal = {
    encrypt(text: string) { const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, nonce); return Buffer.concat([nonce, cipher.update(text), cipher.final(), cipher.getAuthTag()]) },
    decrypt(bytes: Buffer) { const cipher = createDecipheriv('aes-256-gcm', secret, bytes.subarray(0, 12)); cipher.setAuthTag(bytes.subarray(-16)); return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString() }
  }
  const projects = new Map<string, any>(), members = new Map<string, any[]>(), invitations = new Map<string, any>(), records = new Map<string, any>(), objects = new Map<string, any>(), versions = new Map<string, any>(), blobs = new Map<string, Buffer>(), replay = new Map<string, { body: string; value: unknown }>()
  const devices = new Map<string, Array<{ deviceId: string; publicKey: string; name: string; platform: string; revokedAt?: string }>>()
  const state = { independentTransfers:false, avatars: new Map<string, Buffer>(), accountPhotos: false, memberPhotos: true, offline: false, corrupt: false, quotaExceeded: false, keyPolicyWriteBlocked: false, dropGrantOnce: false, uploads: 0, downloads: 0, uploadBytes: 0, grantedBytes: 0, failCurrent: false, requests: [] as Array<{ path: string; method: string; bytes: number; account: string; key?: string }>, bucketCredentialLeaks: 0 }
  const id = () => randomBytes(16).toString('hex'), now = () => new Date().toISOString()
  const bucket = { interruptNextGet: false, ranges: [] as number[], interruptPutAfter: Infinity, interruptedPutBytes: 0, beforeTransfer: undefined as ((method: string, objectId: string) => Promise<void>) | undefined }
  let origin = ''
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, origin), route = url.pathname.replace(/^\/api\/link\/v1/, ''), method = req.method!, account = String(req.headers.authorization ?? '').replace('Bearer fixture-', '')
      const interruptPut = method === 'PUT' && route.startsWith('/bucket/') && state.uploads >= bucket.interruptPutAfter
      if (interruptPut) bucket.interruptPutAfter = Infinity
      const chunks: Buffer[] = []
      let received = 0
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk))
        received += chunk.length
        if (interruptPut && received >= 256 * 1024) {
          bucket.interruptedPutBytes = received
          req.destroy()
          return
        }
      }
      const bytes = Buffer.concat(chunks)
      if (route.startsWith('/avatars/')) { if (req.headers.authorization || req.headers.cookie) state.bucketCredentialLeaks++; res.writeHead(200, { 'content-type': 'image/webp' }).end(state.avatars.get(route) ?? avatar ?? Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64')); return }
      const fail = (code: string, status = 403, retryable = false, details?: object) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ success: false, error: { code, message: code, retryable, details } }))
      const sendRaw = (data: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, requestId: id(), data }))
      if (route.startsWith('/bucket/')) {
        if (req.headers.authorization || req.headers.cookie) state.bucketCredentialLeaks++
        const oid = route.slice(8), object = objects.get(oid)
        if (!object) { res.writeHead(404).end(); return }
        await bucket.beforeTransfer?.(method, oid)
        if (method === 'PUT') { if (blobs.has(oid)) { res.writeHead(412).end(); return }; blobs.set(oid, bytes); state.uploads++; state.uploadBytes += bytes.length; res.writeHead(200).end(); return }
        state.downloads++; const data = blobs.get(oid)
        if (!data) { res.writeHead(404).end(); return }
        if (state.corrupt) { res.end(Buffer.alloc(data.length)); return }
        if (bucket.interruptNextGet && data.length >= 64) {
          bucket.interruptNextGet = false
          res.writeHead(200, { 'content-length': data.length })
          res.write(data.subarray(0, Math.floor(data.length / 2)), () => setTimeout(() => res.destroy(), 30))
          return
        }
        const range = /^bytes=(\d+)-$/.exec(String(req.headers.range ?? ''))
        if (range) {
          const start = Number(range[1])
          bucket.ranges.push(start)
          res.writeHead(206, { 'content-range': 'bytes ' + start + '-' + (data.length - 1) + '/' + data.length }).end(data.subarray(start))
          return
        }
        res.end(data); return
      }
      const key = String(req.headers['idempotency-key'] ?? '')
      state.requests.push({ path: req.url!, method, bytes: bytes.length, account, key })
      if (state.offline) return fail('LINK_BUSY', 503, true)
      if (bytes.length > 8192) return fail('BODY_TOO_LARGE', 413)
      if (method !== 'GET' && !/^[a-zA-Z0-9_-]{16,128}$/.test(key)) return fail('INVALID_INPUT', 400)
      const fingerprint = account + method + route + key, body = bytes.length ? JSON.parse(bytes.toString()) : {}
      const previous = replay.get(fingerprint)
      if (method !== 'GET' && previous) return previous.body === bytes.toString() ? sendRaw(previous.value) : fail('IDEMPOTENCY_CONFLICT', 409)
      const send = (data: unknown) => { if (method !== 'GET') replay.set(fingerprint, { body: bytes.toString(), value: data }); if (state.dropGrantOnce && route.endsWith('/objects/upload-grants')) { state.dropGrantOnce = false; res.destroy(); return }; return sendRaw(data) }
      const page = (items: unknown[]) => { const start = Number(url.searchParams.get('cursor') || 0), limit = Number(url.searchParams.get('limit') || 20); return send({ items: items.slice(start, start + limit), nextCursor: start + limit < items.length ? String(start + limit) : null }) }
      if (!account || !req.headers.authorization) return fail('TOKEN_INVALID', 401)
      if (route === '/account') return send({ accountId: account, username: account, avatarUrl: state.accountPhotos ? origin + '/avatars/' + account + '.webp' : null })
      if (route === '/devices') return page(devices.get(account) ?? [])
      if (route === '/collaboration/capabilities') return send({ enabled: true, protocolVersion: 1, independentTransfers:state.independentTransfers, reviewedProjectName:state.independentTransfers, formatVersions: [1], maxObjectBytes: 64 * 1024 ** 2, batchSize: 16, dependenciesPerObject: 64 })
      if (route === '/storage/spaces') return send({ items: [{ spaceId: 'private-' + account, kind: 'private', state: 'active', storageLimitBytes: '419430400' }] })
      if (route === '/collaboration/projects') {
        if (method === 'GET') return page([...projects.values()].filter(p => members.get(p.projectId)?.some(m => m.accountId === account)).map(p => ({ ...p, role: members.get(p.projectId)!.find(m => m.accountId === account)!.role })))
        if (body.spaceId !== 'private-' + account) return fail('SPACE_NOT_FOUND', 404)
        const p = { projectId: id(), ownerId: account, spaceId: body.spaceId, name: body.name, formatVersion: 1, role: 'manager', currentVersionId: null, pointerVersion: 0, createdAt: now(), updatedAt: now() }
        projects.set(p.projectId, p); members.set(p.projectId, [{ memberId: id(), accountId: account, username: account, role: 'manager' }]); return send(p)
      }
      if (route === '/collaboration/invitations/accept') {
        const invite = [...invitations.values()].find(i => i.token === body.token)
        if (invite?.state === 'revoked') return fail('INVITATION_REVOKED', 409)
        if (invite && Date.parse(invite.expiresAt) <= Date.now()) return fail('INVITATION_EXPIRED', 409)
        if (!invite || invite.state !== 'pending') return fail('INVITATION_USED', 409)
        if (invite.recipientUserId && invite.recipientUserId !== account) return fail('PROJECT_PERMISSION_DENIED')
        invite.state = 'accepted'; members.get(invite.projectId)!.push({ memberId: id(), accountId: account, username: account, role: invite.role }); return send({ projectId: invite.projectId })
      }
      const match = route.match(/^\/collaboration\/projects\/([a-f0-9]{32})(.*)$/)
      if (!match) return fail('UNKNOWN_ROUTE', 404)
      const [, pid, suffix] = match, p = projects.get(pid), list = members.get(pid), member = list?.find(m => m.accountId === account)
      if (!p || !member) return fail('PROJECT_NOT_FOUND', 404)
      const manager = member.role === 'manager', contributor = member.role !== 'reader'
      if (!suffix) return send({ ...p, role: member.role })
      if (suffix === '/space') return send({ ownerId: p.ownerId, spaceId: p.spaceId, kind: 'private', state: 'active', storageLimitBytes: '419430400', reservedBytes: String(state.uploadBytes), confirmedStoredBytes: String(state.uploadBytes), pendingBytes: '0', downloadLimitBytes: '1073741824', downloadGrantedBytes: String(state.grantedBytes), downloadRemainingBytes: String(1073741824 - state.grantedBytes) })
      if (suffix.startsWith('/invitations')) {
        if (!manager) return fail('PROJECT_PERMISSION_DENIED')
        if (suffix.endsWith('/revoke')) { const invite = invitations.get(suffix.split('/')[2]); if (invite) invite.state = 'revoked'; return send({ revoked: true }) }
        if (method === 'GET') return page([...invitations.values()].filter(i => i.projectId === pid).map(({ token: _, ...i }) => i))
        const invite = { invitationId: id(), projectId: pid, token: id(), role: body.role, recipientUserId: body.recipientUserId, state: 'pending', expiresAt: new Date(Date.now() + body.expiresIn * 1000).toISOString() }; invitations.set(invite.invitationId, invite); return send(invite)
      }
      if (suffix === '/members') return page(list!.map(member => state.memberPhotos ? { ...member, avatarUrl: (avatarOrigin ?? origin) + '/avatars/' + member.accountId + '.webp', avatarFrameUrl: null, helperExpiresAt: null } : member))
      if (suffix.startsWith('/members/')) {
        if (!manager) return fail('PROJECT_PERMISSION_DENIED')
        const found = list!.find(m => m.memberId === suffix.split('/')[2]); if (!found) return fail('PROJECT_NOT_FOUND', 404)
        if (found.accountId === p.ownerId) return fail('OWNER_IMMUTABLE')
        if (method === 'PATCH') found.role = body.role; else list!.splice(list!.indexOf(found), 1)
        return send({ updated: true })
      }
      if (suffix === '/records') { const scope = url.searchParams.get('scope'); return page([...records.values()].filter(r => r.projectId === pid && r.scope === scope && !r.deleted)) }
      if (suffix.startsWith('/records/')) {
        if (method === 'PUT' && suffix === '/records/key-policy' && state.keyPolicyWriteBlocked) return fail('OWNER_WRITE_LIMIT')
        // Record content types use MIME syntax, as in the integration contract.
        if (method === 'PUT' && (typeof body.contentType !== 'string' || !/^[a-zA-Z0-9!#$&^_.+-]+\/[a-zA-Z0-9!#$&^_.+-]+$/.test(body.contentType))) return fail('INVALID_INPUT', 400)
        if (method === 'PUT' && (!body.state || Array.isArray(body.state) || typeof body.state !== 'object' || Object.keys(body.state).length > 32 || Buffer.byteLength(JSON.stringify(body.state)) > 2048 || Object.values(body.state).some(value => value !== null && !['string', 'number', 'boolean'].includes(typeof value)))) return fail('INVALID_INPUT', 400)
        const rid = suffix.slice(9), scope = method === 'GET' ? url.searchParams.get('scope') : body.scope, owner = scope === 'shared' ? p.ownerId : method === 'GET' ? url.searchParams.get('ownerId') || account : account
        const key = [pid, scope, owner, rid].join(':'), old = records.get(key)
        if (method === 'GET') return old && !old.deleted ? send(old) : fail('RECORD_NOT_FOUND', 404)
        if (scope === 'shared' ? !manager : !contributor) return fail('PROJECT_PERMISSION_DENIED')
        if ((old?.version ?? 0) !== body.expectedVersion) return fail('VERSION_CONFLICT', 409, false, { currentVersion: old?.version, current: old })
        if (method === 'DELETE') {
          if (!old || old.deleted) return fail('RECORD_NOT_FOUND', 404)
          const deleted = { ...old, objectIds: [], version: old.version + 1, modifiedById: account, deleted: true, updatedAt: now() }
          records.set(key, deleted)
          return send(deleted)
        }
        if (body.objectIds?.some((oid: string) => objects.get(oid)?.state !== 'ready')) return fail('OBJECT_NOT_AVAILABLE', 409)
        const item = { projectId: pid, recordId: rid, scope, ownerId: owner, contentType: body.contentType, state: body.state, objectIds: body.objectIds ?? [], version: (old?.version ?? 0) + 1, modifiedById: account, deleted: method === 'DELETE', createdAt: old?.createdAt ?? now(), updatedAt: now() }; records.set(key, item); return send(item)
      }
      if (suffix === '/objects/missing') return send({ items: body.objects.map((descriptor: any, index: number) => { const object = [...objects.values()].find(o => o.projectId === pid && o.state === 'ready' && o.sha256 === descriptor.sha256 && o.objectType === descriptor.objectType && o.formatVersion === descriptor.formatVersion && o.sizeBytes === descriptor.sizeBytes); return { index, available: !!object, objectId: object?.objectId ?? null } }) })
      if (suffix === '/objects/upload-grants' || suffix === '/pack-grants') {
        if (!contributor) return fail('PROJECT_PERMISSION_DENIED')
        if (state.quotaExceeded) return fail('STORAGE_QUOTA_EXCEEDED')
        return send({ items: body.objects.map((descriptor: any) => {
          const object = [...objects.values()].find(o => o.projectId === pid && o.state === 'ready' && o.sha256 === descriptor.sha256 && o.objectType === descriptor.objectType && o.sizeBytes === descriptor.sizeBytes)
          if (object) return { ...object, uploadRequired: false }
          const oid = suffix === '/pack-grants' ? createHash('sha256').update(JSON.stringify(['modmind-pack-v2',pid,descriptor.sizeBytes,descriptor.sha256])).digest('hex').slice(0,32) : id(); objects.set(oid, { ...descriptor, objectId: oid, projectId: pid, state: 'pending' })
          return { ...descriptor,objectId: oid, uploadRequired: true, state: 'pending', method: 'PUT', url: origin + '/bucket/' + oid, headers: { 'content-type': 'application/octet-stream', 'content-length': String(descriptor.sizeBytes), 'if-none-match': '*', 'x-amz-checksum-sha256': descriptor.sha256 }, expiresAt: new Date(Date.now() + 45000).toISOString() }
        }) })
      }
      if (suffix === '/activity') {
        const recent=[...records.values()].filter(r=>r.projectId===pid && r.modifiedById!==account).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0]
        return send({currentVersionId:p.currentVersionId,activity:recent?recent.recordId+recent.version:''})
      }
      if (suffix === '/upload-finish') {
        const sub=body.submission
        if(sub?!contributor:!manager) return fail('PROJECT_PERMISSION_DENIED')
        if(objects.get(body.manifestId)?.state!=='ready')return fail('OBJECT_NOT_AVAILABLE',409)
        if(!sub){
          const versionId=id()
          versions.set(versionId,{projectId:pid,revision:body.revision,manifestObjectId:body.manifestId,versionId,retained:true})
          p.currentVersionId=versionId;p.pointerVersion++
          return send({versionId})
        }
        const item={projectId:pid,scope:'submission',ownerId:account,recordId:sub.id,version:1,modifiedById:account,createdAt:now(),updatedAt:now(),
          contentType:'application/vnd.modmind.collaboration.code.v1+json',objectIds:[body.manifestId,...(body.noteId?[body.noteId]:[])],
          state:{...sub,epoch:body.epoch,revision:body.revision,baseVersionId:body.base,manifestId:body.manifestId,noteId:body.noteId}}
        records.set([pid,'submission',account,sub.id].join(':'),item)
        return send(item)
      }
      if(suffix === '/review-submission') {
        if (!contributor || !manager && !records.get([pid,'shared',p.ownerId,'key-policy'].join(':'))?.state.peerReview) return fail('PROJECT_PERMISSION_DENIED')
        const did='decision-'+createHash('sha256').update(body.ownerId+body.recordId+body.recordVersion).digest('hex').slice(0,32)
        const address=[pid,'shared',p.ownerId,did].join(':')
        const prior=records.get(address)
        if(prior)return send({versionId:prior.state.versionId,alreadyCompleted:true})
        if(p.pointerVersion!==body.expectedPointer)return fail('REVIEW_HEAD_CHANGED',409)
        const versionId=id()
        if(body.decision==='accept'){
          if (body.projectName) p.name = body.projectName
          versions.set(versionId,{projectId:pid,versionId,revision:body.revision,manifestObjectId:body.manifestId,retained:true})
          p.currentVersionId=versionId;p.pointerVersion++
        }
        records.set(address,{projectId:pid,recordId:did,scope:'shared',ownerId:p.ownerId,version:1,modifiedById:account,updatedAt:now(),createdAt:now(),
          contentType:'application/vnd.modmind.collaboration.decision.v1+json',objectIds:[],state:{targetId:body.recordId,targetOwnerId:body.ownerId,targetVersion:body.recordVersion,decision:body.decision,versionId}})
        return send({versionId})
      }
      if (suffix === '/upload-session') {
        const sub = body.submission, policy = records.get([pid,'shared',p.ownerId,'key-policy'].join(':'))
        if (sub ? !contributor : !manager) return fail('PROJECT_PERMISSION_DENIED')
        if (state.quotaExceeded) return fail('STORAGE_QUOTA_EXCEEDED',409)
        if (policy?.state.epoch !== body.epoch) return fail('PROJECT_KEY_REQUIRED',409)
        if (p.currentVersionId !== body.base) return fail(sub ? 'SYNC_REVIEW_REQUIRED' : 'VERSION_CONFLICT',409)
        const put = (slot:number, pair:[number,string], objectType:string, dependencies:string[] = []) => {
          const objectId = slot >= 0 ? createHash('sha256').update(JSON.stringify(['modmind-pack-v2',pid,...pair])).digest('hex').slice(0,32) : id()
          const object = objects.get(objectId) ?? {objectId,projectId:pid,sizeBytes:pair[0],sha256:pair[1],state:'reserved',objectType,dependencies}
          objects.set(objectId,object)
          return {...object, method:'PUT',url:origin+'/bucket/'+objectId,headers:{'content-length':String(pair[0]),'content-type':'application/octet-stream','if-none-match':'*','x-amz-checksum-sha256':pair[1]},uploadRequired:object.state !== 'ready'}
        }
        if (state.dropGrantOnce) { state.dropGrantOnce=false; res.destroy(); return }
        res.writeHead(200,{'content-type':'application/x-ndjson'})
        async function wave(slots:number[], grants:any[]) {
          res.write(JSON.stringify({type:'grants',slots,items:grants})+'\n')
          for (const grant of grants) {
            for (let i=0; !blobs.has(grant.objectId) && !res.destroyed && i<3000;i++) await new Promise(r=>setTimeout(r,5))
            if (res.destroyed) return false
            const b=blobs.get(grant.objectId)
            if (!b || createHash('sha256').update(b).digest('base64') !== grant.sha256) throw Error('OBJECT_MISMATCH')
            objects.get(grant.objectId).state='ready'
          }
          return true
        }
        const packs=body.packs.map((pair:[number,string],i:number)=>put(i,pair,'chunk'))
        for(let i=0;i<packs.length;i+=4){const g=packs.slice(i,i+4); if(!await wave(g.map((_:unknown,j:number)=>i+j),g)) return}
        const note=body.note && put(-2,body.note,'metadata')
        if (note && !await wave([-2],[note])) return
        const root=put(-1,body.manifest,'manifest',packs.map((x:any)=>x.objectId))
        if(!await wave([-1],[root])) return
        let data
        if(sub){
          const task=records.get([pid,'shared',p.ownerId,sub.taskId].join(':'))
          data={projectId:pid, recordId:sub.id,scope:'submission',ownerId:account,version:1,contentType:'application/vnd.modmind.collaboration.code.v1+json',
            state:{...sub,...(sub.sourceSurface ? {submittedByAi:true,authorizedById:account} : {}),revision:body.revision,epoch:body.epoch,baseVersionId:body.base,taskVersion:task?.version??null,manifestId:root.objectId,noteId:note?.objectId},
            objectIds:[root.objectId,...(note?[note.objectId]:[])],modifiedById:account,createdAt:now(),updatedAt:now()}
          records.set([pid,'submission',account,sub.id].join(':'),data)
        } else {
          const versionId=id()
          versions.set(versionId,{projectId:pid,revision:body.revision,manifestObjectId:root.objectId,versionId,retained:true,createdById:account,createdAt:now()})
          p.currentVersionId=versionId;p.pointerVersion++;data={versionId}
        }
        return res.end(JSON.stringify({type:'end',envelope:{success:true,data}})+'\n')
      }
      if (suffix === '/objects/complete-upload') { const object = objects.get(body.objectId), blob = blobs.get(body.objectId); if (!object || !blob) return fail('OBJECT_NOT_UPLOADED', 409); if (blob.length !== object.sizeBytes || createHash('sha256').update(blob).digest('base64') !== object.sha256) return fail('OBJECT_MISMATCH', 409); object.state = 'ready'; return send(object) }
      if (suffix === '/objects/download-grants') return send({ items: body.objectIds.map((oid: string) => { const object = objects.get(oid); if (!object || object.projectId !== pid || object.state !== 'ready') throw Error('OBJECT_NOT_AVAILABLE'); state.grantedBytes += object.sizeBytes; return { ...object, method: 'GET', url: origin + '/bucket/' + oid, headers: {}, expiresAt: new Date(Date.now() + 45000).toISOString() } }) })
      if (suffix === '/objects/collect') return manager ? send({ queued: 0, removed: 0, retryPending: 0 }) : fail('PROJECT_PERMISSION_DENIED')
      if (suffix.startsWith('/objects/')) { const object = objects.get(suffix.slice(9)); return object?.projectId === pid ? send(object) : fail('OBJECT_NOT_AVAILABLE', 404) }
      if (suffix === '/versions') {
        if (method === 'GET') return page([...versions.values()].filter(v => v.projectId === pid))
        if (!manager) return fail('PROJECT_PERMISSION_DENIED')
        if ([...versions.values()].some(v => v.projectId === pid && v.revision === body.revision)) return fail('REVISION_EXISTS', 409)
        const version = { ...body, projectId: pid, versionId: id(), retained: true, createdById: account, createdAt: now() }; versions.set(version.versionId, version); return send(version)
      }
      if (suffix === '/current') {
        if (method === 'GET') return send(p)
        if (!manager) return fail('PROJECT_PERMISSION_DENIED')
        if (state.failCurrent || body.expectedVersion !== p.pointerVersion) return fail('VERSION_CONFLICT', 409, false, { currentVersion: p.pointerVersion })
        if (versions.get(body.versionId)?.projectId !== pid) return fail('INVALID_INPUT', 400)
        p.currentVersionId = body.versionId; p.pointerVersion++; return send(p)
      }
      return fail('UNKNOWN_ROUTE', 404)
    } catch (error) { res.writeHead(500, { 'content-type': 'application/json' }).end(JSON.stringify({ success: false, error: { code: 'FIXTURE_ERROR', message: String(error), retryable: false } })) }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve)); origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  async function client(accountId: string, projectRoot: string, deviceId = accountId) {
    const directory = path.join(root, 'clients', deviceId), file = path.join(directory, 'device.sealed'); await fs.mkdir(directory, { recursive: true })
    const key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const publicKey = key.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
    devices.set(accountId, [...(devices.get(accountId) ?? []).filter(item => item.deviceId !== deviceId), { deviceId, publicKey, name: deviceId, platform: 'windows' }])
    await fs.writeFile(file, seal.encrypt(JSON.stringify({ privateKey: key.privateKey.export({ type: 'pkcs8', format: 'pem' }), publicKey, tokens: { accountId, deviceId, accessToken: 'fixture-' + accountId, refreshToken: 'refresh-' + accountId, accessExpiresAt: new Date(Date.now() + 86400000).toISOString(), refreshExpiresAt: new Date(Date.now() + 172800000).toISOString() } })))
    const api = new LinkApi(origin, file, seal); await api.initialize()
    const service = new CollaborationService(api, path.join(directory, 'collaboration'))
    return { api, service, root: projectRoot }
  }
  return { origin, state, seal, client, projects, members, invitations, records, objects, versions, blobs, devices, bucket, close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
