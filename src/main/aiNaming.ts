import { boundedJson } from './boundedJson'
import { requestAiTextResponse } from './aiTextRequest'

export async function requestAiName(input: {
  prompt: string
  config: { baseUrl?: string; apiKey?: string; model?: string } | null
  model?: string
  reasoningEffort?: string
  runLocal?: () => Promise<string>
}): Promise<string> {
  const { config } = input
  if (config?.baseUrl && config.apiKey && config.model) {
    const response = await requestAiTextResponse({ baseUrl: config.baseUrl, apiKey: config.apiKey, model: input.model || config.model }, [{ role: 'user', content: input.prompt }], { signal: AbortSignal.timeout(20_000), reasoningEffort: input.reasoningEffort, maxResponseBytes: 64 * 1024 })
    if (!response.ok) throw new Error('AI naming request failed')
    const body = await boundedJson(response, 64 * 1024) as { choices?: Array<{ message?: { content?: unknown } }> }
    const content = body.choices?.[0]?.message?.content
    if (typeof content !== 'string' || !content.trim()) throw new Error('AI returned no name')
    return content
  }
  if (input.runLocal) {
    const content = await input.runLocal()
    if (!content.trim()) throw new Error('AI returned no name')
    return content
  }
  throw new Error('AI naming is unavailable')
}
