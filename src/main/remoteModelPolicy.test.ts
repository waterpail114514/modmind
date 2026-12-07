import { afterEach, expect, it, vi } from 'vitest'
import { bundledModelPolicy, modelPolicy, setModelPolicy } from '../shared/modelPolicy'
import { quotaCatalogLabels, quotaModelDisplayMetadata, type QuotaModelCatalog } from '../shared/quotaModels'
import { installModelContextRegistry, resolveModelContextBudget } from './modelContextRegistry'
import contextSnapshot from './modelContextRegistry.json'
import { createModelPolicyClient, parseModelPolicy } from './remoteModelPolicy'
import { managedWorkbenchSelection } from './smartWorkflow'
import { visibleWorkbenchTiers } from '../shared/smartWorkflow'
import { chooseAvailableQuotaModel } from './quotaModelPreferences'

const site = 'https://example.test'
const id = 'gpt-policy-test'
const choice = { id, billing: 'quota', account: 'ls', group: 'test', available: true, modelEvidence: 'verified', routeCurrent: true }
const catalog = { connected: true, canSwitch: true, billing: 'quota', models: [choice] } as QuotaModelCatalog

function changedPolicy() {
  const policy = structuredClone(bundledModelPolicy)
  policy.models.push({ id, name: 'New model', family: 'GPT', description: 'Updated introduction', recommended: true })
  policy.recommendations = [{ ids: [id] }]
  policy.levels.balanced[2].models = [id]
  policy.levels.balanced[1].models = [id]
  policy.onboarding.sol = { name: 'New card', models: [id] }
  return policy
}

afterEach(() => {
  setModelPolicy(bundledModelPolicy)
  installModelContextRegistry()
  vi.useRealTimers()
})

it('applies per-tier route priorities and restrictions only within verified available routes', async () => {
  const id = 'gpt-6.2-sol'
  const current = { ...catalog.models[0], id, account: 'primary', group: 'current' }
  const ls = { ...current, account: 'ls', group: 'ls-group', routeCurrent: false }
  const secondary = { ...ls, account: 'secondary', group: 'selected-group' }
  const other = { ...secondary, group: 'other-group' }
  const all = { ...catalog, models: [current, ls, other, secondary] }
  const plan = { small: false, concurrency: false }
  const select = (directory: QuotaModelCatalog) => managedWorkbenchSelection(directory, 'balanced', plan)?.selection
  expect(select(all)).toMatchObject({ account: 'primary' })
  expect(select({ ...all, models: [other, ls, secondary] })).toMatchObject({ account: 'ls' })

  const policy = structuredClone(bundledModelPolicy)
  policy.managedRoutes.balanced = { preferred: [{ account: 'secondary', group: 'selected-group' }, { account: 'ls' }], preferCurrent: false, allowOtherRoutes: false }
  const client = createModelPolicyClient(vi.fn(), async url => String(url).endsWith('modelPolicy.json')
    ? Response.json(policy) : new Response(null, { status: 503 }))
  await client.refresh(site)
  expect(select(all)).toMatchObject({ account: 'secondary', group: 'selected-group' })
  expect(select({ ...all, models: [current, ls, { ...secondary, modelEvidence: 'unknown' }] })).toMatchObject({ account: 'ls' })
  expect(select({ ...all, stale: true })).toBeUndefined()
  expect(select({ ...all, canSwitch: false })).toBeUndefined()
  expect(managedWorkbenchSelection(all, 'balanced', plan, { model: id, account: 'primary', group: 'current', billing: 'quota', reasoningLevel: 'high' })).toBeUndefined()
  const unlisted = { ...all, models: [other] }
  expect(select(unlisted)).toBeUndefined()
  expect(visibleWorkbenchTiers(unlisted)).toEqual(['quick', 'craft'])
  expect(managedWorkbenchSelection(all, 'quick', plan)?.selection.account).toBe('primary')
})

it('uses the policy default for a new selection and replacement order for an unavailable saved model', () => {
  const ids = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-6.2-sol', 'gpt-6.1-terra']
  expect(chooseAvailableQuotaModel(ids)).toBe('gpt-6.2-sol')
  expect(chooseAvailableQuotaModel(ids, 'gpt-5.6-sol')).toBe('gpt-5.6-sol')
  expect(chooseAvailableQuotaModel(ids, 'removed')).toBe('gpt-6.1-terra')
  expect(chooseAvailableQuotaModel(ids.slice(0, 3), 'removed')).toBe('gpt-6.2-sol')
  expect(chooseAvailableQuotaModel(ids.slice(0, 2), 'removed')).toBe('gpt-5.6-terra')
})

it('adopts remote metadata, verified routing, recommendations and onboarding, then restores both local tables offline', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const before = quotaCatalogLabels({ id })
  const policy = changedPolicy()
  const local = resolveModelContextBudget(id)
  const registry = { schemaVersion: 1, providers: { test: { models: { [id]: [125000, null, 12000, 0] } } } }
  let offline = false
  const changed = vi.fn()
  const client = createModelPolicyClient(changed, async (url) => {
    if (offline) throw new Error('offline')
    return Response.json(String(url).endsWith('/modelPolicy.json') ? policy : registry)
  })
  await client.refresh(site)
  expect(modelPolicy().onboarding.sol.name).toBe('New card')
  expect(quotaModelDisplayMetadata(before)).toMatchObject({ name: 'New model', description: 'Updated introduction' })
  const plan = { small: false, concurrency: false }
  expect(managedWorkbenchSelection(catalog, 'balanced', plan)?.selection.model).toBe(id)
  expect(managedWorkbenchSelection(catalog, 'balanced', plan, undefined, undefined, 'inspiration')?.selection.model).toBe(id)
  expect(managedWorkbenchSelection({ ...catalog, models: [] }, 'balanced', plan)).toBeUndefined()
  expect(resolveModelContextBudget(id)).toMatchObject({ contextWindow: 125000, source: 'registry' })
  expect(resolveModelContextBudget(id, { declaredContextWindow: 100000 })).toMatchObject({ contextWindow: 100000, source: 'declared' })
  expect(resolveModelContextBudget(id, { declaredContextWindow: 100000, contextWindow: 64000 })).toMatchObject({ contextWindow: 64000, source: 'override' })
  offline = true
  vi.setSystemTime(Date.now() + 16 * 60_000)
  await client.refresh(site)
  expect(changed).toHaveBeenCalledTimes(2)
  expect(modelPolicy()).toBe(bundledModelPolicy)
  expect(resolveModelContextBudget(id)).toEqual(local)
  expect(managedWorkbenchSelection(catalog, 'balanced', plan)).toBeUndefined()
})

it('accepts the shipped schema and uses each original section when its update is malformed', () => {
  const input = structuredClone(bundledModelPolicy)
  const parsedLocal = parseModelPolicy(input)
  expect(parsedLocal).toEqual(input)
  for (const key of Object.keys(input) as (keyof typeof input)[]) expect(parsedLocal[key]).toBe(input[key])
  expect(() => installModelContextRegistry(contextSnapshot)).not.toThrow()
  const policy = changedPolicy()
  const parsed = parseModelPolicy({ ...policy, models: [...policy.models, policy.models[0]], levels: {}, onboarding: null })
  expect(parsed.models).toBe(bundledModelPolicy.models)
  expect(parsed.onboarding).toBe(bundledModelPolicy.onboarding)
  expect(parsed.levels).toBe(bundledModelPolicy.levels)
  expect(parsed.recommendations).toEqual(policy.recommendations)
  expect(parseModelPolicy({ ...policy, managedRoutes: { quick: {} } }).managedRoutes).toBe(bundledModelPolicy.managedRoutes)
})

it('retains the new routing table when the server still publishes a legacy policy', () => {
  const { routingVersion, ...legacy } = changedPolicy()
  expect(routingVersion).toBe(2)
  const parsed = parseModelPolicy(legacy)
  expect(parsed.levels).toBe(bundledModelPolicy.levels)
  expect(parsed.onboarding.sol.name).toBe('New card')
})

it('coalesces concurrent reads, revalidates each file separately and drops the failed file’s ETag for the retry', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const policy = changedPolicy()
  const context = { schemaVersion: 1, providers: { test: { models: { [id]: [140000, null, null, 0] } } } }
  let round = 0
  const requests: { policy: boolean; etag: string | null }[] = []
  const client = createModelPolicyClient(vi.fn(), async (url, init) => {
    const isPolicy = String(url).endsWith('modelPolicy.json')
    requests.push({ policy: isPolicy, etag: new Headers(init?.headers).get('If-None-Match') })
    if (round === 1) return isPolicy ? new Response(null, { status: 304 }) : Response.json({ schemaVersion: 2 })
    return Response.json(isPolicy ? policy : context, { headers: { etag: isPolicy ? '"policy"' : '"context"' } })
  })
  await Promise.all([client.refresh(site), client.refresh(site)])
  expect(requests).toHaveLength(2)
  round = 1
  vi.setSystemTime(Date.now() + 16 * 60_000)
  await client.refresh(site)
  expect(modelPolicy().onboarding.sol.name).toBe('New card')
  expect(resolveModelContextBudget(id).source).toBe('fallback')
  expect(requests.slice(-2)).toEqual([{ policy: true, etag: '"policy"' }, { policy: false, etag: '"context"' }])
  round = 2
  vi.setSystemTime(Date.now() + 61_000)
  await client.refresh(site)
  expect(requests).toHaveLength(5)
  expect(requests[4]).toEqual({ policy: false, etag: null })
  expect(resolveModelContextBudget(id).contextWindow).toBe(140000)
})
