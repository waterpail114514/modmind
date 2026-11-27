import { describe, expect, it, vi } from 'vitest'
import { DeviceDeepLinkQueue, isDeviceDeepLink } from './deviceDeepLinkQueue'

describe('DeviceDeepLinkQueue', () => {
  it('deduplicates a deep link after the first handler completes', async () => {
    const handle = vi.fn(async () => undefined)
    const queue = new DeviceDeepLinkQueue(handle)
    const link = 'mcdev://sync?code=K7M3QX&customApi=secret-content'
    queue.enqueue(link)
    queue.setReady()
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1))
    queue.enqueue(link)
    expect(handle).toHaveBeenCalledTimes(1)
  })

  it('routes the registered account-login callback through the same serial queue', async () => {
    const seen: string[] = []
    const queue = new DeviceDeepLinkQueue(async url => { seen.push(url) })
    const callback = 'top.ether-studio.modmind:/link/callback?code=sample-code-0123456789&state=state-value&flow=login-flow'
    queue.enqueue(callback)
    queue.setReady()
    await vi.waitFor(() => expect(seen).toEqual([callback]))
  })

  it('only accepts the device sync scheme and the account-login scheme', () => {
    expect(isDeviceDeepLink('mcdev://sync?code=K7M3QX')).toBe(true)
    expect(isDeviceDeepLink('top.ether-studio.modmind:/link/callback?code=x')).toBe(true)
    expect(isDeviceDeepLink('https://ether-studio.top/auth/link')).toBe(false)
    expect(isDeviceDeepLink('top.ether-studio.modmind.evil:/link/callback')).toBe(false)
    expect(isDeviceDeepLink('file:///etc/passwd')).toBe(false)
  })

  it('drops schemes the application does not handle', async () => {
    const handle = vi.fn(async () => undefined)
    const queue = new DeviceDeepLinkQueue(handle)
    queue.enqueue('https://example.com/link/callback?code=x')
    queue.enqueue('file:///etc/passwd')
    queue.setReady()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(handle).not.toHaveBeenCalled()
  })
})
