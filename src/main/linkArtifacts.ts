import { createReadStream, createWriteStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Transform } from 'node:stream'
import { createHash } from 'node:crypto'
import { LinkError, linkId, writeLinkFile } from './linkApi'

const MAX_ARTIFACT = 128 * 1024 ** 2
const MAX_ARTIFACTS = 512 * 1024 ** 2
const ARTIFACT_TTL = 7 * 24 * 60 * 60_000

export interface LinkArtifact {
  artifactId: string
  name: string
  sizeBytes: number
  sha256: string
}

export class LinkArtifacts {
  constructor(private readonly root: string) {}

  async record(id: string, projectRoot: string, file: string, signal?: AbortSignal): Promise<LinkArtifact> {
    if (!linkId(id)) throw new LinkError('INVALID_ARTIFACT', '产物标识无效')
    const actual = await fs.realpath(file)
    const relative = path.relative(await fs.realpath(projectRoot), actual)
    if (!relative || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) throw new LinkError('INVALID_ARTIFACT', '产物不在指定工程内')
    const info = await fs.stat(actual)
    if (!info.isFile() || !info.size || info.size > MAX_ARTIFACT) throw new LinkError('ARTIFACT_TOO_LARGE', '该产物超出联动暂存限制')
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 })
    let usage = 0
    for (const entry of await fs.readdir(this.root, { withFileTypes: true })) {
      if (!entry.isFile() || !/^[a-z0-9_-]{1,128}\.payload$/i.test(entry.name)) continue
      const payload = path.join(this.root, entry.name)
      const cached = await fs.stat(payload)
      if (Date.now() - cached.mtimeMs > ARTIFACT_TTL) {
        await fs.rm(payload, { force: true })
        await fs.rm(payload.slice(0, -8) + '.json', { force: true })
      } else usage += cached.size
    }
    if (usage + info.size > MAX_ARTIFACTS) throw new LinkError('ARTIFACT_STORAGE_FULL', '联动产物暂存已满')
    const hash = createHash('sha256')
    let size = 0
    const meter = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      size += chunk.length
      if (size > info.size) return callback(new Error('复制时产物已变化'))
      hash.update(chunk)
      callback(null, chunk)
    } })
    const destination = path.join(this.root, id + '.payload')
    const output = createWriteStream(destination, { flags: 'wx', mode: 0o600 })
    try {
      await pipeline(createReadStream(actual, { signal }), meter, output, { signal })
      const after = await fs.stat(actual)
      if (size !== info.size || after.mtimeMs !== info.mtimeMs || after.ctimeMs !== info.ctimeMs) throw new Error('复制时产物已变化')
      const extension = path.extname(actual).replace(/[^A-Za-z0-9.]/g, '').slice(0, 16)
      const basename = path.basename(actual, path.extname(actual)).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[.-]+/, '')
      const name = (basename || 'modmind-artifact').slice(0, 180 - extension.length) + extension
      const artifact = { artifactId: id, name, sizeBytes: size, sha256: hash.digest('hex') }
      await writeLinkFile(path.join(this.root, id + '.json'), JSON.stringify(artifact))
      return artifact
    } catch (error) {
      if (output.bytesWritten) await fs.rm(destination, { force: true }).catch(() => undefined)
      throw error
    }
  }

  async get(id: string): Promise<{ artifact: LinkArtifact; file: string }> {
    if (!linkId(id)) throw new LinkError('INVALID_ARTIFACT', '产物标识无效')
    const artifact = JSON.parse(await fs.readFile(path.join(this.root, id + '.json'), 'utf8')) as LinkArtifact
    return { artifact, file: path.join(this.root, id + '.payload') }
  }
}
