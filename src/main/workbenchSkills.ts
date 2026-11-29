import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readProjectTextFile } from './projectTextRead'
import { WORKBENCH_SKILL_ROUTES, workbenchAgentInstructions } from './workbenchSkillPolicy'

const AGENT_BLOCK_START = '<!-- modmind:skill-routing:start -->'
const AGENT_BLOCK_END = '<!-- modmind:skill-routing:end -->'

async function syncAgentInstructions(targetRoot: string): Promise<void> {
  const names: string[] = []
  for (const entry of await fs.readdir(targetRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && await fs.stat(path.join(targetRoot, entry.name, 'SKILL.md')).then(stat => stat.isFile()).catch(() => false)) names.push(entry.name)
  }
  const target = path.join(path.dirname(targetRoot), 'AGENTS.md')
  const stat = await fs.lstat(target).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error })
  if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error('ModMind AGENTS.md 必须是普通文件')
  const current = stat ? await fs.readFile(target, 'utf8') : ''
  const start = current.indexOf(AGENT_BLOCK_START), end = current.indexOf(AGENT_BLOCK_END)
  if ((start < 0) !== (end < 0) || start >= 0 && (end < start || current.indexOf(AGENT_BLOCK_START, start + 1) >= 0 || current.indexOf(AGENT_BLOCK_END, end + 1) >= 0)) {
    throw new Error('ModMind AGENTS.md 的托管区块标记不完整，请保留用户指令并修复区块标记后重试')
  }
  const block = [AGENT_BLOCK_START, workbenchAgentInstructions(targetRoot, names).trimEnd(), AGENT_BLOCK_END].join('\n')
  const desired = start >= 0 ? current.slice(0, start) + block + current.slice(end + AGENT_BLOCK_END.length)
    : current + (current ? current.endsWith('\n') ? '\n' : '\n\n' : '') + block + '\n'
  if (desired !== current) await fs.writeFile(target, desired, 'utf8')
}

/** Only prune known bundled workflows; never remove user-authored skills. */
export async function syncWorkbenchSkills(sourceDirectory: string, targetRoot: string, names?: readonly string[], additionalSources: readonly string[] = []): Promise<void> {
  await fs.mkdir(targetRoot, { recursive: true })
  const known = new Set<string>(WORKBENCH_SKILL_ROUTES.map(([name]) => name))
  const ownershipFile = path.join(path.dirname(targetRoot), `.${path.basename(targetRoot)}-modmind-skills.json`)
  const previous: unknown = await fs.readFile(ownershipFile, 'utf8').then(JSON.parse).catch(() => [])
  if (Array.isArray(previous)) for (const name of previous) if (typeof name === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(name)) known.add(name)
  if (names) {
    for (const name of known) {
      if (!names.includes(name)) await fs.rm(path.join(targetRoot, name), { recursive: true, force: true })
    }
  }
  for (const entry of await fs.readdir(sourceDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || names && known.has(entry.name) && !names.includes(entry.name)) continue
    await fs.cp(path.join(sourceDirectory, entry.name), path.join(targetRoot, entry.name), { recursive: true, force: true })
  }
  for (const source of additionalSources) for (const entry of await fs.readdir(source, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[a-z][a-z0-9-]{0,63}$/.test(entry.name) || names && !names.includes(entry.name)) continue
    await fs.cp(path.join(source, entry.name), path.join(targetRoot, entry.name), { recursive: true, force: true })
    known.add(entry.name)
  }
  await fs.writeFile(ownershipFile, JSON.stringify([...known]), 'utf8')
  await syncAgentInstructions(targetRoot)
}

export async function readInspirationSkill(reference: string, allowed: readonly string[], roots: string[], startLine?: unknown, lineCount?: unknown) {
  const parts = /^skill:([a-z][a-z0-9-]{0,63})\/(.+)$/.exec(reference)
  if (!parts || !allowed.includes(parts[1])) throw new Error('请选择本灵感台列出的 skill')
  const [, name, resource] = parts
  for (const root of roots) {
    const directory = path.join(root, name)
    const entry = await fs.lstat(directory).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
    })
    if (!entry?.isDirectory() || entry.isSymbolicLink()) continue
    const result = await readProjectTextFile({ path: directory }, resource, startLine, lineCount)
    return { ...result, path: reference }
  }
  throw new Error('当前工作台尚未安装此 skill')
}
