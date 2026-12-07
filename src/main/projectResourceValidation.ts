import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { ProjectInfo } from '../shared/types'
import type { ContentValidationResult } from '../shared/production'

export async function validateProjectResources(project: ProjectInfo): Promise<ContentValidationResult> {
  const root = path.join(project.path, 'src', 'main', 'resources')
  const errors: string[] = []
  const warnings: string[] = []
  let checkedFiles = 0
  const jsonValues = new Map<string, Record<string, unknown>>()
  const visit = async (directory: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (entry.isSymbolicLink()) continue
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory()) await visit(absolute)
      else if (entry.isFile() && checkedFiles < 10_000) {
        checkedFiles += 1
        const relative = path.relative(project.path, absolute).replaceAll('\\', '/')
        if (entry.name.endsWith('.json')) {
          try {
            const value = JSON.parse(await fs.readFile(absolute, 'utf8')) as unknown
            if (!value || typeof value !== 'object' || Array.isArray(value)) errors.push(`${relative} 必须是 JSON 对象`)
            else jsonValues.set(relative, value as Record<string, unknown>)
          } catch (error) {
            errors.push(`${relative}: ${error instanceof Error ? error.message : String(error)}`)
          }
        } else if (entry.name.endsWith('.ogg')) {
          const header = await fs.readFile(absolute).then((value) => value.subarray(0, 4)).catch(() => Buffer.alloc(0))
          if (header.toString('ascii') !== 'OggS') errors.push(`${relative} 不是有效的 OGG 容器`)
        }
      }
    }
  }
  await visit(root)
  const soundsPath = `src/main/resources/assets/${project.namespace}/sounds.json`
  const sounds = jsonValues.get(soundsPath)
  if (sounds) {
    for (const [event, definition] of Object.entries(sounds)) {
      const entries = definition && typeof definition === 'object' && Array.isArray((definition as { sounds?: unknown }).sounds)
        ? (definition as { sounds: unknown[] }).sounds : []
      if (!entries.length) warnings.push(`声音事件 ${event} 没有声音文件`)
      for (const item of entries) {
        const entry = item && typeof item === 'object' ? item as { name?: unknown; type?: unknown } : null
        const name = typeof item === 'string' ? item : entry?.name
        if (typeof name !== 'string' || entry?.type === 'event') continue
        const [namespace, local] = name.includes(':') ? name.split(':', 2) : [project.namespace, name]
        if (namespace !== project.namespace) continue
        const file = path.join(root, 'assets', project.namespace, 'sounds', `${local}.ogg`)
        if (!(await fs.access(file).then(() => true).catch(() => false))) errors.push(`声音事件 ${event} 缺少 ${local}.ogg`)
      }
    }
  }
  return { success: !errors.length, checkedFiles, errors, warnings }
}
