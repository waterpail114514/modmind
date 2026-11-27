import { useEffect, useId, useState } from 'react'
import { Settings } from 'lucide-react'
import type { LinkDeviceOverview } from '../../../shared/deviceLink'
import type { RemoteConnectionState } from '../../../shared/types'
import './device-link.css'

function linkError(reason: unknown): string {
  return reason instanceof Error
    ? reason.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
    : '操作未完成，请重试'
}

export default function DeviceLinkPanel() {
  const api = window.modmind.remote
  const labelId = useId()
  const detailsId = useId()
  const [state, setState] = useState<RemoteConnectionState>()
  const [overview, setOverview] = useState<LinkDeviceOverview>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [forget, setForget] = useState(false)
  const enabled = state?.enabled ?? true
  const local = state?.deviceId

  useEffect(() => {
    let current = true
    let received = false
    const unsubscribe = api.onState(next => { received = true; setState(next) })
    void api.getState().then(next => { if (current && !received) setState(next) })
      .catch(reason => { if (current) setError(linkError(reason)) })
    return () => { current = false; unsubscribe() }
  }, [api])

  useEffect(() => {
    if (!local && state?.status !== 'authenticating') { setOverview(undefined); return }
    let current = true
    const load = () => void api.overview().then(next => { if (current) setOverview(next) }).catch(() => undefined)
    load()
    const timer = setInterval(load, 2500)
    return () => { current = false; clearInterval(timer) }
  }, [api, enabled, local, state?.status])

  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError('')
    try { await action() }
    catch (reason) { setError(linkError(reason)) }
    finally { setBusy(false) }
  }
  const manage = (action: () => Promise<LinkDeviceOverview>) => run(async () => setOverview(await action()))
  const devices = overview?.devices.filter(device => device.id !== local && !device.revokedAt) ?? []

  return <section className="device-link device-link-setting" aria-labelledby={labelId}>
    <div className="device-link-row">
      <span id={labelId}>允许同账号设备远程连接</span>
      <div className="device-link-setting-actions">
        {state && (local ? <button type="button" className="icon-button" title="管理设备" aria-label="管理设备"
          aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
          onClick={() => { setExpanded(!expanded); if (!expanded) void manage(() => api.overview(true)) }}>
          <Settings size={16} aria-hidden="true"/>
        </button> : <button type="button" className="secondary-button compact" disabled={busy} onClick={() => void manage(api.register)}>
          {state.status === 'authenticating' ? '继续授权' : '连接云服务'}
        </button>)}
        <label className="switch-control">
          <input type="checkbox" role="switch" aria-labelledby={labelId} checked={enabled && !!local} disabled={!state || !local || busy}
            onChange={event => {
              const checked = event.target.checked
              void run(async () => {
                setState(await (checked ? api.start() : api.stop()))
                if (!checked) setExpanded(false)
              })
            }}/>
          <span aria-hidden="true"/>
        </label>
      </div>
    </div>
    {state?.status === 'authenticating' ? <p className="device-link-feedback" role="status">等待浏览器授权</p> : null}
    {error || state?.lastError ? <p className="device-link-feedback" role="status">{error || state?.lastError}</p> : null}
    {local && expanded ? <div className="device-link-management" id={detailsId}>
      <div className="device-link-list">
        {devices.length === 0 ? <p className="device-link-feedback">同账号下还没有其他设备。</p> : devices.map(device => <div className="device-link-row" key={device.id}>
          <div className="device-link-object"><strong>{device.name}</strong><small>{device.online ? '在线' : '离线'}</small></div>
        </div>)}
      </div>
      <div className="device-link-actions">
        <button className="text-button" type="button" disabled={busy} onClick={() => void manage(() => api.register(true))}>重新授权云服务</button>
        {forget ? <button className="text-button" type="button" onClick={() => setForget(false)}>返回</button> : null}
        <button className="text-button" type="button" disabled={busy} onClick={() => {
          if (!forget) setForget(true)
          else void manage(async () => { const next = await api.disconnect(); setForget(false); setExpanded(false); return next })
        }}>{forget ? '确认断开云服务' : '断开云服务'}</button>
      </div>
    </div> : null}
  </section>
}
