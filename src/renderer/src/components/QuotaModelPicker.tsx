import { useModelPolicy } from '../useModelPolicy'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { LoaderCircle, RotateCcw, Search } from 'lucide-react'
import type { AiModelInfo, BeginnerAiPreferences, DeviceConnectionState } from '../../../shared/types'
import { workbenchTierName, type WorkbenchModelChoices } from './workbenchModelChoices'
import { visibleWorkbenchTiers } from '../../../shared/smartWorkflow'
import type { AiModelSelection } from '../../../shared/aiSelection'
import type { QuotaModelCatalog, QuotaModelSelection, QuotaModelSwitchResult } from '../../../shared/quotaModels'
import { quotaModelDisplayMetadata, quotaModelOptionKey } from '../../../shared/quotaModels'
import { deviceModelCatalogKey } from '../../../shared/deviceModelCatalog'
import { loadQuotaModelCatalog } from '../loadQuotaModelCatalog'
import './quota-model-picker.css'
import gptCharacter from '../assets/model-characters/gpt.webp'
import geminiCharacter from '../assets/model-characters/gemini.webp'
import claudeCharacter from '../assets/model-characters/claude.webp'
import grokCharacter from '../assets/model-characters/grok.webp'
import glmCharacter from '../assets/model-characters/glm.webp'
import kimiCharacter from '../assets/model-characters/kimi.webp'
import deepseekCharacter from '../assets/model-characters/deepseek.webp'
import qwenCharacter from '../assets/model-characters/qwen.webp'
import minimaxCharacter from '../assets/model-characters/minimax.webp'
import modmindCharacter from '../assets/model-characters/modmind.webp'
import QuotaModelCharacter from './QuotaModelCharacter'
import QuotaModelFamilies from './QuotaModelFamilies'
import ModelCatalogRows, { filterWorkbenchModelCatalog, isVisibleCatalogModel, modelCatalogFamilies, modelCatalogFailure, modelCatalogKey, modelCatalogRouteLabel, modelCatalogSelection } from './ModelCatalogRows'
import { useModelSwitchCooldowns } from '../lib/modelSwitchCooldown'

const familyCharacters: Record<string, string> = {
  推荐: modmindCharacter, 全部: modmindCharacter,
  GPT: gptCharacter, Gemini: geminiCharacter, Claude: claudeCharacter, Grok: grokCharacter, GLM: glmCharacter,
  Kimi: kimiCharacter, DeepSeek: deepseekCharacter, Qwen: qwenCharacter, MiniMax: minimaxCharacter
}
const familyCharactersByLower = Object.fromEntries(Object.entries(familyCharacters).map(([name, art]) => [name.toLowerCase(), art]))
export function quotaModelFamilyCharacter(family: string): string | undefined {
  return familyCharacters[family] ?? familyCharactersByLower[family.toLowerCase()]
}

export default function QuotaModelPicker({ active = true, preferences, device, disabled, onSelectModel, children, managedModel, workspaceSelection }: {
  active?: boolean
  managedModel?: WorkbenchModelChoices
  workspaceSelection?: AiModelSelection
  preferences: BeginnerAiPreferences; device: DeviceConnectionState; disabled: boolean
  onSelectModel: (model: string, selection: QuotaModelSelection) => Promise<QuotaModelSwitchResult | null>; children: ReactNode
}) {
  useModelPolicy()
  const [catalog, setCatalog] = useState<QuotaModelCatalog | null>(null)
  const [family, setFamily] = useState('推荐')
  const [animateFamily, setAnimateFamily] = useState(false)
  const [familyDirection, setFamilyDirection] = useState<'next' | 'previous'>('next')
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [switching, setSwitching] = useState<string | null>(null)
  const [feedback, setFeedback] = useState('')
  const [failed, setFailed] = useState(false)
  const [selectionError, setSelectionError] = useState<{ model: string; account?: string; message: string }>()
  const request = useRef(0)
  const mounted = useRef(true)
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const retryTimer = useRef<ReturnType<typeof setTimeout>>()
  const discovery = useRef(false)
  const switchTicket = useRef(0)
  // A route that just failed here is held briefly instead of being re-clicked forever.
  const cooldowns = useModelSwitchCooldowns()
  const clearCooldowns = cooldowns.clear
  const catalogIdentity = useRef<string>()
  const catalogOwner = useRef<string>()
  const ownerIdentity = device.status === 'disconnected' ? undefined : JSON.stringify([device.siteUrl, device.username, device.provider, device.providerId])
  if (device.status === 'connected') catalogIdentity.current = deviceModelCatalogKey(device)
  else if (device.status === 'disconnected') catalogIdentity.current = undefined
  const load = useCallback(async (force = false, discover = false) => {
    if (discovery.current) return
    if (discover) { discovery.current = true; setScanning(true) }
    const sequence = ++request.current
    setLoading(true)
    try {
      const value = await loadQuotaModelCatalog(saved => {
        if (mounted.current && sequence === request.current) setCatalog(saved)
      }, discover, force)
      if (mounted.current && sequence === request.current) {
        const warning = value.stale ? value.message ?? '' : ''
        setCatalog(value); setFeedback(warning); setFailed(Boolean(warning))
      }
    } catch {
      if (mounted.current && sequence === request.current) { setFeedback('无法读取模型列表，请重试'); setFailed(true) }
    } finally {
      if (discover) { discovery.current = false; if (mounted.current) setScanning(false) }
      if (mounted.current && sequence === request.current) setLoading(false)
    }
  }, [])
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; request.current++; clearTimeout(retryTimer.current) }
  }, [])
  useEffect(() => {
    if (catalogOwner.current !== ownerIdentity) { request.current++; setCatalog(null); setSelectionError(undefined) }
    catalogOwner.current = ownerIdentity
  }, [ownerIdentity])
  useEffect(() => {
    const element = root.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      const gap = Math.max(0, entry.contentRect.width - 515)
      element.style.setProperty('--character-opacity', String(Math.min(1, gap / 280)))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [device.provider])
  useEffect(() => {
    if (device.provider === 'custom' || !catalogIdentity.current) return
    let started = false
    const observer = new IntersectionObserver(entries => {
      if (!started && entries.some(entry => entry.isIntersecting)) { started = true; void load(); observer.disconnect() }
    })
    if (root.current) observer.observe(root.current)
    return () => { observer.disconnect(); if (!discovery.current) request.current++ }
  }, [catalogIdentity.current, preferences.model, preferences.account, preferences.group, load])
  useLayoutEffect(() => {
    const element = list.current, content = rows.current
    if (!element || !content || device.provider === 'custom' || query.trim()) return
    const measure = (): void => {
      // Measure the rows, never the frame whose minimum height we update. Keep
      // the last useful size during loading and in empty/search states.
      const bottom = content.getBoundingClientRect().height
      if (bottom > 0) element.style.setProperty('--character-frame-height', `${Math.max(560, Math.ceil(bottom) + 16)}px`)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(content)
    return () => observer.disconnect()
  }, [device.provider, family, query, catalog])
  if (device.provider === 'custom') return <>{children}</>
  // Unverified candidates stay listed and selectable: the route is unknown, not
  // absent. The row shows a "待验证" mark and the server answers with a reason.
  const allModels = catalog?.models ?? []
  const models = allModels.filter(isVisibleCatalogModel)
  const families = modelCatalogFamilies(models)
  const activeFamily = families.includes(family) ? family : '推荐'
  const tier = managedModel?.tier
  const selectionRequired = !tier && catalog?.selectionRequired
  const current = workspaceSelection?.model ?? catalog?.currentModel ?? preferences.model
  const currentKey = workspaceSelection ? quotaModelOptionKey(current, workspaceSelection.billing ?? 'quota', workspaceSelection.account, workspaceSelection.group) : catalog?.currentOptionKey ?? quotaModelOptionKey(current, device.billing === 'free' ? 'free' : 'quota', preferences.account, preferences.group)
  const currentOption = allModels.find(model => modelCatalogKey(model) === currentKey)
  const visible = filterWorkbenchModelCatalog(models, activeFamily, query, tier ? undefined : currentKey)
  // Mid-switch the list stays usable: a click replaces the queued target.
  const busy = disabled || scanning
  const character = !query.trim() && visible.length > 0 ? quotaModelFamilyCharacter(activeFamily) : undefined
  const tierChoices: WorkbenchModelChoices | undefined = managedModel && { ...managedModel, availableTiers: catalog ? visibleWorkbenchTiers(catalog) : managedModel.availableTiers, onTierChange: async tier => {
    const saved = await managedModel.onTierChange(tier)
    if (saved && mounted.current) {
      setSelectionError(undefined)
      setFailed(false)
      setFeedback('')
    }
    return saved
  } }
  const switchModel = async (option: AiModelInfo) => {
    const model = option.id, selection = modelCatalogSelection(option)
    const key = modelCatalogKey(option)
    // A route that just failed here waits out its cooldown; the countdown is visible
    // on the row, so this never looks like an ignored click.
    const wait = cooldowns.remaining(key)
    if (wait > 0) {
      setFailed(true)
      setSelectionError({ model, account: option.account, message: `这条线路刚刚切换失败，${wait} 秒后可以再试。${cooldowns.reasonFor(key) ? `原因：${modelCatalogFailure(cooldowns.reasonFor(key))}` : ''}` })
      return
    }
    // A click during a running switch is queued by the caller; reflect it at once
    // instead of returning silently. The spinner belongs to the newest click, so a
    // superseded call must not clear it while the queued one is still running.
    const ticket = ++switchTicket.current
    setSwitching(key); setFailed(false); setSelectionError(undefined); setFeedback(`正在切换到 ${quotaModelDisplayMetadata(option).name}…`)
    request.current++
    clearTimeout(retryTimer.current)
    setLoading(false)
    try {
      const result = await onSelectModel(model, selection)
      if (!mounted.current || ticket !== switchTicket.current) return
      if (!result) { setFeedback('已选择更新的模型，正在按最后一次选择切换…'); return }
      setCatalog(result.catalog); setFailed(result.status !== 'ok'); setFeedback(result.status === 'ok' ? '' : modelCatalogFailure(result.message))
      if (result.status === 'ok') cooldowns.forget(key)
      else {
        cooldowns.remember(key, result.message)
        setSelectionError({ model, account: option.account, message: modelCatalogFailure(result.message) })
      }
      if (result.status !== 'ok' && !result.requiresProviderSync) retryTimer.current = setTimeout(() => { void load(true) }, 3500)
    } catch (error) {
      if (mounted.current && ticket === switchTicket.current) {
        const message = modelCatalogFailure(error)
        cooldowns.remember(key, error)
        setFailed(true); setSelectionError({ model, account: option.account, message }); setFeedback(message); void load(true)
      }
    } finally { if (mounted.current && ticket === switchTicket.current) setSwitching(null) }
  }
  // Rows show their own countdown, so a blocked route never looks unresponsive.
  const cooldownFor = (model: AiModelInfo) => {
    const key = modelCatalogKey(model)
    const seconds = cooldowns.remaining(key)
    return seconds > 0 ? { seconds, reason: cooldowns.reasonFor(key) } : undefined
  }
  return <div className="quota-model-picker" ref={root} data-family-motion={animateFamily} data-family-direction={familyDirection}>
    <div className="quota-model-current"><span>{active ? '当前' : '上次选择'} <strong>{tier ? workbenchTierName(tier) : quotaModelDisplayMetadata(currentOption ?? { id: current }).name}{!tier && currentOption?.noCache && <span className="quota-no-cache-mark" title="上游明确标注此线路无缓存">无缓存</span>}</strong>{!tier && currentOption && <span className="quota-model-current-source" title={modelCatalogRouteLabel(currentOption)}>{modelCatalogRouteLabel(currentOption)}</span>}{tier && catalog?.recoveryRequired ? <span role="status">发送时会检查所选模型</span> : selectionRequired ? <span>请重新选择模型</span> : catalog && !catalog.canSwitch ? <span role="status">当前账号暂不可切换线路{catalog.message ? `（${catalog.message}）` : ''}，可点选模型重试<button type="button" className="quota-model-retry" disabled={loading || scanning} onClick={() => { setFeedback(''); setFailed(false); void load(true, true) }}>重新检查</button></span> : null}</span></div>
    <div className="quota-model-filter">
      <QuotaModelFamilies animated={animateFamily}>{families.map(value => <button type="button" key={value} aria-label={value} aria-pressed={activeFamily === value && !query} onClick={event => {
        if (value !== family || query) {
          setAnimateFamily(event.detail > 0)
          setFamilyDirection(families.indexOf(value) > families.indexOf(family) ? 'next' : 'previous')
          setFamily(value); setQuery('')
        }
      }}>{value}</button>)}</QuotaModelFamilies>
      <div className="quota-model-search-actions"><label className="quota-model-search"><Search size={14} aria-hidden="true" /><input type="search" aria-label="搜索模型" placeholder="搜索模型" value={query} onChange={event => { setAnimateFamily(false); setQuery(event.target.value) }} /></label><button type="button" className="icon-button" title="刷新模型与连接" aria-label="刷新模型与连接" disabled={loading || busy} onClick={() => { clearCooldowns(); setFeedback(''); setFailed(false); setSelectionError(undefined); void load(true, true) }}>{loading ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />}</button></div>
    </div>
    <div className={`quota-model-list${character ? ' has-model-character' : ''}`} ref={list} aria-busy={loading}>
      {character && <QuotaModelCharacter family={activeFamily} src={character} animated={animateFamily} direction={familyDirection} />}
      <div className="quota-model-rows" ref={rows} key={query.trim() ? 'search' : activeFamily}>
        {failed && feedback && !selectionError ? <div className="model-catalog-error" role="status">{feedback}</div> : null}
        <ModelCatalogRows managedModel={tierChoices} family={activeFamily} models={visible} catalogModels={models} routeChoiceScope="settings" query={query} currentKey={active && !tier ? currentKey : undefined} currentModelId={active && !tier ? current : undefined} switchingKey={switching} disabled={busy} selectionRequired={selectionRequired || (!tier && catalog?.recoveryRequired)} selectionError={selectionError} cooldownFor={cooldownFor} onSelect={option => void switchModel(option)} emptyState={!models.length && !query.trim() ? <div className="quota-model-empty">{loading ? '正在读取模型列表…' : catalog?.stale ? '模型列表暂不可用，请稍后重试' : device.status === 'connected' ? '暂无可用模型，请稍后重试' : '连接账号后查看可用模型'}</div> : undefined} />
        {device.status !== 'connected' && <button type="button" className="secondary-button compact" onClick={() => void window.modmind.device.authorize().catch(() => { setFailed(true); setFeedback('无法开始授权，请从账号入口重试') })}>连接账号</button>}
      </div>
    </div>
    <details className="quota-model-advanced"><summary>高级设置</summary><fieldset disabled={busy || catalog?.recoveryRequired} aria-label="模型高级设置">
      {children}</fieldset></details>
  </div>
}
