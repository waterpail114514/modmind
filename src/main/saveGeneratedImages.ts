import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { scopedFilePath } from './scopedFilePath'
import type { ImageGenerationResult } from '../shared/imageStudio'

export async function saveGeneratedImages(result: ImageGenerationResult, project: string | undefined, directory: string, recoveryRoot: string, cancelled: boolean) {
  const files: string[] = []
  const errors: string[] = []
  const assets: Array<{ path?: string; recoveryPath?: string; dataUrl?: string; handoffAvailable: boolean }> = []
  for (const [index, asset] of result.assets.entries()) {
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(asset.dataUrl)
    if (!match) { errors.push(`第 ${index + 1} 张图片格式无效`); continue }
    const extension = match[1] === 'jpeg' ? 'jpg' : match[1]
    const handoffAvailable = asset.dataUrl.length <= 8 * 1024 * 1024
    const entry: typeof assets[number] = { handoffAvailable, ...(handoffAvailable ? { dataUrl: asset.dataUrl } : {}) }
    const bytes = Buffer.from(match[2], 'base64')
    const basename = result.jobId.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100)
    if (project) {
      const relative = path.posix.join(directory, `${basename}-${index + 1}.${extension}`)
      try {
        const output = await scopedFilePath(project, relative)
        await fs.mkdir(path.dirname(output), { recursive: true })
        await fs.writeFile(output, bytes, { flag: 'wx' })
        entry.path = relative
        files.push(relative)
      } catch { errors.push(`第 ${index + 1} 张图片写入项目失败`) }
    }
    if (!entry.path && (!handoffAvailable || project)) {
      try {
        const recovery = path.join(recoveryRoot, 'image-studio-recovery', `${randomUUID()}.${extension}`)
        await fs.mkdir(path.dirname(recovery), { recursive: true })
        await fs.writeFile(recovery, bytes, { flag: 'wx', mode: 0o600 })
        entry.recoveryPath = recovery
        if (project) errors.push(`恢复文件：${recovery}`)
      } catch {
        // Return the original even when both storage locations are unavailable.
        entry.dataUrl = asset.dataUrl
        errors.push(`第 ${index + 1} 张恢复文件写入失败，原图随结果返回`)
      }
    }
    assets.push(entry)
  }
  const error = [result.error, cancelled ? '生成已停止' : '', ...errors].filter(Boolean).join('；')
  return { success: !error, cancelled, jobId: result.jobId, files, assets, credits: result.credits, hosted: result.hosted, revisedPrompt: result.revisedPrompt, ...(error ? { error } : {}) }
}
