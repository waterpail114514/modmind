const NON_CHAT_ENDPOINT = /(?:^|[/_.:-])(?:embed(?:ding)?s?|rerank(?:er)?|tts|text-to-speech|whisper|transcri(?:be|ption)|moderation|bge)(?:$|[/_.:-])/i
const MEDIA_MODEL_FAMILY = /(?:^|\/)(?:grok-imagine|grok-\d+(?:\.\d+)?-image|gpt-image|chatgpt-image|dall-e|sora|imagen|veo|flux|stable-diffusion|stable-audio|seedream|seedance|kling)(?:$|[/_.:-])/i
const GEMINI_MEDIA_VARIANT = /(?:^|\/)gemini-(?:[^/]+-)?(?:image|banana|live|native-audio)(?:$|[-:/])/i

/** Mixed catalogs may advertise dedicated endpoints alongside models that reply in text. */
export function isKnownNonChatModel(id: string): boolean {
  return NON_CHAT_ENDPOINT.test(id) || MEDIA_MODEL_FAMILY.test(id) || GEMINI_MEDIA_VARIANT.test(id)
}
