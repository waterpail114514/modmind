import { createServer } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import * as network from './networkRequest'
import { CODEX_ACCOUNT_BACKEND } from './apiEndpoint'
import { ChatCompletionsAdapter } from './chatCompletionsAdapter'
import { diagnosticJournal } from './diagnosticLog'

describe('Responses cache routing', () => {
  it('uses committed history for native compaction and preserves its reply, catalog, counting and affinity', async () => {
    const upstream = vi.spyOn(network, 'networkFetch').mockImplementation(async () => new Response('fixture', { headers: { 'x-codex-turn-state': 'affinity' } }))
    const adapter = new ChatCompletionsAdapter()
    const control = new AbortController()
    const project = vi.fn(async (items: unknown[], purpose: 'inference' | 'compaction') =>
      items.map(item => item === 'original' ? (purpose === 'compaction' ? 'committed lines' : 'selected lines') : item))
    try {
      const route = await adapter.subscriptionRoute(control.signal, project)
      const post = (url: string, extra: Record<string, unknown> = {}) => fetch(url, { method: 'POST',
        headers: { 'content-type': 'application/json', 'x-codex-turn-state': 'affinity', authorization: 'Bearer fixture' },
        body: JSON.stringify({ input: ['original'], model: 'gpt-6.2-sol', prompt_cache_key: 'stable', ...extra }) })
      expect((await post(route.url + '/responses')).headers.get('x-codex-turn-state')).toBe('affinity')
      const [target, req] = upstream.mock.calls[0]
      expect(target).toBe(CODEX_ACCOUNT_BACKEND + '/responses')
      expect(req?.redirect).toBe('error')
      expect(req?.headers).toMatchObject({ 'x-codex-turn-state': 'affinity', authorization: 'Bearer fixture' })
      expect(JSON.parse(String(req?.body))).toMatchObject({ input: ['selected lines'], prompt_cache_key: 'stable' })
      const compacted = await post(route.url + '/responses/compact')
      expect(await compacted.text()).toBe('fixture')
      expect(upstream.mock.calls[1][0]).toBe(CODEX_ACCOUNT_BACKEND + '/responses/compact')
      expect(JSON.parse(String(upstream.mock.calls[1][1]?.body))).toEqual({ model: 'gpt-6.2-sol', prompt_cache_key: 'stable', input: ['committed lines'] })
      await post(route.url + '/responses/compact', { previous_response_id: 'continued' })
      await post(route.url + '/responses/input_tokens')
      await post(route.url + '/responses', { model: 'codex-auto-review' })
      await post(route.url + '/responses', { previous_response_id: 'continued' })
      expect(upstream.mock.calls.slice(2).map(([, options]) => JSON.parse(String(options?.body)).input)).toEqual(Array(4).fill(['original']))
      const trigger = { type: 'compaction_trigger' }
      await post(route.url + '/responses', { input: ['original', trigger] })
      expect(project).toHaveBeenLastCalledWith(['original', trigger], 'compaction')
      expect(JSON.parse(String(upstream.mock.calls.at(-1)?.[1]?.body)).input).toEqual(['committed lines', trigger])
      const resumed = [{ type: 'compaction', encrypted_content: 'opaque' }, { type: 'message', role: 'user', content: 'compaction_trigger' }]
      await post(route.url + '/responses', { input: resumed })
      expect(project).toHaveBeenLastCalledWith(resumed, 'inference')
      await fetch(route.url + '/models?client_version=fixture')
      expect(upstream.mock.calls.at(-1)?.[0]).toBe(CODEX_ACCOUNT_BACKEND + '/models?client_version=fixture')
      expect((await post(route.url.replace('/backend-api/codex', '/v1') + '/responses')).status).toBe(404)
      control.abort()
      expect((await post(route.url + '/responses')).status).toBe(404)
      expect(upstream).toHaveBeenCalledTimes(9)
      expect(project).toHaveBeenCalledTimes(4)
    } finally { adapter.close(); upstream.mockRestore() }
  })
  it('relays per-turn affinity and preserves history without sharing state across callers or logging private payloads', async () => {
    const received: { affinity: string | undefined; session: string | undefined; body: Record<string, any> }[] = []
    const stream = 'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_fixture","status":"completed","output":[]}}\n\n'
    const upstream = createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      const session = request.headers['session-id'] as string | undefined
      received.push({ session, affinity: request.headers['x-codex-turn-state'] as string | undefined, body: JSON.parse(body) })
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-codex-turn-state': `private-affinity-${session}`,
        'x-reasoning-included': '', // Codex tests presence, including an empty value.
        'x-models-etag': 'fixture-catalog',
        'x-request-id': `fixture-request-${received.length}`,
        'set-cookie': 'private-cookie=value',
        'x-private-provider-header': 'private-provider-data'
      })
      response.end(stream)
    })
    await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
    const adapter = new ChatCompletionsAdapter()
    try {
      const base = await adapter.baseUrl(`http://127.0.0.1:${(upstream.address() as { port: number }).port}`)
      const prefix = [
        { type: 'additional_tools', tools: [{ type: 'function', name: 'fixture', parameters: { type: 'object' } }] },
        { type: 'message', id: 'msg_developer', role: 'developer', content: [{ type: 'input_text', text: 'private-developer-text' }] },
        { type: 'message', id: 'msg_user', role: 'user', content: [{ type: 'input_text', text: 'private-user-context' }] },
        { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'private-encrypted-reasoning' },
        { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'fixture', arguments: '{}' },
        { type: 'function_call_output', call_id: 'call_fixture', output: 'private-tool-output' }
      ]
      const send = async (session: string, input: unknown[], affinity?: string) => {
        const response = await fetch(`${base}/responses`, { method: 'POST', headers: {
          'session-id': session, ...(affinity ? { 'x-codex-turn-state': affinity } : {})
        }, body: JSON.stringify({ model: 'fixture', prompt_cache_key: `private-cache-${session}`, input, store: false, include: ['reasoning.encrypted_content'] }) })
        expect(response.status).toBe(200)
        expect(await response.text()).toBe(stream)
        expect(response.headers.get('x-reasoning-included')).toBe('')
        expect(response.headers.get('x-models-etag')).toBe('fixture-catalog')
        expect(response.headers.get('set-cookie')).toBeNull()
        expect(response.headers.get('x-private-provider-header')).toBeNull()
        return response.headers.get('x-codex-turn-state')!
      }
      const affinity = await send('caller-a', prefix)
      expect(affinity).toBe('private-affinity-caller-a')
      await send('caller-a', [...prefix, { type: 'message', role: 'user', content: 'continue' }], affinity)
      await send('caller-b', prefix)
      await send('caller-a', prefix) // A new turn starts without the previous affinity.
      expect(received.map(({ affinity }) => affinity)).toEqual([undefined, affinity, undefined, undefined])
      expect(received[1].body.input.slice(0, -1)).toEqual(received[0].body.input)
      expect(received[1].body.input).toContainEqual(prefix[3])
      expect(received[1].body.tools).toEqual(received[0].body.tools)
      expect(received[1].body.prompt_cache_key).toBe(received[0].body.prompt_cache_key)

      const routeId = new URL(base).pathname.split('/')[2]
      const events = diagnosticJournal.snapshot().filter(event => event.operation === 'model-tool-catalog' && (event.data as { routeId?: string })?.routeId === routeId)
      const requests = events.filter(event => event.phase === 'request').map(event => (event.data as { cache: Record<string, any> }).cache)
      expect(requests).toHaveLength(4)
      expect(requests.map(cache => cache.turnStatePresent)).toEqual([false, true, false, false])
      expect(requests[1].inputPrefixHashes.slice(0, -1)).toEqual(requests[0].inputPrefixHashes)
      expect(requests[1].toolsHash).toBe(requests[0].toolsHash)
      expect(requests[1].promptCacheKeyHash).toBe(requests[0].promptCacheKeyHash)
      expect(requests[2].sessionHash).not.toBe(requests[0].sessionHash)
      expect(events.filter(event => event.phase === 'upstream').every(event => (event.data as { cache: { turnStatePresent: boolean } }).cache.turnStatePresent)).toBe(true)
      const serialized = JSON.stringify(events)
      for (const secret of ['private-user-context', 'private-developer-text', 'private-tool-output', 'private-encrypted-reasoning', 'private-affinity-', 'private-cache-']) expect(serialized).not.toContain(secret)
    } finally {
      adapter.close()
      upstream.closeAllConnections()
      await new Promise<void>(resolve => upstream.close(() => resolve()))
    }
  })
})
