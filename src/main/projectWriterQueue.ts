/** FIFO ownership of a working directory. The caller holds the release function
 * through its final checkpoint, including abort cleanup. */
export class ProjectWriterQueue {
  private readonly projects = new Map<string, Array<() => void>>()

  acquire(project: string, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted()
    const queue = this.projects.get(project) ?? []
    this.projects.set(project, queue)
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
          else this.projects.delete(project)
        })
      }
      queue.push(start)
      if (queue.length === 1) start()
      else signal.addEventListener('abort', cancel, { once: true })
    })
  }
}
