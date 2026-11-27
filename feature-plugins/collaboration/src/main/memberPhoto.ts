import sharp from 'sharp'

const inputLimit = 2 * 1024 * 1024
export const photoLimit = 32 * 1024

/** Only the authenticated profile supplies the source. Bucket objects contain a small raster, without source metadata. */
export async function memberPhotoBytes(url: string, signal: AbortSignal): Promise<Buffer> {
  const response = await fetch(url, { signal, redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer' })
  const reader = response.body?.getReader()
  if (!reader) throw new Error('账号头像没有图片内容')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    if (!response.ok || Number(response.headers.get('content-length')) > inputLimit) throw new Error('账号头像暂不可用或超过 2 MiB')
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > inputLimit) throw new Error('账号头像超过 2 MiB')
      chunks.push(value)
    }
  } finally { await reader.cancel().catch(() => undefined) }
  const image = sharp(Buffer.concat(chunks), { limitInputPixels: 16_777_216 })
  const { format } = await image.metadata()
  if (!format || !['jpeg', 'png', 'webp', 'gif', 'avif', 'heif'].includes(format)) throw new Error('账号头像格式不支持')
  const bytes = await image.rotate().resize(96, 96, { fit: 'cover' }).webp({ quality: 80 }).toBuffer()
  if (bytes.length > photoLimit) throw new Error('账号头像缩略图过大')
  return bytes
}
