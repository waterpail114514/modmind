/** FIFO for turns and recovery operations belonging to one conversation. */
export class ConversationTurnQueue {
  private readonly queues = new Map<string, Array<() => void>>()

  acquire(key: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    const queue = this.queues.get(key) ?? []
    this.queues.set(key, queue)
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        const position = queue.indexOf(start)
        if (position >= 0) queue.splice(position, 1)
        reject(signal.reason)
      }
      const start = (): void => {
        signal.removeEventListener('abort', cancel)
        resolve(() => {
          if (queue[0] !== start) return
          queue.shift()
          if (queue.length) queue[0]()
          else this.queues.delete(key)
        })
      }
      queue.push(start)
      if (queue.length === 1) start()
      else signal.addEventListener('abort', cancel, { once: true })
    })
  }
}
