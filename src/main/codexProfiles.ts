import { LOCAL_CODEX_ACCOUNT } from '../shared/aiSelection'
import { sameApiBaseUrl } from '../shared/apiConnection'
import { normalizeModelAutoCompactTokenLimits, normalizeModelContextWindows } from '../shared/modelContext'
import { DEFAULT_REASONING_EFFORT, isReasoningEffort, normalizeReasoningEffortOptions, selectedReasoningEfforts } from '../shared/modelReasoning'
import type { AgentSettings, CodexProfile, CodexProfileInput, ExternalAgentConfiguration } from '../shared/types'
import { validateCodexAutoCompactTokenLimit } from './codexModelCatalog'

interface SecretStorage {
  isEncryptionAvailable(): boolean
  encryptString(value: string): Buffer
  decryptString(value: Buffer): string
}

export function normalizeCodexProfile(input: CodexProfileInput, strict = true): CodexProfile {
  if (!input || typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.id)) throw new Error('连接档案 id 无效')
  if (typeof input.name !== 'string' || typeof input.baseUrl !== 'string' || typeof input.model !== 'string') throw new Error('连接档案字段无效')
  let baseUrl = input.baseUrl.trim()
  if (baseUrl) {
    try {
      const url = new URL(baseUrl)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('API 地址必须为不含账号密码的 HTTP(S) 地址')
      baseUrl = url.toString().replace(/\/$/, '')
    } catch (error) { if (strict) throw error }
  }
  const options = normalizeReasoningEffortOptions(input.reasoningEffortOptions)
  return {
    id: input.id, name: input.name.trim().slice(0, 256) || '未命名连接',
    mode: input.mode === 'local' ? 'local' : 'hosted', baseUrl, model: input.model.trim().slice(0, 512),
    modelContextWindows: normalizeModelContextWindows(input.modelContextWindows),
    declaredModelContextWindows: normalizeModelContextWindows(input.declaredModelContextWindows),
    declaredModelContextInputTokens: normalizeModelContextWindows(input.declaredModelContextInputTokens),
    declaredModelContextOutputTokens: normalizeModelContextWindows(input.declaredModelContextOutputTokens),
    modelAutoCompactTokenLimits: normalizeModelAutoCompactTokenLimits(input.modelAutoCompactTokenLimits),
    reasoningEffortOptions: options,
    reasoningEffort: isReasoningEffort(input.reasoningEffort) && selectedReasoningEfforts(input.model, options).includes(input.reasoningEffort) ? input.reasoningEffort : DEFAULT_REASONING_EFFORT
  }
}

export function codexProfileConfiguration(profile: CodexProfile): ExternalAgentConfiguration {
  const { id: _id, name: _name, ...configuration } = normalizeCodexProfile(profile)
  return configuration
}

/** Resolve from one settings snapshot. Inactive connections never borrow the active key. */
export function resolveCodexProfile(settings: AgentSettings, id: string, keys: Record<string, string>, secrets: SecretStorage): ExternalAgentConfiguration {
  const active = settings.externalAgents?.codex
  if (id === LOCAL_CODEX_ACCOUNT) return active?.mode === 'local' ? { ...active, baseUrl: undefined, apiKey: undefined } : { mode: 'local', executable: active?.executable }
  const profile = settings.codexProfiles?.find(entry => entry.id === id)
  if (!profile) throw new Error('自定义连接已删除，请重新选择模型')
  const configuration = codexProfileConfiguration(profile)
  if (configuration.mode === 'local') return configuration
  let apiKey = id === settings.activeCodexProfileId ? active?.apiKey : ''
  if (!apiKey && keys['codex:' + id] && secrets.isEncryptionAvailable()) {
    try { apiKey = secrets.decryptString(Buffer.from(keys['codex:' + id], 'base64')) } catch { /* Report the recovery action below. */ }
  }
  if (!apiKey) throw new Error('该连接缺少可用的 API Key，请在设置中重新保存')
  return { ...configuration, executable: active?.executable, apiKey }
}

/** Resolve all profile/mirror/key changes before the existing atomic settings write. */
export function synchronizeCodexProfiles(value: AgentSettings, current: AgentSettings, keys: Record<string, string>, secrets: SecretStorage): AgentSettings {
  if (!Array.isArray(value.codexProfiles)) return value
  if (value.codexProfiles.length > 50) throw new Error('最多保存 50 个 API 连接')
  const raws = value.codexProfiles as CodexProfileInput[]
  let profiles = raws.map(profile => normalizeCodexProfile(profile, false))
  if (new Set(profiles.map(profile => profile.id)).size !== profiles.length) throw new Error('连接档案 id 重复')
  let activeId = value.activeCodexProfileId ?? null
  const previous = current.externalAgents?.codex
  let configuration = value.externalAgents?.codex
  // Migrate the original active connection once, before applying edits or clearing a key.
  if (current.activeCodexProfileId === 'legacy-codex' && previous?.mode === 'hosted' && keys.codex) {
    keys['codex:legacy-codex'] ??= keys.codex
  }
  const readKey = (id: string): string => {
    const encrypted = keys[`codex:${id}`]
    if (!encrypted || !secrets.isEncryptionAvailable()) return ''
    try { return secrets.decryptString(Buffer.from(encrypted, 'base64')) } catch { return '' }
  }
  const writeKey = (id: string, input: ExternalAgentConfiguration, oldUrl?: string): void => {
    const key = input.apiKey?.trim()
    if (input.clearApiKey || !sameApiBaseUrl(input.baseUrl, oldUrl) && !key) delete keys[`codex:${id}`]
    else if (key) {
      if (!secrets.isEncryptionAvailable()) throw new Error('系统加密存储不可用，无法保存 API Key')
      keys[`codex:${id}`] = secrets.encryptString(key).toString('base64')
    }
  }
  for (const [index, profile] of profiles.entries()) {
    const old = current.codexProfiles?.find(entry => entry.id === profile.id)
    const input = raws[index]
    if (old && (!sameApiBaseUrl(profile.baseUrl, old.baseUrl) || input.apiKey || input.clearApiKey)) {
      profile.declaredModelContextWindows = undefined
      profile.declaredModelContextInputTokens = undefined
      profile.declaredModelContextOutputTokens = undefined
    }
    if (!old || JSON.stringify(profile) !== JSON.stringify(normalizeCodexProfile(old, false)) || input.apiKey || input.clearApiKey) {
      for (const [model, limit] of Object.entries(profile.modelAutoCompactTokenLimits ?? {})) {
        try {
          validateCodexAutoCompactTokenLimit(model, { baseUrl: profile.baseUrl, contextWindow: profile.modelContextWindows?.[model], declaredContextWindow: profile.declaredModelContextWindows?.[model], declaredMaxOutputTokens: profile.declaredModelContextOutputTokens?.[model], declaredMaxInputTokens: profile.declaredModelContextInputTokens?.[model] }, limit)
        } catch (error) {
          // The connection editor carries existing preferences to the new endpoint.
          if (!old || sameApiBaseUrl(profile.baseUrl, old.baseUrl) || old.modelAutoCompactTokenLimits?.[model] !== limit || old.modelContextWindows?.[model] !== profile.modelContextWindows?.[model]) throw error
          delete profile.modelAutoCompactTokenLimits![model]
        }
      }
      writeKey(profile.id, input, old?.baseUrl ?? (profile.id === 'legacy-codex' ? previous?.baseUrl : undefined))
    }
  }
  const mirrorChanged = JSON.stringify(configuration) !== JSON.stringify(previous)
  if (!profiles.length && configuration?.mode === 'hosted' && mirrorChanged) {
    profiles = [normalizeCodexProfile({ ...configuration, id: 'legacy-codex', name: '默认连接', mode: 'hosted', baseUrl: configuration.baseUrl ?? '', model: configuration.model ?? '' })]
    activeId = 'legacy-codex'
    writeKey(activeId, configuration, previous?.baseUrl)
  }
  if (activeId && activeId !== LOCAL_CODEX_ACCOUNT && !profiles.some(profile => profile.id === activeId)) throw new Error('连接档案不存在')
  if (!activeId && profiles.length) activeId = profiles[0].id
  const active = profiles.find(profile => profile.id === activeId)
  const profileChanged = active && JSON.stringify(active) !== JSON.stringify(current.codexProfiles?.find(profile => profile.id === activeId) && normalizeCodexProfile(current.codexProfiles.find(profile => profile.id === activeId)!, false))
  const switching = activeId !== (current.activeCodexProfileId ?? null)
  const reactivating = active && previous?.mode !== 'hosted' && configuration?.mode === 'hosted' && sameApiBaseUrl(active.baseUrl, configuration.baseUrl) && !configuration.apiKey
  if (active && mirrorChanged && !switching && !profileChanged && !reactivating && configuration?.mode === 'hosted') {
    writeKey(active.id, configuration, previous?.baseUrl)
    const updated = normalizeCodexProfile({ ...active, ...configuration })
    profiles = profiles.map(profile => profile.id === active.id ? updated : profile)
    configuration = { ...configuration, ...codexProfileConfiguration(updated) }
  } else if (active && (switching || profileChanged || reactivating)) {
    const apiKey = readKey(active.id)
    if (active.mode === 'hosted' && switching && !apiKey) throw new Error('该连接缺少 API Key，请先保存密钥')
    configuration = { ...codexProfileConfiguration(active), apiKey, clearApiKey: !apiKey }
  } else if (!active && activeId !== LOCAL_CODEX_ACCOUNT && (current.codexProfiles?.length ?? 0) > 0) {
    configuration = { mode: 'local', clearApiKey: true, apiKey: '' }
  }
  for (const key of Object.keys(keys)) if (key.startsWith('codex:') && !profiles.some(profile => key === `codex:${profile.id}`)) delete keys[key]
  if (configuration?.mode === 'hosted' && activeId) {
    if (configuration.clearApiKey) delete keys[`codex:${activeId}`]
    const apiKey = readKey(activeId)
    if (keys[`codex:${activeId}`]) keys.codex = keys[`codex:${activeId}`]
    else delete keys.codex
    configuration = { ...configuration, apiKey, clearApiKey: !apiKey }
  } else delete keys.codex
  return { ...value, codexProfiles: profiles, activeCodexProfileId: activeId, externalAgents: { ...value.externalAgents, codex: configuration } }
}
