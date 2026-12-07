import * as path from 'node:path'
import * as fs from 'node:fs/promises'
import type { LinkDeviceOverview } from '../shared/deviceLink'
import type { RemoteConnectionState } from '../shared/types'
import { LinkApi, LinkError, sha256, writeLinkFile, type LinkSeal } from './linkApi'
import { LinkWorkbench, type LinkWorkbenchHost } from './linkWorkbench'
import { LinkNativeLogin } from './linkNativeLogin'

export class DesktopLink {
  readonly api: LinkApi
  readonly workbench: LinkWorkbench
  private controller?: AbortController
  private loop?: Promise<void>
  private commandLane: Promise<unknown> = Promise.resolve()
  private enabled = false
  private retryInboxWaitAt = 0
  private readonly login: LinkNativeLogin
  private preference?: Promise<void>
  private readonly preferenceFile: string
  private error?: string
  private status: RemoteConnectionState['status'] = 'disconnected'

  constructor(site: string, root: string, seal: LinkSeal, version: string, host: LinkWorkbenchHost, private readonly changed: (state: RemoteConnectionState) => void,
    private readonly pollTransfers?: (signal: AbortSignal) => Promise<void>) {
    const directory = path.join(root, 'device-link-v1', sha256(new URL(site).origin).slice(0, 24))
    this.preferenceFile = path.join(root, 'remote-preferences.json')
    this.api = new LinkApi(site, path.join(directory, 'device.sealed'), seal)
    this.workbench = new LinkWorkbench(this.api, path.join(directory, 'workbench'), version, host)
    this.login = new LinkNativeLogin(this.api, async error => {
      if (error) this.update('error', error.message)
      else { await this.workbench.clearIdentity(); await this.resume() }
    })
  }

  getState(): RemoteConnectionState {
    return { enabled: this.enabled, status: this.status, deviceId: this.api.identity?.deviceId, protocolVersion: 1,
      activeRequestId: this.workbench.activeId, lastError: this.error }
  }

  private update(status: RemoteConnectionState['status'], error?: string): void {
    this.status = status
    this.error = error
    this.changed(this.getState())
  }

  private command<T>(operation: () => Promise<T>): Promise<T> {
    const command = this.commandLane.then(operation)
    this.commandLane = command.catch(() => undefined)
    return command
  }

  private loadPreference(): Promise<void> {
    return this.preference ??= fs.readFile(this.preferenceFile, 'utf8').then(text => {
      this.enabled = (JSON.parse(text) as { enabled?: boolean } | null)?.enabled !== false
      if (!this.enabled) this.status = 'disabled'
    }).catch(error => {
      if (error.code === 'ENOENT') return
      this.enabled = false
      this.update('error', '无法读取远程连接设置')
    })
  }

  async state(): Promise<RemoteConnectionState> {
    await this.loadPreference()
    return this.getState()
  }

  async overview(refresh = false): Promise<LinkDeviceOverview> {
    await this.loadPreference()
    await this.api.initialize()
    if (this.enabled && this.api.enrollment) this.startLoop()
    if (refresh && this.api.identity) await this.workbench.refresh()
    const overview = this.workbench.overview()
    return { ...overview, error: this.error ?? overview.error }
  }

  register(name: string, open: (url: string) => Promise<void>, expectedUsername?: string, reauthorize = false): Promise<LinkDeviceOverview> {
    return this.command(async () => {
      await this.loadPreference()
      await this.api.initialize()
      if (this.api.identity) {
        const profile = expectedUsername ? await this.api.request<{ username?: string; account?: { username?: string } }>('/account') : undefined
        const sameOwner = !expectedUsername || (profile?.account ?? profile)?.username === expectedUsername
        if (sameOwner && !reauthorize) return this.overview()
        if (!sameOwner) {
          await this.pause(); await this.api.logout(); await this.workbench.clearIdentity()
          this.enabled = false
          await writeLinkFile(this.preferenceFile, JSON.stringify({ enabled: false }))
        }
      }
      const policy = await this.api.policy()
      if (!policy.enabled) throw new LinkError('LINK_DISABLED', '联动服务暂不可用')
      if (policy.newSessions === false) throw new LinkError('LOGIN_DISABLED', '云服务当前暂停新设备登录')
      if (policy.nativeLogin?.enabled) {
        await this.login.start(name, open, expectedUsername)
        this.update('authenticating')
      } else {
        const url = await this.api.startEnrollment(name)
        this.startLoop()
        await open(url)
      }
      return this.overview()
    })
  }

  /** Handles an application-scheme callback the operating system routed to this install. */
  async handleNativeCallback(rawUrl: string): Promise<void> {
    await this.api.initialize()
    // A stray or duplicated callback must not replace a completed connection with an error.
    if (!LinkNativeLogin.matchesCallback(rawUrl) || !this.api.loginPending) return
    await this.command(() => this.login.submitCallback(rawUrl))
  }

  setEnabled(enabled: boolean): Promise<RemoteConnectionState> {
    return this.command(async () => {
      await this.loadPreference()
      await this.api.initialize()
      if (this.api.identity && (await this.api.policy()).nativeLogin?.enabled) await this.api.setRemoteControl(enabled)
      else if (enabled && !this.api.identity) throw new LinkError('NOT_ENROLLED', '请先连接云服务，再开启远程操作')
      await writeLinkFile(this.preferenceFile, JSON.stringify({ enabled }))
      this.enabled = enabled
      if (enabled) await this.resume()
      else {
        const paused = this.pause()
        this.update('disabled')
        await paused
      }
      return this.getState()
    })
  }

  startIfEnrolled(): Promise<RemoteConnectionState> {
    return this.command(async () => {
      await this.loadPreference()
      await this.api.initialize()
      await this.resume()
      return this.getState()
    })
  }

  private async resume(): Promise<void> {
    try {
      await this.api.initialize()
      if (this.loop) return
      if (this.api.identity && (await this.api.policy()).nativeLogin?.enabled && !await this.api.syncRemoteControl()) {
        this.enabled = false
        await writeLinkFile(this.preferenceFile, JSON.stringify({ enabled: false }))
      }
      if (!this.enabled) { this.update('disabled'); return }
      this.update(this.api.enrollment ? 'authenticating' : this.api.identity ? 'connecting' : 'disconnected')
      if (this.api.identity || this.api.enrollment) this.startLoop()
    } catch {
      this.update('error', '无法读取本机设备授权')
    }
  }

  private async pause(): Promise<void> {
    this.workbench.stop()
    this.controller?.abort()
    await this.loop
  }

  stop(): Promise<RemoteConnectionState> {
    return this.command(async () => {
      this.login.close()
      await this.pause()
      this.update(this.enabled ? 'disconnected' : 'disabled')
      return this.getState()
    })
  }

  disconnect(): Promise<LinkDeviceOverview> {
    return this.command(async () => {
      await this.pause()
      this.login.close()
      await this.api.initialize()
      await this.api.logout()
      this.enabled = false
      await writeLinkFile(this.preferenceFile, JSON.stringify({ enabled: false }))
      await this.workbench.clearIdentity()
      this.update(this.enabled ? 'disconnected' : 'disabled')
      return this.workbench.overview()
    })
  }

  private startLoop(): void {
    if (this.loop) return
    const controller = new AbortController()
    this.controller = controller
    this.loop = this.poll(controller.signal).finally(() => {
      this.loop = undefined
      this.controller = undefined
    })
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted && (this.api.enrollment || (this.enabled && this.api.identity))) {
      let retryAfter = 0
      try {
        if (this.api.enrollment) {
          this.update('authenticating')
          await this.api.exchangeEnrollment(signal)
        }
        if (this.api.identity && this.enabled && !signal.aborted) {
          if (this.api.remoteControlAllowed === false) { this.enabled = false; this.update('disabled'); break }
          await this.workbench.tick(signal)
          if (signal.aborted) return
          if (this.workbench.available) await this.pollTransfers?.(signal).catch(() => undefined)
          this.update(this.workbench.available ? 'ready' : 'error', this.workbench.available ? undefined : '站点当前未开放远程工作台')
        }
        failures = 0
      } catch (error) {
        if (signal.aborted) return
        const problem = error instanceof LinkError ? error : new LinkError('LINK_FAILED', error instanceof Error ? error.message : '联动暂不可用')
        retryAfter = problem.retryAfterMs
        failures++
        if (problem.code === 'REMOTE_CONTROL_NOT_ALLOWED') {
          this.workbench.stop()
          this.enabled = false
          await writeLinkFile(this.preferenceFile, JSON.stringify({ enabled: false }))
        }
        if (['DEVICE_REVOKED', 'DEVICE_EXPIRED', 'DEVICE_CHANGED'].includes(problem.code)) {
          this.workbench.stop()
          await this.api.logout(problem.code === 'DEVICE_REVOKED').catch(() => undefined)
          await this.workbench.clearIdentity()
        }
        this.update(problem.retryable ? 'backoff' : 'error', problem.message)
      }
      if ((!this.enabled && !this.api.enrollment) || !(this.api.identity || this.api.enrollment)) break
      if (!failures && this.workbench.available && !this.workbench.activeId && !this.workbench.hasPendingEvents && this.api.identity && Date.now() >= this.retryInboxWaitAt) {
        try {
          const reply = await this.api.request<{ supported?: boolean }>('/workbench/inbox-wait', { signal })
          if (reply?.supported) continue
          this.retryInboxWaitAt = Date.now() + 5 * 60_000
        } catch (error) {
          if (signal.aborted) return
          this.retryInboxWaitAt = Date.now() + Math.max(60_000, error instanceof LinkError ? error.retryAfterMs : 0)
        }
      }
      await new Promise<void>(resolve => {
        const delay = Math.max(this.workbench.activeId || this.workbench.hasPendingEvents ? 1200 : 3000, Math.min(60_000, retryAfter), Math.min(30_000, failures * 5000))
        const finish = () => { clearTimeout(timer); signal.removeEventListener('abort', finish); resolve() }
        const timer = setTimeout(finish, delay)
        if (signal.aborted) finish()
        else signal.addEventListener('abort', finish, { once: true })
      })
    }
  }
}
