import { createServer, type Server } from 'node:http'
import net from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Agent, buildConnector, errors, fetch as undiciFetch, FormData as UndiciFormData } from 'undici'
import { fetchJsonWithRetry, fetchTextWithRetry, getNetworkProxyUrl, postJsonWithRetry, proxyDispatcher, setNetworkProxy, retryAfterDelay, networkFetch, retryImageConnection } from './networkRequest'

let server: Server
const hitCounts = new Map<string, number>()
let port = 0
let onRateLimitResponse: (() => void) | undefined

beforeAll(async () => {
  server = createServer((req, res) => {
    const key = `${req.method} ${req.url}`
    const hits = (hitCounts.get(key) ?? 0) + 1
    hitCounts.set(key, hits)

    if (req.url?.startsWith('/redirect-')) {
      res.writeHead(Number(req.url.slice('/redirect-'.length)), { location: '/echo' }); res.end(); return
    }

    if (req.url === '/missing') { res.writeHead(404); res.end('missing'); return }
    if (req.url === '/portal' || req.url === '/temporary-portal' && hits === 1) {
      res.writeHead(200, { 'Content-Type': 'text/html' }); res.end('<html>Sign in</html>'); return
    }
    if (req.url === '/temporary-portal') { res.end('{"ok":true}'); return }
    if (req.url === '/rate-limit') {
      res.writeHead(429)
      res.end('slow down', () => onRateLimitResponse?.())
      return
    }

    if (req.url === '/flaky' && req.method === 'GET' && hits === 1) {
      res.writeHead(502)
      res.end('bad gateway')
      return
    }

    if (req.method === 'POST') {
      let body = ''
      req.on('data', (chunk: Buffer) => { body += chunk.toString('utf8') })
      req.on('end', () => {
        if (req.url === '/multipart') {
          res.writeHead(200, { 'content-type': req.headers['content-type']! })
          res.end(body)
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ echoed: body ? JSON.parse(body) : null }))
      })
      return
    }

    res.writeHead(200)
    res.end(`fine for ${req.url}`)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

describe('networkRequest helpers', () => {
  it.each(['json', 'multipart'])('recovers a timed-out handshake with one received %s POST', async format => {
    let connections = 0
    const connect = buildConnector({})
    const agent = new Agent({ connect(options, callback) {
      connections++
      if (connections === 1) return callback(new errors.ConnectTimeoutError(), null)
      connect(options, callback)
    } })
    const endpoint = format === 'multipart' ? '/multipart' : '/echo'
    const previous = hitCounts.get('POST ' + endpoint) ?? 0
    const form = new UndiciFormData()
    form.append('image', new Blob(['reference']), 'sample.png')
    try {
      const response = await undiciFetch(`http://127.0.0.1:${port}${endpoint}`, {
        method: 'POST', body: format === 'multipart' ? form : '{"prompt":"image"}',
        dispatcher: retryImageConnection(agent)
      })
      if (format === 'multipart') {
        const image = (await response.formData()).get('image')
        expect(image && typeof image !== 'string' && await image.text()).toBe('reference')
      } else expect(await response.json()).toEqual({ echoed: { prompt: 'image' } })
      expect(connections).toBe(2)
      expect(hitCounts.get('POST ' + endpoint)).toBe(previous + 1)
    } finally { await agent.close() }
  })

  it('stops after two timed-out connections and preserves the transport error', async () => {
    let connections = 0
    const agent = new Agent({ connect(_options, callback) {
      connections++
      callback(new errors.ConnectTimeoutError(), null)
    } })
    try {
      await expect(undiciFetch(`http://127.0.0.1:${port}/echo`, {
        method: 'POST', body: '{}', dispatcher: retryImageConnection(agent)
      })).rejects.toMatchObject({ cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })
      expect(connections).toBe(2)
    } finally { await agent.close() }
  })

  it('does not resubmit after a provider reads a POST then drops the connection or returns HTTP 503', async () => {
    const agent = new Agent()
    let received = 0
    const provider = createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        received++
        if (req.url === '/disconnect') req.socket.destroy()
        else { res.writeHead(503); res.end('busy') }
      })
    })
    await new Promise<void>(resolve => provider.listen(0, '127.0.0.1', resolve))
    const origin = `http://127.0.0.1:${(provider.address() as { port: number }).port}`
    const init = { method: 'POST', body: '{}', dispatcher: retryImageConnection(agent) }
    try {
      await expect(undiciFetch(origin + '/disconnect', init)).rejects.toThrow()
      const response = await undiciFetch(origin + '/busy', init)
      expect([response.status, await response.text()]).toEqual([503, 'busy'])
      expect(received).toBe(2)
    } finally {
      await agent.close()
      await new Promise<void>(resolve => provider.close(() => resolve()))
    }
  })

  it.each([['native', FormData], ['undici', UndiciFormData]] as const)('preserves %s multipart fields, repeated files and filenames', async (_name, Form) => {
    const body = new Form()
    body.append('prompt', '两张参考图')
    body.append('image[]', new Blob(['first'], { type: 'image/png' }), 'first.png')
    body.append('image[]', new Blob(['second'], { type: 'image/png' }), 'second.png')
    const response = await networkFetch(`http://127.0.0.1:${port}/multipart`, { method: 'POST', body: body as FormData })
    const result = await response.formData()
    expect(result.get('prompt')).toBe('两张参考图')
    const images = result.getAll('image[]') as File[]
    expect(images.map(image => [image.name, image.type])).toEqual([['first.png', 'image/png'], ['second.png', 'image/png']])
    expect(await Promise.all(images.map(image => image.text()))).toEqual(['first', 'second'])
  })
  it('preserves POST bodies for 307 redirects and switches to GET for 303', async () => {
    expect(await postJsonWithRetry<{ echoed: unknown }>(`http://127.0.0.1:${port}/redirect-307`, { probe: true })).toEqual({ echoed: { probe: true } })
    expect(await fetchTextWithRetry(`http://127.0.0.1:${port}/redirect-303`, { method: 'POST' }, '{"probe":true}')).toBe('fine for /echo')
  })
  it('honors Retry-After seconds and dates with a bounded wait', () => {
    expect(retryAfterDelay('2', 100)).toBe(2000)
    expect(retryAfterDelay('900', 100)).toBe(60000)
    expect(retryAfterDelay('Wed, 01 Jan 2025 00:00:02 GMT', 100, Date.parse('2025-01-01T00:00:00Z'))).toBe(2000)
    expect(retryAfterDelay('bad', 100)).toBe(100)
  })
  it('does not retry permanent errors', async () => {
    await expect(fetchTextWithRetry(`http://127.0.0.1:${port}/missing`)).rejects.toThrow('HTTP 404')
    expect(hitCounts.get('GET /missing')).toBe(1)
  })

  it('cancels during retry backoff without another request', async () => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    onRateLimitResponse = () => { timer = setTimeout(() => controller.abort(), 100) }
    try { await expect(fetchTextWithRetry(`http://127.0.0.1:${port}/rate-limit`, { signal: controller.signal })).rejects.toThrow() }
    finally { clearTimeout(timer); onRateLimitResponse = undefined }
    expect(hitCounts.get('GET /rate-limit')).toBe(1)
  })
  it('surfaces the last HTTP status after exhausting attempts', async () => {
    await expect(fetchTextWithRetry(`http://127.0.0.1:${port}/flaky`, { attempts: 1 })).rejects.toThrow(/HTTP 502/)
  })

  it('retries and succeeds on a later attempt', async () => {
    const text = await fetchTextWithRetry(`http://127.0.0.1:${port}/flaky`, { attempts: 3 })
    expect(text).toContain('/flaky')
    expect(hitCounts.get('GET /flaky')).toBeGreaterThanOrEqual(2)
  })

  it('does not retry when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(fetchTextWithRetry(`http://127.0.0.1:${port}/aborted`, { signal: controller.signal, attempts: 3 })).rejects.toThrow()
    expect(hitCounts.has('GET /aborted')).toBe(false)
  })

  it('round-trips a JSON POST body', async () => {
    const result = await postJsonWithRetry<{ echoed?: { probe?: boolean } }>(`http://127.0.0.1:${port}/echo`, { probe: true })
    expect(result.echoed?.probe).toBe(true)
  })
  it('retries a temporary portal page and explains a persistent one', async () => {
    await expect(fetchJsonWithRetry(`http://127.0.0.1:${port}/temporary-portal`, { attempts: 2 })).resolves.toEqual({ ok: true })
    expect(hitCounts.get('GET /temporary-portal')).toBe(2)
    await expect(fetchJsonWithRetry(`http://127.0.0.1:${port}/portal`, { attempts: 2 })).rejects.toThrow('校园网登录')
    expect(hitCounts.get('GET /portal')).toBe(2)
  })
})

describe('configured network proxy', () => {
  it('authenticates a proxy tunnel and releases its connection after reset', async () => {
    let authorization = ''
    const sockets = new Set<import('node:stream').Duplex>()
    const proxy = createServer()
    proxy.on('connect', (req, client, head) => {
      authorization = String(req.headers['proxy-authorization'] ?? '')
      const target = net.connect(port, '127.0.0.1', () => { client.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head.length) target.write(head); client.pipe(target); target.pipe(client) })
      sockets.add(client); sockets.add(target)
      client.on('error', () => target.destroy()); target.on('error', () => client.destroy())
      client.on('close', () => { sockets.delete(client); target.destroy() }); target.on('close', () => sockets.delete(target))
    })
    await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve))
    try {
      setNetworkProxy(`http://probe:secret@127.0.0.1:${(proxy.address() as net.AddressInfo).port}`)
      expect(await fetchTextWithRetry('http://proxy-test.invalid/echo', { attempts: 1 })).toContain('/echo')
      const response = await networkFetch('http://proxy-test.invalid/echo', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ streamingFetch: true }) })
      expect(await response.json()).toEqual({ echoed: { streamingFetch: true } })
      expect(authorization).toBe(`Basic ${Buffer.from('probe:secret').toString('base64')}`)
    } finally { setNetworkProxy(''); for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => proxy.close(() => resolve())) }
  })
  afterAll(() => {
    setNetworkProxy('')
  })

  it('activates a dispatcher for foreign hosts once configured', () => {
    expect(proxyDispatcher('https://api.curseforge.com/v1/games')).toBeUndefined()
    setNetworkProxy('http://127.0.0.1:7890')
    const dispatcher = proxyDispatcher('https://api.curseforge.com/v1/games')
    expect(dispatcher).toBeDefined()
    // Same cached instance while the configured URL stays unchanged.
    expect(proxyDispatcher('https://edge.forgecdn.net/files/1/1/mod.jar')).toBe(dispatcher)
  })

  it('keeps China-only hosts and loopback direct even with a proxy configured', () => {
    setNetworkProxy('http://127.0.0.1:7890')
    expect(proxyDispatcher('https://www.mcmod.cn/')).toBeUndefined()
    expect(proxyDispatcher('https://search.mcmod.cn/s')).toBeUndefined()
    expect(proxyDispatcher('https://gitee.com/api/v5/user')).toBeUndefined()
    expect(proxyDispatcher(`http://127.0.0.1:${port}/echo`)).toBeUndefined()
    expect(proxyDispatcher('http://localhost:8080/health')).toBeUndefined()
  })

  it('clears the override when reset to empty', () => {
    setNetworkProxy('http://127.0.0.1:7890')
    setNetworkProxy('')
    expect(proxyDispatcher('https://api.curseforge.com/v1/games')).toBeUndefined()
  })

  it('exposes the configured proxy for Java and Gradle child processes', () => {
    setNetworkProxy('http://127.0.0.1:7890')
    expect(getNetworkProxyUrl()).toBe('http://127.0.0.1:7890')
  })

  it('still bypasses China-only hosts when only the environment proxy is set', () => {
    process.env.HTTPS_PROXY = 'http://127.0.0.1:7890'
    try {
      expect(proxyDispatcher('https://www.mcmod.cn/')).toBeUndefined()
      expect(proxyDispatcher('https://api.curseforge.com/v1/games')).toBeDefined()
    } finally {
      delete process.env.HTTPS_PROXY
    }
  })
})
