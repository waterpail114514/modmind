import { useModelPolicy } from '../useModelPolicy'
import { modelPolicy } from '../../../shared/modelPolicy'
import { useEffect, useRef, useState } from 'react'
import { Check, CircleAlert, ExternalLink, LoaderCircle, RefreshCw } from 'lucide-react'
import type { BeginnerAiPreferences, DeviceConnectionState } from '../../../shared/types'
import type { QuotaModelCatalog, QuotaModelOption } from '../../../shared/quotaModels'
import { managedModelId, type WorkbenchTier } from '../../../shared/smartWorkflow'
import type { OnboardingModelChoice } from '../onboarding'
import type { MokoLine } from '../mokoDialogue'
import { groupModelCatalog, modelCatalogDefaultSelection, modelCatalogFailure, modelCatalogKey, modelCatalogSelection } from './ModelCatalogRows'
import { loadQuotaModelCatalog } from '../loadQuotaModelCatalog'
import { useModelSwitchCooldowns } from '../lib/modelSwitchCooldown'
import gptCharacter from '../assets/model-characters/gpt.webp'
import deepseekCharacter from '../assets/model-characters/deepseek.webp'

const choices = [
  { key: 'sol', nickname: '大白龙', billing: 'quota', art: gptCharacter },
  { key: 'deepseek', nickname: '大肥鱼', billing: 'free', art: deepseekCharacter }
] as const

export function onboardingRouteFor(catalog: QuotaModelCatalog | null, key: OnboardingModelChoice): QuotaModelOption | undefined {
  const models = catalog?.models ?? []
  const candidates = modelPolicy().onboarding[key].models
  const billing = key === 'deepseek' ? 'free' : 'quota'
  const available = models.filter(model => model.billing === billing && model.available !== false)
  for (const id of candidates) {
    const matches = available.filter(model => managedModelId(model.id) === managedModelId(id))
    const group = groupModelCatalog(matches, catalog?.currentOptionKey)[0]
    if (group) return modelCatalogDefaultSelection(group) as QuotaModelOption | undefined
  }
  if (key === 'sol') {
    const gpts = available.filter(model => managedModelId(model.id).startsWith('gpt-'))
    const group = groupModelCatalog(gpts, catalog?.currentOptionKey)[0]
    if (group) return modelCatalogDefaultSelection(group) as QuotaModelOption | undefined
  }
}

export default function MokoModelPanel({ account, onAccountChange, onApplied, onSelected, onNarrative, onBusyChange }: {
  account: DeviceConnectionState
  onAccountChange: (state: DeviceConnectionState) => void
  onApplied: (preferences: BeginnerAiPreferences) => void
  onSelected: (choice: OnboardingModelChoice, tier?: WorkbenchTier) => Promise<void> | void
  onNarrative: (line: MokoLine | null) => void
  onBusyChange: (busy: boolean) => void
}): React.JSX.Element {
  const policy = useModelPolicy()
  const [catalog, setCatalog] = useState<QuotaModelCatalog | null>(null)
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<OnboardingModelChoice>(), [needsBalance, setNeedsBalance] = useState(false)
  const [error, setError] = useState('')
  const mounted = useRef(true), inFlight = useRef(false), catalogRepaired = useRef(false)
  // The tutorial offers two cards; without this, a line that keeps failing can be
  // re-clicked forever. The countdown is spoken by 茉可 and shown on the card.
  const cooldowns = useModelSwitchCooldowns()
  const identity = JSON.stringify([account.siteUrl, account.username, account.provider, account.providerId])
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  useEffect(() => {
    let active = true
    setLoading(true); setError(''); setCatalog(null); setSelected(undefined); setNeedsBalance(false)
    if (account.status !== 'connected' || account.provider === 'custom') { setLoading(false); return }
    void loadQuotaModelCatalog(saved => { if (active) setCatalog(saved) }).then(value => { if (active) setCatalog(value) })
      .catch(reason => { if (active) setError(modelCatalogFailure(reason)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [identity, account.status])

  const readBalance = async (snapshot = catalog): Promise<boolean> => {
    const state = await window.modmind.device.refreshUsage({ force: true, account: onboardingRouteFor(snapshot, 'sol')?.account })
    if (!mounted.current) return false
    onAccountChange(state)
    if (state.status !== 'connected' || state.provider === 'custom') throw new Error('账号连接已变化，请重新登录后选择模型。')
    if (!state.balanceCents || !/^\d+$/.test(state.balanceCents)) throw new Error('暂时没能读到余额，请再试一次。')
    const empty = /^0+$/.test(state.balanceCents)
    setNeedsBalance(empty)
    if (empty) onNarrative({ text: '大白龙可是要钱的哟！\n你的余额还是 0，先去官网充点值，再回来找她帮忙吧。', pose: 'think' })
    return !empty
  }

  const choose = async (choice: typeof choices[number]): Promise<void> => {
    if (inFlight.current || loading) return
    const option = onboardingRouteFor(catalog, choice.key)
    const optionKey = option ? modelCatalogKey(option) : choice.key
    const wait = cooldowns.remaining(optionKey)
    if (wait > 0) {
      setSelected(choice.key)
      setError(`这条线路刚刚没连上，${wait} 秒后可以再试。`)
      onNarrative({ text: `先别急，${wait} 秒后再喊她一次吧。`, pose: 'think' })
      return
    }
    inFlight.current = true; setBusy(true); setError(''); setSelected(choice.key); setNeedsBalance(false)
    onNarrative({ text: choice.key === 'sol' ? '让我看看余额……' : '我去请大肥鱼来帮忙。', pose: 'think' })
    try {
      if (account.status !== 'connected' || account.provider === 'custom') throw new Error('连接 ModMind 账号后，再来选择模型吧。')
      if (choice.key === 'sol' && !await readBalance()) return
      if (!mounted.current) return
      if (!option) throw new Error(choice.key === 'sol' ? '账号暂时没有可用的付费 GPT 线路，请稍后重试。' : '账号暂时没有可用的 DeepSeek 免费线路，请稍后重试。')
      const result = await window.modmind.device.selectModel(option.id, { ...modelCatalogSelection(option), scope: 'settings' })
      if (!mounted.current) return
      setCatalog(result.catalog)
      if (result.preferences) onApplied(result.preferences)
      if (result.status !== 'ok') throw new Error(result.message)
      cooldowns.forget(optionKey)
      await onSelected(choice.key, choice.key === 'sol' ? 'balanced' : undefined)
    } catch (reason) {
      if (mounted.current) {
        cooldowns.remember(optionKey, reason)
        setError(modelCatalogFailure(reason))
        onNarrative(choice.key === 'deepseek'
          ? { text: '大肥鱼这条免费线路暂时没连上。\n歇一会儿再喊她，或者找大白龙来帮忙。', pose: 'think' }
          : { text: '暂时没能请到大白龙。\n重新检查一下连接，再来试试吧。', pose: 'think' })
      }
    } finally { inFlight.current = false; if (mounted.current) setBusy(false) }
  }

  const refresh = async (): Promise<void> => {
    if (inFlight.current) return
    inFlight.current = true; setBusy(true); setError('')
    try {
      const value = catalog?.protocolVersion === 2 ? await window.modmind.device.refreshConnections() : await window.modmind.device.getModelCatalog(true)
      if (!mounted.current) return
      setCatalog(value)
      for (const choice of choices) {
        const option = onboardingRouteFor(value, choice.key)
        cooldowns.forget(option ? modelCatalogKey(option) : choice.key)
      }
      if (needsBalance) {
        if (await readBalance(value)) onNarrative({ text: '余额已经有啦。\n点「请她帮忙」，就可以继续啦！', pose: 'welcome' })
      } else onNarrative(null)
    } catch (reason) { if (mounted.current) setError(modelCatalogFailure(reason)) }
    finally { inFlight.current = false; if (mounted.current) setBusy(false) }
  }
  useEffect(() => {
    if (loading || !catalog || catalogRepaired.current || choices.some(choice => onboardingRouteFor(catalog, choice.key))) return
    catalogRepaired.current = true
    inFlight.current = true; setBusy(true); setError('')
    const load = catalog.protocolVersion === 2 ? window.modmind.device.refreshConnections() : window.modmind.device.getModelCatalog(true)
    void load.then(value => { if (mounted.current) setCatalog(value) })
      .catch(reason => { if (mounted.current) setError(modelCatalogFailure(reason)) })
      .finally(() => { inFlight.current = false; if (mounted.current) setBusy(false) })
  }, [catalog, loading])

  const openSite = async (): Promise<void> => {
    try { await window.modmind.device.openSite() }
    catch (reason) { if (mounted.current) setError(modelCatalogFailure(reason)) }
  }

  return <section className="moko-workflow-panel moko-model-panel" aria-label="选择帮忙的模型">
    <div className="moko-model-grid" role="group" aria-label="模型选项">{choices.map(choice => {
      const available = Boolean(onboardingRouteFor(catalog, choice.key))
      return <button className={`moko-model-choice${selected === choice.key ? ' selected' : ''}`} type="button" key={choice.key} aria-pressed={selected === choice.key} aria-label={`选择 ${policy.onboarding[choice.key].name}，${choice.nickname}`} disabled={loading || busy} onClick={() => { setSelected(current => current === choice.key ? undefined : choice.key); setNeedsBalance(false); setError(''); onNarrative(null) }}>
        <span className="moko-model-art"><img className="moko-model-glow" src={choice.art} alt="" draggable={false} /><img className="moko-model-silhouette" src={choice.art} alt="" draggable={false} /><img className="moko-model-lit" src={choice.art} alt="" draggable={false} /></span>
        <span className="moko-model-copy"><strong>{policy.onboarding[choice.key].name}</strong><span>{choice.nickname} · {choice.billing === 'free' ? '免费额度' : '智能调度 · 按用量付费'}</span><span className="moko-model-availability">{loading ? '正在读取线路…' : busy && selected === choice.key ? '正在连接…' : !catalog ? '列表暂不可用' : available ? '可选择' : choice.billing === 'free' ? '暂无免费线路' : '暂无线路'}</span></span>
        {selected === choice.key ? <Check className="moko-model-check" size={20} /> : null}
      </button>
    })}</div>
    <div className="moko-panel-actions">
      {needsBalance ? <button className="primary-button" disabled={busy} onClick={() => void openSite()}><ExternalLink size={16} />去官网充值</button> : null}
      {!needsBalance ? <button className="primary-button" disabled={loading || busy || !selected} onClick={() => { const choice = choices.find(value => value.key === selected); if (choice) void choose(choice) }}>{busy ? <LoaderCircle size={16} className="spin" /> : null}{busy ? '正在请她帮忙…' : '请她帮忙'}</button> : null}
      <button className="moko-text-button" disabled={busy || loading} onClick={() => void refresh()}>{busy ? <LoaderCircle size={15} className="spin" /> : <RefreshCw size={15} />}{needsBalance ? '刷新余额' : '刷新连接'}</button>
      {error ? <div className="moko-model-feedback"><p className="moko-panel-error" role="alert"><CircleAlert size={16} />{error}</p></div> : null}
    </div>
  </section>
}
