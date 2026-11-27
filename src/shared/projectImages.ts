/** Replies reference files, never remote URLs or embedded image payloads. */
export function projectImageReference(href: string): string | undefined {
  let value = href.trim()
  try {
    if (value.startsWith('modmind-image:')) value = new URL(value).searchParams.get('path') ?? ''
    else value = decodeURIComponent(value)
  } catch { return undefined }
  value = value.replaceAll('\\', '/')
  if (!value || /[\x00-\x1f]/.test(value) || value.startsWith('//')) return undefined
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[a-z]:\//i.test(value)) return undefined
  if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(value)) return undefined
  return value
}

export const PROJECT_REPLY_IMAGES_PROMPT = '用户要求贴图、展示图片、给我看看，或本轮生成/处理图片并交付可视结果时，必须在回复正文附上 ModMind 图片预览：![简短说明](modmind-image:?path=URL编码后的项目相对路径)，例如 ![效果图](modmind-image:?path=.modmind%2Fimage-studio%2Fgenerated%2Fexample.png)。已有的 ![说明](项目相对图片路径) 格式也可用。只引用工具实际返回或已确认存在的当前项目图片；先确认保存结果，缺少项目文件时说明缺少的产物。只写文字路径、普通文件链接、代码块里的图片语法或原生看图工具回执不会交付图片卡片；不使用 sandbox:、file:、远程图片 URL 或 base64。只展示已有图片无需重新生图。说明它是概念效果图、模型预览还是实际运行截图。'
