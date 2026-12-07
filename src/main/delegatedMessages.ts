export interface DelegatedMessage {
  text: string
  status: 'pending' | 'received' | 'undelivered'
  receivedAt?: string
}
type Send = (text: string) => Promise<void>
export type BindDelegatedInput = (send: Send) => () => void

/** One channel per work order. Only a native turn acknowledgement marks a message received. */
export class DelegatedMessages {
  private sender?: Send
  private writing = Promise.resolve()
  private closed = false
  constructor(readonly entries: DelegatedMessage[], private changed: (receipt?: DelegatedMessage) => Promise<void>) {}

  readonly bind: BindDelegatedInput = send => {
    if (!this.closed) {
      this.sender = send
      void this.flush().catch(() => undefined)
    }
    return () => { if (this.sender === send) this.sender = undefined }
  }

  async post(value: unknown) {
    if (this.closed) throw new Error('该专员已收尾，请读取最终回执')
    if (typeof value !== 'string' || !value.trim() || value.length > 4000) throw new Error('请提供 1–4000 字的专项补充')
    const text = value.trim()
    let entry = this.entries.find(item => item.text === text)
    if (!entry) {
      if (this.entries.length >= 32) throw new Error('本工单补充消息已满，请核对原工单')
      entry = { text, status: 'pending' }
      this.entries.push(entry)
    } else if (entry.status === 'undelivered') entry.status = 'pending'
    await this.changed()
    await this.flush()
    return { ...entry }
  }

  private flush(): Promise<void> {
    const next = this.writing.catch(() => undefined).then(async () => {
      for (const message of this.entries) {
        const send = this.sender
        if (!send || this.closed) break
        if (message.status !== 'pending') continue
        try {
          await send('主代理对本工单的补充（沿用本工单的文件范围和权限）：\n' + message.text)
          message.status = 'received'
          message.receivedAt = new Date().toISOString()
        } catch { message.status = 'undelivered' }
        await this.changed(message)
      }
    })
    this.writing = next
    return next
  }

  async finish() {
    this.closed = true
    this.sender = undefined
    await this.writing
    const pending = this.entries.filter(message => message.status === 'pending')
    for (const message of pending) message.status = 'undelivered'
    if (pending.length) await this.changed()
    return this.entries.every(message => message.status === 'received')
  }
}
