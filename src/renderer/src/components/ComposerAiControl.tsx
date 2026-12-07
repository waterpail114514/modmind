import { useModelPolicy } from '../useModelPolicy'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, RotateCcw, Search, LoaderCircle } from 'lucide-react'
import ModelCatalogRows, { filterModelCatalog, filterWorkbenchModelCatalog, isVisibleCatalogModel, modelCatalogCurrent, modelCatalogFailure, modelCatalogKey, modelCatalogProviders, modelCatalogSelection, selectedCatalogKey, type CatalogProvider } from './ModelCatalogRows'
import { quotaModelDisplayMetadata, type QuotaModelSelection } from '../../../shared/quotaModels'
import type { AiModelInfo, BeginnerReasoningLevel, ReasoningEffort } from '../../../shared/types'
import { reasoningOptions } from '../../../shared/modelReasoning'
import { workbenchTierName, type WorkbenchModelChoices } from './workbenchModelChoices'
import './composer-ai-control.css'
import { useComposerConnections } from '../useComposerConnections'
import type { ComposerModelRoute } from '../../../shared/aiSelection'
import { useModelSwitchCooldowns } from '../lib/modelSwitchCooldown'

const titles: Record<BeginnerReasoningLevel, string> = { none: '关闭', minimal: '极低', low: '低', medium: '中', high: '高', xhigh: '极高', max: '最高', ultra: 'Ultra' }

export default function ComposerAiControl({ model, codexProfileId, effort, models, connectedProviders, scanning, catalogLoading, allowedEfforts, disabled, onModelChange, onEffortChange, onRefresh, onReset, account, group, switching, message, onCancelWaiting, managedModel, workbenchRecommendations, routeChoiceScope = 'workspace' }: {
  model: string; codexProfileId?: string; effort: BeginnerReasoningLevel; models: AiModelInfo[]; disabled?: boolean
  allowedEfforts?: ReasoningEffort[]
  connectedProviders?: CatalogProvider[]
  scanning?: boolean
  catalogLoading?: boolean
  onModelChange?: (model: string, selection?: QuotaModelSelection & ComposerModelRoute) => void | boolean | Promise<void | boolean>; onEffortChange?: (effort: BeginnerReasoningLevel) => void; onRefresh?: () => void
  account?: string; group?: string; switching?: boolean; message?: string
  onCancelWaiting?: () => void
  managedModel?: WorkbenchModelChoices
  workbenchRecommendations?: boolean
  routeChoiceScope?: 'workspace' | 'inspiration'
  onReset?: () => void
}): React.JSX.Element {
  useModelPolicy()
  const [open, setOpen] = useState(false), [choosingModel, setChoosingModel] = useState(false), [query, setQuery] = useState('')
  const [draft, setDraft] = useState(effort)
  const [filter, setFilter] = useState('推荐')
  const [position, setPosition] = useState({ left: 0, bottom: 0 })
  const [selectingKey, setSelectingKey] = useState<string | null>(null)
  const [failedModel, setFailedModel] = useState<string>()
  const [failedAccount, setFailedAccount] = useState<string>()
  const [localError, setLocalError] = useState('')
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null), range = useRef<HTMLInputElement>(null)
  const chooseTicket = useRef(0)
  // Same per-route cooldown as the settings picker: a known-bad line waits its turn.
  const cooldowns = useModelSwitchCooldowns()
  const id = useId()
  const connections = useComposerConnections(open && choosingModel)
  const visibleModels = useMemo(() => models.filter(isVisibleCatalogModel), [models])
  const availableModels = useMemo(() => [...visibleModels, ...connections.models], [visibleModels, connections.models])
  const currentModel = codexProfileId ? connections.models.find(entry => entry.codexProfileId === codexProfileId && entry.id === model) : modelCatalogCurrent(models, model, account, group)
  const capabilities = currentModel?.routeCurrent === false ? undefined : currentModel?.reasoning
  const options = reasoningOptions(capabilities, allowedEfforts)
  const index = Math.max(0, options.indexOf(draft))
  const managedTier = managedModel?.tier
  const modelName = managedTier ? workbenchTierName(managedTier) : quotaModelDisplayMetadata(currentModel ?? { id: model }).name || '选择模型'
  const providers = modelCatalogProviders(models, connectedProviders)
  const missingProvider = Boolean(account && connectedProviders && !providers.some(provider => provider.account === account))
  const displayMessage = message
  const bindingUnavailable = !managedTier && (missingProvider || Boolean(account && (models.length || connectedProviders) && !currentModel))
  const compactName = switching || selectingKey ? '正在切换…' : modelName
  const currentKey = currentModel ? modelCatalogKey(currentModel) : codexProfileId ? JSON.stringify(['codex', codexProfileId, model]) : selectedCatalogKey(model, account, account?.startsWith('trial:') ? 'free' : 'quota', group)
  const filters = connections.sources.length ? ['推荐', '全部', '自定义'] : ['推荐', '全部']
  const activeFilter = filters.includes(filter) ? filter : '推荐'
  const filterModels = workbenchRecommendations ? filterWorkbenchModelCatalog : filterModelCatalog
  const customMatches = filterModelCatalog(connections.models, '全部', query, currentKey)
  const firstCustomModels = new Set<string>()
  const recommendedCustom = connections.models.filter(entry => {
    if (!entry.codexProfileId || firstCustomModels.has(entry.codexProfileId)) return modelCatalogKey(entry) === currentKey
    firstCustomModels.add(entry.codexProfileId)
    return true
  })
  const listedModels = activeFilter === '自定义' ? customMatches : [
    ...filterModels(visibleModels, activeFilter, query, managedTier ? undefined : currentKey),
    ...(activeFilter === '全部' || query.trim() ? customMatches : recommendedCustom)
  ]
  const loading = connections.loading || (activeFilter !== '自定义' && (catalogLoading || scanning))
  const catalogEmpty = activeFilter === '自定义' ? !connections.models.length : !availableModels.length
  const emptyMessage = loading ? '正在读取模型…' : catalogEmpty && !query.trim() ? '暂无可用模型' : undefined
  const choose = async (entry: AiModelInfo): Promise<void> => {
    // Only a scan blocks a click: availability and evidence are the server's call,
    // and a click made mid-switch is queued upstream rather than dropped.
    if (scanning && !entry.codexProfileId) return
    const key = modelCatalogKey(entry)
    const wait = cooldowns.remaining(key)
    if (wait > 0) {
      setFailedModel(entry.id); setFailedAccount(entry.account)
      setLocalError(`这条线路刚刚切换失败，${wait} 秒后可以再试。`)
      return
    }
    const ticket = ++chooseTicket.current
    setSelectingKey(modelCatalogKey(entry)); setFailedModel(undefined); setFailedAccount(entry.account); setLocalError('')
    try {
      const applied = await onModelChange?.(entry.id, entry.codexProfileId ? { codexProfileId: entry.codexProfileId } : modelCatalogSelection(entry))
      if (ticket !== chooseTicket.current) return
      if (applied === false) {
        // The surface reports its own reason in `message`; remember the route so the
        // same click cannot loop on it.
        setFailedModel(entry.id)
        cooldowns.remember(key, message || '切换未完成')
        return
      }
      cooldowns.forget(key)
      setOpen(false)
      window.requestAnimationFrame(() => trigger.current?.closest('.agent-composer,.inspiration-composer')?.querySelector<HTMLTextAreaElement>('textarea')?.focus())
    } catch (error) {
      if (ticket === chooseTicket.current) {
        setFailedModel(entry.id); setLocalError(modelCatalogFailure(error))
        cooldowns.remember(key, error)
      }
    }
    finally { if (ticket === chooseTicket.current) setSelectingKey(null) }
  }
  const close = (): void => { setOpen(false); trigger.current?.focus() }
  const tierChoices: WorkbenchModelChoices | undefined = managedModel && { ...managedModel, onTierChange: async tier => {
    const saved = await managedModel.onTierChange(tier)
    if (saved) {
      setFailedModel(undefined)
      setLocalError('')
      setQuery('')
      close()
    }
    return saved
  } }
  const commit = (value = draft): void => { if (value !== effort && !disabled) onEffortChange?.(value) }
  useEffect(() => { setDraft(effort) }, [effort, model])
  useEffect(() => {
    const reset = (): void => { setFailedModel(undefined); setFailedAccount(undefined); setLocalError('') }
    window.addEventListener('modmind-ai-defaults-applied', reset)
    return () => window.removeEventListener('modmind-ai-defaults-applied', reset)
  }, [])
  useEffect(() => { if (disabled) setOpen(false) }, [disabled])
  useLayoutEffect(() => {
    if (!open) return
    const place = (): void => {
      const rect = trigger.current?.getBoundingClientRect()
      if (rect) setPosition({
        left: Math.max(8, Math.min(rect.right - 340, window.innerWidth - 348)),
        bottom: Math.max(8, Math.min(window.innerHeight - rect.top + 10, window.innerHeight - (panel.current?.offsetHeight ?? 0) - 8))
      })
    }
    place()
    const resize = new ResizeObserver(place)
    if (panel.current) resize.observe(panel.current)
    window.addEventListener('resize', place); window.addEventListener('scroll', place, true)
    return () => { resize.disconnect(); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, choosingModel])
  useEffect(() => {
    if (!open) return
    const outside = (event: PointerEvent): void => { if (!panel.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() } }
    window.addEventListener('pointerdown', outside); window.addEventListener('keydown', escape)
    return () => { window.removeEventListener('pointerdown', outside); window.removeEventListener('keydown', escape) }
  }, [open])
  return <>
    <button ref={trigger} type="button" className="composer-ai-pill" aria-label={managedTier ? `选择模型：${modelName}` : `模型与思考强度：${model || '跟随工作台'}，${titles[effort]}`} aria-expanded={open} aria-controls={open ? id : undefined} disabled={disabled}
      title={displayMessage || currentModel?.providerLabel} onClick={() => { setChoosingModel(true); setOpen(value => !value) }}>
      {switching || scanning ? <LoaderCircle size={12} className="spin" /> : null}<span>{compactName}</span>{!managedTier && <strong>{titles[effort]}</strong>}<ChevronDown size={12} />
    </button>
    {displayMessage ? <span className="composer-ai-feedback" role="status">{displayMessage}{displayMessage.startsWith('等待模型')&&onCancelWaiting?<button type="button" onClick={onCancelWaiting}>取消发送</button>:!switching && !scanning ? <button type="button" onClick={() => { setChoosingModel(true); setOpen(true) }}>重新选择</button> : null}</span> : null}
    {open ? createPortal(<div ref={panel} id={id} role="dialog" aria-label="模型与思考强度" className="composer-ai-panel" style={position}>
      {!managedTier && <><div className="composer-ai-heading"><div><strong>{titles[draft]}<small>{draft}</small></strong>
        <button type="button" className="composer-ai-model" onClick={() => { setChoosingModel(value => !value); setQuery('') }}>{modelName}<ChevronDown size={12} /></button></div>
        <button type="button" className="composer-ai-reset" aria-label="恢复设置中的默认配置" title="恢复设置中的默认配置" onClick={() => { onReset?.(); setOpen(false) }} disabled={!onReset}><RotateCcw size={15} /></button>
      </div>
      <div className="composer-ai-slider" style={{ '--reasoning-progress': `${options.length > 1 ? index / (options.length - 1) * 100 : 0}%` } as React.CSSProperties}>
        <div className="composer-ai-dots" aria-hidden="true">{options.map(option => <i key={option} />)}</div>
        <input ref={range} type="range" aria-label="思考强度" min={0} max={Math.max(0, options.length - 1)} step={1} value={index} aria-valuetext={`${titles[draft]} (${draft})`} disabled={options.length < 2 || !onEffortChange}
          onChange={event => setDraft(options[Number(event.target.value)])} onPointerUp={event => commit(options[Number(event.currentTarget.value)])}
          onKeyUp={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) commit(options[Number(event.currentTarget.value)]) }} onBlur={() => commit()} />
      </div>
      {!options.includes(effort) ? <p className="composer-ai-caption">{effort} 暂不可用，请重新选择</p> : null}</>}
      {choosingModel ? <div className="composer-ai-models">
        <div className="composer-model-toolbar"><label className="composer-model-search"><Search size={13} /><input aria-label="搜索模型" placeholder="搜索模型" value={query} onChange={event => setQuery(event.target.value)} /></label>{onRefresh ? <button type="button" aria-label="刷新模型与连接" title="刷新模型与连接" disabled={scanning} onClick={() => { cooldowns.clear(); connections.reload(); onRefresh?.() }}>{scanning ? <LoaderCircle size={14} className="spin" /> : <RotateCcw size={14} />}</button> : null}</div>
        <nav className="composer-model-filters" aria-label="模型筛选">{filters.map(value => <button type="button" key={value} aria-pressed={activeFilter === value} onClick={() => setFilter(value)}>{value}</button>)}</nav>
        <ModelCatalogRows models={listedModels} emptyState={emptyMessage && <div className="model-catalog-empty" role="status">{emptyMessage}</div>} catalogModels={availableModels} routeChoiceScope={routeChoiceScope} family={activeFilter} query={query} currentKey={managedTier ? undefined : currentKey} currentModelId={managedTier ? undefined : model} managedModel={activeFilter === '自定义' ? undefined : tierChoices} switchingKey={selectingKey} compact selectionRequired={bindingUnavailable} cooldownFor={model => { const seconds = cooldowns.remaining(modelCatalogKey(model)); return seconds > 0 ? { seconds, reason: cooldowns.reasonFor(modelCatalogKey(model)) } : undefined }} selectionError={failedModel ? { model: failedModel, account: failedAccount, message: localError || message || '切换未完成，请重试' } : undefined} onSelect={entry => void choose(entry)}/>
        {query.trim() && !connections.sources.length && !managedModel && !connectedProviders && !account && !models.some(entry => entry.account) && !models.some(entry => entry.id === query.trim()) ? <button type="button" onClick={() => choose({ id: query.trim() })}>使用 {query.trim()}</button> : null}
      </div> : null}
    </div>, document.body) : null}
  </>
}
