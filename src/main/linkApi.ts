import { createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign } from 'node:crypto'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import type { LinkDevice, LinkOperation, LinkPairing, LinkPurpose } from '../shared/deviceLink'
import { accountAppearance, type AccountAppearance, type AccountProfile } from '../shared/accountProfile'

export const LINK_REQUEST_BYTES = 8192
export const linkKey = () => randomUUID()
export const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
export const linkId = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value)

export async function writeLinkFile(file: string, data: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const temp = file + '.' + linkKey() + '.tmp'
  try {
    await fs.writeFile(temp, data, { flag: 'wx', mode: 0o600, flush: true })
    await fs.rename(temp, file)
  } finally {
    await fs.rm(temp, { force: true }).catch(() => undefined)
  }
}

export class LinkError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false, readonly retryAfterMs = 0, readonly actualRevision?: string, readonly details?: Record<string, unknown>, readonly status?: number, readonly requestId?: string) {
    super(message)
  }
}
/** Native feature bundles have their own constructor; preserve errors across that boundary. */
export function isLinkError(value: unknown): value is LinkError { return value instanceof Error && typeof (value as LinkError).code === 'string' }

export interface LinkPolicy {
  enabled: boolean
  nativeLogin?: { enabled: boolean }
  newSessions?: boolean
  workbench?: { enabled: boolean; operations: LinkOperation[] }
  ros?: { enabled: boolean; limits?: {
    accountDownloadBytesPerDay?: number
    siteDownloadBytesPerDay?: number
    downloadsPerObjectBudget?: number
  } }
  storage?: { enabled: boolean; ordersEnabled?: boolean; managedRecovery?: boolean }
  signal?: { enabled: boolean }
  relay?: { enabled: boolean }
}

interface Tokens extends AccountAppearance {
  deviceId: string
  accountId: string
  accessToken: string
  refreshToken: string
  accessExpiresAt: string
  refreshExpiresAt: string
  username?: string
  remoteControlAllowed?: boolean
  /** Present on the login exchange response; absent on refresh. */
  status?: string
}

interface NativeLogin {
  name: string; redirectUri: string; state: string; verifier: string; challenge: string; key: string
  expectedUsername?: string; flowId?: string; authorizationUri?: string; expiresAt?: string
  code?: string; exchange?: SignedRequest
}

interface Enrollment {
  id: string
  verificationUri: string
  userCode: string
  signingInput: string
  expiresAt?: string
}

interface SignedRequest {
  key: string
  signature: string
}

interface DeviceSecrets {
  privateKey: string
  publicKey: string
  tokens?: Tokens
  enrollment?: { value: Enrollment; request: SignedRequest }
  enrollmentStart?: { name: string; key: string }
  refresh?: SignedRequest
  login?: NativeLogin
  revoked?: boolean
}

export interface LinkSeal {
  encrypt(text: string): Buffer
  decrypt(bytes: Buffer): string
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
interface RequestOptions {
  method?: Method
  body?: object
  key?: string
  signal?: AbortSignal
  onUploadFrame?: (frame: unknown) => Promise<void>
}

export interface LinkPage<T> {
  items: T[]
  nextCursor?: string | null
}

export function linkPage<T>(value: unknown, collection: string): LinkPage<T> {
  if (Array.isArray(value)) return { items: value }
  const record = value as Record<string, unknown> | undefined
  const items = record?.[collection] ?? record?.items
  if (!Array.isArray(items)) throw new LinkError('INVALID_RESPONSE', '联动服务返回了无法识别的列表')
  return { items, ...(typeof record?.nextCursor === 'string' ? { nextCursor: record.nextCursor } : {}) }
}

export function linkPairing(value: unknown): LinkPairing | undefined {
  if (!value || typeof value !== 'object') return undefined
  const outer = value as Record<string, unknown>
  const item = (outer.pairing ?? outer) as Record<string, unknown>
  const id = item.pairingId ?? item.id
  const status = item.state ?? item.status
  if (!linkId(id) || !linkId(item.sourceDeviceId) || !linkId(item.targetDeviceId) ||
      typeof status !== 'string' || (item.purpose !== 'workbench' && item.purpose !== 'handoff')) return undefined
  return { id, sourceDeviceId: item.sourceDeviceId, targetDeviceId: item.targetDeviceId,
    purpose: item.purpose, status, signingInput: typeof item.signingInput === 'string' ? item.signingInput : undefined }
}

async function readResponse(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Buffer[] = []
  let length = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.byteLength
      if (length > 512 * 1024) throw new LinkError('INVALID_RESPONSE', '联动服务返回的数据过大')
      chunks.push(Buffer.from(value))
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { return undefined }
}

async function readUploadFrames(response: Response, consume: (frame: unknown) => Promise<void>): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new LinkError('INVALID_RESPONSE', '上传会话缺少响应')
  let pending = Buffer.alloc(0), received = 0, final: unknown
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.length
      if (received > 512 * 1024) throw new LinkError('INVALID_RESPONSE', '上传会话响应过大')
      pending = Buffer.concat([pending, value])
      let newline: number
      while ((newline = pending.indexOf(10)) >= 0) {
        if (newline > 64 * 1024 || final) throw new LinkError('INVALID_RESPONSE', '上传会话帧无效')
        const line = pending.subarray(0, newline).toString('utf8').trim()
        pending = pending.subarray(newline + 1)
        if (!line) continue
        const frame = JSON.parse(line)
        if (frame?.type === 'end' && typeof frame.envelope?.success === 'boolean') final = frame.envelope
        else await consume(frame)
      }
    }
    if (pending.length || !final) throw new LinkError('NETWORK', '上传会话中断，请重试', true)
    return final
  } finally { await reader.cancel().catch(() => undefined) }
}

/** Only the main process sees credentials or complete server responses. */
export class LinkApi {
  readonly supportsCollaborationUploadStream = true
  readonly origin: string
  private secrets?: DeviceSecrets
  private lane: Promise<unknown> = Promise.resolve()
  private epoch = 0
  private profileCheckedAt = 0
  private profileLoad?: Promise<AccountProfile | null>

  constructor(site: string, private readonly file: string, readonly seal: LinkSeal, private readonly fetcher = fetch) {
    const url = new URL(site)
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
      throw new LinkError('INVALID_SITE', '设备联动需要 HTTPS 站点')
    }
    this.origin = url.origin
  }

  get identity(): Pick<Tokens, 'accountId' | 'deviceId'> | undefined {
    const tokens = this.secrets?.tokens
    if (tokens) return { accountId: tokens.accountId, deviceId: tokens.deviceId }
    return undefined
  }

  get enrollment(): Pick<Enrollment, 'userCode' | 'expiresAt'> | undefined {
    const value = this.secrets?.enrollment?.value
    return value && { userCode: value.userCode, expiresAt: value.expiresAt }
  }

  get loginPending(): boolean { return !!this.secrets?.login }
  /** Server-declared lifetime of the pending flow; callers must not outwait it. */
  get loginExpiresAt(): string | undefined {
    const expiresAt = this.secrets?.login?.expiresAt
    return typeof expiresAt === 'string' && Number.isFinite(Date.parse(expiresAt)) ? expiresAt : undefined
  }
  get revoked(): boolean { return this.secrets?.revoked === true }
  get remoteControlAllowed(): boolean | undefined { return this.secrets?.tokens?.remoteControlAllowed }

  get profile(): AccountProfile | null {
    const tokens = this.secrets?.tokens
    return tokens?.username ? { accountId: tokens.accountId, username: tokens.username, ...accountAppearance(tokens, this.origin) } : null
  }

  async accountBalanceCents(username: string): Promise<string | null> {
    await this.initialize()
    const identity = this.identity
    if (!identity || this.profile && this.profile.username !== username) return null
    type Account = { accountId?: string; id?: string; username?: string; balanceCents?: unknown }
    const data = await this.request<Account & { account?: Account }>('/account')
    const account = data.account ?? data
    const id = account.accountId ?? account.id
    if (account.username !== username || (id !== undefined && id !== identity.accountId)) return null
    const cents = account.balanceCents
    if (typeof cents === 'string' && /^\d+$/.test(cents)) return cents
    if (typeof cents === 'number' && Number.isSafeInteger(cents) && cents >= 0) return String(cents)
    throw new LinkError('INVALID_RESPONSE', '官网返回的余额格式无效，请重试')
  }

  async accountProfile(force = false): Promise<AccountProfile | null> {
    await this.initialize()
    if (!this.identity) return null
    if (this.profileLoad) return this.profileLoad
    if (!force && Date.now() - this.profileCheckedAt < 60_000) return this.profile
    const epoch = this.epoch, owner = this.identity
    return this.profileLoad = (async () => {
      const data = await this.request<{ account?: AccountProfile & { id?: string } } & AccountProfile & { id?: string }>('/account')
      const profile = data.account ?? data
      const accountId = profile.accountId ?? profile.id
      if (!profile.username || typeof profile.username !== 'string' || accountId && accountId !== owner.accountId) throw new LinkError('INVALID_RESPONSE', '账号资料与当前设备不匹配')
      await this.serialize(async () => {
        if (epoch !== this.epoch || this.identity?.accountId !== owner.accountId || this.identity.deviceId !== owner.deviceId) throw new LinkError('DEVICE_CHANGED', '云服务账号已切换')
        await this.save({ ...this.secrets!, tokens: { ...this.secrets!.tokens!, username: profile.username, ...accountAppearance(profile, this.origin) } })
        this.profileCheckedAt = Date.now()
      })
      return this.profile
    })().finally(() => { this.profileLoad = undefined })
  }

  private async ensureKeys(): Promise<void> {
    if (this.secrets && !this.secrets.revoked) return
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    await this.save({ privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') })
  }

  async startNativeLogin(name: string, redirectUri: string, expectedUsername?: string): Promise<string> {
    return this.serialize(async () => {
      await this.ensureKeys()
      let pending = this.secrets!.login
      if (!pending || pending.redirectUri !== redirectUri || pending.expectedUsername !== expectedUsername ||
          (pending.expiresAt && Date.parse(pending.expiresAt) <= Date.now())) {
        const verifier = randomBytes(32).toString('base64url')
        pending = { name: name.slice(0, 64), redirectUri, expectedUsername, state: randomBytes(32).toString('base64url'),
          verifier, challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'), key: linkKey() }
        await this.save({ ...this.secrets!, login: pending })
      }
      if (pending.authorizationUri) return pending.authorizationUri
      const value = (await this.wire<{ flowId: string; authorizationUri: string; expiresAt: string }>('/login/requests', {
        method: 'POST', key: pending.key, body: { name: pending.name, platform: 'desktop', publicKey: this.secrets!.publicKey,
          redirectUri, state: pending.state, codeChallenge: pending.challenge, codeChallengeMethod: 'S256' }
      })).data
      const url = new URL(value.authorizationUri)
      if (!linkId(value.flowId) || url.origin !== this.origin || url.username || url.password ||
          !Number.isFinite(Date.parse(value.expiresAt))) throw new LinkError('INVALID_RESPONSE', '登录授权地址无效')
      await this.save({ ...this.secrets!, login: { ...pending, ...value } })
      return value.authorizationUri
    })
  }

  async exchangeNativeLogin(callback: string): Promise<void> {
    await this.serialize(async () => {
      const pending = this.secrets?.login
      if (!pending?.flowId) throw new LinkError('LOGIN_EXPIRED', '请重新连接云服务')
      const url = new URL(callback), redirect = new URL(pending.redirectUri)
      if (url.origin !== redirect.origin || url.pathname !== redirect.pathname || url.username || url.password || url.hash ||
          [...url.searchParams.keys()].some(key => !['code', 'state', 'flow'].includes(key) || url.searchParams.getAll(key).length !== 1) ||
          url.searchParams.get('state') !== pending.state || url.searchParams.get('flow') !== pending.flowId ||
          !/^[A-Za-z0-9_-]{16,512}$/.test(url.searchParams.get('code') ?? '')) {
        throw new LinkError('LOGIN_PROOF_INVALID', '登录回调与当前请求不匹配')
      }
      const code = url.searchParams.get('code')!
      if (pending.code && pending.code !== code) throw new LinkError('LOGIN_PROOF_INVALID', '登录回调已变化')
      if (!pending.exchange) {
        const key = linkKey()
        pending.code = code
        pending.exchange = { key, signature: this.sign(JSON.stringify(['modmind-link-login-exchange-v1', pending.flowId,
          sha256(code), pending.redirectUri, pending.challenge, key])) }
        await this.save({ ...this.secrets!, login: pending })
      }
      const result = (await this.wire<Tokens>('/login/requests/' + pending.flowId + '/exchange', { method: 'POST',
        key: pending.exchange.key, body: { code, redirectUri: pending.redirectUri, codeVerifier: pending.verifier, signature: pending.exchange.signature } })).data
      const tokens = this.checkTokens(result)
      if (pending.expectedUsername && tokens.username !== pending.expectedUsername) {
        const key = linkKey()
        await this.wire('/tokens/logout', { method: 'POST', key, body: {
          signature: this.sign(JSON.stringify(['modmind-link-logout-v1', tokens.deviceId, key]))
        } }, tokens.accessToken).catch(() => undefined)
        await this.save({ privateKey: this.secrets!.privateKey, publicKey: this.secrets!.publicKey })
        throw new LinkError('ACCOUNT_MISMATCH', '请使用与模型账号相同的官网账号连接云服务')
      }
      ++this.epoch
      this.profileCheckedAt = 0
      await this.save({ ...this.secrets!, tokens, login: undefined, enrollment: undefined, refresh: undefined })
    })
  }

  async syncRemoteControl(): Promise<boolean> {
    const local = this.identity?.deviceId
    const devices = await this.list<Tokens & { id?: string }>('/devices', 'devices')
    const device = devices.find(item => (item.deviceId ?? item.id) === local)
    if (!device || typeof device.remoteControlAllowed !== 'boolean') throw new LinkError('INVALID_RESPONSE', '电脑远程操作许可读取失败')
    await this.serialize(() => {
      if (this.identity?.deviceId !== local) throw new LinkError('DEVICE_CHANGED', '云服务账号已切换')
      return this.save({ ...this.secrets!, tokens: { ...this.secrets!.tokens!, remoteControlAllowed: device.remoteControlAllowed } })
    })
    return device.remoteControlAllowed
  }

  async setRemoteControl(allowed: boolean): Promise<void> {
    const identity = this.identity
    if (!identity) throw new LinkError('NOT_ENROLLED', '请先连接云服务')
    const key = linkKey()
    await this.request('/devices/self/remote-control', { method: 'POST', key, body: { allowed,
      signature: this.sign(JSON.stringify(['modmind-link-remote-control-v1', identity.deviceId, allowed, key])) } })
    await this.serialize(() => {
      if (this.identity?.deviceId !== identity.deviceId) throw new LinkError('DEVICE_CHANGED', '云服务账号已切换')
      return this.save({ ...this.secrets!, tokens: { ...this.secrets!.tokens!, remoteControlAllowed: allowed } })
    })
  }

  async logout(revoked = false): Promise<void> {
    ++this.epoch
    this.profileCheckedAt = 0
    await this.serialize(async () => undefined)
    if (this.identity && !revoked) {
      const key = linkKey()
      await this.request('/tokens/logout', { method: 'POST', key, body: {
        signature: this.sign(JSON.stringify(['modmind-link-logout-v1', this.identity.deviceId, key]))
      } }).catch(() => undefined)
    }
    await this.serialize(async () => {
      if (this.secrets) await this.save({ privateKey: this.secrets.privateKey, publicKey: this.secrets.publicKey, revoked })
    })
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.lane.then(operation)
    this.lane = next.catch(() => undefined)
    return next
  }

  async initialize(): Promise<void> {
    await this.serialize(async () => {
      if (this.secrets) return
      try {
        const value = JSON.parse(this.seal.decrypt(await fs.readFile(this.file))) as DeviceSecrets
        if (!value.privateKey || !value.publicKey) throw new Error('登记记录缺少设备密钥')
        this.secrets = value
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    })
  }

  private async save(value: DeviceSecrets): Promise<void> {
    await writeLinkFile(this.file, this.seal.encrypt(JSON.stringify(value)))
    this.secrets = value
  }

  private async wire<T>(route: string, options: RequestOptions = {}, credential?: string, community = false): Promise<{ status: number; data: T }> {
    if (!route.startsWith('/') || route.includes('\\') || route.includes('#')) throw new Error('联动请求地址无效')
    const method = options.method ?? 'GET'
    const body = options.body === undefined ? undefined : JSON.stringify(options.body)
    const shortInvite = method === 'POST' && /^\/collaboration\/projects\/[a-f0-9]{32}\/short-invitations$/.test(route)
    const maxBytes = community ? 128 * 1024 : shortInvite ? 36 * 1024 : LINK_REQUEST_BYTES
    if (body !== undefined && Buffer.byteLength(body) > maxBytes) throw new LinkError('PAYLOAD_TOO_LARGE', '请求超出大小限制')
    const headers: Record<string, string> = { accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (method !== 'GET') headers['Idempotency-Key'] = options.key ?? linkKey()
    if (credential) headers.Authorization = 'Bearer ' + credential
    const frames = options.onUploadFrame
    if (frames && (community || method !== 'POST' || !/^\/collaboration\/projects\/[a-f0-9]{32}\/upload-session$/.test(route))) throw new LinkError('INVALID_INPUT', '上传会话地址无效')
    if (frames) headers.accept = 'application/x-ndjson'
    const timeout = AbortSignal.timeout(frames ? 15 * 60_000 : 12_000)
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout
    let response: Response
    let result: unknown
    try {
      response = await this.fetcher(this.origin + (community ? '/api/community/v1' : '/api/link/v1') + (community && route === '/' ? '' : route), { method, headers, body, signal, redirect: 'error', cache: 'no-store' })
      result = frames && response.ok && response.headers.get('content-type')?.split(';')[0] === 'application/x-ndjson'
        ? await readUploadFrames(response, frames) : await readResponse(response)
    } catch (error) {
      options.signal?.throwIfAborted()
      if (isLinkError(error)) throw error
      throw new LinkError('NETWORK', '联动服务暂时无法连接', true)
    }
    const envelope = result as { success?: boolean; data?: T; code?: string; message?: string; requestId?: unknown; error?: { code?: string; message?: string; retryable?: boolean; details?: Record<string, unknown> } } | undefined
    if (response.status === 202 && route.startsWith('/enrollments/')) return { status: 202, data: envelope?.data as T }
    if (response.ok && envelope?.success === true) return { status: response.status, data: envelope.data as T }
    const delay = response.headers.get('retry-after')
    const retryAfter = delay ? (/^\d+$/.test(delay) ? Number(delay) * 1000 : Date.parse(delay) - Date.now()) : 0
    const failure = community ? { code: envelope?.code ?? envelope?.error?.code, message: envelope?.message ?? envelope?.error?.message } : envelope?.error
    const requestId = [response.headers.get('x-request-id'), envelope?.requestId].find((value): value is string =>
      typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value))
    const retryable = envelope?.error?.retryable
    throw new LinkError(failure?.code ?? 'HTTP_' + response.status,
      typeof failure?.message === 'string' ? failure.message.slice(0, 300) : '请求失败（' + response.status + '）',
      typeof retryable === 'boolean' ? retryable : response.status === 429 || response.status >= 500,
      Number.isFinite(retryAfter) ? Math.max(0, retryAfter) : 0, undefined,
      envelope?.error?.details && typeof envelope.error.details === 'object' && !Array.isArray(envelope.error.details) ? envelope.error.details : undefined,
      response.status, requestId)
  }

  async policy(signal?: AbortSignal): Promise<LinkPolicy> {
    return (await this.wire<LinkPolicy>('/policy', { signal })).data
  }

  async startEnrollment(name: string): Promise<string> {
    return this.serialize(async () => {
      if (this.secrets?.tokens) throw new LinkError('ALREADY_ENROLLED', '请先断开本机设备，再登记其他账号')
      if (this.secrets?.enrollment) {
        const current = this.secrets.enrollment.value
        if (current.expiresAt && Date.parse(current.expiresAt) > Date.now()) return this.verificationUrl(current.verificationUri)
      }
      if (!this.secrets) {
        const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        await this.save({
          privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
          publicKey: keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url')
        })
      }
      const request = this.secrets!.enrollmentStart ?? { name: name.slice(0, 80), key: linkKey() }
      if (!this.secrets!.enrollmentStart) await this.save({ ...this.secrets!, enrollmentStart: request })
      const result = (await this.wire<Enrollment & { enrollmentId?: string }>('/enrollments', {
        method: 'POST', key: request.key, body: { name: request.name, platform: 'desktop', publicKey: this.secrets!.publicKey }
      })).data
      const value = { ...result, id: result?.enrollmentId ?? result?.id }
      if (!linkId(value?.id) || typeof value.signingInput !== 'string' || typeof value.userCode !== 'string') throw new LinkError('INVALID_RESPONSE', '登记信息不完整')
      const url = this.verificationUrl(value.verificationUri)
      await this.save({ ...this.secrets!, enrollmentStart: undefined, enrollment: { value, request: { key: linkKey(), signature: this.sign(value.signingInput) } } })
      return url
    })
  }

  private verificationUrl(input: string): string {
    const url = new URL(input, this.origin)
    if (url.origin !== this.origin || url.username || url.password || url.pathname !== '/auth/link') {
      throw new LinkError('INVALID_RESPONSE', '设备登记确认地址无效')
    }
    return url.href
  }

  async exchangeEnrollment(signal?: AbortSignal): Promise<void> {
    await this.serialize(async () => {
      const secrets = this.secrets
      const pending = secrets?.enrollment
      if (!secrets || !pending) return
      if (pending.value.expiresAt && Date.parse(pending.value.expiresAt) <= Date.now()) {
        await this.save({ ...secrets, enrollment: undefined })
        throw new LinkError('ENROLLMENT_EXPIRED', '登记码已到期，请重新登记')
      }
      try {
        const result = await this.wire<Tokens>('/enrollments/' + pending.value.id + '/exchange', {
          method: 'POST', body: { signature: pending.request.signature }, key: pending.request.key, signal
        })
        if (result.status !== 202) await this.save({ ...secrets, enrollment: undefined, tokens: this.checkTokens(result.data) })
      } catch (error) {
        if (error instanceof LinkError && /EXPIRED|REVOKED|NOT_FOUND|DENIED/.test(error.code)) {
          await this.save({ ...secrets, enrollment: undefined })
        }
        throw error
      }
    })
  }

  private checkTokens(value: Tokens): Tokens {
    if (!linkId(value?.deviceId) || typeof value.accountId !== 'string' || !value.accountId ||
        typeof value.accessToken !== 'string' || !value.accessToken || typeof value.refreshToken !== 'string' || !value.refreshToken ||
        !Number.isFinite(Date.parse(value.accessExpiresAt)) || !Number.isFinite(Date.parse(value.refreshExpiresAt))) {
      throw new LinkError('INVALID_RESPONSE', '设备令牌响应不完整')
    }
    // The exchange contract declares status:"authorized". A token-shaped payload under any
    // other status is not an authorization, so it must not replace the device identity.
    if (value.status !== undefined && value.status !== 'authorized') {
      throw new LinkError('INVALID_RESPONSE', '登录授权状态异常，请重新连接')
    }
    const { status: _status, ...tokens } = value
    return { ...tokens, ...accountAppearance(value, this.origin) }
  }

  private sign(input: string): string {
    if (!this.secrets || Buffer.byteLength(input) > LINK_REQUEST_BYTES) throw new LinkError('INVALID_CHALLENGE', '设备签名挑战无效')
    return sign('sha256', Buffer.from(input), this.secrets.privateKey).toString('base64url')
  }

  private async accessToken(rejected?: string): Promise<string> {
    return this.serialize(async () => {
      const secrets = this.secrets
      const tokens = secrets?.tokens
      if (!secrets || !tokens) throw new LinkError('NOT_ENROLLED', '请先登记这台电脑')
      if (!secrets.refresh && rejected !== tokens.accessToken && Date.parse(tokens.accessExpiresAt) > Date.now() + 30_000) return tokens.accessToken
      if (Date.parse(tokens.refreshExpiresAt) <= Date.now()) throw new LinkError('DEVICE_EXPIRED', '设备授权已到期，请重新登记')
      let request = secrets.refresh
      if (!request) {
        const key = linkKey()
        request = { key, signature: this.sign(JSON.stringify(['modmind-link-refresh-v1', tokens.deviceId, sha256(tokens.refreshToken), key])) }
        await this.save({ ...secrets, refresh: request })
      }
      const result = await this.wire<Tokens>('/tokens/refresh', {
        method: 'POST', body: { signature: request.signature }, key: request.key
      }, tokens.refreshToken)
      const next = this.checkTokens({ ...tokens, ...result.data, ...accountAppearance(result.data, this.origin) })
      if (tokens.accountId !== next.accountId || tokens.deviceId !== next.deviceId) throw new LinkError('DEVICE_CHANGED', '服务端返回的设备身份已改变')
      await this.save({ ...secrets, tokens: next, refresh: undefined })
      this.profileCheckedAt = 0
      return next.accessToken
    })
  }

  async communityRequest<T>(route: string, options: RequestOptions = {}): Promise<T> {
    if (!/^\/(?:terms|uploads|works(?:\/[A-Za-z0-9_-]{1,128}(?:\/(?:download|versions))?)?)?(?:\?[^#\\]*)?$/.test(route)) throw new LinkError('INVALID_ROUTE', '社区请求地址无效')
    return this.guardAuthentication(() => this.authenticatedRequest<T>(route, options, true))
  }

  async request<T>(route: string, options: RequestOptions = {}): Promise<T> {
    return this.guardAuthentication(() => this.authenticatedRequest<T>(route, options))
  }

  private async guardAuthentication<T>(request: () => Promise<T>): Promise<T> {
    const epoch = this.epoch
    try { return await request() }
    catch (error) {
      if (error instanceof LinkError && error.code === 'DEVICE_REVOKED') await this.serialize(async () => {
        if (epoch !== this.epoch || !this.secrets) return
        ++this.epoch
        this.profileCheckedAt = 0
        await this.save({ privateKey: this.secrets.privateKey, publicKey: this.secrets.publicKey, revoked: true })
      })
      throw error
    }
  }

  private async authenticatedRequest<T>(route: string, options: RequestOptions = {}, community = false): Promise<T> {
    const epoch = this.epoch
    const request = options.method && options.method !== 'GET' && !options.key ? { ...options, key: linkKey() } : options
    const assertIdentity = () => {
      if (epoch !== this.epoch) throw new LinkError('DEVICE_CHANGED', '本机设备身份已改变')
      request.signal?.throwIfAborted()
    }
    assertIdentity()
    const token = await this.accessToken()
    assertIdentity()
    try {
      const result = await this.wire<T>(route, request, token, community)
      assertIdentity()
      return result.data
    } catch (error) {
      if (!(error instanceof LinkError) || !['HTTP_401', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'ACCESS_TOKEN_EXPIRED', 'INVALID_ACCESS_TOKEN'].includes(error.code)) throw error
      assertIdentity()
      const replacement = await this.accessToken(token)
      assertIdentity()
      const result = await this.wire<T>(route, request, replacement, community)
      assertIdentity()
      return result.data
    }
  }

  async list<T>(route: string, collection: string, signal?: AbortSignal): Promise<T[]> {
    const items: T[] = []
    let cursor: string | undefined
    for (let page = 0; page < 5; page++) {
      const separator = route.includes('?') ? '&' : '?'
      const query = cursor ? separator + 'cursor=' + encodeURIComponent(cursor) : ''
      const next = linkPage<T>(await this.request(route + query, { signal }), collection)
      items.push(...next.items)
      if (!next.nextCursor) return items
      cursor = next.nextCursor
    }
    throw new LinkError('LIST_TOO_LARGE', '联动列表暂时无法完整读取')
  }

  async pair(target: LinkDevice, purpose: LinkPurpose, signal?: AbortSignal): Promise<void> {
    const identity = this.identity
    if (!identity || !linkId(target.id) || target.id === identity.deviceId || target.revokedAt || !target.publicKey) throw new LinkError('INVALID_DEVICE', '设备不可配对')
    const key = linkKey()
    const signingInput = JSON.stringify(['modmind-link-pair-create-v1', identity.deviceId, target.id, sha256(this.secrets!.publicKey), sha256(target.publicKey), purpose, key])
    await this.request('/pairings', { method: 'POST', key, signal, body: { sourceDeviceId: identity.deviceId, targetDeviceId: target.id, purpose, signature: this.sign(signingInput) } })
  }

  async confirm(pairing: LinkPairing, signal?: AbortSignal): Promise<void> {
    if (!linkId(pairing.id) || !this.identity || pairing.targetDeviceId !== this.identity.deviceId) {
      throw new LinkError('INVALID_PAIRING', '配对邀请已失效')
    }
    const route = '/pairings/' + pairing.id
    const invitation = pairing.signingInput ? pairing : linkPairing(await this.request(route, { signal }))
    if (!invitation || invitation.id !== pairing.id || invitation.purpose !== pairing.purpose ||
        invitation.sourceDeviceId !== pairing.sourceDeviceId || invitation.targetDeviceId !== this.identity?.deviceId) {
      throw new LinkError('INVALID_PAIRING', '配对邀请已失效')
    }
    if (invitation.status === 'confirmed') return
    if (!invitation.signingInput) throw new LinkError('INVALID_PAIRING', '配对邀请已失效')
    await this.request(route + '/confirm', { method: 'POST', body: { signature: this.sign(invitation.signingInput) }, signal })
  }

  handoffKey(peer: LinkDevice, session: { id: string; sourceDeviceId: string; targetDeviceId: string; projectId: string }): Buffer {
    const local = this.identity?.deviceId
    if (!this.secrets || !local || (session.sourceDeviceId !== local && session.targetDeviceId !== local) ||
        (session.sourceDeviceId === local ? session.targetDeviceId : session.sourceDeviceId) !== peer.id || peer.revokedAt) {
      throw new LinkError('INVALID_DEVICE', '交接设备身份无效')
    }
    const publicKey = createPublicKey({ key: Buffer.from(peer.publicKey, 'base64url'), format: 'der', type: 'spki' })
    if (publicKey.asymmetricKeyType !== 'ec' || publicKey.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
      throw new LinkError('INVALID_DEVICE', '设备公钥格式无效')
    }
    const secret = diffieHellman({ publicKey, privateKey: createPrivateKey(this.secrets.privateKey) })
    const info = JSON.stringify(['modmind-link-handoff-v1', session.sourceDeviceId, session.targetDeviceId, session.projectId])
    try { return Buffer.from(hkdfSync('sha256', secret, Buffer.from(session.id), Buffer.from(info), 32)) }
    finally { secret.fill(0) }
  }

  async disconnect(): Promise<void> {
    await this.logout()
  }
}
