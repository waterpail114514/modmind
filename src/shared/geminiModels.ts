// Model positioning checked against https://aistudio.google.com/docs/models on 2026-11-13.
// These are display hints; availability and exact route IDs still come from the provider.
import { modelPolicy, policyModelMetadata } from './modelPolicy'
type GeminiMetadata = ReturnType<typeof modelPolicy>['models'][number]
const nameParts: Record<string, string> = { pro: 'Pro', flash: 'Flash', lite: 'Lite', preview: 'Preview', carbon: 'Carbon', argon: 'Argon', hydrogen: 'Hydrogen', image: 'Image', tts: 'TTS', live: 'Live', high: 'High', medium: 'Medium', low: 'Low', xhigh: 'XHigh', tiered: 'Tiered' }
const baseMetadata = (id: string): GeminiMetadata | undefined => {
  const base = id.replace(/-(?:xhigh|high|medium|low|tiered|nothinking|thinking-\d+)$/, '')
  const aliases = modelPolicy().geminiAliases
  return policyModelMetadata(Object.hasOwn(aliases, base) ? aliases[base] : base) ?? modelPolicy().models.filter(model => model.family === 'Gemini' && id.startsWith(`${model.id}-`)).sort((a, b) => b.id.length - a.id.length)[0]
}

export function geminiCatalogId(id: string): string | undefined {
  return /^(?:(?:google|vertex_ai)\/)?(gemini-.+)$/i.exec(id)?.[1].toLowerCase()
}

export function geminiModelCatalogRank(id: string): number {
  const canonical = geminiCatalogId(id)
  const primaryModels = modelPolicy().geminiPrimary
  const rank = canonical ? primaryModels.indexOf(canonical) : -1
  const primaryRank = (index: number): number => index < 3 ? index * 10 : index * 10 + 10
  if (rank >= 0) return primaryRank(rank)
  const base = canonical ? baseMetadata(canonical) : undefined
  if (base) {
    const parent = primaryModels.indexOf(base.id)
    const variant = /-(xhigh|high|medium|low|nothinking|tiered)$/.exec(canonical!)?.[1]
    const variantRank = variant ? ['xhigh', 'high', 'medium', 'low', 'nothinking', 'tiered'].indexOf(variant) : 6
    return (parent >= 0 ? primaryRank(parent) + 1 : 100 + modelPolicy().models.filter(model => model.family === 'Gemini').indexOf(base)) + variantRank / 10
  }
  return canonical && /^gemini-(?:[4-9]|\d{2,})(?:[.-]|$)/.test(canonical) ? 30 : 199
}

export function isAdditionalGeminiModel(id: string): boolean {
  const canonical = geminiCatalogId(id)
  // Keep newer generations visible even before their metadata is bundled.
  return Boolean(canonical && !modelPolicy().geminiPrimary.includes(canonical) &&
    (baseMetadata(canonical) || /^gemini-[123](?:[.-]|$)/.test(canonical) || /^gemini-(?:flash|pro)(?:-lite)?-latest$/.test(canonical)))
}

export function geminiModelMetadata(id: string): GeminiMetadata | undefined {
  const canonical = geminiCatalogId(id)
  if (!canonical) return undefined
  const known = policyModelMetadata(canonical)
  if (known) return { ...known, id }
  const base = baseMetadata(canonical)
  let description = ''
  if (/(?:^|-)(?:image|banana)(?:-|$)/.test(canonical)) description = '图像生成与编辑模型，适合创作图片和修改画面。'
  else if (/(?:^|-)tts(?:-|$)/.test(canonical)) description = '语音合成模型，适合朗读、配音和有声内容。'
  else if (/(?:^|-)(?:live|native-audio)(?:-|$)/.test(canonical)) description = '实时语音模型，适合语音对话与音视频交互。'
  else if (canonical.includes('embedding')) description = '向量模型，适合语义检索和内容匹配。'
  else {
    const variant = /-(xhigh|high|medium|low|tiered|nothinking|thinking-\d+)$/.exec(canonical)?.[1]
    const variants: Record<string, string> = { high: '高思考强度版本', medium: '中等思考强度版本', low: '低思考强度版本', xhigh: '最高思考强度版本', tiered: '分档版本', nothinking: '无思考版本' }
    description = (base?.description ?? '上游提供的 Gemini 扩展型号。') + (variant ? `（${variants[variant] ?? '固定思考预算版本'}）` : '')
  }
  const namedBase = base && canonical.startsWith(base.id + '-') ? base : undefined
  const suffix = namedBase ? canonical.slice(namedBase.id.length + 1) : canonical.replace(/^gemini-/, '')
  const name = [namedBase?.name ?? 'Gemini', ...suffix.split('-').map(part => nameParts[part] ?? part)].join(' ')
  return { id, name, family: 'Gemini', description, recommended: false }
}
