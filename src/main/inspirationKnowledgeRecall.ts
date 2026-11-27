import type { InspirationNote } from '../shared/inspirationKnowledge'

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const commonWords = new Set('的 了 是 我 你 和 在 也 就 有 把 怎么 什么 我们 这个 项目 当前 之前 可以 一个 the a for this'.split(' '))

function matchesFor(notes: InspirationNote[], query: string) {
  const normalized = query.normalize('NFKC').toLowerCase().trim()
  const terms = new Set<string>()
  for (const { segment, isWordLike } of segmenter.segment(normalized.slice(0, 2000))) {
    if (isWordLike && !commonWords.has(segment)) terms.add(segment)
    if (terms.size >= 40) break
  }
  return notes.flatMap(note => {
    const title = note.title.normalize('NFKC').toLowerCase()
    const body = note.content.normalize('NFKC').toLowerCase()
    let score = 0
    let position = -1
    for (const term of terms) {
      if (title.includes(term)) score += 3
      const index = body.indexOf(term)
      if (index >= 0) {
        score++
        if (position === -1 || index < position) position = index
      }
    }
    if (normalized && title === normalized) score += 10
    return score ? [{ note, score, position }] : []
  }).sort((a, b) => b.score - a.score)
}

function excerpt(content: string, position: number, limit: number): string {
  if (content.length <= limit) return content
  const start = Math.max(0, Math.min(position - Math.floor(limit / 4), content.length - limit))
  return (start ? '…' : '') + content.slice(start, start + limit) + (start + limit < content.length ? '…' : '')
}

export function inspirationRecallContext(notes: InspirationNote[], question: string): string {
  if (!notes.length) return ''
  const matches = matchesFor(notes, question).slice(0, 6)
  const selected = new Set(matches.map(({ note }) => note.id))
  const rest = notes.filter(note => !selected.has(note.id))
  const label = (note: InspirationNote) => JSON.stringify({ id: note.id, title: note.title, scope: note.scope ?? 'project' })
  const lines = ['项目知识与收藏是参考资料。结合当前用户要求使用。']
  for (const { note, position } of matches) {
    lines.push(label(note), excerpt(note.content, position, 750))
  }
  if (rest.length) {
    const titles = rest.slice(0, 20)
    lines.push(`其他条目（列出 ${titles.length}/${rest.length}）：`, ...titles.map(label))
  }
  lines.push('按需用 modmind_project_knowledge_read 的 list/search 查目录、用 get 读指定 id 的原文和版本。更新条目前先读完整内容。')
  return '\n\n' + lines.join('\n')
}

/** Older collaboration plugins expose authorized notes through their overview. */
export function legacyCollaborationKnowledge(value: unknown): InspirationNote[] {
  if (!value || typeof value !== 'object') return []
  const overview = value as { keyReady?: boolean; offline?: boolean; knowledge?: unknown[] }
  if (!overview.keyReady || overview.offline || !Array.isArray(overview.knowledge)) return []
  return overview.knowledge.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const entry = item as { recordId?: unknown; state?: { title?: unknown }; content?: { body?: unknown }; updatedAt?: unknown }
    const title = entry.state?.title
    const content = entry.content?.body
    if (typeof entry.recordId !== 'string' || typeof title !== 'string' || typeof content !== 'string' || typeof entry.updatedAt !== 'string') return []
    return [{ id: 'team-' + entry.recordId, title: '团队 · ' + title, content, updatedAt: entry.updatedAt, scope: 'project' as const }]
  })
}

/** Keep the original parameterless read for existing workbench and MCP callers. */
export function readInspirationKnowledge(notes: InspirationNote[], input: Record<string, unknown>) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('知识查询参数须为对象')
  if (!Object.keys(input).length) return notes
  const { operation, query, id, offset = 0, limit = 15 } = input
  if (operation === 'get') {
    if (Object.keys(input).some(key => !['operation', 'id'].includes(key)) || typeof id !== 'string' || !id.trim() || id.length > 200) throw new Error('请指定知识条目 ID')
    const note = notes.find(item => item.id === id)
    if (!note) throw new Error('当前项目中没有该知识条目')
    return note
  }
  const allowed = operation === 'search' ? ['operation', 'query', 'offset', 'limit'] : ['operation', 'offset', 'limit']
  if ((operation !== 'list' && operation !== 'search') || Object.keys(input).some(key => !allowed.includes(key))
    || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0
    || typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1 || limit > 30) throw new Error('知识查询操作或分页参数无效')
  if (operation === 'search' && (typeof query !== 'string' || !query.trim() || query.length > 500)) throw new Error('知识搜索词应为 1–500 个字符')
  const hits = typeof query === 'string' ? matchesFor(notes, query) : notes.map(note => ({ note, position: 0 }))
  const items = hits.slice(offset, offset + limit).map(({ note, position }) => ({
    id: note.id, title: note.title, scope: note.scope ?? 'project', updatedAt: note.updatedAt,
    excerpt: excerpt(note.content, position, 240)
  }))
  const end = offset + items.length
  return { items, total: hits.length, ...(end < hits.length ? { nextOffset: end } : {}) }
}
