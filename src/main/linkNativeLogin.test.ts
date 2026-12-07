import { createHash, createPublicKey, verify } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LinkApi } from './linkApi'
import { LINK_APP_REDIRECT, LinkNativeLogin } from './linkNativeLogin'

const folders: string[] = []
afterEach(async () => { await Promise.all(folders.splice(0).map(folder => fs.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 60 }))) })
const seal = { encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() }
it.each([
  { status: 503, declared: false, header: 'req-server', body: 'req-envelope', expected: false, delay: null, id: 'req-server' },
  { status: 503, declared: undefined, header: null, body: 'req-envelope', expected: true, delay: null, id: 'req-envelope' },
  { status: 429, declared: true, header: null, body: undefined, expected: true, delay: '5', id: undefined }
])('uses the service retry decision and keeps the request ID for HTTP $status', async ({ status, declared, header, body, expected, delay, id }) => {
  const headers = new Headers()
  if (header) headers.set('X-Request-Id', header)
  if (delay) headers.set('Retry-After', delay)
  const api = new LinkApi('https://example.test', 'unused', seal, async () => Response.json(
    { success: false, requestId: body, error: { code: 'LINK_REJECTED', message: 'Rejected', retryable: declared } }, { status, headers }))
  await expect(api.policy()).rejects.toMatchObject({
    code: 'LINK_REJECTED', status, requestId: id, retryable: expected, retryAfterMs: delay ? 5000 : 0
  })
})

async function fixture() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-login-')); folders.push(folder)
  const file = path.join(folder, 'device.sealed')
  const calls: { route: string; key?: string; body: any }[] = []
  const starts: any[] = []
  const flows: string[] = []
  let dropped = false, dropExchange = false
  const tokens = { deviceId: 'existing-device', accountId: 'existing-account', username: 'sample', remoteControlAllowed: false,
    accessToken: 'access', refreshToken: 'refresh', accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), refreshExpiresAt: new Date(Date.now() + 86400_000).toISOString() }
  const fetcher: typeof fetch = async (input, init) => {
    const route = new URL(String(input)).pathname.replace('/api/link/v1', '')
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    const key = (init?.headers as Record<string, string>)?.['Idempotency-Key']
    calls.push({ route, body, key })
    let data: unknown = {}
    if (route === '/login/requests') {
      starts.push(body)
      data = { flowId: 'login-flow', authorizationUri: 'https://example.test/auth/link?flow=login-flow', expiresAt: new Date(Date.now() + 600_000).toISOString() }
      flows.push((data as { expiresAt: string }).expiresAt)
    } else if (route.endsWith('/exchange')) {
      const start = starts.at(-1)
      expect(createHash('sha256').update(body.codeVerifier).digest('base64url')).toBe(start.codeChallenge)
      const signed = JSON.stringify(['modmind-link-login-exchange-v1', 'login-flow', createHash('sha256').update(body.code).digest('hex'), start.redirectUri, start.codeChallenge, key])
      expect(verify('sha256', Buffer.from(signed), createPublicKey({ key: Buffer.from(start.publicKey, 'base64url'), format: 'der', type: 'spki' }), Buffer.from(body.signature, 'base64url'))).toBe(true)
      if (dropExchange && !dropped) { dropped = true; throw new Error('response lost after server commit') }
      data = tokens
    } else if (route === '/devices') data = { devices: [tokens] }
    return new Response(JSON.stringify({ success: true, data }), { status: 200 })
  }
  const api = new LinkApi('https://example.test', file, seal, fetcher)
  await api.initialize()
  const callback = () => starts.at(-1).redirectUri + '?' + new URLSearchParams({ code: 'sample-code-0123456789', state: starts.at(-1).state, flow: 'login-flow' })
  return { api, file, starts, flows, calls, callback, tokens, fetcher, drop: () => { dropExchange = true } }
}

describe('native device login migration', () => {
  it('reads exact wallet amounts only for the matching signed-in account', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    const account = { username: 'sample', id: f.tokens.accountId, balanceCents: '9007199254740993123' as unknown }
    const request = vi.fn(async () => Response.json({ success: true, data: { account } }))
    const api = new LinkApi('https://example.test', f.file, seal, request)
    expect(await api.accountBalanceCents('other')).toBeNull()
    expect(request).not.toHaveBeenCalled()
    expect(await api.accountBalanceCents('sample')).toBe('9007199254740993123')
    account.balanceCents = 0
    expect(await api.accountBalanceCents('sample')).toBe('0')
    account.balanceCents = Number.MAX_SAFE_INTEGER + 1
    await expect(api.accountBalanceCents('sample')).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    account.id = 'another-account'
    expect(await api.accountBalanceCents('sample')).toBeNull()
  })

  it('projects only public account fields, coalesces profile loads and clears revoked Helper frames', async () => {
    const f = await fixture()
    Object.assign(f.tokens, { avatarUrl: '/avatars/sample.webp', avatarFrameUrl: '/frames/helper.png', helperExpiresAt: new Date(Date.now() + 60_000).toISOString() })
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    expect(f.api.profile).toMatchObject({ accountId: f.tokens.accountId, username: 'sample', avatarUrl: 'https://example.test/avatars/sample.webp', avatarFrameUrl: 'https://example.test/frames/helper.png' })
    expect(JSON.stringify(f.api.profile)).not.toMatch(/accessToken|refreshToken|signature|privateKey/)
    let requests = 0
    const api = new LinkApi('https://example.test', f.file, seal, async () => {
      requests++
      return new Response(JSON.stringify({ success: true, data: { account: { id: f.tokens.accountId, username: 'sample', avatarUrl: '/avatars/new.webp' } } }))
    })
    await api.initialize()
    const profiles = await Promise.all([api.accountProfile(), api.accountProfile()])
    expect(requests).toBe(1)
    expect(profiles[0]).toEqual(profiles[1])
    expect(profiles[0]).toMatchObject({ avatarUrl: 'https://example.test/avatars/new.webp', avatarFrameUrl: null, helperExpiresAt: null })
    await api.accountProfile(); expect(requests).toBe(1)
    await api.accountProfile(true); expect(requests).toBe(2)
    await api.logout(); expect(api.profile).toBeNull()
  })
  it('clears a revoked native identity even when only the account profile is being queried', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    let requests = 0
    const api = new LinkApi('https://example.test', f.file, seal, async () => {
      requests++
      return new Response(JSON.stringify({ success: false, error: { code: 'DEVICE_REVOKED', message: '设备已撤销' } }), { status: 401 })
    })
    await expect(api.accountProfile()).rejects.toMatchObject({ code: 'DEVICE_REVOKED' })
    expect(api.identity).toBeUndefined(); expect(api.profile).toBeNull()
    expect(await api.accountProfile()).toBeNull(); expect(requests).toBe(1)
  })
  it('takes the refreshed token avatar and removes a previous Helper frame', async () => {
    const f = await fixture()
    Object.assign(f.tokens, { avatarUrl: '/old.webp', avatarFrameUrl: '/helper.png', helperExpiresAt: new Date(Date.now() + 60_000).toISOString(), accessExpiresAt: new Date(0).toISOString() })
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    const api = new LinkApi('https://example.test', f.file, seal, async (input, init) => {
      const refresh = String(input).endsWith('/tokens/refresh')
      expect(new Headers(init?.headers).get('Authorization')).toBe(refresh ? 'Bearer refresh' : 'Bearer next-access')
      return new Response(JSON.stringify({ success: true, data: refresh ? { ...f.tokens, accessToken: 'next-access', accessExpiresAt: new Date(Date.now() + 900_000).toISOString(), avatarUrl: '/new.webp', avatarFrameUrl: null, helperExpiresAt: null } : {} }))
    })
    await api.initialize(); await api.request('/devices')
    expect(api.profile).toMatchObject({ avatarUrl: 'https://example.test/new.webp', avatarFrameUrl: null, helperExpiresAt: null })
  })
  it('rejects another account profile without replacing the active account image', async () => {
    const f = await fixture()
    Object.assign(f.tokens, { avatarUrl: '/mine.webp' })
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    const api = new LinkApi('https://example.test', f.file, seal, async () => new Response(JSON.stringify({ success: true, data: { accountId: 'another-account', username: 'other', avatarUrl: '/other.webp' } })))
    await expect(api.accountProfile()).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(api.profile).toMatchObject({ accountId: f.tokens.accountId, username: 'sample', avatarUrl: 'https://example.test/mine.webp' })
  })
  it('keeps a newly authorized identity when an older request returns a delayed revocation', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    let complete: ((value: Response) => void) | undefined
    const api = new LinkApi('https://example.test', f.file, seal, (input, init) => String(input).endsWith('/delayed')
      ? new Promise<Response>(resolve => { complete = resolve }) : f.fetcher(input, init))
    await api.initialize()
    const old = api.request('/delayed').catch(error => error)
    await vi.waitFor(() => expect(complete).toBeDefined())
    await api.startNativeLogin('电脑', 'http://127.0.0.1:29124/link/callback', 'sample'); await api.exchangeNativeLogin(f.callback())
    complete!(new Response(JSON.stringify({ success: false, error: { code: 'DEVICE_REVOKED', message: '旧设备已撤销' } }), { status: 401 }))
    expect(await old).toMatchObject({ code: 'DEVICE_REVOKED' })
    expect(api.identity).toEqual({ deviceId: f.tokens.deviceId, accountId: f.tokens.accountId })
  })
  it('reuses device login for community requests and parses the separate error envelope with a single refresh', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑','http://127.0.0.1:29123/link/callback','sample')
    await f.api.exchangeNativeLogin(f.callback())
    let requests = 0
    const api = new LinkApi('https://example.test', f.file, seal, async (input, init) => {
      const url = new URL(String(input))
      if (!url.pathname.startsWith('/api/community/v1')) return f.fetcher(input,init)
      expect(url.origin).toBe('https://example.test')
      expect(init?.redirect).toBe('error')
      expect((init?.headers as Record<string,string>).Authorization).toBe('Bearer access')
      if (++requests === 1) return new Response(JSON.stringify({success:false,code:'ACCESS_TOKEN_EXPIRED',message:'过期'}),{status:401})
      if (url.pathname.endsWith('/works')) return new Response(JSON.stringify({success:false,code:'TERMS_REQUIRED',message:'请阅读社区协议'}),{status:403})
      if (url.pathname.endsWith('/download')) return new Response(JSON.stringify({success:false,error:{code:'CHECKSUM_UNAVAILABLE',message:'文件校验信息尚未就绪'}}),{status:409})
      expect(url.pathname).toBe('/api/community/v1')
      return new Response(JSON.stringify({success:true,data:{protocolVersion:1}}))
    })
    await api.initialize()
    expect(await api.communityRequest('/')).toEqual({protocolVersion:1})
    expect(requests).toBe(2)
    await expect(api.communityRequest('/works')).rejects.toMatchObject({code:'TERMS_REQUIRED',message:'请阅读社区协议'})
    await expect(api.communityRequest('/works/work-1/download?versionId=version-1')).rejects.toMatchObject({status:409,code:'CHECKSUM_UNAVAILABLE',message:'文件校验信息尚未就绪'})
    await expect(api.communityRequest('/../tokens')).rejects.toMatchObject({code:'INVALID_ROUTE'})
  })
  it('checks PKCE, state and signature; keeps the same installation key after logout', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample')
    await expect(f.api.exchangeNativeLogin(f.callback().replace('state=', 'state=wrong'))).rejects.toMatchObject({ code: 'LOGIN_PROOF_INVALID' })
    expect(f.calls.filter(c => c.route.endsWith('/exchange'))).toHaveLength(0)
    await f.api.exchangeNativeLogin(f.callback())
    expect(f.api.identity).toEqual({ deviceId: 'existing-device', accountId: 'existing-account' })
    const original = JSON.parse(await fs.readFile(f.file, 'utf8'))
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29124/link/callback', 'sample')
    expect(f.api.identity?.deviceId).toBe('existing-device')
    expect(f.starts.at(-1).publicKey).toBe(original.publicKey)
    await f.api.exchangeNativeLogin(f.callback())
    await f.api.logout()
    expect(f.api.identity).toBeUndefined()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample')
    expect(f.starts.at(-1).publicKey).toBe(original.publicKey)
    expect(JSON.parse(await fs.readFile(f.file, 'utf8')).privateKey).toBe(original.privateKey)
  })

  it('replays the exact exchange after a lost response and a process restart', async () => {
    const f = await fixture(); f.drop()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample')
    await expect(f.api.exchangeNativeLogin(f.callback())).rejects.toMatchObject({ code: 'NETWORK' })
    const restarted = new LinkApi('https://example.test', f.file, seal, f.fetcher); await restarted.initialize()
    await restarted.exchangeNativeLogin(f.callback())
    const exchanges = f.calls.filter(c => c.route.endsWith('/exchange'))
    expect(exchanges[0]).toEqual(exchanges[1])
    expect(restarted.identity?.deviceId).toBe('existing-device')
  })

  it('retains an enrolled account on initialization and signs explicit remote permission changes', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample'); await f.api.exchangeNativeLogin(f.callback())
    const restarted = new LinkApi('https://example.test', f.file, seal, f.fetcher); await restarted.initialize()
    expect(restarted.identity).toEqual(f.api.identity)
    expect(await restarted.syncRemoteControl()).toBe(false)
    await restarted.setRemoteControl(true)
    expect(restarted.remoteControlAllowed).toBe(true)
    expect(f.calls.at(-1)?.route).toBe('/devices/self/remote-control')
    expect(f.calls.at(-1)?.body.allowed).toBe(true)
  })

  it('accepts a real loopback callback and closes the temporary listener', async () => {
    const f = await fixture()
    let completed = false
    const listener = new LinkNativeLogin(f.api, async error => { expect(error).toBeUndefined(); completed = true })
    try {
      await listener.start('电脑', async () => undefined, 'sample')
      const response = await fetch(f.callback())
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.text()).toContain('已连接云服务')
      expect(completed).toBe(true)
    } finally { listener.close() }
  })

  it('accepts only the exact application-scheme callback and completes the pending flow', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', LINK_APP_REDIRECT, 'sample')
    const appCallback = LINK_APP_REDIRECT + '?' + new URLSearchParams({ code: 'sample-code-0123456789', state: f.starts.at(-1).state, flow: 'login-flow' })
    expect(LinkNativeLogin.matchesCallback(appCallback)).toBe(true)
    expect(LinkNativeLogin.matchesCallback(appCallback.replace('/link/callback', '/other'))).toBe(false)
    expect(LinkNativeLogin.matchesCallback(appCallback.replace('top.ether-studio.modmind:', 'https:'))).toBe(false)
    expect(LinkNativeLogin.matchesCallback('top.ether-studio.modmind://link/callback?code=x')).toBe(false)
    expect(LinkNativeLogin.matchesCallback('mcdev://sync?code=K7M3QX')).toBe(false)
    const changes: (Error | undefined)[] = []
    const listener = new LinkNativeLogin(f.api, async error => { changes.push(error) })
    await listener.submitCallback('top.ether-studio.modmind:/link/callback?state=wrong&code=1234567890abcdef')
    expect(changes).toEqual([expect.objectContaining({ code: 'LOGIN_PROOF_INVALID' })])
    expect(f.calls.filter(c => c.route.endsWith('/exchange'))).toHaveLength(0)
    await listener.submitCallback(appCallback)
    expect(changes.at(-1)).toBeUndefined()
    expect(f.api.identity).toEqual({ deviceId: f.tokens.deviceId, accountId: f.tokens.accountId })
    listener.close()
  })

  it('bounds the callback wait by the server-declared flow expiry', async () => {
    const f = await fixture()
    const listener = new LinkNativeLogin(f.api, async () => undefined)
    await listener.start('电脑', async () => undefined, 'sample')
    expect(f.api.loginExpiresAt).toBe(f.flows.at(-1))
    expect(Date.parse(f.api.loginExpiresAt!)).toBeGreaterThan(Date.now())
    listener.close()
  })

  it('rejects a token payload that is not an authorized exchange', async () => {
    const f = await fixture()
    const api = new LinkApi('https://example.test', f.file, seal, async (input, init) => {
      if (String(input).endsWith('/exchange')) return new Response(JSON.stringify({ success: true, data: { ...f.tokens, status: 'pending' } }))
      return f.fetcher(input, init)
    })
    await api.initialize()
    await api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample')
    await expect(api.exchangeNativeLogin(f.callback())).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
    expect(api.identity).toBeUndefined()
  })

  it('clears a wrong-account grant and rotates a revoked key only on a new user login', async () => {
    const f = await fixture()
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'other')
    await expect(f.api.exchangeNativeLogin(f.callback())).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' })
    expect(f.api.identity).toBeUndefined()
    const key = f.starts[0].publicKey
    await f.api.logout(true)
    await f.api.initialize()
    expect(JSON.parse(await fs.readFile(f.file, 'utf8')).publicKey).toBe(key)
    await f.api.startNativeLogin('电脑', 'http://127.0.0.1:29123/link/callback', 'sample')
    expect(f.starts.at(-1).publicKey).not.toBe(key)
  })
})
