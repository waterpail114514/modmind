import { describe, expect, it, vi } from 'vitest'
import { createServer } from 'node:http'
import { requestModelCatalog } from './modelCatalogRequest'

describe('model catalog transient recovery', () => {
  it('recovers through the actual HTTP transport from a transient gateway response', async () => {
    let hits = 0
    const server = createServer((_request, response) => { hits++; response.statusCode = hits === 1 ? 503 : 200; response.setHeader('content-type', 'application/json'); response.end(hits === 1 ? '{}' : '{"data":[{"id":"recovered"}]}') })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const response = await requestModelCatalog(`http://127.0.0.1:${(server.address() as { port: number }).port}/v1/models`, '')
      expect(await response.json()).toEqual({ data: [{ id: 'recovered' }] })
      expect(hits).toBe(2)
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
  })
  it('retries one timeout against the same endpoint and credentials', async () => {
    const fetcher = vi.fn().mockRejectedValueOnce(new DOMException('timeout', 'TimeoutError')).mockResolvedValueOnce(new Response('{"data":[{"id":"test"}]}'))
    const result = await requestModelCatalog('https://provider.test/v1/models', 'private', fetcher)
    expect(await result.json()).toEqual({ data: [{ id: 'test' }] })
    expect(fetcher).toHaveBeenCalledTimes(2)
    expect(fetcher.mock.calls[0][0]).toBe(fetcher.mock.calls[1][0])
    expect(fetcher.mock.calls[1][1].headers).toEqual({ Authorization: 'Bearer private' })
  })
  it.each([401, 403, 404, 405, 429, 500])('does not retry HTTP %i or invent an account model list', async status => {
    const fetcher = vi.fn().mockResolvedValue(new Response('', { status }))
    expect((await requestModelCatalog('https://provider.test/models', '', fetcher)).status).toBe(status)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it('bounds transient gateway retries', async () => {
    const fetcher = vi.fn().mockImplementation(async () => new Response('unavailable', { status: 503 }))
    expect((await requestModelCatalog('https://provider.test/models', '', fetcher)).status).toBe(503)
    expect(fetcher).toHaveBeenCalledTimes(2)
  })
  it.each(['ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID'])('retains permanent %s errors', async code => {
    const error = Object.assign(new Error('failed'), { cause: { code } })
    const fetcher = vi.fn().mockRejectedValue(error)
    await expect(requestModelCatalog('https://provider.test/models', '', fetcher)).rejects.toBe(error)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
})
