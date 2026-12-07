import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream, promises as fs } from 'node:fs'
import path from 'node:path'
import type { ConversationDocument, ProjectInfo } from '../shared/types'
import { findCodexRollout } from './codexSessionRecovery'

function inside(root: string, file: string): boolean {
  const relative = path.relative(root, file)
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep)
}

async function checkedPath(root: string, file: string): Promise<void> {
  if (!inside(root, file)) throw new Error('迁移路径超出项目目录')
  const relative = path.relative(root, file)
  let current = root
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    const stat = await fs.lstat(current).catch(error => { if (error.code !== 'ENOENT') throw error })
    if (stat?.isSymbolicLink()) throw new Error('迁移路径包含符号链接：' + part)
  }
}

async function digest(file: string, bytes: number): Promise<string> {
  const hash = createHash('sha256')
  if (bytes) for await (const chunk of createReadStream(file, { start: 0, end: bytes - 1 })) hash.update(chunk)
  return hash.digest('hex')
}

// An older rollout at the destination can be a prefix when moving a chat back.
async function copyEntry(source: string, target: string, rollout = false): Promise<void> {
  const stat = await fs.lstat(source)
  const prior = await fs.lstat(target).catch(error => { if (error.code !== 'ENOENT') throw error })
  if (stat.isSymbolicLink() || prior?.isSymbolicLink()) throw new Error('附件或会话目录包含符号链接')
  if (stat.isDirectory() && (!prior || prior.isDirectory())) {
    const entries = await fs.readdir(source)
    if (prior) {
      const existing = new Set(await fs.readdir(target))
      if (existing.size !== entries.length || entries.some(name => !existing.has(name))) throw new Error('目标项目已有不同内容的同名附件文件夹')
      for (const name of entries) await copyEntry(path.join(source, name), path.join(target, name))
    } else {
      const temporary = await fs.mkdtemp(target + '.tmp-')
      try {
        for (const name of entries) await copyEntry(path.join(source, name), path.join(temporary, name))
        await fs.rename(temporary, target)
      } finally { await fs.rm(temporary, { recursive: true, force: true }) }
    }
    return
  }
  if (!stat.isFile()) throw new Error('无法迁移此类型的附件')
  if (prior) {
    if (!prior.isFile() || prior.size > stat.size || (!rollout && prior.size !== stat.size)
      || await digest(source, prior.size) !== await digest(target, prior.size)) throw new Error('目标项目已有不同内容的同名文件：' + path.basename(target))
    if (prior.size === stat.size) return
  }
  const temporary = target + '.' + randomUUID() + '.tmp'
  try {
    await fs.copyFile(source, temporary)
    if (prior) await fs.rename(temporary, target)
    else await fs.link(temporary, target).catch(async error => {
      if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code)) throw error
      await fs.copyFile(temporary, target, constants.COPYFILE_EXCL)
    })
  } finally { await fs.rm(temporary, { force: true }) }
}

export async function copyConversationAttachments(source: string, target: string, doc: ConversationDocument): Promise<void> {
  const names = new Set<string>()
  function inspect(value: unknown): void {
    if (!value || typeof value !== 'object') return
    const row = value as { attachments?: Array<{path?: string}>; content?: string; prompt?: string; replay?: unknown }
    if (row.replay) inspect(row.replay)
    for (const item of Array.isArray(row.attachments) ? row.attachments : []) {
      const match = typeof item?.path === 'string' && /^\.modmind[/\\]attachments[/\\]([a-f0-9]{8}-[\w.-]+)$/i.exec(item.path)
      if (match) names.add(match[1])
    }
    // Older user records include the importer's attachment list in their prompt.
    for (const text of [row.prompt, row.content]) if (typeof text === 'string') {
      for (const match of text.matchAll(/^- \.modmind[/\\]attachments[/\\]([a-f0-9]{8}-[\w.-]+)(?= \(|（日志)/gim)) names.add(match[1])
    }
  }
  for (const row of [...doc.view.timeline ?? [], ...doc.view.messages ?? []]) {
    const user = row as { kind?: string; role?: string } | null
    if (user?.kind === 'user' || user?.role === 'user') inspect(row)
  }
  for (const event of doc.events) if (event.kind === 'user') inspect(event.payload)
  for (const name of names) {
    const relative = path.join('.modmind', 'attachments', name)
    const from = path.join(source, relative), to = path.join(target, relative)
    await checkedPath(source, from); await checkedPath(target, to)
    await fs.mkdir(path.dirname(to), { recursive: true })
    await copyEntry(from, to)
  }
}

export async function copyConversationRollout(source: ProjectInfo, target: ProjectInfo, sessionId: string, oldHome: string, newHome: string): Promise<void> {
  const managed = path.join(source.path, source.toolDataDirectory ?? '.modmind', 'external-agents', 'codex-homes')
  if (!inside(managed, oldHome)) throw new Error('原对话的 Codex 存储位置不属于这个项目')
  await checkedPath(source.path, oldHome)
  const file = await findCodexRollout(source, sessionId, oldHome)
  if (!file || !inside(managed, file)) throw new Error('未找到这条对话的原始 Codex 记录')
  const relative = path.relative(managed, file).split(path.sep)
  const sessions = relative.lastIndexOf('sessions')
  if (sessions < 0) throw new Error('Codex 会话记录位置无效')
  const dest = path.join(newHome, ...relative.slice(sessions))
  await checkedPath(source.path, file); await checkedPath(target.path, dest)
  await fs.mkdir(path.dirname(dest), { recursive: true })
  await copyEntry(file, dest, true)
}
