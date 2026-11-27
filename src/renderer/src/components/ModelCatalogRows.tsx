import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { matchingWorkflowTiers, workbenchTierDescriptions, workbenchTierName, type WorkbenchModelChoices } from './workbenchModelChoices'
import { Check, ChevronDown, LoaderCircle } from 'lucide-react'
import type { AiModelInfo } from '../../../shared/types'
import { quotaModelDisplayMetadata, quotaModelOptionKey, type QuotaModelSelection } from '../../../shared/quotaModels'
import { geminiCatalogId, geminiModelCatalogRank, isAdditionalGeminiModel } from '../../../shared/geminiModels'
import { describeAiFailureForUser } from '../../../shared/aiFailure'
import { rawErrorText } from '../../../shared/rawError'
import './model-catalog.css'

export interface CatalogModelGroup { id: string; key: string; routes: AiModelInfo[]; preferred: AiModelInfo }
export interface CatalogProvider { account: string; label: string; billing?: 'quota' | 'free'; kind?: 'paid' | 'free' }
export type ModelRouteChoices = Readonly<Record<string, string>>
const routeChoiceLimit = 1024
const routeChoiceStorageKey = (scope: string): string => `modmind-model-route-choices:${scope}`
export function readModelRouteChoices(raw: string | null): ModelRouteChoices {
  if (!raw || raw.length > 256 * 1024) return {}
  try {
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).filter(([model, key]) => model.length > 0 && model.length <= 256 && typeof key === 'string' && key.length > 0 && key.length <= 2048).slice(-routeChoiceLimit)) as ModelRouteChoices
  } catch { return {} }
}
const storedRouteChoices = (scope: string): ModelRouteChoices => {
  try { return readModelRouteChoices(localStorage.getItem(routeChoiceStorageKey(scope))) } catch { return {} }
}
const saveRouteChoices = (scope: string, choices: ModelRouteChoices): void => {
  try { localStorage.setItem(routeChoiceStorageKey(scope), JSON.stringify(choices)) } catch { /* Choices remain usable in this view. */ }
}
export function modelCatalogProviders(models: AiModelInfo[], connected?: CatalogProvider[]): CatalogProvider[] {
  if (connected) return connected.map(provider => ({ ...provider, billing: provider.kind === 'free' || provider.billing === 'free' ? 'free' : 'quota' }))
  const providers = new Map<string, CatalogProvider>()
  for (const model of models) if (model.account && !providers.has(model.account)) providers.set(model.account, { account: model.account, label: model.providerLabel || model.account, billing: model.billing })
  return [...providers.values()]
}
export function modelCatalogProvider(models: AiModelInfo[], preferred?: string, browsing?: string, providers = modelCatalogProviders(models)): string | undefined {
  return providers.find(provider => provider.account === browsing)?.account
    ?? providers.find(provider => provider.account === preferred)?.account
    ?? providers.find(provider => models.some(model => model.routeCurrent && model.account === provider.account))?.account
    ?? providers[0]?.account
}
export function modelCatalogForProvider<T extends AiModelInfo>(models: T[], account?: string): T[] { return models.filter(model => account ? model.account === account : !model.account) }
export function modelCatalogFailure(error: unknown): string {
  const message = rawErrorText(error)
  if (/已切换线路.*不支持|本组不支持所选模型|所选线路.*不支持.*模型/.test(message)) return '这条线路暂不支持这个模型，请选择其他模型。'
  return describeAiFailureForUser(message)
}
const modelGroupKey = (model: AiModelInfo): string => model.id
export function modelCatalogKey(model: AiModelInfo): string { return model.optionKey ?? (model.account ? quotaModelOptionKey(model.id, model.billing ?? 'quota', model.account, model.group) : model.id) }
export function modelCatalogRouteLabel(model: AiModelInfo): string { return [model.providerLabel || model.account, model.groupLabel || model.group].filter(Boolean).join(' · ') }
export function modelCatalogSelection(model: AiModelInfo): QuotaModelSelection {
  return { ...(model.billing ? { billing: model.billing } : {}), ...(model.account ? { account: model.account } : {}), ...(model.billing !== 'free' && typeof model.group === 'string' ? { group: model.group } : {}) }
}
export function modelCatalogCurrent(models: AiModelInfo[], model: string, account?: string, group?: string): AiModelInfo | undefined {
  const matching = models.filter(entry => entry.id === model && (!account || entry.account === account))
  return group !== undefined ? matching.find(entry => entry.group === group) : matching.find(entry => entry.routeCurrent) ?? matching.find(entry => typeof entry.group !== 'string')
}
export function groupModelCatalog(models: AiModelInfo[], currentKey?: string, choices: ModelRouteChoices = {}): CatalogModelGroup[] {
  const grouped = new Map<string, AiModelInfo[]>()
  for (const model of models) {
    const key = modelGroupKey(model), routes = grouped.get(key) ?? []
    if (!routes.some(route => modelCatalogKey(route) === modelCatalogKey(model))) routes.push(model)
    grouped.set(key, routes)
  }
  return [...grouped].map(([key, routes]) => {
    // "unknown" only means the catalog did not confirm this route yet, so it can be
    // preferred over nothing: prefer verified routes, then any routable candidate.
    const usable = routes.filter(route => route.available !== false && route.modelEvidence !== 'unknown')
    const routable = usable.length ? usable : routes.filter(route => route.available !== false)
    const preferred = routes.find(route => modelCatalogKey(route) === currentKey)
      ?? routes.find(route => modelCatalogKey(route) === choices[key])
      ?? usable.find(route => route.routeCurrent)
      ?? routable.find(route => route.routeCurrent)
      ?? routable[0] ?? routes[0]
    return { id: preferred.id, key, routes, preferred }
  })
}
export function rememberModelRoutes(choices: ModelRouteChoices, groups: CatalogModelGroup[]): ModelRouteChoices {
  const next = new Map(Object.entries(choices))
  let changed = false
  for (const group of groups) {
    // Remember unverified candidates too: forgetting them would silently move the
    // user's prepared route when the catalog later confirms the same line.
    if (group.preferred.available === false) continue
    const key = modelCatalogKey(group.preferred)
    if (next.get(group.key) === key) continue
    next.delete(group.key); next.set(group.key, key); changed = true
  }
  if (!changed) return choices
  return Object.fromEntries([...next].slice(-routeChoiceLimit))
}
export function modelCatalogDefaultSelection(group: CatalogModelGroup): AiModelInfo | undefined {
  return group.preferred.available !== false ? group.preferred : undefined
}
export function partitionModelCatalog(groups: CatalogModelGroup[], currentKey?: string, query = '', errorModel?: string): { primary: CatalogModelGroup[]; additionalGpt: CatalogModelGroup[]; additionalGemini: CatalogModelGroup[] } {
  const primary: CatalogModelGroup[] = [], additionalGpt: CatalogModelGroup[] = [], additionalGemini: CatalogModelGroup[] = []
  for (const group of groups) {
    const canFold = !query.trim() && group.id !== errorModel && !group.routes.some(route => modelCatalogKey(route) === currentKey)
    if (canFold && group.routes.every(route => { const metadata = quotaModelDisplayMetadata(route); return metadata.family === 'GPT' && !metadata.description.trim() && !metadata.recommended })) additionalGpt.push(group)
    else if (canFold && group.routes.every(route => { const metadata = quotaModelDisplayMetadata(route); return metadata.family === 'Gemini' && isAdditionalGeminiModel(route.id) && !metadata.recommended })) additionalGemini.push(group)
    else primary.push(group)
  }
  return { primary, additionalGpt, additionalGemini }
}
export function modelCatalogFamilies(models: AiModelInfo[]): string[] {
  const order = ['GPT', 'Kimi', 'GLM', 'Gemini', 'Grok', 'DeepSeek', 'Qwen']
  const families = [...new Set(models.map(model => quotaModelDisplayMetadata(model).family))].filter(family => !['推荐', '全部', '免费'].includes(family))
    .sort((a, b) => (order.indexOf(a) < 0 ? 99 : order.indexOf(a)) - (order.indexOf(b) < 0 ? 99 : order.indexOf(b)) || a.localeCompare(b, 'zh-CN'))
  return ['推荐', ...families, '全部']
}
export function filterModelCatalog<T extends AiModelInfo>(models: T[], family: string, query: string, currentKey?: string): T[] {
  const search = query.trim().toLowerCase()
  const recommended = models.some(model => model.available !== false && quotaModelDisplayMetadata(model).recommended)
  const matching = new Set(groupModelCatalog(models, currentKey).filter(group => group.routes.some(model => {
    const metadata = quotaModelDisplayMetadata(model)
    if (search) return `${model.id} ${metadata.name} ${metadata.family} ${modelCatalogRouteLabel(model)}`.toLowerCase().includes(search)
    return family === '全部' || (family === '免费' ? model.billing === 'free' : family === '推荐' ? metadata.recommended || !recommended || modelCatalogKey(model) === currentKey : metadata.family === family)
  })).map(group => group.key))
  const order = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'deepseek-v4.1-flash']
  const rank = (id: string): number => geminiCatalogId(id) ? 10 + geminiModelCatalogRank(id) : order.indexOf(id) < 0 ? 99 : order.indexOf(id)
  return models.filter(model => matching.has(modelGroupKey(model)) && (search || family !== '免费' || model.billing === 'free')).sort((a, b) => rank(a.id) - rank(b.id) || quotaModelDisplayMetadata(b).name.localeCompare(quotaModelDisplayMetadata(a).name, 'zh-CN', { numeric: true }))
}
export function filterWorkbenchModelCatalog<T extends AiModelInfo>(models: T[], family: string, query: string, currentKey?: string): T[] {
  if (family !== '推荐' || query.trim()) return filterModelCatalog(models, family, query, currentKey)

  const available = models.filter(model => model.available !== false)
  // Suppliers may expose Gemini under several IDs. Keep one real, selectable ID for its slot.
  let geminiId: string | undefined
  for (const id of ['gemini-4-hydrogen', 'gemini-4-carbon']) {
    const matches = available.filter(model => geminiCatalogId(model.id) === id)
    const choice = matches.find(model => modelCatalogKey(model) === currentKey) ?? matches.find(model => model.id === id) ?? matches[0]
    if (choice) { geminiId = choice.id; break }
  }
  return [
    ...available.filter(model => model.id === 'gpt-6.2-astra'),
    ...available.filter(model => model.id === geminiId),
    ...available.filter(model => model.id === 'gpt-6.2-sol'),
    ...available.filter(model => model.id === 'deepseek-v4.1-flash' && model.billing === 'free')
  ]
}

function CatalogModelRow({ name, optionKey, compact, selected, switching, disabled, reselect, label, title, marks, children, onChoose }: {
  name: string; optionKey: string; compact?: boolean; selected: boolean; switching?: boolean; disabled?: boolean
  reselect?: boolean; label: string; title?: string; marks?: ReactNode; children?: ReactNode; onChoose: () => void
}) {
  const heading = <strong>{name}{marks}</strong>
  const accessibleName = `切换到 ${name}`
  return <div className={`model-catalog-model-row${compact ? '' : ' quota-model-row'}`} data-option-key={optionKey}>
    <div className={compact ? 'model-catalog-copy' : 'quota-model-copy'}>
      {compact ? <button type="button" className="model-catalog-title" disabled={disabled} onClick={onChoose} aria-current={selected || undefined} aria-label={accessibleName}>{heading}</button> : heading}
      {children}
    </div>
    {compact ? <span className="model-catalog-check">{switching ? <LoaderCircle size={14} className="spin" /> : selected ? <Check size={14} /> : null}</span> :
      <button type="button" className="secondary-button compact quota-model-switch" aria-label={accessibleName} aria-current={selected || undefined} title={title} disabled={disabled || (selected && !reselect)} onClick={onChoose}>{label}</button>}
  </div>
}

export default function ModelCatalogRows({ models, catalogModels = models, routeChoiceScope = 'workspace', currentKey, currentModelId, switchingKey, disabled, compact, query = '', family = '推荐', managedModel, emptyState, selectionRequired, selectionError, cooldownFor, onSelect }: {
  models: AiModelInfo[]; currentKey?: string; currentModelId?: string; switchingKey?: string | null; disabled?: boolean; compact?: boolean; query?: string; selectionRequired?: boolean
  /** Per-row cooldown after a failed switch, so a blocked route shows its countdown. */
  cooldownFor?: (model: AiModelInfo) => { seconds: number; reason?: string } | undefined
  managedModel?: WorkbenchModelChoices; family?: string; emptyState?: ReactNode
  catalogModels?: AiModelInfo[]; routeChoiceScope?: 'settings' | 'workspace' | 'inspiration'
  selectionError?: { model: string; account?: string; message: string }; onSelect: (model: AiModelInfo) => void
}): React.JSX.Element {
  const [expanded, setExpanded] = useState<string | null>(null)
  const [remembered, setRemembered] = useState(() => ({ scope: routeChoiceScope, choices: storedRouteChoices(routeChoiceScope) }))
  const choices = remembered.scope === routeChoiceScope ? remembered.choices : storedRouteChoices(routeChoiceScope)
  const instance = useId()
  const root = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // Pin every model, including those hidden by a family filter. A server-side
    // group change must never move another model's locally prepared route.
    setRemembered(previous => {
      const before = previous.scope === routeChoiceScope ? previous.choices : storedRouteChoices(routeChoiceScope)
      const next = rememberModelRoutes(before, groupModelCatalog(catalogModels, currentKey, before))
      if (next === before && previous.scope === routeChoiceScope) return previous
      saveRouteChoices(routeChoiceScope, next)
      return { scope: routeChoiceScope, choices: next }
    })
  }, [catalogModels, currentKey, routeChoiceScope])
  useEffect(() => { if (selectionError) setExpanded(modelGroupKey(models.find(model => model.id === selectionError.model) ?? { id: selectionError.model })) }, [selectionError?.model, selectionError?.message])
  useEffect(() => {
    if (!expanded) return
    const close = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault(); event.stopPropagation()
      const trigger = root.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')
      setExpanded(null); trigger?.focus()
    }
    window.addEventListener('keydown', close, true)
    return () => window.removeEventListener('keydown', close, true)
  }, [expanded])
  const tiers = managedModel ? matchingWorkflowTiers(family, query) : []
  const groups = groupModelCatalog(models, currentKey, choices)
  const { primary, additionalGpt, additionalGemini } = partitionModelCatalog(groups, currentKey, query, selectionError?.model)
  const renderGroup = (group: CatalogModelGroup, index: number): React.JSX.Element => {
    const model = group.preferred, metadata = quotaModelDisplayMetadata(model)
    const multipleProviders = new Set(group.routes.map(route => route.account ?? '')).size > 1
    const routeLabel = multipleProviders || model.billing === 'free' ? modelCatalogRouteLabel(model) : model.groupLabel || model.group || model.providerLabel || ''
    const freeLabel = model.billing === 'free' ? '免费' : group.routes.some(route => route.billing === 'free' && route.available !== false) ? '可免费' : undefined
    const freeMark = freeLabel ? <sup className="quota-free-mark model-catalog-free" aria-label={freeLabel === '可免费' ? '可选免费线路' : '免费版'} title={freeLabel === '可免费' ? '可选择免费线路' : undefined}>{freeLabel === '免费' ? '免' : freeLabel}</sup> : null
    const selected = group.routes.some(route => modelCatalogKey(route) === currentKey)
    const currentModel = group.id === currentModelId || group.routes.some(route => modelCatalogKey(route) === currentKey)
    const switching = group.routes.some(route => modelCatalogKey(route) === switchingKey)
    const needsChoice = !modelCatalogDefaultSelection(group)
    // "Unavailable" is the server's opinion, not a local prohibition: the row stays
    // clickable so the server can return the current reason and a retry hint.
    const unavailable = group.routes.every(route => route.available === false)
    const unverified = group.routes.every(route => route.modelEvidence === 'unknown')
    const open = expanded === group.key, choicesId = `${instance}-routes-${index}`
    const choosePreferred = (): void => { if (needsChoice) setExpanded(group.key); else onSelect(model) }
    // A route that just failed shows its countdown instead of a normal action label.
    const cooling = cooldownFor?.(model)
    const label = switching ? '连接中' : cooling ? `${cooling.seconds} 秒后重试` : selected && !selectionRequired ? '使用中' : needsChoice ? '选线路' : unavailable ? '尝试切换' : '切换'
    const error = selectionError?.model === group.id ? selectionError.message : undefined
    return <div className="model-catalog-item" key={group.key} data-model-id={group.id} data-provider-account={model.account}>
      <CatalogModelRow name={metadata.name} optionKey={modelCatalogKey(model)} compact={compact} selected={selected} switching={switching} disabled={disabled}
        reselect={selectionRequired} label={label} title={cooling?.reason ? `上次切换失败：${cooling.reason}` : model.unavailableReason} onChoose={choosePreferred}
        marks={<>{freeMark}{unverified ? <span className="model-catalog-evidence" title="目录尚未确认这条线路，仍可尝试">待验证</span> : null}{!compact && 'noCache' in model && model.noCache && <span className="quota-no-cache-mark">无缓存</span>}</>}>
          {routeLabel && (group.routes.length > 1 || needsChoice ? <button type="button" className="model-catalog-route-trigger" title={routeLabel} aria-label={`选择 ${metadata.name} 的线路`} aria-expanded={open} aria-controls={open ? choicesId : undefined} disabled={disabled} onClick={() => setExpanded(open ? null : group.key)}><span>{routeLabel}</span><ChevronDown size={11} /></button> : <span className="model-catalog-route-static">{routeLabel}</span>)}
          {metadata.description && <span className="model-catalog-description">{metadata.description}</span>}
      </CatalogModelRow>
      {error ? <div className="model-catalog-error" role="status">{error}</div> : null}
      {open ? <div className="model-catalog-routes" id={choicesId} role="group" aria-label={`${metadata.name} 的线路`}>{group.routes.map(route => {
        const key = modelCatalogKey(route), chosen = key === modelCatalogKey(model)
        const chooseRoute = (): void => {
          if (currentModel) {
            if (key !== currentKey || selectionRequired || !selected) onSelect(route)
          } else {
            const next = rememberModelRoutes(choices, [{ ...group, preferred: route }])
            saveRouteChoices(routeChoiceScope, next)
            setRemembered({ scope: routeChoiceScope, choices: next })
            setExpanded(null)
            root.current?.querySelector<HTMLButtonElement>(`button[aria-controls="${choicesId}"]`)?.focus()
          }
        }
        return <button type="button" className="model-catalog-route-option" key={key} data-option-key={key} aria-label={`使用 ${metadata.name} · ${modelCatalogRouteLabel(route)}`} aria-pressed={chosen} disabled={disabled} title={route.unavailableReason || (route.modelEvidence === 'unknown' ? '目录尚未确认这条线路，仍可尝试' : undefined)} onClick={chooseRoute}>
          <span className="model-catalog-route-copy">{multipleProviders || route.billing === 'free' ? modelCatalogRouteLabel(route) || metadata.name : route.groupLabel || route.group || metadata.name}{route.available === false ? <small>{route.unavailableReason ?? '当前线路暂不可切换，可尝试后查看服务端原因'}</small> : null}</span>
          {route.billing === 'free' ? <span className="model-catalog-free">免费</span> : null}{route.modelEvidence === 'unknown' ? <span className="model-catalog-evidence">待验证</span> : null}{key === switchingKey ? <LoaderCircle size={13} className="spin" /> : chosen ? <Check size={13} /> : null}
        </button>
      })}</div> : null}
    </div>
  }
  return <div ref={root} className={`model-catalog-rows${compact ? ' is-compact' : ' is-settings'}`} role="group" aria-label="可用模型">
    {selectionError && !groups.some(group => group.id === selectionError.model) ? <div className="model-catalog-error" role="status">{selectionError.message}</div> : null}
    {managedModel && tiers.map(tier => {
      const name = workbenchTierName(tier)
      const selected = managedModel.tier === tier
      return <div className="model-catalog-item" data-workbench-tier={tier} key={tier}>
        <CatalogModelRow name={name} optionKey={`managed:${tier}`} compact={compact} selected={selected} disabled={managedModel.disabled}
          label={selected ? '使用中' : '切换'} onChoose={() => void managedModel.onTierChange(tier)}>
          <span className="model-catalog-description">{workbenchTierDescriptions[tier]}</span>
        </CatalogModelRow>
      </div>
    })}
    {primary.map(renderGroup)}
    {additionalGpt.length > 0 ? <details className="model-catalog-more"><summary><ChevronDown size={13} aria-hidden="true" /><span>更多 GPT 模型</span><span className="model-catalog-more-count">{additionalGpt.length}</span></summary>{additionalGpt.map((group, index) => renderGroup(group, primary.length + index))}</details> : null}
    {additionalGemini.length > 0 ? <details className="model-catalog-more"><summary><ChevronDown size={13} aria-hidden="true" /><span>更多 Gemini 模型</span><span className="model-catalog-more-count">{additionalGemini.length}</span></summary>{additionalGemini.map((group, index) => renderGroup(group, primary.length + additionalGpt.length + index))}</details> : null}
    {!groups.length && (emptyState ?? (!tiers.length && <div className="model-catalog-empty">{family === '推荐' && !query.trim() && catalogModels.length ? '暂无推荐模型，可在「全部」中选择。' : '没有匹配的模型'}</div>))}
  </div>
}
export function selectedCatalogKey(model: string, account?: string, billing?: 'quota' | 'free', group?: string): string { return account ? quotaModelOptionKey(model, billing ?? 'quota', account, group) : model }
