import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DownloadManager } from './downloadService'
import { httpTransport } from './networkRequest'
import { createStoredZip } from './bedrockAddon'
import { validateJavaArchive } from './javaArchive'

const roots: string[] = []
const servers: http.Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
  vi.restoreAllMocks()
})
function server(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const instance = http.createServer(handler)
  servers.push(instance)
  return new Promise((resolve) => instance.listen(0, '127.0.0.1', () => {
    const address = instance.address() as { port: number }
    resolve({ url: `http://127.0.0.1:${address.port}`, close: () => new Promise<void>((done) => instance.close(() => done())) })
  }))
}

describe('verified download manager', () => {
  it('recovers from incorrect MCIM file bytes using the original CDN and manifest checksum', async () => {
    const expected = Buffer.from('original mod bytes')
    const fixture = await server((req, res) => res.end(req.url === '/original' ? expected : Buffer.from('wrong file')))
    const request = httpTransport.request
    const calls: string[] = []
    vi.spyOn(httpTransport, 'request').mockImplementation((url, options) => {
      const host = new URL(url).host
      calls.push(host)
      return request(fixture.url + (host === 'mod.mcimirror.top' ? '/mirror' : '/original'), options)
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-file-mirror-'))
    roots.push(root)
    const source = { id: 'mr', label: 'Modrinth', url: 'https://cdn.modrinth.com/data/p/versions/v/a.jar' }
    const destination = path.join(root, 'a.jar')
    const result = await new DownloadManager().download({ sources: [source], destination, retriesPerSource: 1,
      expectedHash: { algorithm: 'sha512', value: createHash('sha512').update(expected).digest('hex') }, trackActivity: false })
    expect(calls).toEqual(['mod.mcimirror.top', 'cdn.modrinth.com'])
    expect(result.source).toEqual(source)
    expect(await fs.readFile(destination)).toEqual(expected)
  })

  it('cancels a competing resumable request while the first owner keeps downloading', async () => {
    const bytes = Buffer.alloc(8192, 72); let hits = 0; let finish!: () => void
    let receiving!: () => void; const progress = new Promise<void>(resolve => { receiving = resolve })
    const source = await server((_request, response) => { hits++; response.setHeader('Content-Length', bytes.length); response.write(bytes.subarray(0, 4096)); finish = () => response.end(bytes.subarray(4096)) })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-lock-')); roots.push(root)
    const request = { sources: [{ id: 'source', label: 'source', url: source.url }], destination: path.join(root, 'file'), resume: true, expectedHash: { algorithm: 'sha256' as const, value: createHash('sha256').update(bytes).digest('hex') } }
    const first = new DownloadManager().download({ ...request, onProgress: receiving })
    await progress
    const controller = new AbortController()
    const second = new DownloadManager().download({ ...request, signal: controller.signal })
    controller.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(hits).toBe(1)
    finish(); await first
    expect(await fs.readdir(root)).toEqual(['file'])
  })
  it('keeps a continuously progressing slow transfer alive without a total deadline', async () => {
    const bytes = Buffer.alloc(12, 65)
    const source = await server((_request, response) => {
      response.setHeader('Content-Length', bytes.length)
      let sent = 0
      const timer = setInterval(() => { response.write(bytes.subarray(sent, ++sent)); if (sent === bytes.length) { clearInterval(timer); response.end() } }, 90)
      response.once('close', () => clearInterval(timer))
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-slow-')); roots.push(root)
    const result = await new DownloadManager().download({ sources: [{ id: 'slow', label: 'slow', url: source.url }], destination: path.join(root, 'file'), stallTimeoutMs: 500, retriesPerSource: 1 })
    expect(result.bytes).toBe(bytes.length)
  })

  it('resumes interrupted content using Range and If-Range, verifies it, and reuses the finished cache', async () => {
    const bytes = Buffer.alloc(8192, 42); let hits = 0; const ranges: Array<string | undefined> = []; const validators: Array<string | undefined> = []
    let disconnect: (() => void) | undefined
    const source = await server((request, response) => {
      hits++; ranges.push(request.headers.range); validators.push(request.headers['if-range'] as string | undefined)
      response.setHeader('ETag', '"fixture-v1"')
      const offset = Number(request.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0)
      response.setHeader('Content-Length', bytes.length - offset)
      if (offset) { response.statusCode = 206; response.setHeader('Content-Range', `bytes ${offset}-${bytes.length - 1}/${bytes.length}`); response.end(bytes.subarray(offset)) }
      else if (hits === 1) { response.write(bytes.subarray(0, 4096)); disconnect = () => response.destroy() }
      else response.end(bytes)
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-resume-')); roots.push(root)
    const request = { sources: [{ id: 'source', label: 'source', url: source.url }], destination: path.join(root, 'file'), resume: true, expectedHash: { algorithm: 'sha256' as const, value: createHash('sha256').update(bytes).digest('hex') }, retriesPerSource: 2 }
    const manager = new DownloadManager()
    const operation = manager.download(request)
    void operation.catch(() => undefined)
    try {
      await vi.waitFor(async () => {
        const partial = (await fs.readdir(root)).find(name => /\.partial-[a-f0-9]{24}$/.test(name))
        expect(partial).toBeDefined()
        expect((await fs.stat(path.join(root, partial!))).size).toBe(4096)
      })
    } finally { disconnect?.() }
    expect(await operation).toMatchObject({ bytes: bytes.length, attempts: 2 })
    expect(ranges).toEqual([undefined, 'bytes=4096-']); expect(validators[1]).toBe('"fixture-v1"')
    expect(await fs.readFile(request.destination)).toEqual(bytes)
    expect(await manager.download(request)).toMatchObject({ attempts: 0 }); expect(hits).toBe(2)
    expect(await fs.readdir(root)).toEqual(['file'])
  })

  it('aborts a stalled body and preserves only a resumable partial, never a destination', async () => {
    const source = await server((_request, response) => { response.writeHead(200, { 'Content-Length': '8192' }); response.write(Buffer.alloc(4096)); })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-stalled-')); roots.push(root)
    const destination = path.join(root, 'file')
    await expect(new DownloadManager().download({ sources: [{ id: 'stalled', label: 'stalled', url: source.url }], destination, stallTimeoutMs: 250, retriesPerSource: 1, resume: true, expectedHash: { algorithm: 'sha256', value: '0'.repeat(64) } })).rejects.toThrow()
    await expect(fs.access(destination)).rejects.toThrow()
    expect((await fs.readdir(root)).some(name => name.startsWith('file.partial-'))).toBe(true)
  })

  it('overwrites a partial safely when If-Range returns a changed resource as HTTP 200', async () => {
    const bytes = Buffer.alloc(8192, 99); let hits = 0
    const source = await server((request, response) => {
      hits++; response.setHeader('Content-Length', bytes.length)
      if (hits === 1) { response.setHeader('ETag', '"old"'); response.write(Buffer.alloc(4096, 11)); setTimeout(() => response.destroy(), 40) }
      else { expect(request.headers.range).toBe('bytes=4096-'); expect(request.headers['if-range']).toBe('"old"'); response.setHeader('ETag', '"new"'); response.end(bytes) }
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-if-range-')); roots.push(root)
    const destination = path.join(root, 'file')
    await new DownloadManager().download({ sources: [{ id: 'source', label: 'source', url: source.url }], destination, expectedHash: { algorithm: 'sha256', value: createHash('sha256').update(bytes).digest('hex') }, resume: true, retriesPerSource: 2 })
    expect(await fs.readFile(destination)).toEqual(bytes)
  })

  it('retains a cancelled partial across managers and resumes it on the next user attempt', async () => {
    const bytes = Buffer.alloc(8192, 51); let hits = 0
    const source = await server((request, response) => {
      hits++; const offset = Number(request.headers.range?.match(/bytes=(\d+)-/)?.[1] ?? 0)
      response.setHeader('Content-Length', bytes.length - offset)
      if (offset) { response.statusCode = 206; response.setHeader('Content-Range', `bytes ${offset}-${bytes.length - 1}/${bytes.length}`); response.end(bytes.subarray(offset)) }
      else response.write(bytes.subarray(0, 4096))
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-cancel-resume-')); roots.push(root)
    const request = { sources: [{ id: 'source', label: 'source', url: source.url }], destination: path.join(root, 'file'), expectedHash: { algorithm: 'sha256' as const, value: createHash('sha256').update(bytes).digest('hex') }, resume: true, retriesPerSource: 1 }
    const owner = new AbortController()
    const first = new DownloadManager().download({ ...request, signal: owner.signal, onProgress: () => { setTimeout(() => owner.abort(), 50) } })
    await expect(first).rejects.toMatchObject({ name: 'AbortError' })
    expect(await new DownloadManager().download(request)).toMatchObject({ bytes: bytes.length })
    expect(hits).toBe(2); expect(await fs.readFile(request.destination)).toEqual(bytes)
  })
  it('skips missing sources without repeated requests', async () => {
    let hits = 0
    const bad = await server((_request, response) => { hits++; response.writeHead(404); response.end('missing') })
    const good = await server((_request, response) => response.end('valid'))
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-missing-')); roots.push(root)
    await new DownloadManager().download({ sources: [{ id: 'missing', label: 'missing', url: bad.url }, { id: 'good', label: 'good', url: good.url }], destination: path.join(root, 'file'), retriesPerSource: 3 })
    expect(hits).toBe(1)
  })

  it('stops immediately on disk failures instead of retrying other sources', async () => {
    const source = await server((_request, response) => response.end('valid'))
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-disk-stop-')); roots.push(root)
    const rename = vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    await expect(new DownloadManager().download({ sources: [{ id: 'one', label: 'one', url: source.url }, { id: 'two', label: 'two', url: `${source.url}/two` }], destination: path.join(root, 'file'), retriesPerSource: 3 })).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(rename).toHaveBeenCalledOnce()
  })
  it('rejects HTTP 200 error pages, isolates fallback files and validates before replacing the cache', async () => {
    const bad = await server((_request, response) => response.end('<html>blocked</html>'.repeat(1000)))
    const bytes = createStoredZip([
      { name: 'install_profile.json', data: Buffer.from('{}') },
      { name: 'Installer.class', data: Buffer.from('class fixture') }
    ])
    const good = await server((_request, response) => response.end(bytes))
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-jar-')); roots.push(root)
    const destination = path.join(root, 'installer.jar')
    await fs.writeFile(destination, 'previous cache')
    const result = await new DownloadManager().download({
      sources: [{ id: 'bad', label: 'bad', url: bad.url }, { id: 'good', label: 'good', url: good.url }],
      destination, retriesPerSource: 1, validate: file => validateJavaArchive(file, { installer: true })
    })
    expect(result.failures).toHaveLength(1)
    expect(await fs.readFile(destination)).toEqual(bytes)
    expect(await fs.readdir(root)).toEqual(['installer.jar'])
  })

  it('preserves the old cache when all JAR sources lack required installer contents', async () => {
    const bytes = createStoredZip([{ name: 'Installer.class', data: Buffer.from('class fixture') }])
    const source = await server((_request, response) => response.end(bytes))
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-jar-invalid-')); roots.push(root)
    const destination = path.join(root, 'installer.jar'); await fs.writeFile(destination, 'known-good')
    await expect(new DownloadManager().download({ sources: [{ id: 'bad', label: 'bad', url: source.url }], destination, retriesPerSource: 1, validate: file => validateJavaArchive(file, { installer: true }) })).rejects.toThrow('install_profile.json')
    expect(await fs.readFile(destination, 'utf8')).toBe('known-good')
    expect(await fs.readdir(root)).toEqual(['installer.jar'])
  })
  it('isolates simultaneous downloads to the same destination', async () => {
    const source = await server((_request, response) => { response.end('verified') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-concurrent-')); roots.push(root)
    const destination = path.join(root, 'core.jar')
    const request = { sources: [{ id: 'core', label: 'core', url: source.url }], destination, retriesPerSource: 1, expectedHash: { algorithm: 'sha256' as const, value: createHash('sha256').update('verified').digest('hex') } }
    await Promise.all([new DownloadManager().download(request), new DownloadManager().download(request)])
    expect(await fs.readFile(destination, 'utf8')).toBe('verified')
    expect(await fs.readdir(root)).toEqual(['core.jar'])
  })

  it('serializes same-target promotion across separate managers', async () => {
    const source = await server((_request, response) => { response.end('verified') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-promotion-')); roots.push(root)
    const destination = path.join(root, 'core.jar')
    const request = { sources: [{ id: 'core', label: 'core', url: source.url }], destination, retriesPerSource: 1 }
    const originalRename = fs.rename.bind(fs)
    let activePromotions = 0
    let overlappedPromotions = false
    vi.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
      if (String(from).startsWith(root + path.sep) && String(from).includes('.partial-')) {
        if (activePromotions++ > 0) overlappedPromotions = true
        await delay(20)
        activePromotions -= 1
      }
      return originalRename(from, to)
    })
    await Promise.all([new DownloadManager().download(request), new DownloadManager().download(request)])
    expect(overlappedPromotions).toBe(false)
    expect(await fs.readFile(destination, 'utf8')).toBe('verified')
    expect(await fs.readdir(root)).toEqual(['core.jar'])
  })

  it('preserves the old destination on disk write failure', async () => {
    const source = await server((_request, response) => { response.end('verified') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-disk-')); roots.push(root)
    const destination = path.join(root, 'core.jar'); await fs.writeFile(destination, 'old')
    vi.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
    await expect(new DownloadManager().download({ sources: [{ id: 'core', label: 'core', url: source.url }], destination, retriesPerSource: 1 })).rejects.toThrow('disk full')
    expect(await fs.readFile(destination, 'utf8')).toBe('old')
    expect(await fs.readdir(root)).toEqual(['core.jar'])
  })

  it('rejects a redirect to an unencrypted destination before sending that request', async () => {
    let targetHits = 0
    const target = await server((_request, response) => { targetHits += 1; response.end('unsafe') })
    const source = await server((_request, response) => { response.writeHead(302, { location: target.url }); response.end() })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-redirect-')); roots.push(root)
    await expect(new DownloadManager().download({ sources: [{ id: 'core', label: 'core', url: source.url }], destination: path.join(root, 'core.jar'), retriesPerSource: 1 })).rejects.toThrow('non-HTTPS')
    expect(targetHits).toBe(0)
  })

  it('keeps an existing artifact and removes temporary data after a failed replacement', async () => {
    const source = await server((_request, response) => { response.end('wrong') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-preserve-')); roots.push(root)
    const destination = path.join(root, 'core.jar'); await fs.writeFile(destination, 'known-good')
    await expect(new DownloadManager().download({ sources: [{ id: 'core', label: 'core', url: source.url }], destination, retriesPerSource: 1, expectedHash: { algorithm: 'sha256', value: '0'.repeat(64) } })).rejects.toThrow('mismatch')
    expect(await fs.readFile(destination, 'utf8')).toBe('known-good')
    expect(await fs.readdir(root)).toEqual(['core.jar'])
  })

  it('aborts a streaming download and leaves no partial artifact', async () => {
    const source = await server((_request, response) => { response.write('partial'); const timer = setInterval(() => response.write('more'), 20); response.on('close', () => clearInterval(timer)) })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-abort-')); roots.push(root)
    const controller = new AbortController()
    await expect(new DownloadManager().download({ sources: [{ id: 'core', label: 'core', url: source.url }], destination: path.join(root, 'core.jar'), signal: controller.signal, onProgress: () => controller.abort() })).rejects.toThrow('cancelled')
    expect(await fs.readdir(root)).toEqual([])
  })

  it('rejects oversized error bodies without leaving a partial file', async () => {
    const source = await server((_request, response) => { response.writeHead(200, { 'content-length': '100' }); response.end('x'.repeat(100)) })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-limit-')); roots.push(root)
    await expect(new DownloadManager().download({ sources: [{ id: 'core', label: 'core', url: source.url }], destination: path.join(root, 'core.jar'), maxBytes: 10, retriesPerSource: 1 })).rejects.toThrow('exceeds')
    expect(await fs.readdir(root)).toEqual([])
  })

  it('falls back to the next source and atomically verifies the result', async () => {
    const source = await server((_request, response) => { response.statusCode = 503; response.end('offline') })
    const good = await server((_request, response) => { response.end('modmind-fixture') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-'))
    roots.push(root)
    const value = Buffer.from('modmind-fixture')
    const result = await new DownloadManager().download({
      sources: [
        { id: 'bad', label: 'bad mirror', url: source.url },
        { id: 'good', label: 'good mirror', url: good.url }
      ],
      destination: path.join(root, 'mods', 'example.jar'),
      retriesPerSource: 1,
      expectedHash: { algorithm: 'sha256', value: createHash('sha256').update(value).digest('hex') }
    })
    expect(result.source.id).toBe('good')
    expect(await fs.readFile(result.destination)).toEqual(value)
    expect(result.failures).toHaveLength(1)
  })

  it('never leaves a corrupt destination after a hash failure', async () => {
    const source = await server((_request, response) => { response.end('wrong') })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-download-hash-'))
    roots.push(root)
    const destination = path.join(root, 'example.jar')
    await expect(new DownloadManager().download({
      sources: [{ id: 'only', label: 'only', url: source.url }],
      destination,
      retriesPerSource: 1,
      expectedHash: { algorithm: 'sha256', value: '0'.repeat(64) }
    })).rejects.toThrow(/all download sources failed/)
    await expect(fs.access(destination)).rejects.toThrow()
  })

  it.each(['conflicting length header', 'short chunked body', 'long chunked body'])('rejects a 206 with %s without replacing the destination', async (kind) => {
    const source = await server((_request, response) => {
      response.statusCode = 206
      response.setHeader('Content-Range', 'bytes 0-5/6')
      if (kind === 'conflicting length header') response.setHeader('Content-Length', 3)
      else response.setHeader('Transfer-Encoding', 'chunked')
      response.end(kind === 'long chunked body' ? '123456789' : '123')
    })
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-range-length-')); roots.push(root)
    const destination = path.join(root, 'artifact'); await fs.writeFile(destination, 'previous bytes')
    await expect(new DownloadManager().download({ sources: [{ id: 'fixture', label: 'fixture', url: source.url }], destination, retriesPerSource: 1 })).rejects.toThrow(/content range|content length mismatch/)
    expect(await fs.readFile(destination, 'utf8')).toBe('previous bytes')
    expect(await fs.readdir(root)).toEqual(['artifact'])
  })
})
