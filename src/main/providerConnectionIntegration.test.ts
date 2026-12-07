import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { accountAppearance } from '../shared/accountProfile'
import { ACCOUNT_BALANCE_REFRESH_MS } from '../shared/quotaCredits'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { DeviceApiError } from './deviceIntegration'
import { quotaChargeTarget } from './quotaChargeGuard'
import { parseProviderSnapshot, providerOwnerKey, type ProviderSnapshot } from './providerSync'

// Exercise the shipped main-process integration without starting Electron.
const ast = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
function production(names: string[], dependencies: Record<string, unknown>): Record<string, any> {
  const source = names.map(name => {
    const fn = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name)
    if (!fn) throw new Error(`Missing production function: ${name}`)
    return fn.getText(ast)
  }).join('\n')
  const state = vm.createContext({ AbortSignal, Error, accountAppearance, desktopLink: () => ({ disconnect: async () => undefined }), ...dependencies })
  vm.runInContext(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText, state)
  return state
}
const legacy = { siteUrl: 'https://fixture.invalid', username: 'owner', apiKey: 'old-ls-key', baseUrl: 'https://ls.invalid/v1', account: 'ls', group: 'group-a', balanceCents: '123' }
const secondary: ProviderSnapshot = { protocolVersion: 2, selectionRevision: 8, defaultAccount: 'secondary', connections: [
  { account: 'secondary', label: 'Supplier two', kind: 'paid', apiKey: 'new-paid-key', baseUrl: 'https://paid.invalid', inferenceBaseUrl: 'https://paid.invalid/v1', group: 'group-b', node: null, model: null },
  { account: 'trial:one', label: 'Free one', kind: 'free', apiKey: 'free-key', baseUrl: 'https://free.invalid', inferenceBaseUrl: 'https://free.invalid/v1', group: null, node: null, model: 'free-model' }
] }

describe('provider discovery main integration', () => {
  function migration(preferences: Record<string, unknown> = { model: 'chosen-model', reasoningLevel: 'high' }) {
    const write = vi.fn(async value => value)
    const notify = vi.fn()
    const networkFetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ success: true, data: secondary }))
    const state = production(['upgradeQuotaConnections'], {
      readDeviceCredentials: async () => legacy,
      fetch: vi.fn(), networkFetch,
      PROVIDER_SYNC_CAPABILITY_HEADERS: {}, parseProviderSnapshot,
      readBeginnerAiPreferences: async () => preferences,
      writeDeviceCredentialsUnlocked: write, emitProviderConnectionsChanged: notify,
      providerSyncService: undefined, quotaModelAvailabilityCache: new Map(), scannedModelCapabilities: new Map()
    })
    return { state, write, notify, networkFetch }
  }

  it('discovers a replacement paid connection while retaining the old provider, group and model choice', async () => {
    const h = migration()
    await expect(h.state.upgradeQuotaConnections(legacy, 'routing-token')).resolves.toBe(true)
    expect(h.networkFetch).toHaveBeenCalledTimes(1)
    expect(String(h.networkFetch.mock.calls[0][0])).toBe('https://fixture.invalid/api/device/providers?credentials=1')
    const saved = h.write.mock.calls[0][0]
    expect(saved).toMatchObject({ account: 'secondary', apiKey: 'new-paid-key', sync: { connections: secondary.connections, defaults: { model: 'chosen-model', account: 'ls', billing: 'quota', group: 'group-a', reasoningLevel: 'high' } } })
    expect(h.notify).toHaveBeenCalledWith(saved)
  })

  it('preserves an explicit free preference instead of binding it to the new paid default', async () => {
    const h = migration({ model: 'free-model', account: 'trial:one', billing: 'free', reasoningLevel: 'medium' })
    await h.state.upgradeQuotaConnections(legacy, 'routing-token')
    expect(h.write.mock.calls[0][0].sync.defaults).toEqual({ model: 'free-model', account: 'trial:one', billing: 'free', reasoningLevel: 'medium' })
  })

  it('refuses an unidentifiable legacy selection instead of inheriting the replacement provider', async () => {
    const h = migration()
    h.state.readDeviceCredentials = async () => ({ ...legacy, account: undefined })
    await expect(h.state.upgradeQuotaConnections({ ...legacy, account: undefined }, 'routing-token')).rejects.toThrow('无法确认原来的供应商')
    expect(h.write).not.toHaveBeenCalled()
  })

  function usage() {
    let current: any = { ...legacy, usage: { checkedAt: new Date(0).toISOString(), balanceCents: '123', keyStatus: 'ACTIVE' }, sync: { ...secondary, defaultAccount: 'ls', connections: [{ ...secondary.connections[0], account: 'ls', apiKey: legacy.apiKey, group: 'group-a' }, secondary.connections[1]], defaults: { model: 'chosen-model', account: 'ls', billing: 'quota', group: 'group-a', reasoningLevel: 'high' } } }
    const refresh = vi.fn(async () => {})
    const remove = vi.fn()
    const readState = vi.fn(async () => ({ status: 'connected', username: current?.username }))
    const update = vi.fn(async value => value)
    const query = vi.fn(async () => { throw new DeviceApiError('unauthorized', 401) })
    const wallet = vi.fn<() => Promise<string | null>>(async () => '79895')
    const write = vi.fn(async value => { current = value; return current })
    const state = production(['refreshDeviceUsage', 'refreshAccountWallet', 'saveAccountWallet', 'publicDeviceState', 'isFreeDeviceAccount', 'sameDeviceCredentials'], {
      walletRefresh: undefined, quotaChargeTarget, desktopLink: () => ({ api: { origin: legacy.siteUrl, accountBalanceCents: wallet } }),
      deviceStateWrites: { run: (operation: () => Promise<unknown>) => operation() }, writeDeviceCredentialsUnlocked: write,
      DeviceApiError, providerOwnerKey, providerCatalogRevision: 0, quotaModelSwitchInProgress: false, quotaRouter: () => ({ recoveryRequired: async () => false }),
      readDeviceCredentials: async () => current, ACCOUNT_BALANCE_REFRESH_MS,
      queryDeviceUsage: query, updateCurrentDeviceUsage: vi.fn(), removeCurrentDeviceCredentials: remove,
      providerSync: () => ({ refresh }), updateDeviceState: update, readDeviceState: readState,
      disconnectedDeviceState: (message: string) => ({ status: 'disconnected', message })
    })
    return { state, refresh, remove, query, update, readState, wallet, write, current: () => current, replace: (value: any) => { current = value } }
  }

  it('reads the signed-in wallet on a custom API without using its model key or displaying the legacy zero', async () => {
    const h = usage()
    h.replace({ ...legacy, provider: 'custom', balanceCents: '0' })
    expect(h.state.publicDeviceState(h.current()).walletBalanceCents).toBeUndefined()
    expect(await h.state.refreshDeviceUsage({ balanceOnly: true })).toMatchObject({ provider: 'custom', walletBalanceCents: '79895' })
    h.wallet.mockResolvedValueOnce(null)
    await expect(h.state.refreshDeviceUsage({ balanceOnly: true })).rejects.toThrow()
    expect(h.query).not.toHaveBeenCalled()
    expect(h.state.publicDeviceState(h.current()).walletBalanceCents).toBe('79895')
  })

  it('refreshes a free account wallet once for concurrent requests, persists it and bypasses the timer cache on click', async () => {
    const h = usage()
    const [paid, free] = secondary.connections
    h.replace({ ...legacy, balanceCents: '279219', account: free.account, apiKey: free.apiKey, sync: { ...secondary, defaultAccount: free.account, connections: [paid, free] } })
    const states = await Promise.all([h.state.refreshDeviceUsage(), h.state.refreshDeviceUsage({ balanceOnly: true })])
    expect(h.wallet).toHaveBeenCalledTimes(1)
    expect(h.query).not.toHaveBeenCalled()
    expect(states[0]).toMatchObject({ billing: 'free', walletBalanceCents: '79895' })
    expect(states[1]).toEqual(states[0])
    expect(h.state.publicDeviceState(h.current())).toEqual(states[0])
    expect(await h.state.refreshDeviceUsage()).toEqual(states[0])
    h.wallet.mockResolvedValueOnce('0')
    expect(await h.state.refreshDeviceUsage({ balanceOnly: true })).toMatchObject({ billing: 'free', walletBalanceCents: '0' })
    expect(h.wallet).toHaveBeenCalledTimes(2)
  })

  it.each(['free', 'paid'])('refreshes the %s balance when its snapshot reaches 30 seconds', async route => {
    const h = usage()
    const now = Date.now()
    h.state.Date = class extends Date { static now() { return now } }
    const read = route === 'free' ? h.wallet : h.query
    const checkedAt = (age: number) => new Date(now - age).toISOString()
    const seed = (age: number) => {
      const current = h.current()
      if (route === 'free') h.replace({ ...legacy, account: 'trial:one', balanceCheckedAt: checkedAt(age) })
      else h.replace({ ...current, usage: { ...current.usage, checkedAt: checkedAt(age) } })
    }
    seed(29_999)
    await h.state.refreshDeviceUsage()
    expect(read).not.toHaveBeenCalled()
    seed(30_000)
    await h.state.refreshDeviceUsage()
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('keeps the last balance on failure and accepts a retry on a legacy free-only account', async () => {
    const h = usage()
    h.replace({ ...legacy, balanceCents: '279219', account: 'trial:one' })
    h.wallet.mockRejectedValueOnce(new Error('offline'))
    await expect(h.state.refreshDeviceUsage({ balanceOnly: true })).rejects.toThrow('offline')
    expect(h.write).not.toHaveBeenCalled()
    expect(h.current().balanceCents).toBe('279219')
    expect(await h.state.refreshDeviceUsage({ balanceOnly: true })).toMatchObject({ walletBalanceCents: '79895' })
    expect(h.query).not.toHaveBeenCalled()
  })

  it('uses a paid key from the same device account if the linked identity is unavailable', async () => {
    const h = usage()
    const [paid, free] = secondary.connections
    h.replace({ ...legacy, apiKey: free.apiKey, account: free.account, sync: { ...secondary, defaultAccount: free.account } })
    h.wallet.mockResolvedValueOnce(null)
    h.state.queryDeviceUsage = vi.fn(async () => ({ balanceCents: '79895', checkedAt: new Date().toISOString() }))
    expect(await h.state.refreshDeviceUsage({ balanceOnly: true })).toMatchObject({ walletBalanceCents: '79895', billing: 'free' })
    expect(h.state.queryDeviceUsage).toHaveBeenCalledWith(legacy.siteUrl, paid.apiKey, expect.anything())
    expect(h.current().usage).toBeUndefined()
  })

  it('drops a wallet response if the active account has changed', async () => {
    const h = usage()
    h.wallet.mockImplementationOnce(async () => { h.replace({ ...h.current(), username: 'other-owner' }); return '79895' })
    await expect(h.state.refreshDeviceUsage({ balanceOnly: true })).rejects.toThrow('账号连接已变化')
    expect(h.write).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
  })

  it('does not import website routes on a usage 401 and retains the catalog and last usage', async () => {
    const h = usage(), previous = h.current()
    h.refresh.mockImplementation(async () => h.replace({ ...previous, account: 'secondary', apiKey: 'new-paid-key', baseUrl: 'https://paid.invalid/v1', sync: { ...secondary, defaults: previous.sync.defaults } }))
    const result = await h.state.refreshDeviceUsage()
    expect(result).toMatchObject({ status: 'connected', account: 'ls', balanceCents: '123', message: '用量暂不可用，已保留现有连接；请手动刷新连接' })
    expect(h.current().sync.defaults).toEqual(previous.sync.defaults)
    expect(h.current().sync.connections).toHaveLength(2)
    expect(h.current().usage).toEqual(previous.usage)
    expect(h.refresh).not.toHaveBeenCalled(); expect(h.query).toHaveBeenCalledOnce(); expect(h.remove).not.toHaveBeenCalled()
  })

  it('retains every connection and usage snapshot when v2 discovery also fails', async () => {
    const h = usage(), previous = h.current()
    h.refresh.mockRejectedValueOnce(new Error('offline'))
    expect(await h.state.refreshDeviceUsage()).toMatchObject({ status: 'connected', balanceCents: '123', message: expect.stringContaining('已保留现有连接') })
    expect(h.current()).toBe(previous); expect(h.remove).not.toHaveBeenCalled()
  })

  it('does not refresh or remove the new account after an old usage response arrives late', async () => {
    const h = usage(), previous = h.current()
    h.query.mockImplementationOnce(async () => { h.replace({ ...previous, username: 'other-owner' }); throw new DeviceApiError('unauthorized', 401) })
    await expect(h.state.refreshDeviceUsage()).resolves.toMatchObject({ username: 'other-owner' })
    expect(h.refresh).not.toHaveBeenCalled(); expect(h.remove).not.toHaveBeenCalled(); expect(h.update).not.toHaveBeenCalled()
  })

  it('notifies live renderers after a durable discovery write without resetting AI preferences', async () => {
    const notifications: string[] = []
    const previous = { ...legacy, sync: { ...secondary, selectionRevision: 7 } }
    let dependencies: any
    const state = production(['providerSync'], {
      ProviderSyncService: class { constructor(value: unknown) { dependencies = value } }, providerSyncService: undefined,
      readDeviceCredentials: async () => previous, providerOwnerKey, deviceStateWrites: { run: (call: () => unknown) => call() },
      writeDeviceCredentialsUnlocked: vi.fn(async value => { notifications.push('saved'); return value }),
      emitProviderConnectionsChanged: () => notifications.push('device:state'), emitAiSelection: vi.fn(), emitAiPreferences: () => notifications.push('device:aiPreferences'),
      quotaModelAvailabilityCache: new Map(), scannedModelCapabilities: new Map(), readBeginnerAiPreferences: vi.fn(), activeAiRuns: new Map()
    })
    state.providerSync()
    await dependencies.write(previous, secondary)
    expect(notifications).toEqual(['saved', 'device:state'])
  })

  it('broadcasts a newly pinned binding without clearing another surface or defaults', async () => {
    const emitted = vi.fn(), previous = { ...legacy, sync: { ...secondary, bindings: { workspace: { model: 'chosen-model', account: 'secondary', billing: 'quota', reasoningLevel: 'medium' } } } }
    let dependencies: any
    const state = production(['providerSync'], {
      ProviderSyncService: class { constructor(value: unknown) { dependencies = value } }, providerSyncService: undefined,
      readDeviceCredentials: async () => previous, providerOwnerKey, deviceStateWrites: { run: (call: () => unknown) => call() },
      writeDeviceCredentialsUnlocked: async (value: unknown) => value, emitProviderConnectionsChanged: vi.fn(), emitAiSelection: emitted,
      quotaModelAvailabilityCache: new Map(), scannedModelCapabilities: new Map(), readBeginnerAiPreferences: vi.fn(), activeAiRuns: new Map()
    })
    state.providerSync()
    const pinned = { ...previous.sync.bindings.workspace, group: 'group-b' }
    await dependencies.write(previous, { ...previous.sync, bindings: { workspace: pinned } })
    expect(emitted).toHaveBeenCalledExactlyOnceWith('workspace', pinned, false)
  })
})

describe('local disconnect main integration', () => {
  function disconnect(options: { sync?: typeof secondary; session?: { owner: string; token: string } | null } = {}) {
    const networkFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(null, { status: 204 }))
    const removed: string[] = []
    const credentials = { ...legacy, ...(options.sync ? { sync: options.sync } : {}) }
    const state = production(['disconnectDeviceLocally'], {
      providerSyncService: { busy: false, invalidate: vi.fn() },
      quotaModelSwitchInProgress: false,
      deviceAuthorizationController: new AbortController(),
      stopRemoteClient: vi.fn(async () => {}),
      activeAiRuns: new Map(), aiAbortControllers: new Map(),
      readDeviceCredentials: async () => credentials,
      quotaSessionStore: () => ({ read: async () => options.session === undefined ? { owner: providerOwnerKey(credentials), token: 'session-token' } : options.session }),
      providerOwnerKey, fetch: vi.fn(), networkFetch,
      deviceStateWrites: { run: (call: () => unknown) => call() },
      fs: { rm: async (target: string) => { removed.push(target) } },
      deviceCredentialsFile: () => '/tmp/device-credentials.json',
      quotaRouter: () => ({ reset: vi.fn(async () => {}) }),
      quotaConfiguration: { begin: () => 1, finish: vi.fn() },
      updateDeviceState: vi.fn(async value => value),
      disconnectedDeviceState: (message: string) => ({ status: 'disconnected', message })
    })
    return { state, networkFetch, removed }
  }

  it('revokes the website session through the proxied transport', async () => {
    const h = disconnect({ sync: secondary })
    await expect(h.state.disconnectDeviceLocally()).resolves.toMatchObject({ status: 'disconnected' })
    expect(h.networkFetch).toHaveBeenCalledTimes(1)
    expect(String(h.networkFetch.mock.calls[0][0])).toBe('https://fixture.invalid/api/device/session')
    expect(h.networkFetch.mock.calls[0][1]).toMatchObject({ method: 'DELETE', headers: { Authorization: 'Bearer session-token' } })
    expect(h.removed).toEqual(['/tmp/device-credentials.json'])
  })

  it('skips the revoke when no website session is stored', async () => {
    const h = disconnect({ sync: secondary, session: null })
    await expect(h.state.disconnectDeviceLocally()).resolves.toMatchObject({ status: 'disconnected' })
    expect(h.networkFetch).not.toHaveBeenCalled()
  })
})
