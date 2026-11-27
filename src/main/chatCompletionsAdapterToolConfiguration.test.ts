import { createServer, type ServerResponse } from 'node:http'
import { describe, expect, it } from 'vitest'
import { ChatCompletionsAdapter } from './chatCompletionsAdapter'
import { diagnosticJournal } from './diagnosticLog'

type GatewayRequest = { path: string; body: Record<string, any>; authorization?: string }

async function withGateway(
  reply: (request: GatewayRequest, response: ServerResponse) => void,
  run: (base: string, requests: GatewayRequest[]) => Promise<void>
): Promise<void> {
  const requests: GatewayRequest[] = []
  const upstream = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk
    const received = { path: request.url!, body: JSON.parse(raw), authorization: request.headers.authorization }
    requests.push(received)
    response.setHeader('Content-Type', 'application/json')
    reply(received, response)
  })
  await new Promise<void>(resolve => upstream.listen(0, '127.0.0.1', resolve))
  const adapter = new ChatCompletionsAdapter()
  try {
    const base = await adapter.baseUrl(`http://127.0.0.1:${(upstream.address() as { port: number }).port}`)
    await run(base, requests)
  } finally {
    adapter.close()
    upstream.closeAllConnections()
    await new Promise<void>(resolve => upstream.close(() => resolve()))
  }
}

const rejectedTools = JSON.stringify({ error: { code: 'server_error', message: 'Invalid tool configuration. (request id: fixture)' } })
const declarations = { type: 'additional_tools', tools: [{ type: 'namespace', name: 'functions', tools: [
  { type: 'custom', name: 'exec', description: 'Execute tool calls', format: { type: 'text' } },
  { type: 'function', name: 'wait', parameters: { type: 'object', properties: { cell_id: { type: 'string' } }, required: ['cell_id'] } }
] }] }
const send = (base: string, payload: unknown) => fetch(`${base}/responses`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer fixture-key' }, body: JSON.stringify(payload)
})

describe('rejected tool configuration compatibility', () => {
  it.each([400, 422, 500, 502, 503])('recovers HTTP %s tool rejection and keeps custom-tool history on the successful route', async status => {
    const parameters = { type: 'object', additionalProperties: false, properties: { action: { const: 'read' }, value: { anyOf: [{ type: 'string' }, { type: 'integer' }] } }, required: ['action'] }
    const tool = { type: 'function', name: 'lookup', parameters }
    const code = 'text("ready")'
    await withGateway((request, response) => {
      if (request.path === '/responses') { response.writeHead(status).end(rejectedTools); return }
      response.end(JSON.stringify({ choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [
        { id: 'call-exec', type: 'function', function: { name: 'functions__exec', arguments: JSON.stringify({ input: code }) } }
      ] } }] }))
    }, async (base, requests) => {
      const input = [declarations, { type: 'message', role: 'user', content: 'Inspect the project' }]
      const payload = { model: 'gemini-4-carbon', input, tools: [tool], tool_choice: { type: 'function', name: 'exec' } }
      const response = await send(base, payload)
      expect(response.status).toBe(200)
      const stream = await response.text()
      expect(stream).toContain(JSON.stringify({ type: 'custom_tool_call', call_id: 'call-exec', name: 'exec', input: code, namespace: 'functions' }))
      const resumed = await send(base, { ...payload, input: [...input,
        { type: 'custom_tool_call', namespace: 'functions', name: 'exec', call_id: 'call-exec', input: code },
        { type: 'custom_tool_call_output', call_id: 'call-exec', output: 'ready' }
      ] })
      expect(resumed.status).toBe(200); await resumed.text()
      expect(requests.map(request => request.path)).toEqual(['/responses', '/chat/completions', '/chat/completions'])
      for (const request of requests.slice(1)) {
        expect(request.authorization).toBe('Bearer fixture-key')
        expect(request.body.model).toBe('gemini-4-carbon')
        expect(request.body.tools.map((entry: any) => entry.type)).toEqual(['function', 'function', 'function'])
        expect(request.body.tools.find((entry: any) => entry.function.name === 'lookup').function.parameters).toEqual(parameters)
        expect(request.body.tool_choice).toEqual({ type: 'function', function: { name: 'functions__exec' } })
      }
      expect(requests[2].body.messages.slice(-2)).toEqual([
        { role: 'assistant', content: null, tool_calls: [{ id: 'call-exec', type: 'function', function: { name: 'functions__exec', arguments: JSON.stringify({ input: code }) } }] },
        { role: 'tool', tool_call_id: 'call-exec', content: 'ready' }
      ])
      const routeId = base.match(/\/adapter\/([a-f0-9]{32})\/v1$/)![1]
      const evidence = diagnosticJournal.snapshot().filter(event => event.operation === 'model-tool-catalog' && (event.data as { routeId?: string })?.routeId === routeId)
      expect(evidence.filter(event => event.phase === 'fallback')).toMatchObject([{ data: { reason: 'invalid-tool-configuration', status, count: 3 } }])
      expect(evidence.filter(event => event.phase === 'translated')).toMatchObject([{ data: { count: 3, dispatcherDeclared: true } }, { data: { count: 3, dispatcherDeclared: true } }])
      expect(JSON.stringify(evidence)).not.toContain('fixture-key')
      expect(JSON.stringify(evidence)).not.toContain('Inspect the project')
      expect(payload.input).toEqual(input)
    })
  })

  it.each([
    { status: 400, body: rejectedTools, tools: [] },
    { status: 500, body: rejectedTools, tools: [] },
    ...[401, 403, 429].map(status => ({ status, body: rejectedTools, tools: declarations.tools })),
    { status: 500, body: JSON.stringify({ error: { code: 'server_error', message: 'Internal server error' } }), tools: declarations.tools },
    { status: 500, body: JSON.stringify({ error: { message: 'Internal server error', details: 'Invalid tool configuration' } }), tools: declarations.tools }
  ])('preserves unrelated/auth/quota errors and requests without tools ($status, $body)', async ({ status, body, tools }) => {
    await withGateway((_request, response) => { response.writeHead(status).end(body) }, async (base, requests) => {
      const response = await send(base, { model: 'gemini-4-carbon', input: 'hello', tools })
      expect(response.status).toBe(status)
      expect(await response.text()).toBe(body)
      expect(requests.map(request => request.path)).toEqual(['/responses'])
    })
  })

  it('returns a failed compatibility attempt once with the upstream diagnostic id', async () => {
    const chatFailure = JSON.stringify({ error: { code: 'invalid_request_error', message: 'Unsupported function parameter schema' } })
    await withGateway((request, response) => {
      if (request.path === '/responses') { response.writeHead(500).end(rejectedTools); return }
      response.setHeader('x-request-id', 'fixture-chat-error')
      response.writeHead(422).end(chatFailure)
    }, async (base, requests) => {
      const response = await send(base, { model: 'gemini-4-carbon', input: [declarations] })
      expect(response.status).toBe(422)
      expect(response.headers.get('x-request-id')).toBe('fixture-chat-error')
      expect(await response.text()).toBe(chatFailure)
      expect(requests.map(request => request.path)).toEqual(['/responses', '/chat/completions'])
    })
  })

  it('recognizes a plain-text tool rejection from the relay', async () => {
    await withGateway((request, response) => {
      if (request.path === '/responses') { response.writeHead(500).end('Invalid tool configuration.'); return }
      response.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'recovered' } }] }))
    }, async (base, requests) => {
      const response = await send(base, { model: 'gemini-4-carbon', input: [declarations] })
      expect(response.status).toBe(200)
      expect(await response.text()).toContain('recovered')
      expect(requests.map(request => request.path)).toEqual(['/responses', '/chat/completions'])
    })
  })
})
