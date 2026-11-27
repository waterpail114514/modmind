import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parse } from 'yaml'

export interface McpSkillSource {
  root: string
  name: string
  origin: 'bundled' | 'user'
}

function skillUri(source: McpSkillSource, file: string): string {
  return 'skill://modmind/' + source.origin + '/' + source.name + '/' + file.split('/').map(encodeURIComponent).join('/')
}

async function skillFile(source: McpSkillSource, relative: string): Promise<Buffer> {
  const parts = relative.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\:\x00-\x1f]/.test(part)))
    throw new Error('无效的 Skill 资源路径')
  const root = await fs.realpath(source.root)
  const target = path.join(root, source.name, ...parts)
  if (path.relative(target, await fs.realpath(target)) !== '') throw new Error('Skill 资源必须位于原目录内')
  const stat = await fs.stat(target)
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('Skill 文件不可读取')
  return fs.readFile(target)
}

export async function publicMcpSkills(sources: McpSkillSource[], action: string, uri?: unknown) {
  const entries = sources.filter((source) => /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(source.name))
  const selected = typeof uri === 'string' ? entries.find((source) => uri.startsWith(skillUri(source, ''))) : undefined
  if (action === 'read') {
    if (!selected || typeof uri !== 'string') throw new Error('Skill 资源未在当前目录中启用，请重新列举')
    const relative = uri.slice(skillUri(selected, '').length).split('/').map(decodeURIComponent).join('/')
    if (skillUri(selected, relative) !== uri) throw new Error('无效的 Skill URI')
    const bytes = await skillFile(selected, relative)
    const text = bytes.toString('utf8')
    return {
      contents: [
        Buffer.from(text).equals(bytes) && !text.includes('\0')
          ? { uri, mimeType: relative.endsWith('.md') ? 'text/markdown' : 'text/plain', text }
          : { uri, mimeType: 'application/octet-stream', blob: bytes.toString('base64') }
      ]
    }
  }
  const manifest = action === 'manifest' || action === 'get'
  if (action === 'get' && (!selected || uri !== skillUri(selected, 'SKILL.md')))
    throw new Error('请使用清单中 SKILL.md 的 URI')
  const skills = []
  // Read one skill at a time; imported skills can each contain up to 64 MiB.
  for (const source of selected ? [selected] : entries) {
    const body = (await skillFile(source, 'SKILL.md')).toString('utf8')
    const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(body)
    const frontmatter = header && parse(header[1], { maxAliasCount: 10 })
    if (frontmatter?.name !== source.name || typeof frontmatter.description !== 'string')
      throw new Error('Skill 元数据无效：' + source.name)
    const entry = { uri: skillUri(source, 'SKILL.md'), frontmatter }
    if (!manifest) {
      skills.push(entry)
      continue
    }
    const resources: { uri: string; digest: string; size: number }[] = []
    const walk = async (relative: string): Promise<void> => {
      const directory = path.join(source.root, source.name, relative)
      for (const file of await fs.readdir(directory, { withFileTypes: true })) {
        const name = relative ? relative + '/' + file.name : file.name
        if (file.isDirectory()) await walk(name)
        if (file.isFile()) {
          const bytes = await skillFile(source, name)
          resources.push({
            uri: skillUri(source, name),
            digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
            size: bytes.length
          })
        }
      }
    }
    await walk('')
    resources.sort((a, b) => a.uri.localeCompare(b.uri))
    skills.push({ ...entry, resources })
  }
  return action === 'get' ? { skill: skills[0] } : { skills }
}
