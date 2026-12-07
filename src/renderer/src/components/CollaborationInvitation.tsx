import { useEffect, useRef, useState } from 'react'

type Props = { open: (path: string, warning?: string) => Promise<void> }

export function CollaborationInvitation({ open }: Props) {
  const [id, setId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const api = window.modmind.remote.collaborationInvite
  useEffect(() => {
    let active = true
    async function refresh() {
      try { const next = await api.current(); if (active) { setId(next); setError('') } }
      catch (e) { if (active) setError((e as Error).message) }
    }
    const off = api.onChanged(() => void refresh())
    void refresh()
    return () => { active = false; off() }
  }, [api])
  if (error) return <div role="alert">{error}</div>
  return id ? <JoinPending key={id} id={id} open={open} /> : null
}

function JoinPending({ id, open }: Props & { id: string }) {
  const api = window.modmind.remote.collaborationInvite
  const [error, setError] = useState('')
  const [status, setStatus] = useState('正在准备加入协作…')
  const [waiting, setWaiting] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const openRef = useRef(open)
  const dialog = useRef<HTMLDialogElement>(null)
  openRef.current = open
  useEffect(() => { dialog.current?.showModal() }, [])
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const off = window.modmind.featurePlugins.onStoreChanged(snapshot => {
      if (active && snapshot.job?.id === 'collaboration') {
        const job = snapshot.job
        if (job.phase === 'downloading') setStatus(job.total ? `正在下载协作插件 · ${Math.floor(100 * job.downloaded / job.total)}%` : '正在检查协作插件…')
        if (job.phase === 'installing') setStatus('正在校验并安装协作插件…')
        if (job.phase === 'done') setStatus('正在打开协作项目…')
      }
    })
    async function advance(login: boolean) {
      try {
        const result = await api.advance(id, login)
        if (!active) return
        if (result.phase === 'login') {
          setStatus('请在浏览器登录，完成后会自动继续。'); setWaiting(true)
          timer = setTimeout(() => void advance(false), 2000)
          return
        }
        setWaiting(false); setStatus('正在打开协作项目…')
        await openRef.current(result.path, result.warning)
        if (active) await api.finish(id)
      } catch (e) { if (active) { setError((e as Error).message); setWaiting(false) } }
    }
    setError(''); setWaiting(false); setStatus('正在准备加入协作…')
    void advance(true)
    return () => { active = false; clearTimeout(timer); off() }
  }, [api, id, attempt])
  async function close() {
    try { await api.finish(id) } catch (e) { setError((e as Error).message) }
  }
  return <dialog className="plugin-install-dialog feature-install-dialog" ref={dialog}
    aria-labelledby="collaboration-invite-title" onCancel={e => { e.preventDefault(); if (error || waiting) void close() }}>
    <header className="plugin-install-header"><h2 id="collaboration-invite-title">加入项目协作</h2></header>
    <div className="plugin-install-body"><p role={error ? 'alert' : 'status'}>{error || status}</p></div>
    {(error || waiting) && <footer className="plugin-install-footer">
      <button className="secondary-button" onClick={() => void close()}>关闭邀请</button>
      <button className="primary-button" onClick={() => setAttempt(n => n + 1)}>{waiting ? '重新打开登录页' : '重试'}</button>
    </footer>}
  </dialog>
}
