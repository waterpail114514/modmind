import { useEffect, useRef, useState } from 'react'
import { Laptop, Smartphone } from 'lucide-react'
import type { LinkProjectTransfer } from '../../../shared/deviceLink'
import './device-link.css'

export default function PhoneTransferNotice() {
  const [transfer, setTransfer] = useState<LinkProjectTransfer | null>(null)
  const [cancelling, setCancelling] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const api = window.modmind.remote.exchange
  useEffect(() => {
    let active = true
    let notified = false
    const stop = api.onPhoneTransfer(value => {
      notified = true
      setTransfer(value)
      if (!value) setCancelling(false)
    })
    void api.activePhoneTransfer().then(value => {
      if (active && !notified) setTransfer(value)
    }).catch(() => undefined)
    return () => { active = false; stop() }
  }, [api])
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [transfer?.id])
  if (!transfer) return null
  const cancel = () => {
    setCancelling(true)
    void api.cancelPhoneTransfer(transfer.id).catch(() => setCancelling(false))
  }
  const sending = transfer.direction === 'send'
  return <dialog className="dialog phone-transfer-notice" ref={dialog} aria-labelledby="phone-transfer-heading" onCancel={event => { event.preventDefault(); cancel() }}>
    <div className="phone-transfer-icon">{sending ? <Laptop size={22}/> : <Smartphone size={22}/>}</div>
    <div>
      <h2 id="phone-transfer-heading">{sending ? '正在向手机发送项目' : '正在接收手机端项目'}</h2>
      <p role="status">{cancelling ? '正在取消传输…' : transfer.project || '可以在任一设备上取消'}</p>
    </div>
    <button type="button" className="secondary-button compact" disabled={cancelling} onClick={cancel}>取消传输</button>
  </dialog>
}
