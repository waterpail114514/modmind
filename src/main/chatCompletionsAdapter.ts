import { createHash, randomUUID } from 'node:crypto'
import { brotliDecompress, gunzip, inflate } from 'node:zlib'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { promisify } from 'node:util'
import { Decompress as ZstdDecompress } from 'fzstd'
import { fetchWithApprovalModelFallback } from './agentApproval'
import { networkFetch } from './networkRequest'
import { apiEndpoint, CODEX_ACCOUNT_BACKEND } from './apiEndpoint'
import { diagnosticJournal } from './diagnosticLog'
import { MCP_PROBE_TOOL } from './agentToolReadiness'
import type { ReasoningEffort } from '../shared/types'

type JsonRecord = Record<string, unknown>

/**
 * Structured size accounting for an oversized Agent request.
 *
 * A bare 413 tells the user nothing they can act on, and the value that matters
 * — how much over the limit the request is — is known exactly here because the
 * body was measured, not guessed. Reported like DSH's IMAGE_OFFLOAD_REQUIRED
 * reports an image count: state the overage, then name the only two remedies
 * this adapter has (drop large attachments, or start a new conversation).
 */
export const MAX_REQUEST_BYTES = 128 * 1024 * 1024

export interface OversizeInfo {
  /** Bytes the request actually carries, after decompression. */
  actualBytes: number
  /** Bytes the adapter accepts. */
  limitBytes: number
  /** Bytes that must go away before the same request could be forwarded. */
  excessBytes: number
  /** Uncompressed responses are readable; compressed oversize is reported as measured. */
  encoded: boolean
}

export function oversizeInfo(actualBytes: number, limitBytes = MAX_REQUEST_BYTES, encoded = false): OversizeInfo {
  return { actualBytes, limitBytes, excessBytes: Math.max(0, actualBytes - limitBytes), encoded }
}

const formatMegabytes = (bytes: number): string => {
  const megabytes = bytes / 1024 / 1024
  // Whole megabytes read as a limit; a fractional overage must still be visible,
  // otherwise "drop 0 MB" is the only advice the user gets.
  return `${megabytes >= 10 ? Math.round(megabytes) : Math.round(megabytes * 10) / 10} MB`
}

export function oversizeMessage(info: OversizeInfo): string {
  return `Agent 请求${info.encoded ? '解压后' : ''}超过 ${formatMegabytes(info.limitBytes)} 上限（当前 ${formatMegabytes(info.actualBytes)}，需减少 ${formatMegabytes(info.excessBytes)}）。请移除较大的附件或截图，或新建会话后重试。`
}

export interface ChatCompletionTranslation {
  body: JsonRecord
  tools: Map<string, ChatToolDescriptor>
}

type UpstreamProtocol = 'unknown' | 'responses' | 'chat-completions'

interface AdapterRoute {
  compactHistory?: (items: unknown[], purpose: 'inference' | 'compaction') => Promise<unknown[]>
  subscription?: boolean
  id: string
  upstreamBaseUrl: string
  protocol: UpstreamProtocol
  signal?: AbortSignal
  approvalFallbackModel?: string
  executionModel?: string
  reasoningEffort?: ReasoningEffort
}

interface ChatToolDescriptor {
  chatName: string
  name: string
  kind: 'function' | 'custom'
  namespace?: string
}

const gunzipAsync = promisify(gunzip)
const inflateAsync = promisify(inflate)
const brotliDecompressAsync = promisify(brotliDecompress)

class AdapterRequestError extends Error {
  constructor(readonly status: 413 | 415, message: string) {
    super(message)
  }
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function toolDeclarationSummary(value: unknown): { count: number; probeDeclared: boolean; dispatcherDeclared: boolean } {
  if (!Array.isArray(value)) return { count: 0, probeDeclared: false, dispatcherDeclared: false }
  const names = value.flatMap(item => {
    if (!isRecord(item)) return []
    if (item.type === 'namespace' && Array.isArray(item.tools)) return item.tools.flatMap(child => isRecord(child) && typeof child.name === 'string' ? [child.name] : [])
    const declaration = isRecord(item.function) ? item.function : item
    return typeof declaration.name === 'string' ? [declaration.name] : []
  })
  return {
    count: names.length,
    probeDeclared: names.some(name => name === MCP_PROBE_TOOL || name.endsWith(`__${MCP_PROBE_TOOL}`)),
    dispatcherDeclared: names.some(name => name === 'exec' || name === 'functions__exec')
  }
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try { return JSON.stringify(value) } catch { return String(value) }
}

function normalizedBaseUrl(value: string): string {
  const url = new URL(value)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Chat Completions 上游必须使用 HTTP 或 HTTPS')
  if (url.username || url.password) throw new Error('Chat Completions 上游不能在 URL 中包含账号密码')
  return url.toString().replace(/\/$/, '')
}

function endpoint(baseUrl: string, suffix: 'responses' | 'chat/completions' | 'models'): string {
  return apiEndpoint(baseUrl, suffix)
}

function uniqueChatToolName(preferred: string, used: Set<string>): string {
  const cleaned = preferred.replace(/[^A-Za-z0-9_-]/g, '_') || 'tool'
  let candidate = cleaned.slice(0, 64)
  if (!used.has(candidate)) {
    used.add(candidate)
    return candidate
  }
  const suffix = `_${createHash('sha256').update(preferred).digest('hex').slice(0, 8)}`
  candidate = `${cleaned.slice(0, 64 - suffix.length)}${suffix}`
  let index = 2
  while (used.has(candidate)) {
    const numberedSuffix = `${suffix}_${index++}`
    candidate = `${cleaned.slice(0, 64 - numberedSuffix.length)}${numberedSuffix}`
  }
  used.add(candidate)
  return candidate
}

/** Codex can declare tools in input items. Lift them for upstream providers
 * that only recognize top-level tools, including declarations in old turns. */
export function normalizeResponsesTools(value: JsonRecord): JsonRecord {
  if (!Array.isArray(value.input) || !value.input.some(item => isRecord(item) && item.type === 'additional_tools')) return value
  const merge = (items: unknown[]): JsonRecord[] => {
    const tools = new Map<string, JsonRecord>()
    for (const item of items) {
      if (!isRecord(item)) continue
      const key = `${item.type}:${item.name ?? ''}`
      const previous = tools.get(key)
      tools.set(key, item.type === 'namespace' && Array.isArray(item.tools)
        ? { ...item, tools: merge([...(Array.isArray(previous?.tools) ? previous.tools : []), ...item.tools]) }
        : item)
    }
    return [...tools.values()]
  }
  const declarations = value.input.filter(item => isRecord(item) && item.type === 'additional_tools') as JsonRecord[]
  return {
    ...value,
    tools: merge([...(Array.isArray(value.tools) ? value.tools : []), ...declarations.flatMap(item => Array.isArray(item.tools) ? item.tools : [])]),
    input: value.input.filter(item => !isRecord(item) || item.type !== 'additional_tools')
  }
}

function translateTools(value: unknown): { tools: JsonRecord[]; descriptors: Map<string, ChatToolDescriptor> } {
  if (!Array.isArray(value)) return { tools: [], descriptors: new Map() }
  const tools: JsonRecord[] = []
  const descriptors = new Map<string, ChatToolDescriptor>()
  const usedNames = new Set<string>()

  const addFunction = (source: JsonRecord, namespace?: string): void => {
    const name = typeof source.name === 'string' ? source.name : ''
    if (!name) return
    const preferred = namespace ? `${namespace}__${name}` : name
    const chatName = uniqueChatToolName(preferred, usedNames)
    descriptors.set(chatName, { chatName, name, kind: 'function', ...(namespace ? { namespace } : {}) })
    tools.push({
      type: 'function',
      function: {
        name: chatName,
        ...(typeof source.description === 'string' ? { description: source.description } : {}),
        parameters: isRecord(source.parameters) ? source.parameters : { type: 'object', properties: {} }
      }
    })
  }

  const addCustom = (entry: JsonRecord, namespace?: string): void => {
    if (typeof entry.name !== 'string') return
    const chatName = uniqueChatToolName(namespace ? `${namespace}__${entry.name}` : entry.name, usedNames)
    descriptors.set(chatName, { chatName, name: entry.name, kind: 'custom', ...(namespace ? { namespace } : {}) })
    tools.push({ type: 'function', function: {
      name: chatName,
      ...(typeof entry.description === 'string' ? { description: entry.description } : {}),
      parameters: { type: 'object', properties: { input: { type: 'string', description: 'Raw input for the tool.' } }, required: ['input'] }
    } })
  }

  for (const entry of value) {
    if (!isRecord(entry)) continue
    if (entry.type === 'function') {
      addFunction(entry)
      continue
    }
    if (entry.type === 'namespace' && typeof entry.name === 'string' && Array.isArray(entry.tools)) {
      for (const child of entry.tools) {
        if (!isRecord(child)) continue
        if (child.type === 'function') addFunction(child, entry.name)
        else if (child.type === 'custom') addCustom(child, entry.name)
      }
      continue
    }
    if (entry.type === 'custom' && typeof entry.name === 'string') {
      addCustom(entry)
    }
  }
  return { tools, descriptors }
}

function descriptorForResponseItem(item: JsonRecord, descriptors: Map<string, ChatToolDescriptor>): ChatToolDescriptor | undefined {
  const name = typeof item.name === 'string' ? item.name : ''
  const namespace = typeof item.namespace === 'string' ? item.namespace : undefined
  return [...descriptors.values()].find((descriptor) => descriptor.name === name && descriptor.namespace === namespace)
    ?? [...descriptors.values()].find((descriptor) => descriptor.name === name)
}

function messageContent(value: unknown): string | JsonRecord[] {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return stringValue(value)
  const parts: JsonRecord[] = []
  for (const part of value) {
    if (!isRecord(part)) continue
    if ((part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
      parts.push({ type: 'text', text: part.text })
    } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
      parts.push({ type: 'image_url', image_url: { url: part.image_url, ...(typeof part.detail === 'string' ? { detail: part.detail } : {}) } })
    } else if (part.type === 'input_audio') {
      parts.push({ type: 'text', text: '[Audio input omitted by the Chat Completions compatibility adapter]' })
    }
  }
  if (parts.every((part) => part.type === 'text')) return parts.map((part) => String(part.text ?? '')).join('')
  return parts
}

function appendAssistantToolCall(messages: JsonRecord[], item: JsonRecord, descriptor: ChatToolDescriptor): void {
  const callId = typeof item.call_id === 'string' && item.call_id ? item.call_id : `call_${randomUUID().replaceAll('-', '')}`
  const rawArguments = descriptor.kind === 'custom'
    ? JSON.stringify({ input: typeof item.input === 'string' ? item.input : stringValue(item.input) })
    : typeof item.arguments === 'string' ? item.arguments : stringValue(item.arguments || {})
  const toolCall = { id: callId, type: 'function', function: { name: descriptor.chatName, arguments: rawArguments } }
  const last = messages.at(-1)
  if (last?.role === 'assistant' && Array.isArray(last.tool_calls)) {
    last.tool_calls.push(toolCall)
  } else {
    messages.push({ role: 'assistant', content: null, tool_calls: [toolCall] })
  }
}

function translateInput(input: unknown, descriptors: Map<string, ChatToolDescriptor>, instructions: unknown): JsonRecord[] {
  const messages: JsonRecord[] = []
  if (typeof instructions === 'string' && instructions.trim()) messages.push({ role: 'system', content: instructions })
  if (typeof input === 'string') return [...messages, { role: 'user', content: input }]
  if (!Array.isArray(input)) return messages

  let toolImages: JsonRecord[] = []
  let reasoning = ''
  const flushToolImages = (): void => {
    if (toolImages.length) messages.push({ role: 'user', content: toolImages })
    toolImages = []
  }
  for (const entry of input) {
    if (!isRecord(entry)) continue
    if (entry.type === 'reasoning') {
      reasoning += Array.isArray(entry.content) ? entry.content.filter(part => isRecord(part) && part.type === 'reasoning_text').map(part => stringValue((part as JsonRecord).text)).join('') : ''
      continue
    }
    if (entry.type !== 'function_call_output' && entry.type !== 'custom_tool_call_output') flushToolImages()
    if (entry.type === 'message') {
      const role = entry.role === 'assistant' ? 'assistant' : entry.role === 'system' || entry.role === 'developer' ? 'system' : 'user'
      messages.push({ role, content: messageContent(entry.content), ...(role === 'assistant' && reasoning ? { reasoning_content: reasoning } : {}) })
      reasoning = ''
      continue
    }
    if (entry.type === 'function_call' || entry.type === 'custom_tool_call') {
      const descriptor = descriptorForResponseItem(entry, descriptors)
      if (descriptor) {
        appendAssistantToolCall(messages, entry, descriptor)
        if (reasoning) { messages.at(-1)!.reasoning_content = reasoning; reasoning = '' }
      }
      continue
    }
    if (entry.type === 'function_call_output' || entry.type === 'custom_tool_call_output') {
      const callId = typeof entry.call_id === 'string' ? entry.call_id : ''
      if (!callId) continue
      const images = Array.isArray(entry.output)
        ? entry.output.filter(part => isRecord(part) && part.type === 'input_image' && typeof part.image_url === 'string')
        : []
      if (!images.length) {
        messages.push({ role: 'tool', tool_call_id: callId, content: stringValue(entry.output) })
        continue
      }
      // Chat Completions tool messages only support text. Keep the call result
      // paired with its call, then supply its images as actual user image parts.
      const text = (entry.output as unknown[]).filter(part => !images.includes(part))
      messages.push({ role: 'tool', tool_call_id: callId, content: stringValue(text) })
      toolImages.push(
        { type: 'text', text: `Images returned by tool call ${callId}:` },
        ...(messageContent(images) as JsonRecord[])
      )
    }
  }
  flushToolImages()
  return messages
}

export function responsesRequestToChatCompletions(request: unknown): ChatCompletionTranslation {
  if (!isRecord(request)) throw new Error('Responses 请求必须是 JSON 对象')
  const value = normalizeResponsesTools(request)
  const model = typeof value.model === 'string' ? value.model.trim() : ''
  if (!model) throw new Error('Responses 请求缺少模型名')
  const translatedTools = translateTools(value.tools)
  const body: JsonRecord = {
    model,
    messages: translateInput(value.input, translatedTools.descriptors, value.instructions),
    stream: false
  }
  if (translatedTools.tools.length) body.tools = translatedTools.tools
  // Codex can compute a negative remaining-token budget once a thread grows
  // past the model's context window; forwarding it as a negative max_tokens
  // makes providers reject the whole request with invalid_request_error.
  // Only finite positive budgets are worth sending at all.
  if (Number.isFinite(value.max_output_tokens) && (value.max_output_tokens as number) > 0) body.max_tokens = value.max_output_tokens
  if (Number.isFinite(value.max_completion_tokens) && (value.max_completion_tokens as number) > 0) body.max_completion_tokens = value.max_completion_tokens
  if (typeof value.frequency_penalty === 'number') body.frequency_penalty = value.frequency_penalty
  if (typeof value.presence_penalty === 'number') body.presence_penalty = value.presence_penalty
  if (typeof value.seed === 'number') body.seed = value.seed
  if (typeof value.stop === 'string' || Array.isArray(value.stop)) body.stop = value.stop
  if (value.tool_choice === 'auto' || value.tool_choice === 'none' || value.tool_choice === 'required') body.tool_choice = value.tool_choice
  else if (isRecord(value.tool_choice) && value.tool_choice.type === 'function' && typeof value.tool_choice.name === 'string') {
    const toolChoice = value.tool_choice
    const descriptor = [...translatedTools.descriptors.values()].find((item) => item.name === toolChoice.name)
    if (descriptor) body.tool_choice = { type: 'function', function: { name: descriptor.chatName } }
  }
  const reasoning = isRecord(value.reasoning) ? value.reasoning : undefined
  if (reasoning && typeof reasoning.effort === 'string') body.reasoning_effort = reasoning.effort
  if (typeof value.temperature === 'number') body.temperature = value.temperature
  if (typeof value.top_p === 'number') body.top_p = value.top_p
  return { body, tools: translatedTools.descriptors }
}

function chatMessageText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value.map((part) => isRecord(part) && typeof part.text === 'string' ? part.text : '').join('')
}

/**
 * Removes non-positive or non-finite token budgets from an agent request.
 * Codex derives max_output_tokens from the remaining context window, so a
 * long thread can yield a negative value; providers then reject the request
 * (invalid_request_error / 请求参数无效) even though the request is otherwise
 * fine. Unparseable bodies pass through untouched — the JSON error later in
 * the pipeline reports malformed input as before.
 */
export function sanitizeTokenBudgets(body: Buffer): Buffer {
  let parsed: unknown
  try { parsed = JSON.parse(body.toString('utf8')) as unknown } catch { return body }
  if (!isRecord(parsed)) return body
  const fields = ['max_tokens', 'max_output_tokens', 'max_completion_tokens']
  let changed = false
  for (const field of fields) {
    const value = parsed[field]
    if (typeof value === 'number' && !(Number.isFinite(value) && value > 0)) {
      delete parsed[field]
      changed = true
    }
  }
  return changed ? Buffer.from(JSON.stringify(parsed), 'utf8') : body
}

export function chatCompletionToResponsesEvents(value: unknown, tools: Map<string, ChatToolDescriptor>): JsonRecord[] {
  if (!isRecord(value) || !Array.isArray(value.choices) || !isRecord(value.choices[0])) throw new Error('Chat Completions 上游返回了无效响应')
  const choice = value.choices[0]
  const outputLimited = choice.finish_reason === 'length'
  const message = isRecord(choice.message) ? choice.message : {}
  const responseId = typeof value.id === 'string' && value.id ? value.id : `resp_${randomUUID().replaceAll('-', '')}`
  const events: JsonRecord[] = [{ type: 'response.created', response: { id: responseId } }]
  if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
    // Keep provider-required tool-turn state in native Responses history so it
    // survives adapter and application restarts, without an in-memory cache.
    events.push({ type: 'response.output_item.done', item: { type: 'reasoning', id: `rs_${randomUUID().replaceAll('-', '')}`, summary: [], content: [{ type: 'reasoning_text', text: message.reasoning_content }] } })
  }
  const text = chatMessageText(message.content)
  if (text) {
    events.push({
      type: 'response.output_item.done',
      item: { type: 'message', role: 'assistant', id: `msg_${randomUUID().replaceAll('-', '')}`, content: [{ type: 'output_text', text }] }
    })
  }
  const toolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : []
  for (const rawCall of toolCalls) {
    // A capped tool argument may be invalid or incomplete. Never execute it.
    if (outputLimited) break
    if (!isRecord(rawCall) || !isRecord(rawCall.function) || typeof rawCall.function.name !== 'string') continue
    const descriptor = tools.get(rawCall.function.name)
    if (!descriptor) continue
    const callId = typeof rawCall.id === 'string' && rawCall.id ? rawCall.id : `call_${randomUUID().replaceAll('-', '')}`
    const rawArguments = typeof rawCall.function.arguments === 'string' ? rawCall.function.arguments : stringValue(rawCall.function.arguments || {})
    if (descriptor.kind === 'custom') {
      let input = rawArguments
      try {
        const parsed = JSON.parse(rawArguments) as unknown
        if (isRecord(parsed) && typeof parsed.input === 'string') input = parsed.input
      } catch { /* Keep the raw arguments as custom tool input. */ }
      events.push({ type: 'response.output_item.done', item: { type: 'custom_tool_call', call_id: callId, name: descriptor.name, input, ...(descriptor.namespace ? { namespace: descriptor.namespace } : {}) } })
    } else {
      events.push({
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          call_id: callId,
          name: descriptor.name,
          arguments: rawArguments,
          ...(descriptor.namespace ? { namespace: descriptor.namespace } : {})
        }
      })
    }
  }
  if (!outputLimited && !toolCalls.length && isRecord(message.function_call) && typeof message.function_call.name === 'string') {
    const descriptor = tools.get(message.function_call.name)
    if (descriptor) {
      events.push({
        type: 'response.output_item.done',
        item: {
          type: 'function_call',
          call_id: `call_${randomUUID().replaceAll('-', '')}`,
          name: descriptor.name,
          arguments: typeof message.function_call.arguments === 'string' ? message.function_call.arguments : '{}',
          ...(descriptor.namespace ? { namespace: descriptor.namespace } : {})
        }
      })
    }
  }
  const usage = isRecord(value.usage) ? value.usage : {}
  const inputTokens = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : 0
  const outputTokens = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : 0
  const totalTokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : inputTokens + outputTokens
  const promptDetails = isRecord(usage.prompt_tokens_details) ? usage.prompt_tokens_details : {}
  const completionDetails = isRecord(usage.completion_tokens_details) ? usage.completion_tokens_details : {}
  events.push({
    type: outputLimited ? 'response.incomplete' : 'response.completed',
    response: {
      id: responseId,
      ...(outputLimited ? { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } : {}),
      end_turn: choice.finish_reason !== 'tool_calls' && choice.finish_reason !== 'function_call',
      usage: {
        input_tokens: inputTokens,
        input_tokens_details: { cached_tokens: typeof promptDetails.cached_tokens === 'number' ? promptDetails.cached_tokens : 0 },
        output_tokens: outputTokens,
        output_tokens_details: { reasoning_tokens: typeof completionDetails.reasoning_tokens === 'number' ? completionDetails.reasoning_tokens : 0 },
        total_tokens: totalTokens
      }
    }
  })
  return events
}

function requestHeaders(headers: IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
  const hopByHop = new Set(['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'content-encoding'])
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase()
    if (hopByHop.has(lower) || typeof value !== 'string' || !value) continue
    result[lower] = value
  }
  return result
}

function decompressedSizeError(maxBytes: number, actualBytes: number): AdapterRequestError {
  return new AdapterRequestError(413, oversizeMessage(oversizeInfo(actualBytes, maxBytes, true)))
}

function isZlibSizeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const code = 'code' in error ? String(error.code) : ''
  const message = 'message' in error ? String(error.message) : ''
  return code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|Buffer larger than|larger than.*bytes/i.test(message)
}

function decompressZstd(body: Buffer, maxBytes: number): Buffer {
  const chunks: Buffer[] = []
  let size = 0
  const stream = new ZstdDecompress((chunk) => {
    size += chunk.byteLength
    if (size > maxBytes) throw decompressedSizeError(maxBytes, size)
    chunks.push(Buffer.from(chunk))
  })
  stream.push(body, true)
  return Buffer.concat(chunks, size)
}

export async function decompressRequest(body: Buffer, encoding: string | string[], maxBytes = MAX_REQUEST_BYTES): Promise<Buffer> {
  const encodings = (Array.isArray(encoding) ? encoding : [encoding])
    .flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value && value !== 'identity')
  let output = body
  for (const value of encodings.reverse()) {
    try {
      if (value === 'gzip' || value === 'x-gzip') output = Buffer.from(await gunzipAsync(output, { maxOutputLength: maxBytes }))
      else if (value === 'deflate') output = Buffer.from(await inflateAsync(output, { maxOutputLength: maxBytes }))
      else if (value === 'br') output = Buffer.from(await brotliDecompressAsync(output, { maxOutputLength: maxBytes }))
      else if (value === 'zstd') output = decompressZstd(output, maxBytes)
      else throw new AdapterRequestError(415, `暂不支持 ${value} 压缩的 Agent 请求`)
      if (output.length > maxBytes) throw decompressedSizeError(maxBytes, output.length)
    } catch (error) {
      if (error instanceof AdapterRequestError) throw error
      // A zlib cap trips before the full size is known; reporting the compressed
      // input is still a usable lower bound and never claims a false exact size.
      if (isZlibSizeError(error)) throw decompressedSizeError(maxBytes, output.length + body.length)
      throw new AdapterRequestError(415, `Agent 请求解压失败（${value}），内容可能已损坏`)
    }
  }
  return output
}

async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_REQUEST_BYTES) throw new AdapterRequestError(413, oversizeMessage(oversizeInfo(size)))
    chunks.push(buffer)
  }
  return Buffer.concat(chunks)
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) })
  response.end(body)
}

function cacheFingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex')
}

/** Bounded fingerprints let diagnostics compare prefixes without recording user text or routing tokens. */
function requestCacheSummary(payload: JsonRecord, headers: IncomingHttpHeaders): JsonRecord {
  const input = Array.isArray(payload.input) ? payload.input : [payload.input]
  return {
    promptCacheKeyHash: typeof payload.prompt_cache_key === 'string' ? cacheFingerprint(payload.prompt_cache_key) : undefined,
    sessionHash: typeof headers['session-id'] === 'string' ? cacheFingerprint(headers['session-id']) : undefined,
    turnStatePresent: Boolean(headers['x-codex-turn-state']),
    toolsHash: cacheFingerprint(payload.tools),
    instructionsHash: cacheFingerprint(payload.instructions),
    inputItems: input.length,
    inputPrefixHashes: input.slice(0, 16).map(cacheFingerprint)
  }
}

function responseCacheSummary(upstream: Response): JsonRecord {
  return { turnStatePresent: upstream.headers.has('x-codex-turn-state'), reasoningIncluded: upstream.headers.has('x-reasoning-included'), upstreamRequestId: upstream.headers.get('x-request-id') }
}

function copyResponseHeaders(upstream: Response, response: ServerResponse): void {
  // Codex learns per-turn routing affinity from this response and replays it on
  // subsequent requests. Dropping it breaks that handshake even with a stable
  // prompt_cache_key. Keep these protocol headers scoped to the response; never
  // store a token on the shared adapter route or carry it into another turn.
  for (const name of ['content-type', 'x-request-id', 'openai-model', 'x-codex-turn-state', 'x-reasoning-included', 'x-models-etag', 'x-ratelimit-limit-requests', 'x-ratelimit-remaining-requests', 'x-ratelimit-reset-requests']) {
    const value = upstream.headers.get(name)
    if (value !== null) response.setHeader(name, value)
  }
}

async function relayResponse(upstream: Response, response: ServerResponse): Promise<void> {
  response.statusCode = upstream.status
  copyResponseHeaders(upstream, response)
  if (!upstream.body) {
    response.end()
    return
  }
  try {
    for await (const chunk of upstream.body) response.write(Buffer.from(chunk))
    response.end()
  } catch (error) {
    response.destroy(error instanceof Error ? error : new Error(String(error)))
  }
}

function isToolConfigurationError(status: number, body: string): boolean {
  // Relays can wrap tool validation failures in server_error (HTTP 500).
  // Retry only this explicit rejection; authentication, quota and unrelated
  // server failures retain their original response.
  if (![400, 422, 500, 502, 503].includes(status)) return false
  let message = body
  try {
    const payload: unknown = JSON.parse(body)
    if (!isRecord(payload) || !isRecord(payload.error) || typeof payload.error.message !== 'string') return false
    message = payload.error.message
  } catch { /* Some relays return the validation message as plain text. */ }
  return /^\s*invalid tool configuration\b/i.test(message)
}

function shouldFallbackToChat(status: number, body: string): boolean {
  if (status === 404 || status === 405 || status === 501) return true
  if (status === 415) return /(?:\/v1\/responses|responses endpoint|responses api)/i.test(body)
    && /(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist|only supports|use chat)/i.test(body)
  if (status !== 400 && status !== 422) return false
  if (/(?:\/v1\/responses|responses endpoint|chat completions)/i.test(body)
    && /(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist|cannot post|only supports|use chat)/i.test(body)) return true
  if (/(?:responses?|endpoint|route|path|url)[\s\S]{0,100}(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist)|(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist)[\s\S]{0,100}(?:responses?|endpoint|route|path|url)/i.test(body)) return true
  // A number of OpenAI-compatible relays expose /responses but only accept a
  // Chat Completions-shaped subset. Their error is often deliberately vague,
  // so retry the same request through the local translator once. Authentication
  // and quota failures never reach this branch.
  return /invalid_request|invalid (?:api )?parameter|unsupported parameter|请求(?:格式|参数)无效|参数错误/i.test(body)
}

export function shouldFallbackToResponses(status: number, body: string): boolean {
  if (status === 404 || status === 405 || status === 501) return true
  if (status === 415) return /(?:chat\/completions|chat completions endpoint|chat completions api)/i.test(body)
    && /(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist|only supports|use responses)/i.test(body)
  if (status !== 400 && status !== 422) return false
  if (/(?:chat\/completions|chat completions endpoint|responses api)/i.test(body)
    && /(?:unsupported|not supported|not found|unknown|unrecognized|not implemented|does not exist|cannot post|only supports|use responses)/i.test(body)) return true
  return /invalid_request|invalid (?:api )?parameter|unsupported parameter|请求(?:格式|参数)无效|参数错误/i.test(body)
}

function sseBody(events: JsonRecord[]): string {
  return `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')}data: [DONE]\n\n`
}

export function normalizeHistoryMessageIds(body: Buffer): Buffer {
  let payload: unknown
  try { payload = JSON.parse(body.toString('utf8')) } catch { return body }
  if (!isRecord(payload) || !Array.isArray(payload.input)) return body
  const replacements = new Map<string, string>()
  for (const item of payload.input) {
    if (isRecord(item) && item.type === 'message' && typeof item.id === 'string' && !item.id.startsWith('msg_')) {
      replacements.set(item.id, `msg_${createHash('sha256').update(item.id).digest('hex').slice(0, 32)}`)
    }
  }
  if (!replacements.size) return body
  payload.input = payload.input.map(item => isRecord(item)
    && (item.type === 'message' || item.type === 'item_reference') && typeof item.id === 'string' && replacements.has(item.id)
    ? { ...item, id: replacements.get(item.id) } : item)
  return Buffer.from(JSON.stringify(payload))
}

async function projectRequestHistory(route: AdapterRoute, payload: JsonRecord, endpoint: string): Promise<unknown> {
  const items = payload.input
  if (!route.compactHistory || !Array.isArray(items) || payload.previous_response_id || payload.model === 'codex-auto-review') return items
  // Current Codex sends a typed final input on /responses. A retained compaction item in an ordinary turn is different.
  const tail = items.at(-1)
  const compact = endpoint === 'responses/compact' || (isRecord(tail) && tail.type === 'compaction_trigger')
  return route.compactHistory(items, compact ? 'compaction' : 'inference')
}

export class ChatCompletionsAdapter {
  private server: Server | null = null
  private starting: Promise<number> | null = null
  private port = 0
  private readonly routesByIdentity = new Map<string, AdapterRoute>()
  private readonly routesById = new Map<string, AdapterRoute>()

  /** Native Codex owns login, refresh and the request. This route has one fixed HTTPS destination. */
  async subscriptionRoute(signal: AbortSignal, compactHistory: NonNullable<AdapterRoute['compactHistory']>) {
    const port = await this.ensureListening()
    signal.throwIfAborted()
    const id = randomUUID().replaceAll('-', '')
    this.routesById.set(id, { id, upstreamBaseUrl: CODEX_ACCOUNT_BACKEND, subscription: true, protocol: 'responses', signal, compactHistory })
    return { id, url: `http://127.0.0.1:${port}/adapter/${id}/backend-api/codex` }
  }

  async baseUrl(upstreamBaseUrl: string, providerIdentity = '', signal?: AbortSignal, approvalFallbackModel?: string, executionModel?: string, reasoningEffort?: ReasoningEffort, compactHistory?: AdapterRoute['compactHistory']): Promise<string> {
    const normalized = normalizedBaseUrl(upstreamBaseUrl)
    const port = await this.ensureListening()
    const identity = createHash('sha256').update(`${normalized}\n${providerIdentity}\n${approvalFallbackModel ?? ''}\n${executionModel ?? ''}\n${reasoningEffort ?? 'runtime'}`).digest('hex')
    let route = this.routesByIdentity.get(identity)
    if (!route) {
      route = { id: randomUUID().replaceAll('-', ''), upstreamBaseUrl: normalized, protocol: 'unknown', signal, approvalFallbackModel, executionModel, reasoningEffort, compactHistory }
      this.routesByIdentity.set(identity, route)
      this.routesById.set(route.id, route)
    }
    return `http://127.0.0.1:${port}/adapter/${route.id}/v1`
  }

  releaseRoute(id: string): void {
    const route = this.routesById.get(id)
    if (!route) return
    this.routesById.delete(id)
    for (const [identity, cached] of this.routesByIdentity) {
      if (cached === route) { this.routesByIdentity.delete(identity); break }
    }
  }

  close(): void {
    this.server?.close()
    this.server = null
    this.starting = null
    this.port = 0
    this.routesByIdentity.clear()
    this.routesById.clear()
  }

  private async ensureListening(): Promise<number> {
    if (this.server && this.port) return this.port
    if (this.starting) return this.starting
    this.starting = new Promise<number>((resolve, reject) => {
      const server = createServer((request, response) => { void this.handle(request, response) })
      // Codex treats this status as immediate negotiation of HTTP streaming with full input arrays.
      server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'))
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') return reject(new Error('无法读取 Chat Completions 适配器端口'))
        server.removeListener('error', reject)
        server.on('error', (error) => console.error('[chat-completions-adapter] server error', error))
        server.unref()
        this.server = server
        this.port = address.port
        resolve(address.port)
      })
    }).finally(() => { this.starting = null })
    return this.starting
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      const native = /^\/adapter\/([a-f0-9]{32})\/backend-api\/codex\/(models|responses(?:\/(?:compact|input_tokens))?|memories\/trace_summarize)$/.exec(url.pathname)
      if (native) {
        const route = this.routesById.get(native[1])
        if (!route?.subscription || route.signal?.aborted) return sendJson(response, 404, { error: 'inactive subscription route' })
        if (request.method !== (native[2] === 'models' ? 'GET' : 'POST')) return sendJson(response, 405, { error: 'unsupported method' })
        const disconnected = new AbortController()
        response.once('close', () => { if (!response.writableEnded) disconnected.abort() })
        const signal = AbortSignal.any([disconnected.signal, route.signal!, AbortSignal.timeout(300_000)])
        const headers = requestHeaders(request.headers)
        let body: Buffer | undefined
        if (request.method === 'POST') {
          const encoded = await readBody(request)
          body = request.headers['content-encoding'] ? await decompressRequest(encoded, request.headers['content-encoding']) : encoded
          if (native[2] === 'responses' || native[2] === 'responses/compact') {
            const payload = JSON.parse(body.toString('utf8')) as JsonRecord
            if (isRecord(payload)) {
              const projected = await projectRequestHistory(route, payload, native[2])
              if (projected !== payload.input) body = Buffer.from(JSON.stringify({ ...payload, input: projected }))
            }
          }
        }
        const upstream = await networkFetch(route.upstreamBaseUrl + '/' + native[2] + url.search, {
          method: request.method, headers, body: body as BodyInit | undefined, signal, redirect: 'error'
        })
        for (const [name, value] of upstream.headers) {
          if (name.startsWith('x-codex-') || name.startsWith('x-ratelimit-') || name === 'etag' || name === 'retry-after') response.setHeader(name, value)
        }
        return await relayResponse(upstream, response)
      }
      const match = /^\/adapter\/([a-f0-9]+)\/v1\/(responses|models)$/.exec(url.pathname)
      const route = match ? this.routesById.get(match[1]) : undefined
      if (!route || route.subscription || !match) {
        sendJson(response, 404, { error: { message: 'Adapter route not found', type: 'invalid_request_error' } })
        return
      }
      if (route.signal?.aborted) {
        sendJson(response, 409, { error: { message: 'Execution configuration superseded', type: 'configuration_changed' } })
        return
      }
      const disconnected = new AbortController()
      response.once('close', () => { if (!response.writableEnded) disconnected.abort() })
      const upstreamSignal = (timeout: number): AbortSignal => AbortSignal.any([
        disconnected.signal, AbortSignal.timeout(timeout), ...(route.signal ? [route.signal] : [])
      ])
      if (match[2] === 'models' && request.method === 'GET') {
        const upstream = await networkFetch(endpoint(route.upstreamBaseUrl, 'models'), { headers: requestHeaders(request.headers), signal: upstreamSignal(20_000) })
        return void await relayResponse(upstream, response)
      }
      if (match[2] !== 'responses' || request.method !== 'POST') {
        sendJson(response, 405, { error: { message: 'Method not allowed', type: 'invalid_request_error' } })
        return
      }
      const binaryBody = await readBody(request)
      const contentEncoding = request.headers['content-encoding']
      const body = contentEncoding ? await decompressRequest(binaryBody, contentEncoding) : binaryBody
      // Strip invalid token budgets (negative/NaN) on every path — including
      // native Responses passthrough — so one bad field cannot make the
      // provider reject an otherwise valid request.
      const sanitizedBody = normalizeHistoryMessageIds(sanitizeTokenBudgets(body))
      const outgoingPayload = normalizeResponsesTools(JSON.parse(sanitizedBody.toString('utf8')) as JsonRecord)
      // Record the measured request size while it is still known, so a later
      // 413 from the upstream can be explained with numbers instead of a guess.
      if (body.length > MAX_REQUEST_BYTES / 2) {
        diagnosticJournal.record({ subsystem: 'ai', operation: 'model-request-size', phase: 'request', level: body.length > MAX_REQUEST_BYTES * 0.9 ? 'warning' : 'info',
          message: 'Large Agent request', data: { routeId: route.id, bytes: body.length, limitBytes: MAX_REQUEST_BYTES, ...toolDeclarationSummary(outgoingPayload.tools) } })
      }
      if (route.compactHistory && Array.isArray(outgoingPayload.input)) outgoingPayload.input = await projectRequestHistory(route, outgoingPayload, 'responses')
      const requestId = randomUUID()
      const declarations = toolDeclarationSummary(outgoingPayload.tools)
      diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'request', message: 'Model request tool declarations',
        data: { routeId: route.id, requestId, protocol: route.protocol, ...declarations, cache: requestCacheSummary(outgoingPayload, request.headers) } })
      // Resumed threads can still emit the previous group's model (including
      // internal requests). Bind task requests to this execution's selection.
      // Dedicated approval requests retain their own model and fallback policy.
      if (route.executionModel && outgoingPayload.model !== 'codex-auto-review') outgoingPayload.model = route.executionModel
      // Bind the validated user choice at the final boundary. Older runtimes can
      // rewrite ultra to medium, and resumed threads can retain an old effort.
      if (route.reasoningEffort !== undefined && outgoingPayload.model !== 'codex-auto-review') {
        const reasoning = isRecord(outgoingPayload.reasoning) ? outgoingPayload.reasoning : {}
        outgoingPayload.reasoning = { ...reasoning, effort: route.reasoningEffort }
      }
      const requestUpstreamResponses = (): Promise<Response> => fetchWithApprovalModelFallback(endpoint(route.upstreamBaseUrl, 'responses'), {
        method: 'POST',
        headers: requestHeaders(request.headers),
        signal: upstreamSignal(300_000)
      }, outgoingPayload, route.approvalFallbackModel)
      let translated: ChatCompletionTranslation | undefined
      const requestUpstreamChat = (): Promise<Response> => {
        translated ??= responsesRequestToChatCompletions(outgoingPayload)
        diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'translated', message: 'Chat Completions tool declarations',
          data: { routeId: route.id, requestId, ...toolDeclarationSummary(translated.body.tools) } })
        return fetchWithApprovalModelFallback(endpoint(route.upstreamBaseUrl, 'chat/completions'), {
          method: 'POST',
          headers: requestHeaders(request.headers),
          signal: upstreamSignal(300_000)
        }, translated.body, route.approvalFallbackModel)
      }

      // Prefer the last successful protocol, but re-probe the alternative when
      // the relay reports an endpoint/request-shape incompatibility. Provider
      // switches often keep the same public Base URL while changing protocol.
      if (route.protocol === 'chat-completions') {
        const chat = await requestUpstreamChat()
        diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'upstream', message: 'Chat Completions response',
          data: { routeId: route.id, requestId, protocol: 'chat-completions', status: chat.status } })
        if (chat.ok) {
          const payload = await chat.json() as unknown
          const output = sseBody(chatCompletionToResponsesEvents(payload, translated!.tools))
          response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
          response.end(output)
          return
        }
        const errorBody = await chat.text()
        if (!shouldFallbackToResponses(chat.status, errorBody)) {
          response.statusCode = chat.status
          copyResponseHeaders(chat, response)
          response.end(errorBody)
          return
        }
        const upstream = await requestUpstreamResponses()
        diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'upstream', message: 'Responses fallback response',
          data: { routeId: route.id, requestId, protocol: 'responses', status: upstream.status, cache: responseCacheSummary(upstream) } })
        if (upstream.ok) {
          route.protocol = 'responses'
          return void await relayResponse(upstream, response)
        }
        await relayResponse(upstream, response)
        return
      }

      const upstreamResponses = await requestUpstreamResponses()
      diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'upstream', message: 'Responses response',
        data: { routeId: route.id, requestId, protocol: 'responses', status: upstreamResponses.status, cache: responseCacheSummary(upstreamResponses) } })
      if (upstreamResponses.ok) {
        route.protocol = 'responses'
        return void await relayResponse(upstreamResponses, response)
      }
      const errorBody = await upstreamResponses.text()
      const retryToolConfiguration = declarations.count > 0 && isToolConfigurationError(upstreamResponses.status, errorBody)
      if (!retryToolConfiguration && !shouldFallbackToChat(upstreamResponses.status, errorBody)) {
        response.statusCode = upstreamResponses.status
        copyResponseHeaders(upstreamResponses, response)
        response.end(errorBody)
        return
      }

      if (retryToolConfiguration) diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'fallback',
        message: 'Retrying rejected tool configuration through Chat Completions',
        data: { routeId: route.id, requestId, reason: 'invalid-tool-configuration', status: upstreamResponses.status, count: declarations.count } })
      const upstream = await requestUpstreamChat()
      diagnosticJournal.record({ subsystem: 'ai', operation: 'model-tool-catalog', phase: 'upstream', message: 'Chat Completions fallback response',
        data: { routeId: route.id, requestId, protocol: 'chat-completions', status: upstream.status } })
      if (!upstream.ok) {
        await relayResponse(upstream, response)
        return
      }
      route.protocol = 'chat-completions'
      const payload = await upstream.json() as unknown
      const output = sseBody(chatCompletionToResponsesEvents(payload, translated!.tools))
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
      response.end(output)
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error instanceof Error ? error : new Error(String(error)))
        return
      }
      const status = error instanceof AdapterRequestError ? error.status : 502
      sendJson(response, status, { error: { message: error instanceof Error ? error.message : String(error), type: status === 502 ? 'adapter_error' : 'invalid_request_error' } })
    }
  }
}
