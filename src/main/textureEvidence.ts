import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { archiveRead } from './archiveInspection'
import { projectImageReference } from '../shared/projectImages'
import { scopedFilePath } from './scopedFilePath'

export async function pngEvidence(bytes: Buffer) {
  const image = (await import('sharp')).default(bytes, { limitInputPixels: 24_000_000 })
  const { width, height, format, hasAlpha } = await image.metadata()
  if (format !== 'png' || !width || !height) throw new Error('交付文件不是有效 PNG')
  let transparent: number | undefined
  if (width * height <= 1024 * 1024) {
    transparent = 0
    if (hasAlpha) {
      const alpha = await image.ensureAlpha().extractChannel('alpha').raw().toBuffer()
      for (const value of alpha) if (value === 0) transparent++
    }
  }
  return { width, height, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), transparent }
}

export async function builtTexturePreviews(root: string, jar: string, files: string[]) {
  const previews = []
  if (!/\.jar$/i.test(jar)) return []
  for (const file of new Set(files)) {
    const entry = file.match(/(?:^|\/)resources\/(assets\/[\w.-]+\/textures\/[\w./-]+\.png)$/i)?.[1]
    if (!entry || entry.split('/').includes('..')) continue
    const bytes = await archiveRead(jar, entry)
    const evidence = await pngEvidence(bytes)
    const preview = '.modmind/image-studio/generated/build-' + evidence.sha256 + '.png'
    const target = await scopedFilePath(root, preview)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, bytes)
    previews.push({ source: file, entry, preview, ...evidence })
  }
  return previews
}

// An archived texture is the authority even if the model linked a mutable intermediate preview.
export function finalTextureReply(answer: string, textures: Awaited<ReturnType<typeof builtTexturePreviews>>): string {
  if (!textures.length) return answer
  const filtered = answer.replace(/!\[([^\]\n]*)\]\(([^)\n]+)\)/g, (markdown, _alt: string, url: string) => {
    const ref = projectImageReference(url)
    if (!ref) return markdown
    const name = path.posix.basename(ref, '.png').toLowerCase()
    return textures.some(t => ref === t.source || ref === t.preview ||
      (ref.startsWith('.modmind/image-studio/generated/') && name.startsWith(path.posix.basename(t.source, '.png').toLowerCase()) && /preview|预览/i.test(name))) ? '' : markdown
  }).trim()
  const rows = textures.map(t => `![成品贴图](modmind-image:?path=${encodeURIComponent(t.preview)})\n\n${path.posix.basename(t.entry)} · ${t.width}×${t.height} · ${t.bytes} 字节${t.transparent === undefined ? '' : ' · ' + t.transparent + ' 个全透明像素'}`)
  return [filtered, '**JAR 中的最终贴图**', ...rows].filter(Boolean).join('\n\n')
}
