import Ajv, { type AnySchema } from 'ajv'
import { boundedJson } from './boundedJson'
import { installModelContextRegistry } from './modelContextRegistry'
import { networkFetch, type ProxiedFetch } from './networkRequest'
import { bundledModelPolicy, modelPolicy, setModelPolicy, type ModelPolicy } from '../shared/modelPolicy'
import { PAID_PROVIDER_ACCOUNTS } from '../shared/providerAccounts'

const text = { type: 'string', minLength: 1, maxLength: 256, pattern: '^[^\\u0000-\\u001f]+$' }
const list = (items: AnySchema, maxItems = 512, minItems = 0) => ({ type: 'array', items, minItems, maxItems })
const object = (properties: Record<string, AnySchema>, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false })
const ids = { ...list(text, 512, 1), uniqueItems: true }
const card = object({ name: text, models: ids })
const effort = { enum: ['low', 'medium', 'high', 'xhigh', 'max'] }
const level = object({ models: ids, effort, fallbackEffort: effort, preferAdvertisedXhigh: { type: 'boolean' } }, ['models', 'effort'])
const levels = list(level, 5, 5)
const managedRoutes = object({
  preferred: { ...list(object({ account: { enum: PAID_PROVIDER_ACCOUNTS }, group: { ...text, maxLength: 512 } }, ['account']), 128), uniqueItems: true },
  allowOtherRoutes: { type: 'boolean' }, preferCurrent: { type: 'boolean' }
})
const schemas = {
  models: list(object({ id: text, name: text, family: text, description: { type: 'string', maxLength: 2048 }, recommended: { type: 'boolean' } }), 4096, 1),
  familyOrder: ids, modelOrder: ids, geminiPrimary: ids,
  geminiAliases: { type: 'object', maxProperties: 512, propertyNames: text, additionalProperties: text },
  recommendations: list(object({ ids, billing: { enum: ['free', 'quota'] }, matchGeminiAliases: { type: 'boolean' } }, ['ids']), 64),
  onboarding: object({ sol: card, deepseek: card }), levels: object({ quick: levels, balanced: levels, craft: levels, gemini: levels }),
  managedRoutes: object({ quick: managedRoutes, balanced: managedRoutes, craft: managedRoutes }),
  geminiRoute: object({ account: text, groupIds: list(text), familyLabels: ids, relayLabels: ids }),
  escalation: object({ from: text, to: text }), defaultModel: text, replacementOrder: ids
} satisfies Record<Exclude<keyof ModelPolicy, 'schemaVersion' | 'routingVersion'>, AnySchema>
const ajv = new Ajv({ ownProperties: true })
const fields = Object.entries(schemas).map(([key, schema]) => ({ key, valid: ajv.compile(schema) }))

// 各顶层字段独立校验，合格的整项替换内置值。发布 models 时须带上完整列表；levels 还须匹配 routingVersion。
export function parseModelPolicy(input: unknown): ModelPolicy {
  const data = input as Record<string, unknown> | null
  if (!data || data.schemaVersion !== 1) throw new Error('Unsupported model policy')
  const policy = { ...bundledModelPolicy }
  for (const { key, valid } of fields) {
    if (key === 'levels' && data.routingVersion !== bundledModelPolicy.routingVersion) continue
    if (Object.hasOwn(data, key) && valid(data[key])) Object.assign(policy, { [key]: data[key] })
  }
  if (new Set(policy.models.map(model => model.id)).size !== policy.models.length) policy.models = bundledModelPolicy.models
  return policy
}

const refreshInterval = 15 * 60_000
const retryInterval = 60_000

/** 两份官网文件各自保存 ETag 和重试时间。304 沿用内存数据，读取或解析失败只让本文件静默回到随包值。 */
function publicFile(name: string, limit: number, apply: (value?: unknown) => void, fetcher: ProxiedFetch) {
  let etag: string | undefined, nextCheck = 0, lastAttempt = -Infinity, site = ''
  let pending: Promise<void> | undefined
  return (base: string, force: boolean) => {
    if (pending) return pending
    const now = Date.now()
    if (site !== base) { site = base; etag = undefined; nextCheck = 0; lastAttempt = -Infinity }
    if (now < nextCheck && (!force || now - lastAttempt < 5_000)) return Promise.resolve()
    lastAttempt = now
    pending = (async () => {
      try {
        const url = new URL('/device-model-config/v1/' + name, base)
        const response = await fetcher(url, { redirect: 'error', cache: 'no-cache', signal: AbortSignal.timeout(5000),
          headers: etag ? { 'If-None-Match': etag } : {} })
        if (!(etag && response.status === 304)) {
          if (response.status !== 200) {
            await response.body?.cancel()
            throw new Error('Model data unavailable')
          }
          apply(await boundedJson(response, limit))
          etag = response.headers.get('etag') ?? undefined
        }
        nextCheck = Date.now() + refreshInterval
      } catch {
        etag = undefined
        apply()
        nextCheck = Date.now() + retryInterval
      }
    })().finally(() => { pending = undefined })
    return pending
  }
}

export function createModelPolicyClient(changed: (policy: ModelPolicy) => void, fetcher: ProxiedFetch = networkFetch) {
  const policy = publicFile('modelPolicy.json', 1024 * 1024, value => {
    const next = value === undefined ? bundledModelPolicy : parseModelPolicy(value)
    if (JSON.stringify(next) === JSON.stringify(modelPolicy())) return
    setModelPolicy(next)
    changed(next)
  }, fetcher)
  const context = publicFile('modelContextRegistry.json', 4 * 1024 * 1024, installModelContextRegistry, fetcher)
  return {
    refresh(base: string, force = false) { return Promise.all([policy(base, force), context(base, force)]) }
  }
}
