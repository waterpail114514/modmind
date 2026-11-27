import { describe, expect, it } from 'vitest'
import { pollDeviceCode } from './deviceIntegration'

describe('legacy model authorization account appearance', () => {
  it.each([false, true])('consumes the avatar for custom=%s without changing credential routing', async custom => {
    const data = { status: 'ok', username: 'avatar-user', avatarUrl: '/avatars/me.webp', avatarFrameUrl: null, helperExpiresAt: null,
      ...(custom ? { provider: 'custom', usageTracked: false, requiresLocalSync: true } : { baseUrl: 'https://relay.example/v1', apiKey: 'model-fixture', balanceCents: '123' }) }
    const result = await pollDeviceCode('https://site.example', 'ABC123', AbortSignal.timeout(1000), async () => new Response(JSON.stringify({ success: true, data })), custom)
    expect(result).toMatchObject({ status: 'ok', username: 'avatar-user', avatarUrl: 'https://site.example/avatars/me.webp', avatarFrameUrl: null, helperExpiresAt: null })
    if (!custom) expect(result).toMatchObject({ baseUrl: 'https://relay.example/v1', apiKey: 'model-fixture', balanceCents: '123' })
  })
})
