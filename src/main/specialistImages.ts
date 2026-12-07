import { createHash, randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FeaturePluginDiscoveredTool } from '../shared/featurePlugins'
import { scopedFilePath } from './scopedFilePath'

type Input = Record<string, unknown>
type Result = { files: string[]; jobId?: string; error?: string }
const maxBytes = 20 * 1024 * 1024
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const isMissing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
const generatedFile = /^\.modmind\/image-studio\/generated\/[\w.-]+\.(png|jpg|jpeg|webp)$/i

export function imageSpecialistTool(tool: FeaturePluginDiscoveredTool): FeaturePluginDiscoveredTool {
  if (tool.action === 'generate') {
    return { ...tool, description: tool.description + ' Use outputPath for the declared PNG. A repeat returns the same saved images. Set revisionReason only for an intentional visual revision.',
      inputSchema: { ...tool.inputSchema, properties: { ...tool.inputSchema.properties as Input,
        outputPath: { type: 'string' }, revisionReason: { type: 'string', maxLength: 250 } } } }
  }
  if (['perfect-pixel', 'remove-background'].includes(tool.action)) {
    return { ...tool, description: tool.description + ' In a specialist task, pass the returned image path in dataUrl. The result includes a reusable path.' }
  }
  return tool
}

/** A receipt is written before the tool reply, so a disconnected reader can retrieve the same image. */
export class SpecialistImages {
  private readonly prefix: string
  private readonly pending = new Map<string, Promise<Result>>()
  constructor(private readonly workspace: string, receipt: string, private readonly outputs: string[], private readonly signal: AbortSignal) {
    if (!/^[0-9a-f]{64}$/.test(receipt)) throw new Error('图片回执无效')
    this.prefix = '.modmind/image-handoff/' + receipt
  }

  private async save(relative: string, bytes: Buffer | string) {
    const target = await scopedFilePath(this.workspace, relative)
    await fs.mkdir(path.dirname(target), { recursive: true })
    const temp = target + '.' + randomUUID() + '.tmp'
    try {
      await fs.writeFile(temp, bytes, { flag: 'wx' })
      await fs.rename(temp, target)
    } finally { await fs.rm(temp, { force: true }) }
  }

  async list(): Promise<string[]> {
    const dir = await scopedFilePath(this.workspace, this.prefix)
    const names = await fs.readdir(dir).catch(e => { if (isMissing(e)) return []; throw e })
    const files = new Set<string>()
    for (const name of names) {
      if (/^[a-f0-9]{64}\.png$/.test(name)) files.add(this.prefix + '/' + name)
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue
      const record: Result = JSON.parse(await fs.readFile(await scopedFilePath(this.workspace, this.prefix + '/' + name), 'utf8'))
      for (const file of record.files) if (generatedFile.test(file) || this.ownPng(file)) files.add(file)
    }
    return [...files]
  }

  private ownPng(file: string): boolean {
    return file.startsWith(this.prefix + '/') && /^[a-f0-9]{64}\.png$/.test(file.slice(this.prefix.length + 1))
  }

  async bytes(file: unknown): Promise<Buffer> {
    if (typeof file !== 'string' || !(await this.list()).includes(file)) throw new Error('请选择本专项回执中的图片路径，可用 list-images 找回已生成的图。')
    const target = await scopedFilePath(this.workspace, file)
    const stat = await fs.stat(target)
    if (!stat.isFile() || stat.size > maxBytes || !stat.size) throw new Error('图片文件为空或超出 20 MiB')
    return fs.readFile(target)
  }

  async png(file: unknown): Promise<Buffer> {
    const { default: sharp } = await import('sharp')
    const bytes = await sharp(await this.bytes(file), { limitInputPixels: 64 * 1024 * 1024 }).png().toBuffer()
    if (bytes.length > maxBytes) throw new Error('转换后的 PNG 超出 20 MiB')
    return bytes
  }

  private async storePixels(value: unknown): Promise<string> {
    if (typeof value !== 'string' || value.length > 4 * Math.ceil(maxBytes / 3) + 64) throw new Error('图片处理结果过大或缺失')
    const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(value)
    if (!match) throw new Error('图片处理结果格式无效')
    const { default: sharp } = await import('sharp')
    const bytes = await sharp(Buffer.from(match[1], 'base64'), { limitInputPixels: 64 * 1024 * 1024 }).png().toBuffer()
    if (bytes.length > maxBytes) throw new Error('图片处理结果超过 20 MiB')
    const file = this.prefix + '/' + digest(bytes) + '.png'
    await this.save(file, bytes)
    return file
  }

  private async generate(slot: string, input: Input, invoke: (input: Input) => Promise<unknown>): Promise<Result> {
    const file = this.prefix + '/' + slot + '.json'
    const receipt = await scopedFilePath(this.workspace, file)
    try { return JSON.parse(await fs.readFile(receipt, 'utf8')) as Result }
    catch (e) { if (!isMissing(e)) throw e }
    await fs.mkdir(path.dirname(receipt), { recursive: true })
    const marker = await scopedFilePath(this.workspace, file + '.started')
    try { await fs.writeFile(marker, '', { flag: 'wx' }) }
    catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      throw new Error('这项生图请求已提交，尚无可确认的回执。请报告交付阻塞，勿重新派工或重复生图。')
    }
    const result = await invoke(input).catch(error => {
      throw new Error('生图请求没有可确认的交付结果，请报告阻塞。' + (error instanceof Error ? error.message : String(error)))
    }) as { assets?: { path?: string; dataUrl?: string }[]; files?: string[]; jobId?: string; error?: string }
    const files = new Set<string>()
    for (const source of [...(result.files ?? []), ...(result.assets ?? []).map(asset => asset.path)]) {
      if (typeof source !== 'string' || !generatedFile.test(source)) continue
      const target = await scopedFilePath(this.workspace, source)
      if (await fs.stat(target).then(s => s.isFile() && s.size > 0 && s.size <= maxBytes, () => false)) files.add(source)
    }
    for (const asset of result.assets ?? []) {
      if ((!asset.path || !files.has(asset.path)) && asset.dataUrl) files.add(await this.storePixels(asset.dataUrl))
    }
    const record = { files: [...files], jobId: result.jobId, error: result.error || (!files.size ? '生图服务未交回可读取的文件。请报告阻塞，勿重复生图。' : undefined) }
    await this.save(file, JSON.stringify(record))
    return record
  }

  async call(action: string, input: Input, invoke: (input: Input) => Promise<unknown>): Promise<unknown> {
    this.signal.throwIfAborted()
    if (action === 'generate') {
      const { outputPath, revisionReason, ...request } = input
      const pngs = this.outputs.filter(file => /\.png$/i.test(file))
      const output = outputPath ?? (pngs.length === 1 ? pngs[0] : pngs.length ? undefined : this.outputs[0])
      if (typeof output !== 'string' || !this.outputs.includes(output)) throw new Error('请用 outputPath 指定本专项的交付文件')
      if (revisionReason !== undefined && (typeof revisionReason !== 'string' || !revisionReason.trim() || revisionReason.length > 250)) throw new Error('请说明本次画面修改')
      const slot = digest(JSON.stringify([output, revisionReason?.trim() ?? '']))
      let job = this.pending.get(slot)
      if (!job) {
        job = this.generate(slot, request, invoke).finally(() => this.pending.delete(slot))
        this.pending.set(slot, job)
      }
      const result = await job
      return { ...result, success: result.files.length > 0 && !result.error, outputPath: output,
        next: result.files.length ? '用 files 中的路径继续处理，或用 save-image 写入约定输出。' : '向主会话报告交付阻塞。' }
    }
    if (action !== 'perfect-pixel' && action !== 'remove-background') return invoke(input)
    let source = input.dataUrl
    if (typeof source === 'string' && !source.startsWith('data:')) {
      const bytes = await this.bytes(source)
      const mime = /\.webp$/i.test(source) ? 'webp' : /\.jpe?g$/i.test(source) ? 'jpeg' : 'png'
      source = 'data:image/' + mime + ';base64,' + bytes.toString('base64')
    }
    const result = await invoke({ ...input, dataUrl: source }) as { dataUrl: string; detail?: string }
    return { path: await this.storePixels(result.dataUrl), detail: result.detail, dataUrl: result.dataUrl }
  }
}
