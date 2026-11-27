import type { JavaLoaderKind } from '../shared/types'
import { parse as parseToml } from 'smol-toml'
import { XMLParser } from 'fast-xml-parser'

export interface ExistingProjectTextFile { path: string; content: string }

export function isMinecraftVersion(value: string): boolean {
  return /^(?:(?:1|2[6-9]|[3-9]\d)\.\d{1,2}(?:\.\d{1,2})?(?:-(?:pre|rc)\d+)?|\d{2}w\d{2}[a-z])$/.test(value)
}
export function extractMinecraftVersion(value: string): string | null {
  const labelled = value.match(/\bMinecraft\s+([^\s,;]+)/i)?.[1]
  return labelled && isMinecraftVersion(labelled) ? labelled : isMinecraftVersion(value.trim()) ? value.trim() : null
}
const keyOf = (value: string): string => value.replace(/[_.-]/g, '').toLowerCase()
const mcKeys = new Set(['minecraft', 'minecraftversion', 'mcversion'])
const normalized = (values: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(values).map(([key, value]) => [keyOf(key), value]))
const strings = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(strings) : typeof value === 'string' ? [value] : []

/** Java properties: preserve literal # in values; support ':' and continuations. */
export function parseGradleProperties(content: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of content.replace(/\\\r?\n[ \t]*/g, '').split(/\r?\n/)) {
    if (/^\s*[#!]/.test(line)) continue
    const match = line.match(/^\s*([\w.-]+)\s*(?:=|:|\s)\s*(.*?)\s*$/)
    if (match) result[match[1]] = match[2].replace(/\\([:= #!\\])/g, '$1')
  }
  return result
}
function withoutComments(script: string): string {
  return script.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, (all, quoted) => quoted ?? all.replace(/[^\r\n]/g, ' '))
}
function propertyValues(files: ExistingProjectTextFile[]): Record<string, string> {
  return Object.assign({}, ...files.filter(file => /(?:^|\/)(?:gradle|build|version)\.properties$/i.test(file.path)).sort((a, b) => a.path.length - b.path.length).map(file => parseGradleProperties(file.content)))
}
function resolve(value: string, props: Record<string, string>): string {
  let next = value
  for (let pass = 0; pass < 5; pass++) {
    const old = next
    next = next.replace(/\$\{(?:project\.|rootProject\.|properties\.)?([\w.-]+)\}|\$(?:project\.)?([\w]+)/g, (all, a, b) => props[a ?? b] ?? all)
    if (old === next) break
  }
  return next
}
function toml(content: string): Record<string, any> {
  try { return parseToml(content) } catch { return {} }
}
function exactConstraint(value: string): string | undefined {
  const clean = value.trim().replace(/^=\s*/, '').replace(/^\[([^,\[\]]+)\]$/, '$1')
  return isMinecraftVersion(clean) ? clean : undefined
}

/** Build targets only: never turn a compatibility range endpoint into a target. */
export function inferMinecraftVersions(contents: ExistingProjectTextFile[]): string[] {
  const declared = new Set<string>(), compatible = new Set<string>()
  const add = (value: unknown, target = declared): void => {
    for (const text of strings(value)) { const version = exactConstraint(text); if (version) target.add(version) }
  }
  for (const { path, content } of contents) {
    const directory = path.replace(/[^/]+$/, '')
    const ancestors = contents.filter(entry => {
      const parent = entry.path.replace(/[^/]+$/, '')
      return !parent || directory.startsWith(parent)
    })
    const props = propertyValues(ancestors)
    if (/(?:^|\/)(?:gradle|build|version)\.properties$/i.test(path)) {
      for (const [key, value] of Object.entries(parseGradleProperties(content))) if (mcKeys.has(keyOf(key))) add(resolve(value, props))
    } else if (/fabric\.mod\.json$/i.test(path)) {
      try { add(JSON.parse(content).depends?.minecraft, compatible) } catch { /* leave unproven */ }
    } else if (/quilt\.mod\.json$/i.test(path)) {
      try {
        const depends = JSON.parse(content).quilt_loader?.depends
        if (Array.isArray(depends)) depends.filter(entry => entry?.id === 'minecraft').forEach(entry => add(entry.versions, compatible))
      } catch { /* leave unproven */ }
    } else if (/(?:^|\/)(?:neoforge\.)?mods\.toml$/i.test(path)) {
      const dependencies = toml(content).dependencies
      if (dependencies && typeof dependencies === 'object') Object.values(dependencies).forEach(entries => {
        if (Array.isArray(entries)) entries.forEach(entry => { if (entry?.modId === 'minecraft') add(entry.versionRange, compatible) })
      })
    } else if (/mcmod\.info$/i.test(path)) {
      try { const info = JSON.parse(content); (Array.isArray(info) ? info : info.modList ?? []).forEach((entry: any) => add(resolve(entry.mcversion ?? '', props), compatible)) } catch { /* incomplete template */ }
    } else if (/(?:^|\/)(?:build|stonecutter|settings)\.gradle(?:\.kts)?$/i.test(path)) {
      const script = withoutComments(content)
      for (const match of script.matchAll(/\b(minecraft_version|minecraftVersion|mc_version|mcVersion)\s*(?:=|\(|\.set\()\s*["']([^"']+)["']/g)) add(resolve(match[2], props))
      for (const match of script.matchAll(/["'](?:com\.mojang:minecraft|net\.minecraftforge:forge):([^"']+)["']/g)) {
        const coordinate = resolve(match[1], props)
        add(coordinate.match(/^(.+?)-(?:\d+\.){2,}/)?.[1] ?? coordinate)
      }
      // ForgeGradle 1/2 uses minecraft { version = "1.12.2-14.23.5.2860" }.
      for (const block of script.matchAll(/\bminecraft\s*\{([^{}]*)\}/g)) {
        const value = block[1].match(/\bversion\s*(?:=|\(|\s)\s*["']([^"']+)["']/)?.[1]
        if (value) add(resolve(value, props).replace(/-(?:\d+\.){2,}.*$/, ''))
      }
      if (/stonecutter/.test(script) || /stonecutter\.gradle/.test(path)) for (const call of script.matchAll(/\b(?:vers|versions|v)\s*\(([^)]*)\)/g)) {
        for (const literal of call[1].matchAll(/["']([^"']+)["']/g)) add(literal[1].replace(/-(?:fabric|forge|neoforge|quilt)$/, ''))
      }
    } else if (/(?:^|\/)stonecutter\.properties\.toml$/i.test(path)) {
      for (const [key, value] of Object.entries(toml(content))) {
        if (mcKeys.has(keyOf(key))) add(value)
        if (value && typeof value === 'object') for (const [field, version] of Object.entries(value)) if (/(?:^|\.)(?:minecraft_version|minecraft_version_range|mc_version)$/.test(field)) add(version)
      }
    } else if (/(?:^|\/)libs\.versions\.toml$/i.test(path)) {
      const catalog = toml(content), versions = catalog.versions ?? {}
      for (const [key, value] of Object.entries(versions)) if (mcKeys.has(keyOf(key))) add(typeof value === 'object' && value ? (value as any).strictly ?? (value as any).require : value)
      for (const library of Object.values(catalog.libraries ?? {}) as any[]) if (library?.module === 'com.mojang:minecraft') add(typeof library.version === 'string' ? library.version : versions[library.version?.ref])
    } else if (/(?:^|\/)pom\.xml$/i.test(path)) {
      try {
        const project = new XMLParser({ ignoreAttributes: false, parseTagValue: false }).parse(content).project ?? {}, values = { ...props, ...project.properties }
        for (const [key, value] of Object.entries(project.properties ?? {})) if (mcKeys.has(keyOf(key))) add(resolve(String(value), values))
        const dependencies = project.dependencies?.dependency
        for (const entry of Array.isArray(dependencies) ? dependencies : dependencies ? [dependencies] : []) if ((entry.groupId === 'net.minecraftforge' && entry.artifactId === 'forge') || (entry.groupId === 'com.mojang' && entry.artifactId === 'minecraft')) add(resolve(String(entry.version ?? ''), values).replace(/-(?:\d+\.){2,}.*$/, ''))
      } catch { /* incomplete Maven file */ }
    } else if (/(?:^|\/)\.build-target-props\.json$/i.test(path)) {
      try { add(JSON.parse(content).minecraft_version) } catch { /* leave unproven */ }
    }
  }
  return [...(declared.size ? declared : compatible)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
}

export function inferGradleLoaders(contents: ExistingProjectTextFile[], descriptor?: string): JavaLoaderKind[] {
  const found = new Set<JavaLoaderKind>()
  const scripts = contents.filter(entry => /\.(?:gradle|gradle\.kts)$/.test(entry.path)).map(entry => withoutComments(entry.content)).join('\n')
  const props = normalized(propertyValues(contents))
  const neo = /net\.neoforged\.(?:moddev(?!\.legacyforge)|gradle\.userdev)/.test(scripts) || props.neoversion || props.neoforgeversion
  const legacy = /net\.neoforged\.moddev\.legacyforge|\blegacyForge\s*\{/.test(scripts)
  const paths = [...contents.map(entry => entry.path), ...(descriptor ? [descriptor] : [])]
  for (const entry of contents.filter(entry => /stonecutter\.properties\.toml$/.test(entry.path))) for (const key of Object.keys(toml(entry.content))) {
    const loader = key.match(/^(fabric|forge|neoforge|quilt)-/)?.[1] as JavaLoaderKind | undefined
    if (loader) found.add(loader)
  }
  if (paths.some(p => /(?:^|\/)neoforge\.mods\.toml$/i.test(p)) || neo) found.add('neoforge')
  if (legacy || /(?:net\.minecraftforge(?:\.gradle|:forge)|forgegradle|retrofuturagradle|com\.gtnewhorizons\.gtnhconvention)/i.test(scripts) || props.forgeversion) found.add('forge')
  if (paths.some(p => /(?:^|\/)mods\.toml$/i.test(p)) && !neo) found.add('forge')
  if (paths.some(p => /(?:^|\/)mcmod\.info$/i.test(p))) found.add('forge')
  if (paths.some(p => /(?:^|\/)quilt\.mod\.json$/i.test(p)) || /org\.quiltmc(?:\.loom|:quilt-loader)/.test(scripts)) found.add('quilt')
  if (paths.some(p => /(?:^|\/)fabric\.mod\.json$/i.test(p)) || !found.has('quilt') && /fabric-loom|net\.fabricmc:fabric-loader/.test(scripts)) found.add('fabric')
  return [...found].sort()
}
export function inferGradleLoader(contents: ExistingProjectTextFile[], descriptor?: string): { loader?: JavaLoaderKind; loaderVersion?: string } {
  const loaders = inferGradleLoaders(contents, descriptor)
  if (loaders.length !== 1) return {}
  const loader = loaders[0], keys = loader === 'neoforge' ? ['neoversion', 'neoforgeversion'] : loader === 'forge' ? ['forgeversion'] : loader === 'quilt' ? ['quiltloaderversion', 'quiltloader'] : ['fabricloaderversion', 'fabricloader', 'loaderversion']
  const values = new Set<string>()
  for (const entry of contents) {
    const props = /\.properties$/.test(entry.path) ? normalized(parseGradleProperties(entry.content)) : /libs\.versions\.toml$/.test(entry.path) ? normalized(toml(entry.content).versions ?? {}) : {}
    for (const key of keys) if (typeof props[key] === 'string' && /^[0-9][0-9A-Za-z.+_-]{0,119}$/.test(props[key] as string)) values.add(props[key] as string)
  }
  return { loader, ...(values.size === 1 ? { loaderVersion: [...values][0] } : {}) }
}
