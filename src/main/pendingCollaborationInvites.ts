import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { type LinkSeal, writeLinkFile } from './linkApi'

export const collaborationLink = /^top\.ether-studio\.modmind:\/\/collaboration\/join#([A-Za-z0-9_-]{21}[AQgw])$/
type Ticket = { id: string; origin: string; secret: string; added: number; accountId?: string }

export class PendingCollaborationInvites {
  private lane: Promise<unknown> = Promise.resolve()
  constructor(private file: string, private seal: LinkSeal) {}

  private edit<T>(action: (tickets: Ticket[]) => T) {
    const next = this.lane.then(async () => {
      let saved: Ticket[] = []
      try { saved = JSON.parse(this.seal.decrypt(await readFile(this.file))) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
      const before = JSON.stringify(saved)
      const tickets = saved.filter(item => Date.now() - item.added < 86400000)
      const result = action(tickets)
      const after = JSON.stringify(tickets)
      if (before !== after) await writeLinkFile(this.file, this.seal.encrypt(after))
      return result
    })
    this.lane = next.catch(() => {})
    return next
  }

  enqueue(secret: string, origin: string) {
    return this.edit(tickets => {
      const id = createHash('sha256').update(origin + '#' + secret).digest('hex')
      if (tickets.some(t => t.id === id)) return
      if (tickets.length >= 8) throw new Error('请先处理当前协作邀请，再打开新的邀请')
      tickets.push({ id, origin, secret, added: Date.now() })
    })
  }
  first() { return this.edit(tickets => tickets[0]) }
  bind(id: string, accountId: string) {
    return this.edit(tickets => {
      const ticket = tickets[0]
      if (ticket?.id !== id) throw new Error('邀请已切换')
      if (ticket.accountId && ticket.accountId !== accountId) throw new Error('账号已切换，请关闭这条邀请，再用需要的账号打开链接')
      ticket.accountId = accountId
    })
  }
  finish(id: string) { return this.edit(tickets => { if (tickets[0]?.id === id) tickets.shift() }) }
}
