import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Check, CircleAlert, LoaderCircle, LogIn, RefreshCw } from 'lucide-react'
import type { CommunityOverview, CommunityTerms } from '../../../shared/community'
import './community.css'

export const communityError = (cause: unknown): string => (cause instanceof Error ? cause.message : String(cause)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
export function CommunityAccess({ children }: { children: (account: CommunityOverview) => ReactNode }): React.JSX.Element {
  const [account, setAccount] = useState<CommunityOverview>(), [terms, setTerms] = useState<CommunityTerms>()
  const [error, setError] = useState(''), [busy, setBusy] = useState(true), [waiting, setWaiting] = useState(false), [read, setRead] = useState(false)
  const generation = useRef(0)
  const refresh = async (): Promise<void> => {
    const request = ++generation.current; setBusy(true); setError('')
    try {
      const next = await window.modmind.community.overview()
      const body = next.termsAccepted ? undefined : await window.modmind.community.terms()
      if (generation.current !== request) return
      setAccount(next); setTerms(body); setRead(false); setWaiting(false)
    } catch (cause) { if (generation.current === request) { const message = communityError(cause); if (/账号.*切换|请先.*(?:连接|登录|登记)|设备身份.*改变|授权.*到期|撤销/.test(message)) setAccount(undefined); setError(/^请先(?:连接|登录|登记)/.test(message) ? '' : message) } }
    finally { if (generation.current === request) setBusy(false) }
  }
  useEffect(() => {
    void refresh()
    const visible = () => { if (document.visibilityState === 'visible') void refresh() }
    document.addEventListener('visibilitychange', visible)
    return () => { generation.current++; document.removeEventListener('visibilitychange', visible) }
  }, [])
  useEffect(() => {
    if (!waiting) return
    let attempts = 0
    const timer = setInterval(() => { if (++attempts > 40) setWaiting(false); else void refresh() }, 3000)
    return () => clearInterval(timer)
  }, [waiting])
  if (account?.termsAccepted && !terms) return <>{error && <div className="community-banner community-error" role="alert"><span>{error}</span><button className="secondary-button compact" disabled={busy} onClick={() => void refresh()}>重试连接</button></div>}{children(account)}</>
  return <div className="community-access">
    <span className="community-access-icon">{terms ? <Check size={25} /> : <LogIn size={25} />}</span>
    <h2>{terms ? '社区使用协议' : waiting ? '在浏览器完成登录' : '连接 ModMind 社区'}</h2>
    {terms ? <><div className="community-terms" tabIndex={0}>{terms.sections.map((section, i) => <section key={i}><h3>{section.title}</h3><p>{section.text}</p></section>)}</div><label className="community-consent"><input type="checkbox" checked={read} disabled={busy} onChange={event => setRead(event.target.checked)} />我已阅读并同意上述协议</label><button className="primary-button" disabled={busy || !read} onClick={() => {
      setBusy(true); setError('')
      void window.modmind.community.acceptTerms(terms.version).then(next => { setAccount(next); setTerms(undefined) }).catch(cause => { setError(communityError(cause)); setRead(false) }).finally(() => setBusy(false))
    }}>{busy ? <LoaderCircle size={16} className="spin" /> : <ArrowRight size={16} />}同意并继续</button></> : <>
      <p>使用现有 ModMind 账号，浏览作品、发布和下载功能。</p>
      <div className="community-actions"><button className="primary-button" disabled={busy || waiting} onClick={() => { setBusy(true); setError(''); void window.modmind.remote.register().then(() => setWaiting(true)).catch(cause => setError(communityError(cause))).finally(() => setBusy(false)) }}>{busy ? <LoaderCircle size={16} className="spin" /> : <LogIn size={16} />}浏览器登录</button><button className="secondary-button" disabled={busy} onClick={() => void refresh()}><RefreshCw size={15} />{waiting ? '已登录，重新检查' : '重新检查'}</button></div>
    </>}
    {error && <p className="community-error" role="alert"><CircleAlert size={15} />{error}</p>}
  </div>
}
