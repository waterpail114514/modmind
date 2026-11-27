import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { FeaturePluginService, prepareFeaturePlugin } from './featurePluginService'

interface LocalBuild { id: string; archive: string; sha256: string }
interface LocalBuilds { version: 1; builds: LocalBuild[] }
interface ArchiveState { stamp: string; sha256: string; dependencies?: string[]; retryAt?: number }
const idPattern = /^[a-z][a-z0-9-]{0,63}$/
const stamp = (value: { size: number; mtimeMs: number; ctimeMs: number; ino: number }): string => `${value.size}:${value.mtimeMs}:${value.ctimeMs}:${value.ino}`

/** Consumes only completed local builds; activation and rollback stay in the normal plugin service. */
export class FeatureDevelopmentLoader {
  private timer?: ReturnType<typeof setInterval>
  private pending = false
  private stopped = false
  private loaded = new Map<string, string>()
  private reported = new Map<string, string>()
  private archives = new Map<string, ArchiveState>()
  constructor(private readonly root: string, private readonly plugins: FeaturePluginService, private readonly log: (message: string) => void = console.log,
    private readonly source: 'index' | 'archives' = 'index') {}

  private report(id: string, message: string): void {
    if (this.reported.get(id) !== message) { this.reported.set(id, message); this.log(`[功能开发] ${id}: ${message}`) }
  }

  private async builds(): Promise<LocalBuild[]> {
    if (this.source === 'index') {
      const state = JSON.parse(await fs.readFile(path.join(this.root, 'ready.json'), 'utf8')) as LocalBuilds
      if (state.version !== 1 || !Array.isArray(state.builds) || state.builds.length > 128) throw new Error('本地功能构建索引无效')
      for (const build of state.builds) {
        if (!build || !idPattern.test(build.id) || !/^[a-f0-9]{64}$/.test(build.sha256)
          || typeof build.archive !== 'string' || build.archive !== `packages/${build.id}-${build.sha256}.zip`) throw new Error('本地功能构建路径无效')
      }
      return state.builds
    }
    const builtins = new Set(this.plugins.list().filter(record => record.builtin).map(record => record.id))
    const entries = (await fs.readdir(this.root, { withFileTypes: true })).filter(entry => entry.isFile()
      && ['.mmfeature', '.mmstudio'].includes(path.extname(entry.name).toLowerCase())
      && idPattern.test(path.parse(entry.name).name) && !builtins.has(path.parse(entry.name).name))
    if (entries.length > 128) throw new Error('本地功能包数量超过 128')
    const names = new Set(entries.map(entry => entry.name)), builds: LocalBuild[] = []
    for (const name of this.archives.keys()) if (!names.has(name)) this.archives.delete(name)
    for (const id of this.loaded.keys()) if (!entries.some(entry => path.parse(entry.name).name === id)) { this.loaded.delete(id); this.reported.delete(id) }
    const ids = new Set<string>(), duplicates = new Set<string>()
    for (const entry of entries) { const id = path.parse(entry.name).name; if (ids.has(id)) duplicates.add(id); ids.add(id) }
    for (const id of this.reported.keys()) if (id !== 'index' && !ids.has(id)) this.reported.delete(id)
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const id = path.parse(entry.name).name
      if (duplicates.has(id)) { this.report(id, '存在同名功能包，请只保留一个 .mmfeature 或 .mmstudio'); continue }
      try {
        const file = path.join(this.root, entry.name), stat = await fs.stat(file)
        const relative = path.relative(await fs.realpath(this.root), await fs.realpath(file))
        if (!stat.isFile() || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('本地构建指向开发目录外部')
        if (stat.size > 64 * 1024 * 1024) throw new Error('本地构建超过 64 MiB')
        let cached = this.archives.get(entry.name)
        if (cached?.stamp !== stamp(stat)) {
          const bytes = await fs.readFile(file)
          if (stamp(await fs.stat(file)) !== stamp(stat)) continue
          cached = { stamp: stamp(stat), sha256: createHash('sha256').update(bytes).digest('hex') }
          this.archives.set(entry.name, cached)
        }
        builds.push({ id, archive: entry.name, sha256: cached.sha256 })
      } catch (error) { this.report(id, `新构建未加载，保留当前版本：${error instanceof Error ? error.message : String(error)}`) }
    }
    return builds
  }

  async start(): Promise<void> {
    await this.refresh()
    this.timer = setInterval(() => { void this.refresh() }, 750)
    this.timer.unref()
  }
  stop(): void { this.stopped = true; clearInterval(this.timer) }

  private async load(build: LocalBuild): Promise<boolean> {
    if (this.stopped || this.loaded.get(build.id) === build.sha256) return false
    const cached = this.archives.get(build.archive)
    if (cached?.retryAt && cached.retryAt > Date.now()) return false
    const report = (message: string) => this.report(build.id, message)
    if (!this.plugins.canChange()) { report('等待当前功能任务结束后加载新构建'); return false }
    if (cached?.dependencies?.some(id => !this.plugins.enabled(id))) { report('等待本地依赖完成加载'); return false }
    try {
      const file = path.join(this.root, build.archive)
      const relative = path.relative(await fs.realpath(this.root), await fs.realpath(file))
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('本地构建指向开发目录外部')
      if ((await fs.stat(file)).size > 64 * 1024 * 1024) throw new Error('本地构建超过 64 MiB')
      const bytes = await fs.readFile(file)
      if (createHash('sha256').update(bytes).digest('hex') !== build.sha256) throw new Error('本地构建校验失败')
      const prepared = await prepareFeaturePlugin(file)
      if (prepared.manifest.id !== build.id) throw new Error('本地构建标识不匹配')
      if (cached) {
        if (stamp(await fs.stat(file)) !== cached.stamp) return false
        cached.dependencies = prepared.manifest.dependencies ?? []
      }
      if (prepared.manifest.dependencies?.some(id => !this.plugins.enabled(id))) { report('等待本地依赖完成加载'); return false }
      if (this.stopped || !this.plugins.canChange()) return false
      const current = this.plugins.list().find(record => record.id === build.id)
      if (current?.builtin) throw new Error('内置工作台请通过主程序开发流程更新')
      if (current && this.plugins.fingerprint(build.id) === createHash('sha256').update(JSON.stringify(prepared.manifest)).digest('hex')) {
        if(!current.enabled) await this.plugins.setEnabled(build.id, true)
      } else if (current) await this.plugins.update(prepared)
      else {
        await this.plugins.install(prepared)
        try { this.plugins.service(build.id) }
        catch(error) { await this.plugins.uninstall(build.id); throw error }
      }
      if(!this.plugins.enabled(build.id)) await this.plugins.setEnabled(build.id,true)
      this.loaded.set(build.id, build.sha256)
      this.reported.delete(build.id)
      this.log(`[功能开发] 已加载 ${build.id} ${prepared.manifest.version} (${build.sha256.slice(0, 8)})`)
      return true
    } catch (error) {
      if (cached) cached.retryAt = Date.now() + 5_000
      report(`新构建未加载，保留当前版本：${error instanceof Error ? error.message : String(error)}`)
    }
    return false
  }

  async refresh(): Promise<void> {
    if (this.pending || this.stopped) return
    this.pending = true
    try {
      const builds = await this.builds()
      // Resolve newly exported dependency chains during startup, regardless of filename order.
      for (let pass = 0; pass < (this.source === 'archives' ? builds.length : 1); pass++) {
        let progressed = false
        for (const build of builds) if (await this.load(build)) progressed = true
        if (!progressed || this.stopped) break
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const message = String(error)
        if(this.reported.get('index') !== message) { this.reported.set('index',message); this.log(`[功能开发] ${message}`) }
      }
    } finally { this.pending = false }
  }
}
