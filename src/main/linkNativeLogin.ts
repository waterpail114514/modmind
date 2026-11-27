import { createServer, type Server } from 'node:http'
import { LinkApi } from './linkApi'

/** The fixed application scheme required by the native device login contract. */
export const LINK_CALLBACK_SCHEME = 'top.ether-studio.modmind:'
export const LINK_APP_REDIRECT = `${LINK_CALLBACK_SCHEME}/link/callback`
/** A flow request lives for ten minutes; the server value is authoritative when shorter. */
const LINK_LOGIN_TIMEOUT_MS = 600_000

/** A short-lived loopback callback. Tokens and PKCE stay in the main process. */
export class LinkNativeLogin {
  private server?: Server
  private redirect?: string
  private timer?: ReturnType<typeof setTimeout>
  private starting?: Promise<void>
  constructor(private readonly api: LinkApi, private readonly changed: (error?: Error) => Promise<void>) {}

  /** Only the exact application redirect is accepted from the operating system. */
  static matchesCallback(rawUrl: string): boolean {
    try {
      const url = new URL(rawUrl)
      return url.protocol === LINK_CALLBACK_SCHEME && url.pathname === '/link/callback'
    } catch { return false }
  }

  start(name: string, open: (url: string) => Promise<void>, expectedUsername?: string): Promise<void> {
    return this.starting ??= this.begin(name, open, expectedUsername).finally(() => { this.starting = undefined })
  }

  private async begin(name: string, open: (url: string) => Promise<void>, expectedUsername?: string): Promise<void> {
    const redirect = await this.ensureRedirect()
    try {
      await open(await this.api.startNativeLogin(name, redirect, expectedUsername))
      this.scheduleExpiry()
    } catch (error) { this.close(); throw error }
  }

  /**
   * Loopback stays the default because it needs no scheme registration. When the port
   * cannot be bound, the registered application scheme carries the same callback.
   */
  private async ensureRedirect(): Promise<string> {
    if (this.redirect) return this.redirect
    try {
      const server = createServer(async (request, response) => {
        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
        const redirect = this.redirect
        if (!redirect || request.method !== 'GET' || request.headers.host !== new URL(redirect).host ||
            !request.url?.startsWith('/link/callback?')) { response.writeHead(404).end(); return }
        try {
          await this.api.exchangeNativeLogin(new URL(request.url, redirect).href)
          await this.changed()
          response.end('<!doctype html><meta charset="utf-8"><title>ModMind</title><p>已连接云服务，可以返回 ModMind。</p>')
          this.close()
        } catch (error) {
          response.writeHead(400).end('<!doctype html><meta charset="utf-8"><title>ModMind</title><p>授权尚未完成，请返回 ModMind 重试连接。</p>')
          await this.changed(error instanceof Error ? error : new Error('登录授权失败'))
        }
      })
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
      })
      server.unref()
      this.server = server
      this.redirect = `http://127.0.0.1:${(server.address() as { port: number }).port}/link/callback`
    } catch {
      // Falling back keeps one pending flow; a retry re-attempts the loopback port.
      this.redirect = LINK_APP_REDIRECT
    }
    return this.redirect
  }

  /** Delivers a callback the operating system routed to the registered application scheme. */
  async submitCallback(rawUrl: string): Promise<void> {
    if (!LinkNativeLogin.matchesCallback(rawUrl)) return
    try {
      await this.api.exchangeNativeLogin(rawUrl)
      await this.changed()
      this.close()
    } catch (error) {
      // Keep the pending flow so a corrected callback can still complete it.
      await this.changed(error instanceof Error ? error : new Error('登录授权失败'))
    }
  }

  private scheduleExpiry(): void {
    clearTimeout(this.timer)
    const expiresAt = this.api.loginExpiresAt ? Date.parse(this.api.loginExpiresAt) : Number.NaN
    const remaining = Number.isFinite(expiresAt) ? expiresAt - Date.now() : LINK_LOGIN_TIMEOUT_MS
    const delay = Math.max(0, Math.min(remaining, LINK_LOGIN_TIMEOUT_MS))
    this.timer = setTimeout(() => { this.close(); void this.changed(new Error('登录等待已到期，请重新连接云服务')) }, delay)
    this.timer.unref()
  }

  close(): void {
    clearTimeout(this.timer)
    this.server?.close()
    this.server = undefined
    this.redirect = undefined
  }
}
