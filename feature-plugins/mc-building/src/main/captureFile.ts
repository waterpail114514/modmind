import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { scopedFilePath } from '../../../../src/main/scopedFilePath'

export async function saveCaptureForReply(project: string, image: {id: string; revision: number; dataUrl: string}, caption: string, signal?: AbortSignal) {
  const prefix = 'data:image/png;base64,'
  if (!image.dataUrl.startsWith(prefix)) throw new Error('建筑截图没有生成 PNG，请重新取景')
  const bytes = Buffer.from(image.dataUrl.slice(prefix.length), 'base64')
  if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('工作台图片需要 20 MiB 以内的 PNG，请缩小视口后重试')
  const hash = createHash('sha256').update(bytes).digest('hex')
  const relative = `.modmind/mc-preview/screenshots/${image.id}/r${image.revision}-${hash}.png`
  const target = await scopedFilePath(project, relative)
  await fs.mkdir(path.dirname(target), {recursive:true})
  const temporary = `${target}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, bytes, {flag:'wx', signal})
    signal?.throwIfAborted()
    await fs.rename(temporary, target)
  } finally {
    await fs.rm(temporary, {force:true})
  }
  const label = caption.replace(/[\r\n]+/g, ' ').trim().replace(/[\\\[\]]/g, '\\$&') || '建筑预览'
  return {path:relative, replyMarkdown:`![${label}](modmind-image:?path=${encodeURIComponent(relative)})`}
}
