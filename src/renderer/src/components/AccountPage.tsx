import { Suspense, lazy, useState } from 'react'
import { ArrowUpRight, ExternalLink, LoaderCircle, RefreshCw, X } from 'lucide-react'
import type { AccountProfile } from '../../../shared/accountProfile'
import { accountQuotaBalance, groupQuotaCredits } from '../../../shared/quotaCredits'
import type { DeviceConnectionState } from '../../../shared/types'
import { AccountAvatar } from './AccountAvatar'
import { reportClientFailure } from '../lib/clientFailure'
import DeviceLinkPanel from './DeviceLinkPanel'
import './account-page.css'

const CloudStorage = lazy(() => import('./CloudStorage'))

export type AccountPageProps = {
  state: DeviceConnectionState
  profile: AccountProfile | null
  busy: boolean
  onAuthorize: () => void
  onCancel: () => void
  onDisconnect: () => void
  onRefresh: () => Promise<void>
  onOpenSite: () => void
  onOpenSettings: () => void
}

const valid = (value?: string | null): value is string => Boolean(value) && Number.isFinite(Date.parse(value!))
const dateTime = (value?: string): string => valid(value) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : ''
const day = (value?: string | null): string => valid(value) ? new Date(value).toLocaleDateString('zh-CN') : ''

export default function AccountPage(props: AccountPageProps): React.JSX.Element {
  const { state, profile, busy } = props
  const [balanceFeedback, setBalanceFeedback] = useState('')
  const connected = state.status === 'connected'
  const authorizing = state.status === 'authorizing'
  const custom = state.provider === 'custom'
  const frozen = connected && state.keyStatus === 'FROZEN'
  const name = profile?.username ?? state.username ?? ''
  const heading = connected ? name || 'ModMind 用户' : authorizing ? '等待浏览器授权' : '未登录'
  const { credits, checkedAt } = accountQuotaBalance(state)
  const [whole, fraction] = credits === null ? [] : groupQuotaCredits(credits).split('.')
  const note = state.message || (state.expiresAt ? `有效期至 ${day(state.expiresAt)}` : '')
  const refreshBalance = async () => {
    setBalanceFeedback('')
    try {
      await props.onRefresh()
    } catch (error) {
      setBalanceFeedback(`刷新余额失败：${reportClientFailure(error)}`)
    }
  }
  const recharge = (): void => { void window.modmind.remote.cloud.openSite('redeem').catch(() => props.onOpenSite()) }

  return <div className="account-page">
    <div className="account-inner">
      <section className="account-hero" aria-label="账号概览">
        {connected ? <div className="account-toolbar">
          {frozen ? <span className="account-pill bad">Key 已冻结</span>
            : custom ? <span className="account-pill">自定义 API</span> : null}
          <button className="account-ghost" type="button" disabled={busy} onClick={props.onOpenSite}><ExternalLink size={14} />前往网站</button>
        </div> : null}
        <div className="account-identity">
          <AccountAvatar profile={profile ?? state} name={name || undefined} size={144} />
          <h1>{heading}</h1>
          {!connected && state.message && state.message !== heading ? <p className="account-feedback" role="status">{state.message}</p> : null}
        </div>

        {connected ? <div className="account-details">
          {!custom ? <>
            <div className="account-stat">
              <span className="account-stat-label">站内余额</span>
              <span className="account-balance" aria-label={`站内余额 ${credits ?? '未知'}`}>
                {whole ? <><i aria-hidden="true">◈</i>{whole}<small>.{fraction}</small></> : '—'}
              </span>
            </div>
            <span className="account-note" role="status" title={balanceFeedback || note}>{balanceFeedback || note}</span>
            <div className="account-hero-actions">
              <button className="icon-button" type="button" disabled={busy} onClick={refreshBalance}
                aria-label="刷新余额" title={checkedAt ? `刷新余额 · 上次核对 ${dateTime(checkedAt)}` : '刷新余额'}>
                {busy ? <LoaderCircle className="spin" size={16} /> : <RefreshCw size={16} />}
              </button>
              <button className="primary-button compact" type="button" onClick={recharge}>充值<ArrowUpRight size={14} /></button>
            </div>
          </> : <>
            <div className="account-stat"><span className="account-stat-label">供应商</span><span className="account-stat-value">{state.providerId || '未设置'}</span></div>
            <div className="account-stat"><span className="account-stat-label">模型</span><span className="account-stat-value">{state.model || '未选择'}</span></div>
            <span className="account-note" role="status" title={state.message}>{state.message}</span>
            <div className="account-hero-actions"><button className="secondary-button compact" type="button" onClick={props.onOpenSettings}>修改线路</button></div>
          </>}
        </div> : <div className="account-hero-actions account-sign-in">
          {authorizing
            ? <button className="secondary-button" type="button" disabled={busy} onClick={props.onCancel}><X size={15} />取消授权</button>
            : <button className="primary-button" type="button" disabled={busy || !state.configured} onClick={props.onAuthorize}>{busy ? <LoaderCircle className="spin" size={15} /> : null}连接账号</button>}
          {!authorizing ? <button className="secondary-button" type="button" disabled={busy || !state.configured} onClick={props.onOpenSite}><ExternalLink size={15} />前往网站</button> : null}
        </div>}

        {frozen ? <div className="account-alert" role="alert">
          <span>{state.frozenReason || 'Key 已冻结，暂时无法使用站内额度。'}</span>
          <button type="button" disabled={busy} onClick={props.onOpenSite}>前往处理</button>
        </div> : null}
      </section>

      <section className="account-block">
        <Suspense fallback={<div className="account-cloud-fallback" role="status"><LoaderCircle className="spin" size={14} />正在读取云空间…</div>}>
          <CloudStorage embedded hideHeading onConnect={props.onAuthorize} />
        </Suspense>
      </section>

      {connected ? <section className="account-block account-device">
        <h2 className="account-block-title">设备</h2>
        <DeviceLinkPanel />
      </section> : null}

      {connected ? <footer className="account-leave">
        <button type="button" className="account-link danger" disabled={busy} onClick={props.onDisconnect}>退出登录</button>
      </footer> : null}
    </div>
  </div>
}
