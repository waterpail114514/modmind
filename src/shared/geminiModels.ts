// Model positioning checked against https://aistudio.google.com/docs/models on 2026-11-13.
// These are display hints; availability and exact route IDs still come from the provider.
export const GEMINI_MODEL_METADATA = [
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', description: '旗舰推理模型，擅长高难度开发、复杂排错和长程任务。', recommended: true },
  { id: 'gemini-4-argon', name: 'Gemini 4 Argon', description: '全能推理主力，适合软件开发、项目分析和多模态知识工作。', recommended: false },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', description: '高速编程主力，适合日常开发、快速迭代和连续执行任务。', recommended: true },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', description: '上一代高速多模态主力，适合写代码、分析项目和连续执行任务。', recommended: false },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', description: '轻量高速模型，适合简单修改、内容整理和批量任务。', recommended: false },
  { id: 'gemini-3.7-flash', name: 'Gemini 3.7 Flash', description: '较早的高速编程模型，适合多步骤开发和已有工作流。', recommended: false },
  { id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash', description: '较早的多模态 Flash，适合日常问答、看图和常规开发。', recommended: false },
  { id: 'gemini-3.5-flash', name: 'Gemini 3.5 Flash', description: '较早的 Flash，适合常规任务和批量处理。', recommended: false },
  { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview', description: '上一代 Pro 预览模型，擅长长文推理、多模态分析和方案梳理。', recommended: false },
  { id: 'gemini-3.1-flash-lite', name: 'Gemini 3.1 Flash-Lite', description: '较早的轻量多模态模型，适合高频问答和简单任务。', recommended: false },
  { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash Preview', description: '较早的 Flash 预览模型，适合通用问答和常规编程。', recommended: false },
  { id: 'gemini-3-pro-preview', name: 'Gemini 3 Pro Preview', description: '较早的 Pro 预览模型，面向推理与多模态分析。', recommended: false },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', description: '旧版推理与编程模型，适合保留既有项目的使用习惯。', recommended: false },
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', description: '旧版快速多模态模型，适合常规问答和批量处理。', recommended: false },
  { id: 'gemini-2.5-flash-lite', name: 'Gemini 2.5 Flash-Lite', description: '旧版轻量模型，适合低延迟问答和简单文本任务。', recommended: false },
  { id: 'gemini-2.0-flash', name: 'Gemini 2.0 Flash', description: '早期多模态 Flash，供已有线路与工作流继续选用。', recommended: false },
  { id: 'gemini-2.0-flash-lite', name: 'Gemini 2.0 Flash-Lite', description: '早期轻量 Flash，面向简单文本和低延迟任务。', recommended: false }
].map(model => ({ ...model, family: 'Gemini' }))

const metadataById = new Map(GEMINI_MODEL_METADATA.map(model => [model.id, model]))
const primaryModels = ['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite']
const nameParts: Record<string, string> = { pro: 'Pro', flash: 'Flash', lite: 'Lite', preview: 'Preview', carbon: 'Carbon', argon: 'Argon', hydrogen: 'Hydrogen', image: 'Image', tts: 'TTS', live: 'Live', high: 'High', medium: 'Medium', low: 'Low', xhigh: 'XHigh', tiered: 'Tiered' }
const aliases: Record<string, string> = { 'gemini-3-flash': 'gemini-3-flash-preview', 'gemini-3.1-pro': 'gemini-3.1-pro-preview' }
const baseMetadata = (id: string): (typeof GEMINI_MODEL_METADATA)[number] | undefined => {
  const base = id.replace(/-(?:xhigh|high|medium|low|tiered|nothinking|thinking-\d+)$/, '')
  return metadataById.get(aliases[base] ?? base) ?? GEMINI_MODEL_METADATA.filter(model => id.startsWith(`${model.id}-`)).sort((a, b) => b.id.length - a.id.length)[0]
}

export function geminiCatalogId(id: string): string | undefined {
  return /^(?:(?:google|vertex_ai)\/)?(gemini-.+)$/i.exec(id)?.[1].toLowerCase()
}

export function geminiModelCatalogRank(id: string): number {
  const canonical = geminiCatalogId(id)
  const rank = canonical ? primaryModels.indexOf(canonical) : -1
  const primaryRank = (index: number): number => index < 3 ? index * 10 : index * 10 + 10
  if (rank >= 0) return primaryRank(rank)
  const base = canonical ? baseMetadata(canonical) : undefined
  if (base) {
    const parent = primaryModels.indexOf(base.id)
    const variant = /-(xhigh|high|medium|low|nothinking|tiered)$/.exec(canonical!)?.[1]
    const variantRank = variant ? ['xhigh', 'high', 'medium', 'low', 'nothinking', 'tiered'].indexOf(variant) : 6
    return (parent >= 0 ? primaryRank(parent) + 1 : 100 + GEMINI_MODEL_METADATA.indexOf(base)) + variantRank / 10
  }
  return canonical && /^gemini-(?:[4-9]|\d{2,})(?:[.-]|$)/.test(canonical) ? 30 : 199
}

export function isAdditionalGeminiModel(id: string): boolean {
  const canonical = geminiCatalogId(id)
  // Keep newer generations visible even before their metadata is bundled.
  return Boolean(canonical && !primaryModels.includes(canonical) &&
    (baseMetadata(canonical) || /^gemini-[123](?:[.-]|$)/.test(canonical) || /^gemini-(?:flash|pro)(?:-lite)?-latest$/.test(canonical)))
}

export function geminiModelMetadata(id: string): (typeof GEMINI_MODEL_METADATA)[number] | undefined {
  const canonical = geminiCatalogId(id)
  if (!canonical) return undefined
  const known = metadataById.get(canonical)
  if (known) return { ...known, id }
  let description = ''
  if (/(?:^|-)(?:image|banana)(?:-|$)/.test(canonical)) description = '图像生成与编辑模型，适合创作图片和修改画面。'
  else if (/(?:^|-)tts(?:-|$)/.test(canonical)) description = '语音合成模型，适合朗读、配音和有声内容。'
  else if (/(?:^|-)(?:live|native-audio)(?:-|$)/.test(canonical)) description = '实时语音模型，适合语音对话与音视频交互。'
  else if (canonical.includes('embedding')) description = '向量模型，适合语义检索和内容匹配。'
  else {
    const base = baseMetadata(canonical)
    const variant = /-(xhigh|high|medium|low|tiered|nothinking|thinking-\d+)$/.exec(canonical)?.[1]
    const variants: Record<string, string> = { high: '高思考强度版本', medium: '中等思考强度版本', low: '低思考强度版本', xhigh: '最高思考强度版本', tiered: '分档版本', nothinking: '无思考版本' }
    description = (base?.description ?? '上游提供的 Gemini 扩展型号。') + (variant ? `（${variants[variant] ?? '固定思考预算版本'}）` : '')
  }
  const name = canonical.replace(/^gemini-/, 'Gemini ').split('-').map(part => nameParts[part] ?? part).join(' ')
  return { id, name, family: 'Gemini', description, recommended: false }
}
