import { expect, it } from 'vitest'
import { diagnosticRequestTarget } from './networkDiagnostics'

it('keeps CONNECT destination separate from the HTTP proxy address', () => {
  const target = diagnosticRequestTarget({ method: 'CONNECT', origin: 'http://127.0.0.1:1080', path: 'bmclapi2.bangbang93.com:443' })
  expect(target).toEqual({ method: 'CONNECT', url: 'https://bmclapi2.bangbang93.com/', proxyUrl: 'http://127.0.0.1:1080/' })
})
it('still redacts credentials in ordinary requests', () => {
  const target = diagnosticRequestTarget({ method: 'GET', origin: 'https://provider.test', path: '/models?api_key=private' })
  expect(JSON.stringify(target)).not.toContain('private')
  expect(target.proxyUrl).toBeUndefined()
})
