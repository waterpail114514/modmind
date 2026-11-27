import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { parser } from '@lezer/java'
import type { SyntaxNode } from '@lezer/common'
import type { ProjectInfo } from '../../../../src/shared/types'
import type { ProjectSourceItem } from '../../../../src/shared/itemEditor'
import { assertContentTarget } from '../../../../src/main/contentInstallTransaction'
import { itemEditorPaths } from './itemEditorGenerator'

interface Registration { id: string; namespaceOwner?: string; kind: 'item' | 'block'; stack?: { from: number; to: number; size: number; method: string } }
const idPattern = /^[a-z0-9_]{1,64}$/

// Only offer a stack edit for the plain Minecraft Item constructor with literal settings.
function plainStack(text: string, offset: number): Registration['stack'] {
  const simple = /^new\s+Item\s*\(\s*new\s+Item\.(Properties|Settings)\s*\(\s*\)(?:\s*\.\s*(stacksTo|maxCount)\s*\(\s*(\d+)\s*\))?\s*\)$/.exec(text)
  if (!simple) return
  const method = simple[1] === 'Settings' ? 'maxCount' : 'stacksTo'
  if (simple[3] && simple[2] !== method) return
  if (simple[3]) {
    const from = offset + text.lastIndexOf(simple[3])
    return { from, to: from + simple[3].length, size: Number(simple[3]), method }
  }
  const from = offset + text.indexOf(')', text.indexOf(simple[1])) + 1
  return { from, to: from, size: 64, method }
}

export function javaRegistrations(source: string, namespace: string): Registration[] {
  const found: Registration[] = []
  const text = (node: SyntaxNode): string => source.slice(node.from, node.to)
  parser.parse(source).iterate({ enter(ref) {
    if (ref.name !== 'MethodInvocation') return
    const node = ref.node, method = node.getChild('MethodName'), list = node.getChild('ArgumentList')
    if (!method || !list || !/^(?:register|registerItem|registerBlock)$/.test(text(method))) return
    const args: SyntaxNode[] = []
    for (let arg = list.firstChild; arg; arg = arg.nextSibling) {
      if (!['(', ')', ',', 'BlockComment', 'LineComment'].includes(arg.name)) args.push(arg)
    }
    if (args.length < 2) return
    const direct = args.length === 3 && /^(?:BuiltInRegistries|Registries|Registry)\.(?:ITEM|BLOCK)$/.test(text(args[0]))
    const receiver = node.firstChild === method ? '' : text(node.firstChild!)
    const hint = direct ? text(args[0]) : text(method) === 'register' ? receiver : text(method)
    const value = args[direct ? 2 : 1]
    const valueText = text(value)
    if (!direct && text(method) === 'register' && receiver !== 'register' && !/(?:item|block)s?$/i.test(receiver)) return
    const kind = /block/i.test(hint) ? 'block' : /item/i.test(hint) || /\bnew\s+\w*Item\s*\(/.test(valueText) ? 'item' : /\bnew\s+\w*Block\s*\(/.test(valueText) ? 'block' : undefined
    if (!kind) return
    const key = text(args[direct ? 1 : 0])
    let id: string | undefined
    let namespaceOwner: string | undefined
    const literal = /^"([a-z0-9_.:-]+)"$/.exec(key)
    if (literal) {
      const parts = literal[1].split(':')
      if (parts.length === 1 && !direct) id = parts[0]
      else if (parts.length === 2 && parts[0] === namespace) id = parts[1]
    } else {
      const keyCall = /^(?:new\s+(?:ResourceLocation|Identifier)|(?:ResourceLocation|Identifier)\.(?:fromNamespaceAndPath|of))\(\s*("[a-z0-9_]+"|(?:\w+\.)?(?:MOD_ID|MODID))\s*,\s*"([a-z0-9_]+)"\s*\)$/.exec(key)
      if (keyCall && !keyCall[1].startsWith('"')) {
        const parts = keyCall[1].split('.')
        let owner: SyntaxNode | null = node
        while (owner && owner.name !== 'ClassDeclaration') owner = owner.parent
        const className = owner?.getChild('Definition')
        namespaceOwner = parts.length === 2 ? keyCall[1] : (className ? text(className) : '') + '.' + keyCall[1]
      }
      if (keyCall && (!keyCall[1].startsWith('"') || keyCall[1] === JSON.stringify(namespace))) id = keyCall[2]
    }
    if (!id || !idPattern.test(id)) return
    const supplier = /^\(\s*\)\s*->\s*/.exec(valueText)
    const start = supplier?.[0].length ?? 0
    found.push({ id, kind, namespaceOwner, stack: kind === 'item' ? plainStack(valueText.slice(start), value.from + start) : undefined })
  } })
  return found
}

export async function readItemLanguages(project: ProjectInfo) {
  const assets = itemEditorPaths(project).assets
  const read = async (locale: string): Promise<Record<string, unknown>> => {
    const file = path.join(project.path, assets, 'lang', locale + '.json')
    await assertContentTarget(project.path, file)
    const raw = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return '{}'
      throw error
    })
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(locale + ' 语言文件格式无效')
    return value
  }
  const [zh_cn, en_us] = await Promise.all([read('zh_cn'), read('en_us')])
  return { zh_cn, en_us }
}

export function sourceBaseline(java: string, chinese: unknown, english: unknown): string {
  return createHash('sha256').update(java).update(JSON.stringify([chinese, english])).digest('hex')
}

// Key by bytes so an external editor replacing a file with the same size/mtime still invalidates it.
const parsedFiles = new Map<string, Registration[]>()
function indexedRegistrations(source: string, namespace: string): Registration[] {
  const key = namespace + ':' + createHash('sha256').update(source).digest('hex')
  const cached = parsedFiles.get(key)
  if (cached) return cached
  const entries = javaRegistrations(source, namespace)
  if (entries.length < 512) {
    parsedFiles.set(key, entries)
    if (parsedFiles.size > 160) parsedFiles.delete(parsedFiles.keys().next().value!)
  }
  return entries
}

export async function discoverSourceItems(project: ProjectInfo): Promise<{ sourceItems: ProjectSourceItem[]; sourceWarning?: string }> {
  const dir = 'src/main/java', generated = itemEditorPaths(project).java
  const pending = [dir], result = new Map<string, ProjectSourceItem>()
  const constants = new Map<string, string | null>()
  const candidates: Array<{ row: ProjectSourceItem; namespaceOwner?: string }> = []
  let files = 0, bytes = 0, directories = 0, incomplete = false
  const warnings: string[] = []
  const langs = await readItemLanguages(project).catch(() => {
    warnings.push('语言文件读取失败，源码条目暂用注册 ID 显示。')
    return { zh_cn: {} as Record<string, unknown>, en_us: {} as Record<string, unknown> }
  })
  while (pending.length && files < 800 && bytes < 16 * 1024 * 1024 && directories++ < 1200) {
    const relative = pending.pop()!
    const folder = path.join(project.path, relative)
    await assertContentTarget(project.path, folder)
    const entries = await fs.readdir(folder, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of entries) {
      const file = relative + '/' + entry.name
      if (entry.isDirectory()) { pending.push(file); continue }
      if (!entry.isFile() || !file.endsWith('.java') || file === generated) continue
      if (++files > 800 || bytes >= 16 * 1024 * 1024) { incomplete = true; break }
      const target = path.join(project.path, file)
      const stat = await fs.lstat(target)
      if (stat.nlink !== 1 || stat.size > 512 * 1024) { incomplete = true; continue }
      await assertContentTarget(project.path, target)
      const java = await fs.readFile(target, 'utf8')
      bytes += stat.size
      if (java.includes('String') && /\b(?:MOD_ID|MODID)\b/.test(java)) {
        parser.parse(java).iterate({ enter(ref) {
          if (ref.name !== 'VariableDeclarator' || ref.node.parent?.name !== 'FieldDeclaration') return
          const variable = ref.node.getChild('Definition'), literal = ref.node.getChild('StringLiteral')
          const owner = ref.node.parent.parent?.parent?.getChild('Definition')
          if (!variable || !literal || !owner) return
          const name = java.slice(variable.from, variable.to)
          if (name !== 'MOD_ID' && name !== 'MODID') return
          const key = java.slice(owner.from, owner.to) + '.' + name
          const value = java.slice(literal.from + 1, literal.to - 1)
          constants.set(key, constants.has(key) && constants.get(key) !== value ? null : value)
        } })
      }
      if (!java.includes('register')) continue
      for (const item of indexedRegistrations(java, project.namespace)) {
        const key = [item.kind, project.namespace, item.id].join('.')
        const cn = langs.zh_cn[key], en = langs.en_us[key]
        const row = { id: item.id, path: file, kind: item.kind, name: typeof cn === 'string' ? cn : item.id,
          englishName: typeof en === 'string' ? en : item.id, baseline: sourceBaseline(java, cn, en), stackSize: item.stack?.size }
        candidates.push({ row, namespaceOwner: item.namespaceOwner })
      }
    }
  }
  for (const { row, namespaceOwner } of candidates) {
    if (namespaceOwner && constants.get(namespaceOwner) !== project.namespace) continue
    // A BlockItem with the same id is the inventory form of the block.
    const previous = result.get(row.id)
    if (!previous || (previous.kind === 'item' && row.kind === 'block')) result.set(row.id, row)
  }
  if (incomplete || pending.length) warnings.push('源码较多，已显示本次扫描识别的注册项。')
  return { sourceItems: [...result.values()].sort((a, b) => a.id.localeCompare(b.id)),
    ...(warnings.length ? { sourceWarning: warnings.join(' ') } : {}) }
}
