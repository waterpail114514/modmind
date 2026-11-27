import { createCipheriv, createDecipheriv, createHash, generateKeyPairSync, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { ProjectInfo } from '../../shared/types'
import { LinkApi } from '../linkApi'
import { LinkCloudStorage } from '../linkCloudStorage'
import { LinkExchange } from '../linkExchange'
import { LinkProjectJobs } from '../linkProjectJobs'
import { LinkWorkbench } from '../linkWorkbench'
import { ConversationStore } from '../conversationStore'
import { WorkbenchDataStore } from '../workbenchDataStore'
import { CloudProjectService } from '../cloudProjectService'

export async function createCloudFixture(root: string) {
  const secret = randomBytes(32)
  const seal = {
    encrypt(value: string) { const nonce = randomBytes(12), cipher = createCipheriv('aes-256-gcm', secret, nonce); return Buffer.concat([nonce, cipher.update(value), cipher.final(), cipher.getAuthTag()]) },
    decrypt(value: Buffer) { const cipher = createDecipheriv('aes-256-gcm', secret, value.subarray(0, 12)); cipher.setAuthTag(value.subarray(-16)); return Buffer.concat([cipher.update(value.subarray(12, -16)), cipher.final()]).toString() }
  }
  const state = { balanceCents: '300', storageCents: 1000, policyUnavailable: false, pricesUnavailable: false, spacesUnavailable: false, quoteFailureOnce: false, uploadFailureOnce: false,
    revoked: false, ordersEnabled: true, enrollmentConfirmed: false, confirmPath: '', quotes: 0, quoteAttempts: [] as string[], downloads: 0, uploads: 0, opened: [] as string[] }
  const orders = new Map<string, any>(), versions = new Map<string, any>(), blobs = new Map<string, Buffer>()
  let origin = ''
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, origin), route = url.pathname.replace(/^\/api\/link\/v1/, '')
      const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const bytes = Buffer.concat(chunks)
      const send = (data: unknown, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, data }))
      const fail = (code: string, retryable = false) => res.writeHead(retryable ? 503 : 403, { 'content-type': 'application/json' }).end(JSON.stringify({ success: false, error: { code, message: code, retryable } }))
      if (route.startsWith('/blob/')) {
        const id = route.slice(6)
        if (req.method === 'PUT') { blobs.set(id, bytes); state.uploads++; res.writeHead(200).end(); return }
        const value = blobs.get(id); res.writeHead(value ? 200 : 404).end(value); return
      }
      const body = bytes.length ? JSON.parse(bytes.toString()) : undefined
      if (route === '/policy') return state.policyUnavailable ? fail('CLOUD_OFFLINE', true) : send({ enabled: true, storage: { enabled: true, ordersEnabled: state.ordersEnabled } })
      if (route === '/enrollments') return send({ enrollmentId: 'cloud-enrollment', verificationUri: '/auth/link', userCode: 'CLOUD-CODE', expiresAt: new Date(Date.now() + 300000).toISOString(), signingInput: 'cloud-enrollment-proof' })
      if (route === '/enrollments/cloud-enrollment/exchange') return state.enrollmentConfirmed ? send({ deviceId: 'cloud-desktop', accountId: 'account', accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accessExpiresAt: new Date(Date.now() + 86400_000).toISOString(), refreshExpiresAt: new Date(Date.now() + 172800_000).toISOString() }) : send({}, 202)
      if (!req.headers.authorization) return fail('TOKEN_INVALID')
      if (state.revoked) return fail('DEVICE_REVOKED')
      if (route === '/account') return send({ account: { balanceCents: state.balanceCents } })
      if (route === '/storage/spaces') return state.spacesUnavailable ? fail('USAGE_OFFLINE', true) : send({ spaces: [
        { spaceId: 'private-space', kind: 'private', storageLimitBytes: '419430400', confirmedStoredBytes: '16777216', reservedBytes: '16777216', storageRemainingBytes: '402653184', downloadRemainingBytes: '1073741824', expiresAt: '2026-12-13T00:00:00Z', retrieveUntil: '2026-12-20T00:00:00Z' },
        { spaceId: 'backup-space', kind: 'backup', usage: { storageLimitBytes: 209715200, storageRemainingBytes: 200000000, reservedBytes: 200, remainingDownloadBytes: 536870912 }, expiresAt: '2026-12-10T00:00:00Z' }
      ] })
      if (route === '/storage/prices') return state.pricesUnavailable ? fail('PRICES_OFFLINE', true) : send({ prices: { baseCents: 100, storageCents: state.storageCents, trafficCents: 50 } })
      if (route === '/storage/orders' && req.method === 'POST') {
        const requestKey = String(req.headers['idempotency-key']); state.quoteAttempts.push(requestKey)
        if (!orders.has(requestKey)) {
          state.quotes++
          orders.set(requestKey, { id: 'order-' + state.quotes, kind: body.kind, state: 'quoted', totalCents: body.basePeriods * 100 + body.storageSteps * state.storageCents + body.downloadSteps * 50,
            storageLimitBytes: 419430400, downloadLimitBytes: 2147483648, quoteExpiresAt: new Date(Date.now() + 300000).toISOString(), createdAt: new Date().toISOString(), confirmPath: state.confirmPath || '/auth/storage?orderId=order-' + state.quotes })
        }
        if (state.quoteFailureOnce) { state.quoteFailureOnce = false; return fail('RETRY_QUOTE', true) }
        return send({ order: orders.get(requestKey) })
      }
      if (route === '/storage/orders') return send({ orders: [...orders.values()].slice(0, 12), nextCursor: null })
      if (/^\/storage\/orders\/[^/]+$/.test(route)) return send({ order: [...orders.values()].find(order => order.id === route.split('/').at(-1)) })
      if (route === '/storage/versions' && req.method === 'POST') {
        const id = 'version-' + (versions.size + 1)
        const version = { ...body, id, state: 'pending', createdAt: new Date().toISOString(), objects: body.objects.map((item: object, index: number) => ({ ...item, objectId: id + '-object-' + index, index, state: 'pending' })) }
        versions.set(id, version); return send({ version })
      }
      if (route === '/storage/versions') return send({ versions: [...versions.values()].filter(version => version.kind === url.searchParams.get('kind')) })
      const match = /^\/storage\/versions\/([^/]+)(?:\/(.+))?$/.exec(route)
      if (match) {
        const version = versions.get(match[1]); if (!version) return fail('VERSION_NOT_FOUND')
        if (!match[2]) return send({ version })
        const object = version.objects.find((item: any) => item.objectId === body.objectId)
        if (!object) return fail('OBJECT_NOT_FOUND')
        if (match[2] === 'upload-grants') {
          if (state.uploadFailureOnce) { state.uploadFailureOnce = false; return fail('UPLOAD_UNAVAILABLE', true) }
          return send({ grant: { method: 'PUT', url: origin + '/blob/' + object.objectId } })
        }
        if (match[2] === 'download-grants') { state.downloads++; return send({ grant: { method: 'GET', url: origin + '/blob/' + object.objectId } }) }
        if (match[2] === 'complete-upload') {
          const data = blobs.get(object.objectId)
          if (!data || data.length !== object.sizeBytes || createHash('sha256').update(data).digest('base64') !== object.sha256) return fail('OBJECT_NOT_READY')
          object.state = 'confirmed'
          if (version.objects.every((item: any) => item.state === 'confirmed')) version.state = 'ready'
          return send({ version })
        }
      }
      if (route === '/devices' && req.method === 'DELETE') return send({})
      return fail('UNKNOWN_ROUTE')
    } catch (error) { res.writeHead(500).end(String(error)) }
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + (server.address() as { port: number }).port
  const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  async function client(deviceId: string, accountId = 'account') {
    const deviceFile = path.join(root, deviceId + '.sealed')
    await fs.mkdir(root, { recursive: true })
    await fs.writeFile(deviceFile, seal.encrypt(JSON.stringify({ privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
      tokens: { deviceId, accountId, accessToken: 'fixture-access', refreshToken: 'fixture-refresh', accessExpiresAt: new Date(Date.now() + 86400_000).toISOString(), refreshExpiresAt: new Date(Date.now() + 172800_000).toISOString() } })))
    const api = new LinkApi(origin, deviceFile, seal); await api.initialize()
    const cloud = new LinkCloudStorage(api, path.join(root, 'cloud'))
    return { api, cloud }
  }
  async function workspace(deviceId: string, project: ProjectInfo, accountId = 'account') {
    const { api, cloud } = await client(deviceId, accountId), projects = [project]
    const conversations = new ConversationStore(new WorkbenchDataStore(path.join(root, deviceId, 'data')))
    const jobs = new LinkProjectJobs({ projects: async () => projects, conversations, assertIdle: () => undefined,
      operations: async () => [], create: async () => { throw new Error('unused') }, code: async () => { throw new Error('unused') }, build: async () => undefined, test: async () => undefined })
    const exchange = new LinkExchange(api, {} as LinkWorkbench, path.join(root, deviceId, 'packages'), {
      jobs, assertCanApply: () => undefined, projectParent: async () => path.join(root, deviceId, 'installed'),
      allocate: async folder => path.join(root, deviceId, 'installed', folder + '-' + Date.now()),
      install: async directory => { const item = { ...JSON.parse(await fs.readFile(path.join(directory, 'modmind.project.json'), 'utf8')), path: directory }; projects.push(item); return item }
    })
    return { api, cloud, exchange, projects, service: new CloudProjectService(cloud, exchange) }
  }
  return { state, orders, versions, blobs, origin, client, workspace,
    unenrolled() { return new LinkCloudStorage(new LinkApi(origin, path.join(root, 'unenrolled.sealed'), seal), path.join(root, 'cloud')) },
    async close() { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}
