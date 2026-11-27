import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { installRendererRecovery } from './rendererRecovery'

function setup() {
  let closed = false, quitting = false, time = 0
  const webContents = Object.assign(new EventEmitter(), { isDestroyed: () => closed, reload: vi.fn() })
  const window = { isDestroyed: () => closed, webContents } as unknown as BrowserWindow
  const confirmRetry = vi.fn(async () => true), report = vi.fn()
  installRendererRecovery(window, { shouldRecover: () => !quitting, now: () => time, confirmRetry, report })
  const crash = async (reason = 'oom'): Promise<void> => { webContents.emit('render-process-gone', {}, { reason }); await new Promise(resolve => setImmediate(resolve)) }
  return { webContents, confirmRetry, report, crash, close: () => { closed = true }, quit: () => { quitting = true }, advance: () => { time += 60_001 } }
}

it('reloads an exhausted renderer and asks before retrying a repeated crash', async () => {
  const test = setup()
  await test.crash()
  expect(test.webContents.reload).toHaveBeenCalledTimes(1)
  expect(test.confirmRetry).not.toHaveBeenCalled()
  await test.crash('crashed')
  expect(test.confirmRetry).toHaveBeenCalledWith('crashed')
  expect(test.webContents.reload).toHaveBeenCalledTimes(2)
  test.advance()
  await test.crash()
  expect(test.confirmRetry).toHaveBeenCalledTimes(1)
  expect(test.webContents.reload).toHaveBeenCalledTimes(3)
})

it('keeps a cancelled recovery stopped and handles a closed window while the prompt is open', async () => {
  const test = setup()
  await test.crash()
  test.confirmRetry.mockResolvedValueOnce(false)
  await test.crash()
  expect(test.webContents.reload).toHaveBeenCalledTimes(1)
  test.confirmRetry.mockImplementationOnce(async () => { test.close(); return true })
  await test.crash()
  expect(test.webContents.reload).toHaveBeenCalledTimes(1)
})

it('does not reload a clean exit, a destroyed window or an application that is quitting', async () => {
  const test = setup()
  await test.crash('clean-exit')
  test.quit()
  await test.crash()
  test.close()
  await test.crash()
  expect(test.webContents.reload).not.toHaveBeenCalled()
})

it('records reload failures without throwing from the Electron event handler', async () => {
  const test = setup()
  const error = new Error('reload failed')
  test.webContents.reload.mockImplementationOnce(() => { throw error })
  await test.crash()
  expect(test.report).toHaveBeenLastCalledWith('error', 'oom', error)
})
