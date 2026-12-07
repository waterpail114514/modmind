import path from 'node:path'
import { app, utilityProcess } from 'electron'

let pending: Promise<void> = Promise.resolve()

/** Serialize cold builds so opening several large histories cannot multiply their memory peaks. */
export function rebuildJournalIndex(target: string): Promise<void> {
  const run = pending.then(() => new Promise<void>((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, 'journalIndexWorker.js'), [target], {
      serviceName: 'ModMind history index', execArgv: ['--js-flags=--max-old-space-size=256']
    })
    let failure = ''
    const stop = () => { child.kill() }
    app.once('will-quit', stop)
    child.on('message', value => { if (typeof value === 'string') failure = value })
    child.once('exit', code => {
      app.removeListener('will-quit', stop)
      if (code === 0 && !failure) resolve()
      else reject(new Error(failure || '历史索引任务已中止，可重新打开对话重试'))
    })
  }))
  pending = run.catch(() => undefined)
  return run
}
