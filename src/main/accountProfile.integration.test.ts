import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { accountAppearance } from '../shared/accountProfile'

const ast = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
const functions = ['readAccountProfile', 'sameDeviceCredentials'].map(name => ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)!.getText(ast)).join('\n')
const code = ts.transpileModule(functions, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText
function fixture() {
  let current: Record<string, unknown> | null = { siteUrl: 'https://site.example', username: 'alice', apiKey: 'model-key', baseUrl: 'https://model.example', avatarUrl: 'https://cdn.example/old.webp', avatarFrameUrl: null, helperExpiresAt: null }
  const profile = { accountId: 'alice-id', username: 'alice', avatarUrl: 'https://cdn.example/new.webp', avatarFrameUrl: null, helperExpiresAt: null }
  const api = { origin: 'https://site.example', profile, accountProfile: vi.fn(async () => api.profile as typeof profile | null) }
  const write = vi.fn(async value => { current = value })
  const scope = { accountAppearance, desktopLink: () => ({ api }), readDeviceCredentials: async () => current,
    deviceStateWrites: { run: (operation: () => Promise<unknown>) => operation() }, writeDeviceCredentialsUnlocked: write } as Record<string, any>
  vm.runInNewContext(code, scope)
  return { api, write, read: scope.readAccountProfile as (force?: boolean) => Promise<unknown>, setCurrent: (value: typeof current) => { current = value }, current: () => current }
}
it('uses the matching native account for all model routes and persists only its public appearance', async () => {
  const f = fixture()
  expect(await f.read(true)).toEqual(f.api.profile)
  expect(f.api.accountProfile).toHaveBeenCalledWith(true)
  expect(f.current()).toMatchObject({ username: 'alice', apiKey: 'model-key', avatarUrl: f.api.profile.avatarUrl })
  expect(f.current()).not.toHaveProperty('accessToken')
})
it('keeps another linked account out of the active model account', async () => {
  const f = fixture(); f.api.profile.username = 'bob'
  expect(await f.read()).toMatchObject({ username: 'alice', avatarUrl: 'https://cdn.example/old.webp' })
  expect(f.write).not.toHaveBeenCalled()
})
it('returns a cloud account when no model connection has been authorized', async () => {
  const f = fixture(); f.setCurrent(null)
  expect(await f.read()).toEqual(f.api.profile)
})
it('rejects an old response after the model account changes', async () => {
  const f = fixture()
  f.api.accountProfile.mockImplementation(async () => { f.setCurrent({ ...f.current(), username: 'bob' }); return f.api.profile })
  expect(await f.read()).toBeNull(); expect(f.write).not.toHaveBeenCalled()
})

it.each([undefined, 'custom', 'v2'])('fills an existing %s model account with no avatar from the native identity', async provider => {
  const f = fixture()
  f.setCurrent({ siteUrl: f.api.origin, username: 'alice', apiKey: 'model-key', baseUrl: 'https://model.example', provider, usage: { balanceCents: '0' } })
  expect(await f.read()).toMatchObject({ avatarUrl: f.api.profile.avatarUrl })
  expect(f.current()).toMatchObject({ avatarUrl: f.api.profile.avatarUrl, apiKey: 'model-key' })
})
