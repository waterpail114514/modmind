import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Cloud, RefreshCw, Shield, X } from 'lucide-react'
import { CLOUD_BASE_PERIOD_REQUIRED, CLOUD_DOWNLOAD_STEPS_MAX, cloudBasePeriodRequired, cloudBytes, cloudCredits, cloudOrderPending, type CloudOrder, type CloudOverview, type CloudPrices, type CloudSpec } from '../../../shared/cloudStorage'
import './cloud-storage.css'

const name = (kind: string) => kind === 'backup' ? '托管备份' : '私有空间'
const date = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—'
const shortDate = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '—'
const errorText = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作未完成，请重试'
const defaults: CloudSpec = { kind: 'private', basePeriods: 1, storageSteps: 0, downloadSteps: 0 }
const fields = [
  { key: 'basePeriods', label: '基础期', unit: '14 天', max: 2 },
  { key: 'storageSteps', label: '扩容', unit: '200 MiB', max: 5 },
  { key: 'downloadSteps', label: '补充下载额度', unit: '1 GiB', max: CLOUD_DOWNLOAD_STEPS_MAX }
] as const
const orderLabels: Record<string, string> = { pending: '待确认', quoted: '待确认', paid: '已支付', confirmed: '已支付', expired: '已到期', cancelled: '已取消' }

export default function CloudStorage({ onConnect, embedded = false, hideHeading = false }: { onConnect(): void; embedded?: boolean; hideHeading?: boolean }) {
  const api = window.modmind.remote.cloud
  const [overview, setOverview] = useState<CloudOverview>()
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [purchase, setPurchase] = useState(false)
  const [stage, setStage] = useState<'specs' | 'checkout'>('specs')
  const [spec, setSpec] = useState<CloudSpec>(defaults)
  const [prices, setPrices] = useState<CloudPrices>()
  const [priceError, setPriceError] = useState('')
  const [priceLoading, setPriceLoading] = useState(false)
  const [order, setOrder] = useState<CloudOrder>()
  const [history, setHistory] = useState<CloudOrder[]>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyBusy, setHistoryBusy] = useState(false)
  const [historyCursor, setHistoryCursor] = useState<string | null>()
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState(false)
  const [, tick] = useState(0)
  const dialog = useRef<HTMLDialogElement>(null)
  const mounted = useRef(true), request = useRef(0), priceRequest = useRef(0), action = useRef(false)
  const account = useRef(''), device = useRef<string>(), currentOrder = useRef<CloudOrder>(), showHistory = useRef(false)
  const purchaseState = useRef({ open: false, stage: 'specs' })
  purchaseState.current = { open: purchase, stage }
  currentOrder.current = order; showHistory.current = historyOpen

  const readHistory = useCallback(async (cursor?: string) => {
    const owner = account.current
    setHistoryBusy(true); setHistoryError('')
    try {
      const result = await api.orders(cursor)
      if (!mounted.current || owner !== account.current) return
      setHistory(previous => cursor ? [...(previous ?? []), ...result.items.filter(item => !previous?.some(old => old.id === item.id))].slice(-120) : result.items)
      setHistoryCursor(result.nextCursor)
    } catch (error) { if (mounted.current && owner === account.current) setHistoryError(errorText(error)) }
    finally { if (mounted.current && owner === account.current) setHistoryBusy(false) }
  }, [api])

  const refresh = useCallback(async () => {
    const id = ++request.current
    setRefreshing(true); setError('')
    try {
      const next = await api.overview()
      if (!mounted.current || request.current !== id) return
      const owner = JSON.stringify([next.accountId, next.deviceId])
      const ownerChanged = account.current !== owner
      if (ownerChanged) {
        account.current = owner; priceRequest.current++
        setPurchase(false); setOrder(undefined); setHistory(undefined); setHistoryCursor(undefined); setHistoryOpen(false)
        setPrices(undefined); setSpec(defaults); setActionError(''); setHistoryError('')
      }
      device.current = next.deviceId
      setOverview(next)
      if (next.errors.length) setError(next.errors.join('；'))
      if (!next.ordersEnabled) setPurchase(false)
      const activeOrder = ownerChanged ? undefined : currentOrder.current
      if (activeOrder && next.deviceId) {
        const latest = await api.order(activeOrder.id)
        if (!mounted.current || request.current !== id || account.current !== owner) return
        setOrder(latest)
        if (['paid', 'confirmed'].includes(latest.status)) setPurchase(false)
      }
    } catch (reason) { if (mounted.current && request.current === id) setError(errorText(reason)) }
    finally { if (mounted.current && request.current === id) setRefreshing(false) }
  }, [api])

  const readPrices = useCallback(async () => {
    const id = ++priceRequest.current, owner = account.current
    setPrices(undefined); setPriceError(''); setPriceLoading(true)
    try { const value = await api.prices(); if (mounted.current && id === priceRequest.current && owner === account.current) setPrices(value) }
    catch (reason) { if (mounted.current && id === priceRequest.current) setPriceError(errorText(reason)) }
    finally { if (mounted.current && id === priceRequest.current) setPriceLoading(false) }
  }, [api])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const returned = () => { if (!document.hidden) { void refresh(); if (showHistory.current) void readHistory(); if (purchaseState.current.open && purchaseState.current.stage === 'specs') void readPrices() } }
    const unsubscribe = window.modmind.remote.onState(state => {
      if (state.deviceId !== device.current) {
        device.current = state.deviceId; account.current = ''; request.current++; priceRequest.current++
        setOverview(undefined); setPurchase(false); setOrder(undefined); setHistory(undefined); setPrices(undefined)
        void refresh()
      }
    })
    window.addEventListener('focus', returned); document.addEventListener('visibilitychange', returned)
    return () => { mounted.current = false; request.current++; priceRequest.current++; unsubscribe(); window.removeEventListener('focus', returned); document.removeEventListener('visibilitychange', returned) }
  }, [refresh, readHistory, readPrices])
  useEffect(() => {
    if (!purchase) return
    dialog.current?.showModal()
    return () => { priceRequest.current++ }
  }, [purchase])
  useEffect(() => {
    if (!overview?.enrollment) return
    const timer = setInterval(() => void refresh(), 2500)
    return () => clearInterval(timer)
  }, [overview?.enrollment?.userCode, refresh])
  useEffect(() => {
    if (!purchase || stage !== 'checkout' || !order?.quoteExpiresAt) return
    const timer = setTimeout(() => tick(value => value + 1), Math.min(2147483647, Math.max(0, Date.parse(order.quoteExpiresAt) - Date.now()) + 50))
    return () => clearTimeout(timer)
  }, [order, stage, purchase])

  const run = async (task: () => Promise<void>) => {
    if (action.current) return
    action.current = true; setBusy(true); setActionError('')
    const owner = account.current
    try { await task() } catch (reason) { if (mounted.current && account.current === owner) setActionError(errorText(reason)) }
    finally { action.current = false; if (mounted.current) setBusy(false) }
  }
  const selectSpecs = () => { setStage('specs'); setActionError(''); void readPrices() }
  const quote = () => run(async () => {
    const owner = account.current
    let value: CloudOrder
    try { value = await api.quote(overview?.pendingOrder ? undefined : spec) }
    catch (reason) { await refresh(); throw reason }
    if (!mounted.current || owner !== account.current) return
    setOrder(value); setStage('checkout'); setOverview(current => current && { ...current, pendingOrder: false })
    if (historyOpen) void readHistory()
  })
  const resumeOrder = (item: CloudOrder) => run(async () => {
    const owner = account.current, latest = await api.order(item.id)
    if (!mounted.current || owner !== account.current) return
    setOrder(latest); setStage('checkout'); setPurchase(true)
  })
  const close = () => { priceRequest.current++; setPurchase(false); setActionError(''); if (!action.current) void refresh() }
  const basePeriodRequired = cloudBasePeriodRequired(overview?.spaces, spec.kind, spec.storageSteps)
  const needsBasePeriod = basePeriodRequired && !(spec.basePeriods >= 1)
  const pending = order ? cloudOrderPending(order) : false
  const insufficient = pending && overview?.balanceCents !== undefined && order && overview.balanceCents < order.totalCents
  const openPurchase = () => { setSpec({ ...defaults, kind: overview?.spaces?.[0]?.kind ?? 'private' }); setOrder(undefined); setPurchase(true); selectSpecs() }
  const when = embedded ? shortDate : date
  const canOrder = Boolean(overview?.deviceId && overview.enabled && overview.ordersEnabled && overview.spaces)

  return <div className={`cloud-storage${embedded ? ' cloud-embedded' : ''}`}>
    {embedded ? <div className="cloud-embedded-head"><h2>云空间</h2>
      <button className="icon-button" type="button" disabled={refreshing || busy} title="刷新云空间" aria-label="刷新云空间" onClick={() => { void refresh(); if (historyOpen) void readHistory() }}><RefreshCw size={15}/></button>
      {canOrder ? <button className="secondary-button compact" type="button" disabled={busy} onClick={openPurchase}>{overview?.spaces?.length ? '续期与扩容' : '开通空间'}</button> : null}
    </div> : null}
    {hideHeading ? null : <div className="settings-heading cloud-heading"><h2>云空间</h2><div className="cloud-inline-actions">
      <button className="text-button" type="button" disabled={refreshing || busy} onClick={() => { void refresh(); if (historyOpen) void readHistory() }}><RefreshCw size={14}/>刷新</button>
      {overview?.deviceId ? <button className="text-button" type="button" onClick={() => void run(() => api.openSite('storage'))}>官网管理<ArrowUpRight size={14}/></button> : null}
      <button className="text-button" type="button" onClick={onConnect}>账号设置</button>
    </div></div>}
    <div className="cloud-feedback" aria-live="polite">{error || (!purchase && actionError) || (refreshing && !overview ? '正在读取云空间…' : '')}</div>
    {overview && !overview.deviceId ? <div className="cloud-empty"><Cloud size={25}/><p>连接账号后即可使用云空间。</p><button className="primary-button" type="button" disabled={busy} onClick={() => void run(async () => { await api.connect(); await refresh() })}>开启云服务</button></div> : null}
    {overview?.deviceId && !overview.enabled ? <p role="status">云空间服务当前暂停。已下载的项目可继续在本地使用。</p> : null}
    {overview?.deviceId && overview.enabled ? <>
      <div className="cloud-spaces" aria-label="空间用量">
        {overview.spaces?.map((space, index) => {
          const Icon = space.kind === 'backup' ? Shield : Cloud
          const percent = space.usedBytes !== undefined && space.totalBytes ? Math.min(100, Math.round(space.usedBytes / space.totalBytes * 100)) : undefined
          const expiry = Date.parse(space.expiresAt ?? '')
          const expired = Number.isFinite(expiry) && expiry <= Date.now()
          return <section className="cloud-space" key={space.id ?? space.kind + index} data-expired={expired || undefined} data-full={percent !== undefined && percent >= 90 || undefined}>
            <h3><span className="cloud-space-icon"><Icon size={embedded ? 15 : 17}/></span>{name(space.kind)}
              {expired ? <span className="cloud-space-tag">写入已截止</span> : percent !== undefined ? <span className="cloud-space-percent">{percent}%</span> : null}</h3>
            <div className="cloud-capacity"><strong>{cloudBytes(space.usedBytes)}</strong><span> / {cloudBytes(space.totalBytes)}</span></div>
            {space.usedBytes !== undefined && space.totalBytes ? <progress aria-label={name(space.kind) + '已用容量'} value={Math.min(space.usedBytes, space.totalBytes)} max={space.totalBytes}/> : <div className="cloud-progress-placeholder"/>}
            <dl><div><dt>剩余下载额度</dt><dd>{cloudBytes(space.remainingDownloadBytes)}</dd></div><div><dt>写入截止</dt><dd>{when(space.expiresAt)}</dd></div>
              {space.reservedBytes ? <div><dt>上传中预留</dt><dd>{cloudBytes(space.reservedBytes)}</dd></div> : null}
              {space.retrieveUntil ? <div><dt>到期后取回截止</dt><dd>{when(space.retrieveUntil)}</dd></div> : null}</dl>
          </section>
        })}
        {overview.spaces?.length === 0 ? <div className="cloud-empty"><Cloud size={24}/><p>还没有开通云空间</p></div> : !overview.spaces ? <p>空间用量暂不可用，刷新后重试。</p> : null}
      </div>
      {embedded ? null : <div className="cloud-account-row"><span>站内余额 <strong>{cloudCredits(overview.balanceCents)}</strong></span><div className="cloud-inline-actions">
        <button className="text-button" type="button" disabled={busy} onClick={() => void run(() => api.openSite('redeem'))}>充值额度<ArrowUpRight size={14}/></button>
        {canOrder ? <button className="primary-button compact" type="button" disabled={busy} onClick={openPurchase}>{overview.spaces?.length ? '续期与扩容' : '开通空间'}</button> : null}
      </div></div>}
      <details className="cloud-history" onToggle={event => { const open = event.currentTarget.open; setHistoryOpen(open); if (open && !history && !historyBusy) void readHistory() }}>
        <summary>购买记录</summary>
        {historyOpen ? <><div className="cloud-history-rows">{history?.map(item => <div className="cloud-history-row" key={item.id}><span><strong>{name(item.kind)}</strong><time>{date(item.paidAt ?? item.createdAt)}</time></span><span><strong>{cloudCredits(item.totalCents)}</strong>{cloudOrderPending(item) && overview.ordersEnabled ? <button type="button" className="text-button" disabled={busy} onClick={() => void resumeOrder(item)}>查看报价</button> : <span>{['pending', 'quoted'].includes(item.status) ? '报价已到期' : orderLabels[item.status] ?? '待查询'}</span>}</span></div>)}</div>
          {historyError ? <p role="alert">{historyError}<button type="button" className="text-button" onClick={() => void readHistory()}>重试</button></p> : historyBusy ? <p role="status">正在读取购买记录…</p> : history?.length === 0 ? <p>暂无购买记录</p> : null}
          {historyCursor && !historyBusy ? <button type="button" className="text-button" onClick={() => void readHistory(historyCursor)}>加载更多记录</button> : null}
        </> : null}
      </details>
    </> : null}
    {purchase && overview?.deviceId && overview.ordersEnabled ? <dialog ref={dialog} className="dialog cloud-purchase-dialog" aria-labelledby="cloud-purchase-title" onCancel={event => { event.preventDefault(); close() }} onClose={close}>
      <div className="dialog-header"><h2 id="cloud-purchase-title">{stage === 'specs' ? '选择空间规格' : '确认扣费'}</h2><button className="icon-button" type="button" aria-label="关闭云空间购买" onClick={close}><X size={17}/></button></div>
      {stage === 'specs' ? overview.pendingOrder ? <div className="cloud-pending"><p>上次报价请求尚待确认结果。</p><button className="primary-button" disabled={busy} onClick={() => void quote()}>{busy ? '正在找回报价…' : '找回上次报价'}</button></div> : <form onSubmit={event => { event.preventDefault(); if (prices && !needsBasePeriod) void quote() }}>
        <label className="field-label">空间类型<select value={spec.kind} disabled={busy} onChange={event => setSpec(current => ({ ...current, kind: event.target.value as CloudSpec['kind'] }))}><option value="private">私有空间</option><option value="backup">托管备份</option></select></label>
        {fields.map(field => <label className="cloud-spec-row" key={field.key}><span><strong>{field.label}</strong><span>{field.unit}{prices ? ' / ' + cloudCredits(prices[field.key]) : ''}</span></span><input aria-label={field.label} type="number" min={field.key === 'basePeriods' && basePeriodRequired ? 1 : 0} max={field.max} step={1} required disabled={busy} value={Number.isNaN(spec[field.key]) ? '' : spec[field.key]} onChange={event => setSpec(current => ({ ...current, [field.key]: event.target.value === '' ? NaN : Number(event.target.value) }))}/></label>)}
        <div className="cloud-price-feedback" role="status">{priceLoading ? '正在读取当前单价…' : priceError || (needsBasePeriod ? CLOUD_BASE_PERIOD_REQUIRED : '')}</div>
        <div className="dialog-footer">{priceError ? <button className="secondary-button" type="button" onClick={() => void readPrices()}>重新读取单价</button> : null}<button className="primary-button" disabled={busy || !prices || needsBasePeriod || ![spec.basePeriods, spec.storageSteps, spec.downloadSteps].some(value => value > 0)}>{busy ? '正在获取报价…' : '确认规格'}</button></div>
      </form> : order ? <section className="cloud-checkout" aria-label="当前报价">
        <p>{name(order.kind)}</p><div className="cloud-quote-total">扣除 <strong>{cloudCredits(order.totalCents)}</strong> 站内额度</div>
        <dl><div><dt>空间容量</dt><dd>{cloudBytes(order.storageLimitBytes)}</dd></div><div><dt>下载额度</dt><dd>{cloudBytes(order.downloadLimitBytes)}</dd></div><div><dt>报价有效至</dt><dd>{date(order.quoteExpiresAt)}</dd></div><div><dt>站内余额</dt><dd>{cloudCredits(overview.balanceCents)}</dd></div></dl>
        {insufficient ? <p role="status">站内额度不足，充值后再确认。</p> : !pending ? <p role="status">报价已结束，请重新选择规格。</p> : null}
        <div className="dialog-footer"><button type="button" className={pending ? 'secondary-button' : 'primary-button'} disabled={busy} onClick={selectSpecs}>{pending ? '修改规格' : '重新选择规格'}</button>{pending ? <button type="button" className="primary-button" disabled={busy} onClick={() => void run(() => insufficient ? api.openSite('redeem') : api.openOrder(order.id))}>{insufficient ? '充值额度' : '到官网确认'}<ArrowUpRight size={14}/></button> : null}</div>
      </section> : null}
      <div className="cloud-feedback" role={actionError ? 'alert' : 'status'}>{actionError}</div>
    </dialog> : null}
  </div>
}
