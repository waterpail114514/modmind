import type { FtbQuestIconResult } from './types'

export interface ProjectModelPreview {
  path: string
  name: string
  warnings: string[]
  blockbench?: { elements: Record<string, unknown>[]; outliner: unknown[]; boxUv?: boolean; resolution: { width: number; height: number }; textures: Record<string, string> }
  minecraft?: NonNullable<FtbQuestIconResult['modelPreview']>
}

export function projectModelReference(href: string, explicit = false): string | undefined {
  let value = href.trim()
  try {
    if (value.startsWith('modmind-model:')) { value = new URL(value).searchParams.get('path') ?? ''; explicit = true }
    else value = decodeURIComponent(value)
  } catch { return undefined }
  value = value.replaceAll('\\', '/')
  if (!value || /[\x00-\x1f]/.test(value) || value.startsWith('//')) return undefined
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:\//i.test(value)) return undefined
  return /\.bbmodel$/i.test(value) || explicit && /\.json$/i.test(value) ? value : undefined
}

export const PROJECT_REPLY_MODELS_PROMPT = '用户要求贴模型、展示模型、看看模型，或本轮制作/修改模型并交付可视结果时，必须在回复正文附上 ModMind 可旋转、缩放的 3D 模型预览：[模型名称](modmind-model:?path=URL编码后的项目相对路径)，例如 [法杖](modmind-model:?path=models%2Fstaff.bbmodel)。支持已保存的 Blockbench .bbmodel 和 Java 方块/物品模型 .json；优先引用带内嵌贴图的 .bbmodel。先确认文件在当前项目中存在且已保存；普通 JSON 链接、文字路径、截图或原生工具回执不交付交互模型卡片。只展示已有模型无需重新建模。当前预览显示静态姿态，动画与游戏内效果按各自实际证据报告。只读灵感台可展示已有模型；新建、修改或保存模型仍由工作台在建模功能启用时完成。格式尚不支持或模型尚未保存时，说明具体状态，可附已有项目截图并标明静态预览。'
