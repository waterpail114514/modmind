export type ImageStudioStyle = 'minecraft' | 'free'
export type ImageStudioQuality = 'low' | 'medium' | 'high' | 'auto'
export type ImageStudioModeration = 'auto' | 'low'
export type ImageStudioBackground = 'solid' | 'auto'
export type ImageStudioSource = 'manual' | 'agent'

export function scannedImageModel(models: readonly string[], ...preferred: (string | undefined)[]): string {
  return preferred.find(model => model !== undefined && models.includes(model)) ?? models[0] ?? ''
}

export interface DeviceImageLease {
  baseUrl: string
  apiKey: string
  model: string
  provider?: string
  transport?: 'sse' | 'json'
  expiresAt?: string
}

export interface ImageStudioSettings {
  baseUrl: string
  model: string
  hasStoredKey: boolean
  syncedFromDevice?: boolean
  /** @deprecated Compatibility field, normalized to true; not an authorization switch. */
  allowAgentImages: boolean
  /** @deprecated Compatibility field; existing authorized work continues automatically. */
  autoApproveAgentImages: boolean
  manualHostedConsent: boolean
}

export interface ImageStudioSettingsInput {
  baseUrl: string
  model: string
  apiKey: string
  clearApiKey?: boolean
  allowAgentImages: boolean
  autoApproveAgentImages: boolean
  manualHostedConsent: boolean
}

export interface ImageStudioRouting {
  provider: string | null
  choices: Array<{ account: string; label: string; available: boolean }>
  message?: string
}

export type ImageConnectionSource = 'hosted' | 'custom'

export interface ImageStudioSelection {
  connection: ImageConnectionSource
  imageProvider: string
  model: string
  revision: string
  saved: boolean
  hostedAllowed: boolean
}

export interface ImageStudioInfo {
  settings: ImageStudioSettings
  selection: ImageStudioSelection
  capabilities?: ImageStudioCapabilities
  capabilitiesError?: string
}

export interface ImageStudioCapabilities {
  routing?: ImageStudioRouting
  models: string[]
  flexibleSizeModels?: string[]
  modelSizes?: Record<string, string[]>
  sizes: string[]
  qualities: ImageStudioQuality[]
  moderations: ImageStudioModeration[]
  supportsImageInput: boolean
  supportsMask: boolean
}

export interface ImageGenerationRequest {
  manualRequestId?: string
  /** A canvas job pins the selected provider and scanned model together. */
  imageProvider?: string
  imageConnection?: 'hosted' | 'custom'
  model?: string
  presetId?: string
  presetPrompt?: string
  prompt: string
  style: ImageStudioStyle
  size: string
  quality: ImageStudioQuality
  moderation: ImageStudioModeration
  count: number
  background: ImageStudioBackground
  backgroundColor: string
  removeBackground: boolean
  source: ImageStudioSource
  /** Legacy single reference; use referenceImages for multiple inputs. Do not combine both fields. */
  referenceImage?: string
  /** Ordered references supplied together to every requested output. */
  referenceImages?: string[]
}

export interface ImageAsset {
  id: string
  dataUrl: string
  createdAt: string
  model: string
  style: ImageStudioStyle
  size: string
  quality: ImageStudioQuality
  hosted: boolean
  credits: number
}

export interface ImageGenerationResult {
  jobId: string
  assets: ImageAsset[]
  hosted: boolean
  credits: number
  revisedPrompt?: string
  /** A later request failed; assets contains the images already generated. */
  error?: string
}

export interface ImageHistoryItem extends Omit<ImageAsset, 'dataUrl'> {
  projectRelativePath?: string
}

export type PerfectPixelSampleMethod = 'majority' | 'center' | 'median'

export interface PerfectPixelOptions {
  sampleMethod?: PerfectPixelSampleMethod
  gridSize?: [number, number]
  minSize?: number
  peakWidth?: number
  refineIntensity?: number
  fixSquare?: boolean
}

export interface ImageProcessingOptions {
  perfectPixel?: PerfectPixelOptions
}

export interface ImageProcessingResult {
  dataUrl: string
  operation: 'perfect-pixel' | 'remove-background'
  detail: string
}

/** Stable host contract; implementation is supplied by an application feature plugin. */
export interface ImageStudioBackend {
  revealApiKey(): Promise<string>
  getSettings(): Promise<ImageStudioSettings>
  saveSettings(input: ImageStudioSettingsInput): Promise<ImageStudioSettings>
  capabilities(canvasRoute?: string): Promise<ImageStudioCapabilities>
  describe(includeModels?: boolean, canvasRoute?: string): Promise<unknown>
  generate(input: ImageGenerationRequest | Record<string, unknown>, source?: ImageStudioSource, signal?: AbortSignal): Promise<ImageGenerationResult>
  process(operation: 'perfect-pixel' | 'remove-background', dataUrl: string, options?: ImageProcessingOptions): Promise<ImageProcessingResult>
  history(): Promise<ImageHistoryItem[]>
}
