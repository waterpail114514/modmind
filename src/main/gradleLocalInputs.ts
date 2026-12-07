// Read literal file collections without evaluating project-supplied Gradle code.
type Group = { open: string; items: Token[] }
type Token = string | Group
export type GradleInput = { kind: 'file' | 'directory'; path: string }
  | { kind: 'tree'; path: string; include: string[]; exclude: string[] }
  | { kind: 'unverified'; path: string }

const lexemes = /\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\r\n]*|"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w$]+|[^\s]/g
const isComment = (text: string) => text.startsWith('//') || text.startsWith('/*')

function groupTokens(source: string): Token[] {
  const root: Group = { open: '', items: [] }
  const stack = [root]
  for (const [text] of source.matchAll(lexemes)) {
    if (isComment(text)) continue
    const parent = stack[stack.length - 1]
    if (['(', '[', '{'].includes(text)) {
      const group: Group = { open: text, items: [] }
      parent.items.push(group)
      stack.push(group)
    } else if ([')', ']', '}'].includes(text) && stack.length > 1) stack.pop()
    else parent.items.push(text)
  }
  return root.items
}

function literal(token: Token): string | undefined {
  if (typeof token !== 'string' || !/^(['"])/.test(token)) return undefined
  const width = token.startsWith('"""') || token.startsWith("'''") ? 3 : 1
  return token.slice(width, -width).replace(/\\(['"\\])/g, '$1')
}

function isGroup(token: Token | undefined, open: string): token is Group {
  return typeof token === 'object' && token.open === open
}

// Gradle PatternFilterable uses Ant wildcards. Shell glob features such as
// brackets and braces are ordinary characters in Gradle file names.
export function gradlePathPattern(pattern: string): RegExp {
  const parts = pattern.replaceAll('\\', '/').replace(/\/$/, '/**').split('/')
  const expression = parts.map((part, index) => {
    const last = index === parts.length - 1
    if (part === '**') return last ? '.*' : '(?:[^/]+/)*'
    const segment = part.replace(/[.*+?^\${}()|[\]\\]/g, char => {
      if (char === '*') return '[^/]*'
      if (char === '?') return '[^/]'
      return '\\' + char
    })
    return last ? segment : segment + '/'
  }).join('')
  return new RegExp('^' + expression + '$', 'u')
}

export function gradleProjectDirectories(source: string): string[] {
  const tokens = groupTokens(source), projects: string[] = [], builds: string[] = []
  const directories = new Map<string, string>()
  function argumentsAt(items: Token[], index: number): string[] {
    const args = items[index + 1]
    const list = isGroup(args, '(') ? args.items : items
    const names: string[] = []
    for (let j = list === items ? index + 1 : 0; j < list.length; j += 2) {
      const name = literal(list[j])
      if (!name) break
      names.push(name)
      if (list[j + 1] !== ',') break
    }
    return names
  }
  for (let i = 0; i < tokens.length; i++) {
    const args = tokens[i + 1]
    if (tokens[i] === 'include') projects.push(...argumentsAt(tokens, i))
    if (tokens[i] === 'includeBuild') builds.push(...argumentsAt(tokens, i))
    if (tokens[i] === 'includeFlat') builds.push(...argumentsAt(tokens, i).map(name => '../' + name))
    if (tokens[i] === 'pluginManagement' && isGroup(args, '{')) {
      args.items.forEach((token, j) => { if (token === 'includeBuild') builds.push(...argumentsAt(args.items, j)) })
    }
    const file = tokens[i + 6]
    if (tokens[i] === 'project' && isGroup(args, '(') && tokens[i + 2] === '.' && tokens[i + 3] === 'projectDir'
      && tokens[i + 4] === '=' && tokens[i + 5] === 'file' && isGroup(file, '(')) {
      const name = literal(args.items[0]), directory = literal(file.items[0])
      if (name && directory) directories.set(name.replace(/^:/, ''), directory)
    }
  }
  return builds.concat(projects.map(name => name.replace(/^:/, '')).map(name => directories.get(name) ?? name.replaceAll(':', '/')))
}

function fileTree(args: Token[], body?: Group): GradleInput {
  let directory: string | undefined
  const include: string[] = [], exclude: string[] = []
  const tokens = [...args, ...(body?.items ?? [])]
  let i = 0
  if (literal(tokens[0]) !== undefined) directory = literal(tokens[i++])
  while (i < tokens.length) {
    const key = tokens[i++]
    if (key === ',' || key === ';') continue
    if (tokens[i] === ':' || tokens[i] === '=') i++
    if (key === 'dir') {
      directory = literal(tokens[i++])
      continue
    }
    const patterns = key === 'include' || key === 'includes' ? include : key === 'exclude' || key === 'excludes' ? exclude : undefined
    const arg = tokens[i++]
    if (!patterns || !arg) return { kind: 'unverified', path: directory ?? 'fileTree' }
    const values = typeof arg === 'object' ? [...arg.items] : [arg]
    while (tokens[i] === ',' && literal(tokens[i + 1]) !== undefined) { values.push(tokens[i + 1]); i += 2 }
    for (const value of values) {
      if (value === ',') continue
      const pattern = literal(value)
      if (!pattern || pattern.includes('$')) return { kind: 'unverified', path: directory ?? 'fileTree' }
      patterns.push(pattern)
    }
  }
  return directory && !directory.includes('$') ? { kind: 'tree', path: directory, include, exclude }
    : { kind: 'unverified', path: directory ?? 'fileTree' }
}

export function gradleLocalInputs(source: string): GradleInput[] {
  const result: GradleInput[] = []
  function visit(tokens: Token[], dependencies: boolean, files = false): void {
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i], next = tokens[i + 1]
      if (token === 'fileTree' && (files || dependencies) && isGroup(next, '(')) {
        const body = tokens[i + 2]
        i += isGroup(body, '{') ? 2 : 1
        let tree = fileTree(next.items, isGroup(body, '{') ? body : undefined)
        if (tokens[i + 1] === '.' && tokens[i + 2] === 'matching') {
          const filter = tokens[i + 3]
          // A second include group intersects with the first. Only combine
          // simple unfiltered trees with a literal matching block.
          tree = tree.kind === 'tree' && !tree.include.length && !tree.exclude.length && isGroup(filter, '{')
            ? fileTree(next.items, filter) : { kind: 'unverified', path: tree.path }
          i += 3
        }
        result.push(tree)
      } else if (token === 'files' && isGroup(next, '(')) {
        visit(next.items, dependencies, true)
        i++
      } else if (files && token === 'file' && isGroup(next, '(') && next.items.length === 1) {
        visit(next.items, dependencies, true)
        i++
      } else if (files && isGroup(token, '[')) {
        visit(token.items, dependencies, true)
      } else if (isGroup(token, '{') || isGroup(token, '(')) {
        visit(token.items, dependencies || tokens[i - 1] === 'dependencies')
      } else if (files && (i === 0 || tokens[i - 1] === ',') && (i + 1 === tokens.length || next === ',')) {
        const name = literal(token)
        if (name !== undefined) result.push({ kind: name.includes('$') ? 'unverified' : 'file', path: name })
      }
    }
  }
  visit(groupTokens(source), false)
  return result
}
