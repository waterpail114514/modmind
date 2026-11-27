import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../../../../src/shared/types'
import { parseTrail, segments, type OutputFormat } from '../../../../src/shared/photonTrail'
import { withProjectMutation } from '../../../../src/main/projectMutation'
import { photonBytes } from './photon'

const folder = 'photon/trails'
export const playbackCommand = (resourceId: string) => '/photon fx ' + resourceId + ' block ^ ^1 ^3'
export const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === 'ENOENT'
export function identifier(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9_-]{0,47}$/.test(value) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(value)) throw new Error('标识需使用小写字母开头的 1–48 位英文、数字、下划线或短横线')
  return value
}

export async function location(root: string, relative: string) {
  let current = await fs.realpath(root)
  const components = relative.split('/')
  for (const [i, part] of components.entries()) {
    current = path.join(current, part)
    const st = await fs.lstat(current).catch(e => { if (missing(e)) return null; throw e })
    if (st && (st.isSymbolicLink() || (i < components.length - 1 && !st.isDirectory()))) throw new Error('工程路径包含链接或无效目录')
  }
  return current
}
export async function bytesAt(root: string, rel: string, limit = 256 * 1024): Promise<Buffer | null> {
  const file = await location(root, rel)
  try {
    const st = await fs.stat(file)
    if (!st.isFile() || st.size > limit) throw new Error('文件类型或大小超出特效工作台支持范围')
    return await fs.readFile(file)
  } catch (e) { if (missing(e)) return null; throw e }
}
export function outputPath(project: ProjectInfo, id: string, format: OutputFormat) {
  if (format === 'fxproj') return 'photon/' + id + '.fxproj'
  if (!/^[a-z0-9_-][a-z0-9_.-]*$/.test(project.namespace ?? '') || project.namespace.endsWith('.') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(project.namespace)) throw new Error('项目缺少有效的 Mod 命名空间')
  return 'src/main/resources/assets/' + project.namespace + '/fx/' + id + '.fx'
}
export async function revisionAt(root: string, rel: string) {
  const file = await location(root, rel)
  const stat = await fs.stat(file).catch(e => { if (missing(e)) return null; throw e })
  if (!stat) return null
  if (!stat.isFile()) throw new Error('导出目标已被目录占用')
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}
async function outputRevisions(project: ProjectInfo, id: string) {
  const [fx, fxproj] = await Promise.all((['fx','fxproj'] as const).map(format => revisionAt(project.path, outputPath(project,id,format))))
  return { fx, fxproj }
}
export async function write(project: ProjectInfo, rel: string, bytes: Buffer, expected: unknown) {
  const dest = await location(project.path, rel)
  const revision = await revisionAt(project.path, rel)
  if (expected !== revision) throw new Error('文件已变化，请重新读取后再保存')
  await fs.mkdir(path.dirname(dest), { recursive: true })
  const temporary = dest + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, bytes, { flag: 'wx' })
    if (revision === null) await fs.link(temporary, dest)
    else await fs.rename(temporary, dest)
  } finally { await fs.rm(temporary, { force: true }) }
}

export async function listTrails(project: ProjectInfo) {
  const dir = await location(project.path, folder)
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(e => { if (missing(e)) return []; throw e })
  return { ids: entries.filter(e => e.isFile() && /^[a-z][a-z0-9_-]{0,47}\.trail\.json$/.test(e.name)).map(e => e.name.replace(/\.trail\.json$/, '')).sort() }
}
export async function readTrail(project: ProjectInfo, value: unknown) {
  const id = identifier(value)
  const source = await bytesAt(project.path, folder + '/' + id + '.trail.json')
  if (!source) throw new Error('找不到刀轨工程')
  const file = JSON.parse(source.toString('utf8'))
  if (file.version !== 1) throw new Error('工作台无法读取此刀轨工程版本')
  const trail = parseTrail(file.trail)
  return { id, trail, revision: digest(source), outputs: await outputRevisions(project,id) }
}
export async function saveTrail(project: ProjectInfo, input: Record<string,unknown>) {
  const id = identifier(input.id)
  const trail = parseTrail(input.trail)
  return withProjectMutation(project.path, async () => {
    const outputs = await outputRevisions(project,id)
    const source = Buffer.from(JSON.stringify({version:1,trail}, null, 2) + '\n')
    await write(project, folder + '/' + id + '.trail.json', source, input.revision)
    return {id, trail, revision:digest(source), outputs}
  })
}
export async function exportTrail(project: ProjectInfo, input: Record<string,unknown>) {
  const id = identifier(input.id)
  const format = input.format
  if (format !== 'fx' && format !== 'fxproj') throw new Error('导出格式无效')
  return withProjectMutation(project.path, async () => {
    const doc = await readTrail(project,id)
    if (doc.revision !== input.revision) throw new Error('刀轨工程已变化，请重新读取后导出')
    const file = outputPath(project,id,format)
    const bytes = photonBytes(id, doc.trail, format)
    await write(project, file, bytes, input.outputRevision)
    const resourceId = project.namespace + ':' + id
    return { file, revision: digest(bytes), bytes: bytes.length, resourceId, segments: segments(doc.trail).length,
      ...(format === 'fx' ? {command:playbackCommand(resourceId)} : {}) }
  })
}
