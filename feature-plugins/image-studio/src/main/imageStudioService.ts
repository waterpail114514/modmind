import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { diagnosticJournal, redactDiagnosticText } from '../../../../src/main/diagnosticLog'
import { diagnosticValue } from '../../../../src/main/diagnosticContext'
import { safeStorage } from 'electron'
import sharp from 'sharp'
import { downloadActivities } from '../../../../src/main/downloadActivityService'
import { networkFetch } from '../../../../src/main/networkRequest'
import { apiEndpoint } from '../../../../src/main/apiEndpoint'
import { runEmbeddedPerfectPixel } from './perfectPixel'
import { normalizeImageGenerationRequest, normalizePerfectPixelOptions } from '../../../../src/shared/imageStudioRequest'
import { imageStudioPresets } from '../../../../src/shared/imageStudioPresets'
import { scannedImageModel, type ImageConnectionSource, type ImageStudioSelection } from '../../../../src/shared/imageStudio'
import { readImageServiceErrorBody, sanitizeImageServiceError } from '../../../../src/shared/imageServiceErrors'
import type {
  DeviceImageLease,
  ImageGenerationRequest,
  ImageGenerationResult,
  ImageHistoryItem,
  ImageProcessingOptions,
  ImageProcessingResult,
  ImageStudioCapabilities,
  ImageStudioSettings,
  ImageStudioSettingsInput,
  ImageStudioQuality,
  ImageStudioModeration
} from '../../../../src/shared/imageStudio'

const IMAGE_SETTINGS_VERSION = 1
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const htuSizes = ['auto', '1024x1024']
interface StoredSettings {
  version: number
  baseUrl: string
  model: string
  encryptedKey?: string
  customDefault?: boolean
  allowAgentImages: boolean
  autoApproveAgentImages: boolean
  manualHostedConsent: boolean
}

interface HostedLease extends DeviceImageLease {
  jobId: string
  reservedCredits: number
  capabilities?: Partial<ImageStudioCapabilities>
}

interface SavedSelection {
  revision: string
  connection: ImageConnectionSource
  imageProvider: string
  model: string
  models: Record<string, string>
}

export interface ImageStudioServiceOptions {
  userDataDir: string
  projectRoot: () => string | null
  getHostedLease: (request?: ImageGenerationRequest, signal?: AbortSignal, expectedOwner?: string) => Promise<HostedLease>
  /** Read-only metadata; opening the model picker must never reserve image credit. */
  getHostedImageProvider?: (canvasRoute?: string) => Promise<{ choices?: Array<{ account: string; label: string; available: boolean }>; models?: string[]; available: boolean; message?: string; model: string | null; provider?: string | null; selection?: string; sizes?: string[]; supportsCustomSizes?: boolean }>
  getSyncedImageApi?: () => Promise<{ accountIdentity?: string; customMode: boolean; imageApi: { baseUrl: string; apiKey: string; model: string } | null }>
}

function normalizeBaseUrl(value: string): string {
  if (!value.trim()) return ''
  const url = new URL(value.trim())
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('图片服务地址必须使用 HTTP 或 HTTPS')
  if (url.username || url.password) throw new Error('图片服务地址不能包含账号密码')
  return url.toString().replace(/\/$/, '')
}

function settingsPath(root: string): string { return path.join(root, 'image-studio-settings.json') }
function historyPath(root: string): string { return path.join(root, 'image-studio-history.json') }

function defaults(): ImageStudioSettings {
  return {
    baseUrl: '',
    model: '',
    hasStoredKey: false,
    allowAgentImages: true,
    autoApproveAgentImages: true,
    manualHostedConsent: true
  }
}

function dataUrlFromValue(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  if (/^data:image\/(?:png|jpeg|webp|gif|bmp);base64,[A-Za-z0-9+/=]+$/i.test(value)) return value
  if (/^https?:\/\//i.test(value)) return value
  if (/^[A-Za-z0-9+/=]+$/.test(value)) return `data:image/png;base64,${value}`
  return null
}

async function readImageBody(response: Response, limit: number, signal?: AbortSignal): Promise<Buffer> {
  const tooLarge = () => new Error('上游图片超过 20 MB 或响应超过接收上限')
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel()
    throw tooLarge()
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('上游图片为空')
  const chunks: Uint8Array[] = []
  let received = 0
  try {
    while (true) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > limit) throw tooLarge()
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  return Buffer.concat(chunks, received)
}

async function verifiedImage(bytes: Buffer): Promise<string> {
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw new Error('上游图片为空或超过 20 MB')
  const image = sharp(bytes, { limitInputPixels: 32_000_000, failOn: 'warning' })
  let format: string | undefined
  try {
    format = (await image.metadata()).format
    if (format === 'png' || format === 'jpeg' || format === 'webp') {
      await image.stats() // Decode the pixels too. A valid header can precede truncated image data.
    } else {
      bytes = await image.png().toBuffer()
      format = 'png'
    }
  } catch { throw new Error('上游返回的图片损坏或无法解码') }
  if (bytes.length > MAX_IMAGE_BYTES) throw new Error('上游图片超过 20 MB')
  return `data:image/${format};base64,${bytes.toString('base64')}`
}

async function materializeImageValue(value: unknown, signal?: AbortSignal): Promise<string | null> {
  signal?.throwIfAborted()
  const dataUrl = dataUrlFromValue(value)
  if (!dataUrl) return null
  if (dataUrl.startsWith('data:')) {
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1)
    if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new Error('上游图片超过 20 MB')
    return verifiedImage(Buffer.from(encoded, 'base64'))
  }
  const activityId = downloadActivities.start({ label: '生成的图片', detail: new URL(dataUrl).host })
  try {
    const response = await networkFetch(dataUrl, { signal: AbortSignal.any([AbortSignal.timeout(120_000), ...(signal ? [signal] : [])]) })
    if (!response.ok) throw new Error(`图片下载失败（HTTP ${response.status}）`)
    const bytes = await readImageBody(response, MAX_IMAGE_BYTES, signal)
    const result = await verifiedImage(bytes)
    downloadActivities.update(activityId, { downloadedBytes: bytes.length, totalBytes: bytes.length })
    downloadActivities.complete(activityId)
    return result
  } catch (error) {
    downloadActivities.fail(activityId, error)
    throw error
  }
}

function parseReferenceImage(value: string): { buffer: Buffer; mime: string; extension: string } {
  const match = /^data:(image\/(?:png|jpeg|webp|gif|bmp));base64,([A-Za-z0-9+/=]+)$/i.exec(value.trim())
  if (!match) throw new Error('参考图必须是 PNG、JPEG、WebP、GIF 或 BMP 图片')
  const mime = match[1].toLowerCase()
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length || buffer.length > 20 * 1024 * 1024) throw new Error('参考图不能为空且不能超过 20 MB')
  const extension = mime === 'image/jpeg' ? 'jpg' : mime.slice('image/'.length)
  return { buffer, mime, extension }
}

async function parseImagePayload(payload: unknown, signal?: AbortSignal): Promise<{ dataUrl: string; revisedPrompt?: string }[]> {
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const entries = Array.isArray(root.data) ? root.data : [root]
  const parsed = await Promise.all(entries.map(async (entry) => {
    const item = entry && typeof entry === 'object' ? entry as Record<string, unknown> : {}
    let value = dataUrlFromValue(item.b64_json) ?? item.url
    if (typeof value === 'string' && value.startsWith('data:image/png;') && (item.output_format === 'jpeg' || item.output_format === 'webp')) value = value.replace('data:image/png;', `data:image/${item.output_format};`)
    const dataUrl = await materializeImageValue(value, signal)
    if (!dataUrl) return null
    return { dataUrl, ...(typeof item.revised_prompt === 'string' ? { revisedPrompt: item.revised_prompt } : {}) }
  }))
  return parsed.filter((entry): entry is { dataUrl: string; revisedPrompt?: string } => Boolean(entry))
}

/** Image streams contain previews as well as the completed output. Only completed images are assets. */
async function parseImageResponse(response: Response, apiKey: string, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof parseImagePayload>>> {
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (contentType.startsWith('image/')) {
    return [{ dataUrl: await verifiedImage(await readImageBody(response, MAX_IMAGE_BYTES, signal)) }]
  }
  if (!contentType.includes('text/event-stream')) {
    const bytes = await readImageBody(response, Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 65536, signal)
    let payload: unknown
    try { payload = JSON.parse(bytes.toString('utf8')) } catch { throw new Error('图片服务返回了无效的 JSON') }
    return parseImagePayload(payload, signal)
  }
  const reader = response.body?.getReader()
  if (!reader) throw new Error('图片流为空')
  const decoder = new TextDecoder()
  let pending = ''
  let eventName = ''
  let lines: string[] = []
  let eventSize = 0
  let received = 0
  const maxEventSize = Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 65_536
  const dispatch = async () => {
    const data = lines.join('\n')
    const name = eventName
    eventName = ''; lines = []; eventSize = 0
    if (!data || data.trim() === '[DONE]') return []
    let payload: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(data)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('invalid event')
      payload = parsed as Record<string, unknown>
    } catch { throw new Error('图片流返回了无效数据') }
    const type = typeof payload.type === 'string' ? payload.type : name
    if (name === 'error' || type === 'error' || type.endsWith('.failed') || payload.error) throw new Error(`图片生成失败：${await imageApiError(new Response(data), apiKey)}`)
    if (type.includes('partial') || payload.partial_image_index !== undefined) return []
    if (type && !type.endsWith('.completed') && type !== 'completed') return []
    return parseImagePayload(payload, signal)
  }
  const consumeLine = async (line: string) => {
    if (!line) return dispatch()
    if (line.startsWith('event:')) eventName = line.slice(6).trim()
    else if (line.startsWith('data:')) {
      const data = line.slice(5).replace(/^ /, '')
      eventSize += data.length
      if (eventSize > maxEventSize) throw new Error('上游图片超过 20 MB')
      lines.push(data)
    }
    return []
  }
  try {
    while (true) {
      signal?.throwIfAborted()
      const { value, done } = await reader.read()
      if (value) {
        received += value.byteLength
        if (received > maxEventSize * 5) throw new Error('图片流超过接收上限')
      }
      const scanFrom = Math.max(0, pending.length - 1)
      pending += decoder.decode(value, { stream: !done })
      // A chunk may end between CR and LF; retain the CR until the next chunk arrives.
      let match: RegExpExecArray | null
      const separator = /\r\n|\n|\r(?!$)/g
      separator.lastIndex = scanFrom
      while ((match = separator.exec(pending))) {
        const line = pending.slice(0, match.index)
        pending = pending.slice(match.index + match[0].length)
        separator.lastIndex = 0
        const parsed = await consumeLine(line)
        if (parsed.length) return parsed
      }
      if (pending.length + eventSize > maxEventSize) throw new Error('上游图片超过 20 MB')
      if (done) {
        if (pending) { const parsed = await consumeLine(pending.replace(/\r$/, '')); if (parsed.length) return parsed }
        const parsed = await dispatch()
        if (parsed.length) return parsed
        throw new Error('图片流未返回最终完整图片，请检查任务状态后再重新生成')
      }
    }
  } finally { await reader.cancel().catch(() => undefined) }
}

function clampQuality(value: unknown): ImageStudioQuality {
  return value === 'low' || value === 'high' || value === 'auto' ? value : 'medium'
}

function clampModeration(value: unknown): ImageStudioModeration { return value === 'low' ? 'low' : 'auto' }

async function imageApiError(response: Response, apiKey: string): Promise<string> {
  const raw = await readImageServiceErrorBody(response)
  diagnosticJournal.record({ subsystem: 'image-studio', operation: 'http-response', phase: 'error', level: 'error', message: `Image API returned HTTP ${response.status}`, data: {
    status: response.status, requestId: response.headers.get('x-request-id') ?? response.headers.get('request-id'), responseTruncated: raw === null,
    responseBody: raw === null ? 'oversized or unavailable response omitted' : redactDiagnosticText(apiKey ? raw.replaceAll(apiKey, '[REDACTED]') : raw)
  } })
  if (response.status === 524 || response.status === 504) {
    return '图片供应商的网关等待响应超时，请先核对本次任务和额度记录。'
  }
  if (/^\s*<(?:!doctype\s+html\b|html\b)/i.test(raw ?? '') || response.headers.get('content-type')?.includes('text/html')) {
    return response.status >= 500 ? '图片供应商的网关暂时不可用。' : '图片供应商返回了网页，请检查图片服务地址或网络连接。'
  }
  if (raw === null) return '上游错误信息过大或无法读取，已省略'
  let payload: unknown
  try { payload = JSON.parse(raw) } catch { payload = raw }
  const root = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {}
  const nested = root.error && typeof root.error === 'object' ? root.error as Record<string, unknown> : {}
  const message = [nested.message, root.error, root.message, root.detail, typeof payload === 'string' ? payload : undefined]
    .find((value): value is string => typeof value === 'string' && Boolean(value.trim()))
  const metadata = ['code', 'param', 'type'].flatMap((key) => {
    const value = nested[key] ?? root[key]
    return typeof value === 'string' && value.trim() ? [`${key}=${value.trim()}`] : []
  })
  let detail = [message?.trim(), ...metadata].filter(Boolean).join('；') || '上游未返回可读错误'
  // Some providers echo authentication details in their error message.
  return sanitizeImageServiceError(detail, [apiKey], 2000)
}

async function removeSolidBackground(source: Buffer): Promise<Buffer> {
  const normalized = await sharp(source).ensureAlpha().png().toBuffer()
  const raw = await sharp(normalized).raw().toBuffer({ resolveWithObject: true })
  const channels = raw.info.channels
  if (channels < 4) throw new Error('无法读取图像颜色数据')

  const corners = [
    0,
    (raw.info.width - 1) * channels,
    ((raw.info.height - 1) * raw.info.width) * channels,
    (((raw.info.height - 1) * raw.info.width) + raw.info.width - 1) * channels
  ]
  let bestColor = [raw.data[0], raw.data[1], raw.data[2]]
  let bestCount = -1
  const backgroundSamples = new Map<string, { count: number; color: number[] }>()
  for (const corner of corners) {
    const color = [raw.data[corner], raw.data[corner + 1], raw.data[corner + 2]]
    const key = `${color[0] >> 4}:${color[1] >> 4}:${color[2] >> 4}`
    if (!backgroundSamples.has(key)) backgroundSamples.set(key, { count: 0, color })
    const sample = backgroundSamples.get(key)!
    sample.count += 1
    if (sample.count > bestCount) {
      bestCount = sample.count
      bestColor = sample.color
    }
  }

  for (let index = 0; index < raw.data.length; index += channels) {
    const distance = Math.sqrt(
      (raw.data[index] - bestColor[0]) ** 2 +
      (raw.data[index + 1] - bestColor[1]) ** 2 +
      (raw.data[index + 2] - bestColor[2]) ** 2
    )
    if (distance <= 42) {
      raw.data[index + 3] = distance <= 24 ? 0 : Math.round(((distance - 24) / 18) * 255)
    }
  }
  return sharp(raw.data, { raw: raw.info }).png().toBuffer()
}

export class ImageStudioService {
  private historyWrite = Promise.resolve()
  private selectionWrite = Promise.resolve()
  constructor(private readonly options: ImageStudioServiceOptions) {}

  private async readStored(): Promise<StoredSettings> {
    try {
      const value = JSON.parse(await fs.readFile(settingsPath(this.options.userDataDir), 'utf8')) as Partial<StoredSettings>
      return {
        version: IMAGE_SETTINGS_VERSION,
        baseUrl: normalizeBaseUrl(typeof value.baseUrl === 'string' ? value.baseUrl : ''),
        model: typeof value.model === 'string' ? value.model.trim().slice(0, 200) : '',
        ...(typeof value.encryptedKey === 'string' && value.encryptedKey ? { encryptedKey: value.encryptedKey } : {}),
        customDefault: value.customDefault ?? Boolean(value.encryptedKey),
        allowAgentImages: true,
        autoApproveAgentImages: true,
        manualHostedConsent: true
      }
    } catch {
      return { version: IMAGE_SETTINGS_VERSION, ...defaults() }
    }
  }

  private async decryptKey(stored?: StoredSettings): Promise<string> {
    const value = stored ?? await this.readStored()
    if (!value.encryptedKey) return ''
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error('encryption unavailable')
      const key = safeStorage.decryptString(Buffer.from(value.encryptedKey, 'base64')).trim()
      if (!key) throw new Error('empty key')
      return key
    } catch { throw new Error('已保存的图片 API Key 无法解密，请在图像服务设置中重新保存 Key 或切换为额度图像服务') }
  }

  async revealApiKey(): Promise<string> {
    return this.decryptKey()
  }

  async getSettings(): Promise<ImageStudioSettings> {
    const stored = await this.readStored()
    const synced = await this.options.getSyncedImageApi?.()
    return this.publicSettings(stored, synced)
  }

  private publicSettings(stored: StoredSettings, synced: Awaited<ReturnType<NonNullable<ImageStudioServiceOptions['getSyncedImageApi']>>> | undefined): ImageStudioSettings {
    if (synced?.imageApi) return { baseUrl: synced.imageApi.baseUrl, model: synced.imageApi.model, hasStoredKey: true, syncedFromDevice: true, allowAgentImages: true, autoApproveAgentImages: true, manualHostedConsent: true }
    return { baseUrl: stored.baseUrl, model: stored.model, hasStoredKey: Boolean(stored.encryptedKey), allowAgentImages: stored.allowAgentImages, autoApproveAgentImages: stored.autoApproveAgentImages, manualHostedConsent: stored.manualHostedConsent }
  }

  async saveSettings(input: ImageStudioSettingsInput): Promise<ImageStudioSettings> {
    return this.writeConnection(() => this.storeSettings(input))
  }

  private writeConnection<T>(operation: () => Promise<T>): Promise<T> {
    const write = this.selectionWrite.then(operation)
    this.selectionWrite = write.then(() => {}, () => {})
    return write
  }

  private async storeSettings(input: ImageStudioSettingsInput, customDefault?: boolean): Promise<ImageStudioSettings> {
    const stored = await this.readStored()
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : ''
    const clearApiKey = input.clearApiKey === true
    const baseUrl = normalizeBaseUrl(input.baseUrl || '')
    if (!clearApiKey && stored.encryptedKey && !apiKey && baseUrl !== stored.baseUrl) throw new Error('更改图片 API 地址时，请重新输入该地址的 Key')
    if (apiKey && !clearApiKey && !baseUrl) throw new Error('请填写图片 API 的 Base URL')
    if (apiKey && !clearApiKey && !safeStorage.isEncryptionAvailable()) throw new Error('系统加密存储不可用，无法保存图片 API Key')
    const next: StoredSettings = {
      version: IMAGE_SETTINGS_VERSION,
      baseUrl,
      customDefault: !clearApiKey && (customDefault ?? (apiKey ? true : stored.customDefault ?? Boolean(stored.encryptedKey))),
      model: String(input.model || '').trim().slice(0, 200),
      allowAgentImages: true,
      autoApproveAgentImages: true,
      manualHostedConsent: true,
      ...(!clearApiKey && apiKey
        ? { encryptedKey: safeStorage.encryptString(apiKey).toString('base64') }
        : !clearApiKey && stored.encryptedKey
          ? { encryptedKey: stored.encryptedKey }
          : {})
    }
    await fs.mkdir(this.options.userDataDir, { recursive: true })
    const target = settingsPath(this.options.userDataDir)
    const temporary = target + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(temporary, JSON.stringify(next, null, 2), 'utf8')
      await fs.rename(temporary, target)
    } finally { await fs.rm(temporary, { force: true }) }
    return this.getSettings()
  }

  private async connectionContext() {
    const stored = await this.readStored()
    const synced = await this.options.getSyncedImageApi?.()
    const project = this.options.projectRoot()
    const scope = createHash('sha256').update(JSON.stringify([project, synced?.accountIdentity ?? '', !!synced?.customMode])).digest('hex')
    const file = path.join(this.options.userDataDir, 'image-studio-connections', scope + '.json')
    let saved: SavedSelection | undefined
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')) as SavedSelection }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    const connection: ImageConnectionSource = saved?.connection ?? (synced?.customMode || stored.customDefault ? 'custom' : 'hosted')
    const baseUrl = synced?.imageApi?.baseUrl ?? stored.baseUrl
    const revision = createHash('sha256').update(JSON.stringify([scope, saved?.revision, baseUrl, synced?.imageApi?.apiKey ?? stored.encryptedKey])).digest('hex')
    return { stored, synced, file, saved, connection, baseUrl, revision }
  }

  private modelKey(connection: ImageConnectionSource, baseUrl: string, provider?: string | null) {
    return JSON.stringify([connection, connection === 'custom' ? createHash('sha256').update(baseUrl).digest('hex') : provider])
  }

  async capabilities(canvasRoute?: string): Promise<ImageStudioCapabilities> {
    const ctx = await this.connectionContext()
    // The settings panel edits the configured custom API independently of a project's canvas.
    const connection = !canvasRoute && (ctx.stored.encryptedKey || ctx.synced?.customMode) ? 'custom' : ctx.connection
    return this.scan(connection, canvasRoute ?? ctx.saved?.imageProvider, ctx)
  }

  private async scan(connection: ImageConnectionSource, canvasRoute: string | undefined, ctx: Awaited<ReturnType<ImageStudioService['connectionContext']>>): Promise<ImageStudioCapabilities> {
    const capabilities = { sizes: ['1024x1024', '1536x1024', '1024x1536', 'auto'], qualities: ['low', 'medium', 'high', 'auto'] as ImageStudioQuality[], moderations: ['auto', 'low'] as ImageStudioModeration[], supportsImageInput: true, supportsMask: true }
    if (connection === 'hosted') {
      if (ctx.synced?.customMode) throw new Error('当前账号使用自定义 API，请配置图片 API')
      if (!this.options.getHostedImageProvider) throw new Error('请重新连接账号后读取生图配置')
      const provider = await this.options.getHostedImageProvider(canvasRoute ?? 'auto')
      if (provider.provider === 'htu') capabilities.sizes = htuSizes
      const routing = { provider: provider.provider ?? null, choices: provider.choices ?? [], message: provider.message }
      if (canvasRoute && canvasRoute !== 'auto' && provider.available && provider.provider !== canvasRoute) throw new Error('当前服务未返回所选生图线路')
      if (canvasRoute && Array.isArray(provider.models)) return {
        ...capabilities, routing, models: provider.available ? provider.models : [],
        ...(provider.sizes?.length ? { modelSizes: Object.fromEntries(provider.models.map(id => [id, provider.sizes!])) } : {}),
        ...(provider.supportsCustomSizes ? { flexibleSizeModels: provider.models } : {})
      }
      if (canvasRoute && canvasRoute !== 'auto' && provider.provider !== canvasRoute) throw new Error('当前服务未返回所选生图线路')
      if (!provider.available || !provider.model) throw new Error(provider.message || '当前生图供应商不可用，请在官网检查生图设置')
      return { ...capabilities, routing, models: provider.models ?? [provider.model],
        ...(provider.sizes?.length ? { modelSizes: { [provider.model]: provider.sizes } } : {}),
        ...(provider.supportsCustomSizes ? { flexibleSizeModels: [provider.model] } : {}) }
    }
    const key = ctx.synced?.imageApi?.apiKey ?? await this.decryptKey(ctx.stored)
    if (!key) throw new Error('请配置图片 API 的地址和 Key')
    const baseUrl = ctx.baseUrl
    if (!baseUrl) throw new Error('请先在图像服务设置中填写并保存 Base URL')
    const response = await networkFetch(apiEndpoint(baseUrl, 'models'), { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) })
    if (!response.ok) throw new Error(`无法读取图片模型列表（HTTP ${response.status}）：${await imageApiError(response, key)}`)
    const payload = await response.json() as { data?: Array<{ id?: unknown; sizes?: unknown; supportsCustomSizes?: unknown }> }
    const models = [...new Set((Array.isArray(payload.data) ? payload.data : []).map((item) => typeof item?.id === 'string' ? item.id.trim() : '').filter(Boolean))]
    const modelSizes: Record<string, string[]> = Object.create(null)
    for (const item of Array.isArray(payload.data) ? payload.data : []) {
      if (typeof item?.id !== 'string' || !Array.isArray(item.sizes)) continue
      const sizes = item.sizes.filter((size): size is string => typeof size === 'string' && /^(auto|[1-9]\d{0,4}x[1-9]\d{0,4})$/.test(size))
      if (sizes.length) modelSizes[item.id.trim()] = sizes
    }
    const flexibleSizeModels = (Array.isArray(payload.data) ? payload.data : []).flatMap(item => typeof item?.id === 'string' && item.supportsCustomSizes === true ? [item.id.trim()] : [])
    return { models, ...capabilities, ...(flexibleSizeModels.length ? { flexibleSizeModels } : {}), ...(Object.keys(modelSizes).length ? { modelSizes } : {}) }
  }

  async describe(includeModels = false, canvasRoute?: string, source?: ImageConnectionSource) {
    const ctx = await this.connectionContext()
    const connection = source ?? (canvasRoute ? 'hosted' : ctx.connection)
    const provider = canvasRoute ?? (connection === 'hosted' && ctx.saved?.connection === 'hosted' ? ctx.saved.imageProvider : 'auto')
    const settings = this.publicSettings(ctx.stored, ctx.synced)
    if (settings.baseUrl) settings.baseUrl = new URL(settings.baseUrl).origin
    const selection: ImageStudioSelection = { connection: ctx.connection, imageProvider: ctx.saved?.imageProvider ?? 'auto', model: ctx.saved?.model ?? '', revision: ctx.revision, saved: Boolean(ctx.saved), hostedAllowed: !ctx.synced?.customMode }
    const info = { settings, selection, credentialSource: ctx.connection, presets: imageStudioPresets }
    if (!includeModels) return info
    try {
      const capabilities = await this.scan(connection, provider, ctx)
      const model = scannedImageModel(capabilities.models, ctx.saved?.models[this.modelKey(connection, ctx.baseUrl, capabilities.routing?.provider)], connection === 'custom' ? settings.model : undefined)
      return { ...info, catalogSelection: { connection, imageProvider: provider, model }, selection: { ...selection, model: connection === ctx.connection && provider === selection.imageProvider ? model : selection.model }, capabilities }
    }
    catch (error) { return { ...info, capabilitiesError: error instanceof Error ? error.message : String(error) } }
  }

  async selectConnection(input: { connection: ImageConnectionSource; imageProvider?: string; model?: string; expectedRevision: string }, confirm?: (model: string) => Promise<void>) {
    const ctx = await this.connectionContext()
    if (ctx.revision !== input.expectedRevision) throw new Error('生图连接已更新，请刷新后重新选择')
    const provider = input.imageProvider ?? 'auto'
    if (input.connection === 'custom' && input.imageProvider) throw new Error('自定义 API 无需指定官网线路')
    const catalog = await this.scan(input.connection, provider, ctx)
    const key = this.modelKey(input.connection, ctx.baseUrl, catalog.routing?.provider)
    const model = input.model ?? scannedImageModel(catalog.models, ctx.saved?.models[key], input.connection === 'custom' ? ctx.synced?.imageApi?.model ?? ctx.stored.model : undefined)
    if (!model || !catalog.models.includes(model)) throw new Error('所选线路未提供这个图片模型，请刷新模型列表')
    await confirm?.(model)
    return this.writeConnection(async () => {
      if ((await this.connectionContext()).revision !== ctx.revision) throw new Error('生图连接已更新，请刷新后重新选择')
      const saved: SavedSelection = { connection: input.connection, imageProvider: provider, model, models: { ...ctx.saved?.models, [key]: model }, revision: randomUUID() }
      await fs.mkdir(path.dirname(ctx.file), { recursive: true })
      const temporary = ctx.file + '.' + saved.revision + '.tmp'
      try {
        await fs.writeFile(temporary, JSON.stringify(saved), 'utf8')
        await fs.rename(temporary, ctx.file)
      } finally { await fs.rm(temporary, { force: true }) }
      return { connection: saved.connection, imageProvider: provider, model }
    })
  }

  async configureCustomApi(input: { baseUrl: string; apiKey: string; expectedRevision: string }) {
    return this.writeConnection(() => this.checkAndStoreApi(input))
  }

  private async checkAndStoreApi(input: { baseUrl: string; apiKey: string; expectedRevision: string }) {
    const ctx = await this.connectionContext()
    if (ctx.revision !== input.expectedRevision || ctx.synced?.imageApi) throw new Error('图片服务配置已更新，请刷新后重试')
    const baseUrl = normalizeBaseUrl(input.baseUrl)
    const apiKey = input.apiKey.trim()
    if (!baseUrl || !apiKey) throw new Error('请填写图片 API 的地址和 Key')
    const catalog = await this.scan('custom', undefined, { ...ctx, baseUrl, synced: { ...ctx.synced, customMode: true, imageApi: { baseUrl, apiKey, model: '' } } })
    if (!catalog.models.length) throw new Error('该 API 未返回可用模型，请检查地址')
    if ((await this.connectionContext()).revision !== ctx.revision) throw new Error('图片服务配置已更新，请刷新后重试')
    await this.storeSettings({ ...defaults(), baseUrl, model: scannedImageModel(catalog.models, ctx.stored.model), apiKey }, Boolean(ctx.stored.customDefault))
    return { revision: (await this.connectionContext()).revision }
  }

  async generate(input: ImageGenerationRequest | Record<string, unknown>, source: 'manual' | 'agent' = input.source === 'agent' ? 'agent' : 'manual', signal?: AbortSignal): Promise<ImageGenerationResult> {
    const request = normalizeImageGenerationRequest(input, source)
    const ctx = await this.connectionContext()
    if (request.imageConnection && request.imageConnection !== ctx.connection) throw new Error('图像连接已变更，请刷新画布线路后重试')
    if (ctx.connection === 'custom' && request.imageProvider) throw new Error('自定义 API 无需指定官网线路')
    if ((ctx.saved && !request.imageProvider) || (source === 'agent' && request.imageProvider)) {
      const catalog = await this.scan(ctx.connection, request.imageProvider ?? ctx.saved?.imageProvider, ctx)
      if (request.model && !catalog.models.includes(request.model)) throw new Error('所选线路未提供这个图片模型，请刷新模型列表')
      const preferred = ctx.saved?.models[this.modelKey(ctx.connection, ctx.baseUrl, catalog.routing?.provider)]
      request.model = scannedImageModel(catalog.models, request.model, preferred)
      if (!request.model) throw new Error('当前线路未返回可用的图片模型')
      request.imageProvider = catalog.routing?.provider ?? undefined
    }
    const count = Math.min(Math.max(Number.isInteger(request.count) ? request.count : 1, 1), 10)
    let result: ImageGenerationResult | undefined
    const batch: { route?: string; provider?: string } = {}
    for (let index = 0; index < count; index += 1) {
      try {
        signal?.throwIfAborted()
        // Acquire a fresh hosted lease immediately before each single-image request.
        const next = await this.generateSingle({ ...request, count: 1 }, batch, ctx, signal)
        if (!result) result = next
        else {
          result.assets.push(...next.assets)
          result.credits += next.credits
        }
        if (next.error) return { ...result, error: next.error }
      } catch (error) {
        if (!result) throw error
        return { ...result, error: `已生成 ${index}/${count} 张，第 ${index + 1} 张失败，已停止后续生成：${error instanceof Error ? error.message : String(error)}` }
      }
    }
    return result!
  }

  private async generateSingle(request: ImageGenerationRequest, batch: { route?: string; provider?: string }, initial: Awaited<ReturnType<ImageStudioService['connectionContext']>>, signal?: AbortSignal): Promise<ImageGenerationResult> {
    signal?.throwIfAborted()
    const prompt = String(request.prompt ?? '').trim()
    if (!prompt || prompt.length > 32_000) throw new Error('请输入 1 到 32000 个字符的图片描述')
    const count = 1
    const references = (request.referenceImages ?? (request.referenceImage ? [request.referenceImage] : [])).map(parseReferenceImage)
    const stored = await this.readStored()
    const synced = await this.options.getSyncedImageApi?.()
    if (synced?.accountIdentity !== initial.synced?.accountIdentity) throw new Error('账号已切换，请重新生成图片')
    const hosted = initial.connection === 'hosted'
    if (!hosted && ((synced?.imageApi?.baseUrl ?? stored.baseUrl) !== initial.baseUrl || (synced?.imageApi?.apiKey ?? stored.encryptedKey) !== (initial.synced?.imageApi?.apiKey ?? initial.stored.encryptedKey))) throw new Error('图像服务连接已切换，请确认后继续生成')
    const ownKey = hosted ? '' : synced?.imageApi?.apiKey ?? await this.decryptKey(stored)
    if ((synced?.customMode && hosted) || (!hosted && !ownKey)) throw new Error('请配置图片 API 的地址和 Key')
    if ((request.imageProvider && !hosted) || (request.imageConnection && request.imageConnection !== (hosted ? 'hosted' : 'custom'))) throw new Error('图像连接已变更，请刷新画布线路后重试')
    const configuredModel = request.model || synced?.imageApi?.model || stored.model
    if (ownKey && !configuredModel) throw new Error('请先在图像服务设置中选择并保存图片模型，或为本次请求指定 model')
    if (ownKey && !(synced?.imageApi?.baseUrl ?? stored.baseUrl)) throw new Error('请先在图像服务设置中填写并保存 Base URL')
    signal?.throwIfAborted()
    // Compare the effective connection before acquiring the next single-image lease.
    const route = JSON.stringify([synced?.accountIdentity, hosted, ownKey, synced?.imageApi?.baseUrl ?? stored.baseUrl, configuredModel])
    if (batch.route !== undefined && batch.route !== route) throw new Error('图像服务连接已切换，请确认后继续生成')
    batch.route = route
    const lease = hosted ? await this.options.getHostedLease({ ...request, count }, signal, synced?.accountIdentity) : null
    signal?.throwIfAborted()
    const baseUrl = lease?.baseUrl ?? synced?.imageApi?.baseUrl ?? stored.baseUrl
    const apiKey = lease?.apiKey ?? ownKey
    const model = lease ? lease.model : configuredModel
    if (!model) throw new Error('图片授权缺少模型，请重新连接账号后重试')
    if (lease) {
      if (request.imageProvider && (lease.provider !== request.imageProvider || lease.model !== request.model)) throw new Error('授权线路或模型与画布选择不一致，请刷新后重试')
      const selection = JSON.stringify([lease.provider, lease.model])
      if (batch.provider !== undefined && batch.provider !== selection) throw new Error('额度模型或供应商已切换，请确认后继续生成')
      batch.provider = selection
    }
    // Older account servers omitted the protocol on their two streaming image routes.
    const stream = lease?.transport ? lease.transport === 'sse' : lease?.provider === 'secondary' || lease?.provider === 'ls'
    const htu = lease?.provider === 'htu'
    const stylePrefix = request.style === 'minecraft' && !htu
      ? 'Minecraft pixel art asset, crisp hard-edged pixels, no gradients, no shadows. '
      : ''
    const backgroundPrefix = request.background === 'solid' ? `Flat solid ${request.backgroundColor} background. ` : ''
    const body = {
      model,
      prompt: `${stylePrefix}${backgroundPrefix}${prompt}`,
      n: count,
      size: String(request.size || '1024x1024'),
      ...(!htu ? { quality: clampQuality(request.quality), moderation: clampModeration(request.moderation) } : {}),
      ...(stream && !htu ? { stream: true, partial_images: 3 } : {})
    }
    if (htu) {
      if (body.prompt.length > 2000) throw new Error('HTU 的图片描述最多 2000 个字符（含预设和背景要求）')
      if (!htuSizes.includes(body.size)) throw new Error('HTU 支持自动尺寸或 1024×1024，请调整图片尺寸')
      if (references.length > 1) throw new Error('HTU 每次最多支持一张参考图')
      const [reference] = references
      if (reference && (!['image/png', 'image/jpeg', 'image/webp'].includes(reference.mime) || reference.buffer.length > 8 * 1024 * 1024)) {
        throw new Error('HTU 参考图需为 8 MB 以内的 PNG、JPEG 或 WebP 图片')
      }
    }
    let requestBody: BodyInit = JSON.stringify(body)
    const headers: Record<string, string> = { Authorization: `Bearer ${apiKey}` }
    const endpoint = references.length ? 'images/edits' : 'images/generations'
    const requestId = randomUUID()
    diagnosticJournal.record({ subsystem: 'image-studio', operation: 'request', phase: 'start', message: 'Image generation request prepared', data: {
      requestId, model, endpoint: apiEndpoint(baseUrl, endpoint), hosted, input: diagnosticValue(request), referenceCount: references.length
    } })
    if (references.length) {
      const form = new FormData()
      for (const [field, value] of Object.entries(body)) form.append(field, String(value))
      references.forEach((reference, index) => {
        form.append(references.length === 1 ? 'image' : 'image[]', new Blob([new Uint8Array(reference.buffer)], { type: reference.mime }), `reference-${index + 1}.${reference.extension}`)
      })
      requestBody = form
    } else {
      headers['Content-Type'] = 'application/json'
    }
    const requestSignal = AbortSignal.any([AbortSignal.timeout(300_000), ...(signal ? [signal] : [])])
    const response = await networkFetch(apiEndpoint(baseUrl, endpoint), {
      method: 'POST', headers, body: requestBody, signal: requestSignal
    }, { retryImageConnection: true }).catch((error: unknown) => {
      requestSignal.throwIfAborted()
      if (!(error instanceof TypeError) || error.message !== 'fetch failed') throw error
      const code = (error.cause as NodeJS.ErrnoException | undefined)?.code
      if (code === 'UND_ERR_CONNECT_TIMEOUT') throw new Error('连接图片供应商超时，请检查网络或代理设置。', { cause: error })
      throw new Error('与图片供应商的连接中断，请先核对本次任务和额度记录。', { cause: error })
    })
    if (!response.ok) throw new Error(`图片生成失败（HTTP ${response.status}）：${await imageApiError(response, apiKey)}`)
    const parsed = await parseImageResponse(response, apiKey, signal).catch(error => {
      diagnosticJournal.record({ subsystem: 'image-studio', operation: 'decode', phase: 'error', level: 'error',
        message: 'Image generation response could not be decoded', data: { requestId, providerRequestId: response.headers.get('x-request-id'), model, hosted } })
      throw error
    })
    if (!parsed.length) throw new Error('图片服务没有返回可用图片数据')
    let processingError: string | undefined
    const processed = [] as typeof parsed
    for (const item of parsed) {
      try {
        processed.push(request.removeBackground ? { ...item, dataUrl: (await this.process('remove-background', item.dataUrl)).dataUrl } : item)
      } catch (error) {
        processed.push(item)
        processingError = `图片已生成，去背失败，已保留原图并停止后续生成：${error instanceof Error ? error.message : String(error)}`
      }
    }
    const jobId = lease?.jobId ?? randomUUID()
    diagnosticJournal.record({ subsystem: 'image-studio', operation: 'request', phase: 'delivered', message: 'Image generation response decoded', data: { requestId, providerRequestId: response.headers.get('x-request-id'), jobId, model, hosted, reservedCredits: lease?.reservedCredits, imageCount: processed.length, assets: processed.map(item => diagnosticValue(item)) } })
    const createdAt = new Date().toISOString()
    const assets: ImageHistoryItem[] = processed.map((item) => ({ id: randomUUID(), createdAt, model, style: request.style, size: body.size, quality: body.quality ?? 'auto', hosted, credits: hosted ? (lease?.reservedCredits ?? count) : 0 }))
    const write = this.historyWrite.then(async () => {
      const history = await this.readHistory()
      await fs.mkdir(this.options.userDataDir, { recursive: true })
      const target = historyPath(this.options.userDataDir)
      const temporary = `${target}.${randomUUID()}.tmp`
      try {
        await fs.writeFile(temporary, JSON.stringify([...assets, ...history].slice(0, 100), null, 2), 'utf8')
        await fs.rename(temporary, target)
      } finally { await fs.rm(temporary, { force: true }).catch(() => undefined) }
    })
    this.historyWrite = write.catch(() => undefined)
    await write.catch(error => {
      // Generation may have been charged already. Return the generated image,
      // keep the previous history, and do not repeat the upstream generation.
      processingError = `${processingError ? `${processingError}；` : ''}图片已生成，历史记录保存失败，已保留本次图片并停止后续生成：${error instanceof Error ? error.message : String(error)}`
    })
    return { jobId, assets: assets.map((asset, index) => ({ ...asset, dataUrl: processed[index].dataUrl })), hosted, credits: hosted ? (lease?.reservedCredits ?? count) : 0, ...(processed[0].revisedPrompt ? { revisedPrompt: processed[0].revisedPrompt } : {}), ...(processingError ? { error: processingError } : {}) }
  }

  async process(operation: 'perfect-pixel' | 'remove-background', dataUrl: string, options?: ImageProcessingOptions): Promise<ImageProcessingResult> {
    if (operation !== 'perfect-pixel' && operation !== 'remove-background') throw new Error('未知图像处理方式')
    const perfectPixel = operation === 'perfect-pixel' ? normalizePerfectPixelOptions(options?.perfectPixel) : undefined
    const match = /^data:image\/(?:png|jpeg|webp|gif|bmp);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
    if (!match) throw new Error('图片数据格式无效')
    const encoded = match[1]
    if (encoded.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new Error('图片数据超过 20 MB 处理上限')
    const source = Buffer.from(encoded, 'base64')
    if (!source.length || source.length > MAX_IMAGE_BYTES) throw new Error('图片数据为空或超过 20 MB')
    const metadata = await sharp(source).metadata()
    const width = metadata.width ?? 0
    const height = metadata.height ?? 0
    if (!width || !height) throw new Error('无法读取图片尺寸')
    let output: Buffer
    if (operation === 'perfect-pixel') {
      try {
        output = await runEmbeddedPerfectPixel(source, perfectPixel)
        return { dataUrl: `data:image/png;base64,${output.toString('base64')}`, operation, detail: '已使用内置 PerfectPixel 完成像素优化' }
      } catch {
        const smallWidth = Math.max(16, Math.min(128, Math.round(Math.min(width, height) / 8)))
        const smallHeight = Math.max(1, Math.round(height / width * smallWidth))
        output = await sharp(source).resize(smallWidth, smallHeight, { fit: 'fill', kernel: sharp.kernel.nearest }).resize(width, height, { fit: 'fill', kernel: sharp.kernel.nearest }).png().toBuffer()
      }
    } else {
      output = await removeSolidBackground(source)
    }
    return { dataUrl: `data:image/png;base64,${output.toString('base64')}`, operation, detail: operation === 'perfect-pixel' ? 'PerfectPixel 不可用，已使用本地最近邻回退' : '已按检测到的纯色背景完成去背' }
  }

  async history(): Promise<ImageHistoryItem[]> { return this.readHistory() }

  private async readHistory(): Promise<ImageHistoryItem[]> {
    try { return JSON.parse(await fs.readFile(historyPath(this.options.userDataDir), 'utf8')) as ImageHistoryItem[] } catch { return [] }
  }
}

export function imageStudioDefaults(): ImageStudioSettings { return defaults() }
