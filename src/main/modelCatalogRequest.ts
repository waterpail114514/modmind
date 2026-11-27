import { networkFetch, type ProxiedFetch } from './networkRequest'

/** Retry only a safe, read-only catalog GET on transient failures, at the same endpoint. */
export async function requestModelCatalog(url: string, apiKey: string, fetcher: ProxiedFetch = networkFetch, timeoutMs = 10_000): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetcher(url, { headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {}, signal: AbortSignal.timeout(timeoutMs) })
      if (attempt === 0 && [502, 503, 504].includes(response.status)) {
        await response.body?.cancel().catch(() => undefined)
        continue
      }
      return response
    } catch (error) {
      const failure = error as { name?: string; code?: string; cause?: { code?: string } } | null
      const code = failure?.cause?.code ?? failure?.code ?? ''
      if (attempt > 0 || !(failure?.name === 'TimeoutError' || /^(?:ETIMEDOUT|ECONNRESET|EAI_AGAIN|UND_ERR_(?:CONNECT|HEADERS)_TIMEOUT|UND_ERR_SOCKET)$/.test(code))) throw error
    }
  }
}
