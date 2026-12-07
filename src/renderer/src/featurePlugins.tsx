import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import * as dialogs from './components/InteractionDialogs'
import MiniPaintEditor from './components/MiniPaintEditor'
import * as theme from './theme'
import type { FeaturePluginRecord, FeaturePluginCatalogEntry, FeaturePluginSurface } from '../../shared/featurePlugins'
import { featurePageApplies } from '../../shared/featureApplicability'
import { featureNavigationIcon } from './featureNavigationIcons'
import { resolveFeatureContributions } from './featureContributions'
import { Puzzle } from 'lucide-react'
import type { FeatureFileSnapshot, FeaturePageContext, FeatureRendererModule, FeaturePageDefinition, FeatureSettingsDefinition } from './featurePluginTypes'
import type { UiMode } from '../../shared/types'

type Snapshot = { ready: boolean; records: FeaturePluginRecord[]; catalog: FeaturePluginCatalogEntry[]; modules: Record<string, FeatureRendererModule>; error?: string }
let snapshot: Snapshot = { ready: false, records: [], catalog: [], modules: {} }
const listeners = new Set<() => void>()
const registered: Record<string, Record<string, unknown>> = {}
const assets = new Map<string, { script: HTMLScriptElement; style: HTMLLinkElement; version: string }>()
const deferred = new Map<string, { version: string; module: FeatureRendererModule }>()
const hostWindow = window as unknown as { __modmindFeatureHost: unknown; __modmindRegisterFeature: (id: string, module: Record<string, unknown>) => void }
const MonacoCodeEditor = React.lazy(() => import('./components/MonacoCodeEditor'))
const ProjectVersionsPage = React.lazy(() => import('./components/CloudPages').then(module => ({ default: module.ProjectVersionsPage })))
hostWindow.__modmindFeatureHost = { React, ReactDOM, jsxRuntime, dialogs, MiniPaintEditor, MonacoCodeEditor, theme, FeatureFilePreview }
hostWindow.__modmindRegisterFeature = (id, module) => {
  if (assets.get(id)?.script === document.currentScript && module && typeof module === 'object') registered[id] = module
}

async function resolveModule(record: FeaturePluginRecord): Promise<FeatureRendererModule> {
  if ((record.manifest?.views ?? []).every(view => featureNavigationIcon(view.icon))) {
    return resolveFeatureContributions(record, registered[record.id], name => featureNavigationIcon(name) ?? Puzzle)
  }
  const { resolveFeatureModule } = await import('./featurePluginDefinitions')
  return resolveFeatureModule(record, registered[record.id])
}
let refreshQueue = Promise.resolve()
function publish(value: Snapshot): void { snapshot = value; listeners.forEach(listener => listener()) }
function removeAssets(id: string): void { const entry = assets.get(id); entry?.script.remove(); entry?.style.remove(); assets.delete(id); delete registered[id] }
async function load(record: FeaturePluginRecord): Promise<FeatureRendererModule> {
  const identity = record.contentHash ?? record.version
  if (assets.get(record.id)?.version === identity && registered[record.id]) return resolveModule(record)
  removeAssets(record.id)
  const script = document.createElement('script'), style = document.createElement('link')
  assets.set(record.id, { script, style, version: identity })
  script.src = `modmind-feature://${record.id}/renderer.js?v=${encodeURIComponent(identity)}`
  style.rel = 'stylesheet'; style.href = `modmind-feature://${record.id}/renderer.css?v=${encodeURIComponent(identity)}`; style.dataset.featurePlugin = record.id
  const append = (element: HTMLScriptElement | HTMLLinkElement): Promise<void> => new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => { element.remove(); reject(new Error('插件加载超时，请重试')) }, 15000)
    element.onload = () => { clearTimeout(timer); resolve() }
    element.onerror = () => { clearTimeout(timer); reject(new Error('插件界面无法加载，请重试或重新安装')) }
    // Preserve the original import cascade: feature styles precede application theme overrides without reversing plugin order.
    if (element === style) document.head.insertBefore(element, document.head.querySelector('link[rel=stylesheet]:not([data-feature-plugin]), style')); else document.head.append(element)
  })
  try { await Promise.all([append(style), append(script)]); return resolveModule(record) }
  catch (error) { if (assets.get(record.id)?.script === script) removeAssets(record.id); throw error }
}

function declaredPages(record: FeaturePluginRecord): FeatureRendererModule {
  const version = record.contentHash ?? record.version
  const cached = deferred.get(record.id)
  if (cached?.version === version) return cached.module
  const exports: Record<string, unknown> = { pages: record.manifest?.views }
  let loading: Promise<FeatureRendererModule> | undefined
  for (const view of record.manifest?.views ?? []) {
    exports[view.component] = function DeferredPage(props: FeaturePageContext) {
      const [result, setResult] = React.useState<{ page?: FeaturePageDefinition; error?: Error }>({})
      React.useEffect(() => {
        let active = true
        loading ??= load(record).catch(error => { loading = undefined; throw error })
        void loading.then(module => {
          const page = module.pages.find(item => item.id === view.id)
          if (active) setResult(page ? { page } : { error: new Error('插件缺少已声明的页面') })
        }, error => { if (active) setResult({ error }) })
        return () => { active = false }
      }, [])
      if (result.error) throw result.error
      const Page = result.page?.component
      return Page ? <Page {...props} /> : <div className="editor-empty" role="status">正在载入…</div>
    }
  }
  const module = resolveFeatureContributions(record, exports, name => featureNavigationIcon(name) ?? Puzzle)
  deferred.set(record.id, { version, module })
  return module
}
export function refreshFeaturePlugins(): Promise<void> {
  refreshQueue = refreshQueue.catch(() => undefined).then(async () => {
    try {
      const [records, catalog] = await Promise.all([window.modmind.featurePlugins.list(), window.modmind.featurePlugins.catalog()])
      const modules: Record<string, FeatureRendererModule> = {}
      for (const id of new Set([...assets.keys(), ...deferred.keys()])) {
        const record = records.find(item => item.id === id)
        const version = record?.contentHash ?? record?.version
        if (!record || record.error || !catalog.some(entry => entry.id === id && entry.available)
          || (assets.has(id) && assets.get(id)?.version !== version) || (deferred.has(id) && deferred.get(id)?.version !== version)) {
          removeAssets(id)
          deferred.delete(id)
        }
      }
      for (const record of records) {
        if (!catalog.some(entry => entry.id === record.id && entry.available) || record.error) continue
        try {
          const declarative = record.manifest?.rendererLoading === 'pages-only' && record.manifest.views?.every(view => featureNavigationIcon(view.icon)) !== false
          modules[record.id] = declarative ? declaredPages(record) : await load(record)
        } catch (error) { record.error = String(error) }
      }
      publish({ ready: true, records, catalog, modules })
    } catch (error) { publish({ ...snapshot, ready: true, error: String(error) }) }
  })
  return refreshQueue
}
let started = false
export function useFeaturePlugins(): Snapshot {
  React.useEffect(() => {
    if (started) return
    started = true
    window.modmind.featurePlugins.onChanged(() => { void refreshFeaturePlugins() })
    void refreshFeaturePlugins()
  }, [])
  return React.useSyncExternalStore(callback => { listeners.add(callback); return () => listeners.delete(callback) }, () => snapshot)
}

export function featurePages(modules: Record<string, FeatureRendererModule>): FeaturePageDefinition[] {
  // Account is a core page, not a feature page; keep it out of the installed-page list.
  const ids = new Set(['workspace', 'inspiration', 'project-knowledge', 'code', 'build', 'settings', 'plugins', 'features', 'account'])
  return Object.values(modules).flatMap(module => module.pages).filter(page => {
    if (ids.has(page.id)) return false
    ids.add(page.id)
    return true
  })
}

export function featureSettings(modules: Record<string, FeatureRendererModule>): FeatureSettingsDefinition[] {
  const ids = new Set<string>()
  return Object.values(modules).flatMap(module => module.settings ?? []).filter(section => {
    if (ids.has(section.id)) return false
    ids.add(section.id)
    return true
  })
}

function FeatureRoute({ page, context }: { page: FeaturePageDefinition; context: FeaturePageContext }): React.JSX.Element | null {
  const [visited, setVisited] = React.useState(context.visible)
  React.useEffect(() => { if (context.visible) setVisited(true) }, [context.visible])
  if (!context.visible && (!page.keepAlive || !visited)) return null
  const Page = page.component
  const content = <Page {...context} />
  return <div className={page.className ?? 'keep-alive-route'} hidden={!context.visible}><FeaturePluginBoundary><React.Suspense fallback={<div className="editor-empty" role="status">正在载入…</div>}>
    {page.id === 'snapshots' ? <ProjectVersionsPage context={context}>{content}</ProjectVersionsPage> : content}
  </React.Suspense></FeaturePluginBoundary></div>
}

export function FeaturePluginRoutes({ pages, view, context, routeData }: { pages: FeaturePageDefinition[]; view: string; context: Omit<FeaturePageContext, 'visible'>; routeData: Record<string, unknown> }): React.JSX.Element {
  return <>{pages.filter(page => featurePageApplies(page, context.project, context.uiMode)).map(page =>
    <FeatureRoute key={`${page.id}:${page.scope === 'application' ? 'application' : context.project?.path ?? 'standalone'}`} page={page} context={{ ...context, routeData: routeData[page.id], visible: view === page.id }} />)}</>
}

export function FeaturePluginBackgrounds({ modules, context }: { modules: Record<string, FeatureRendererModule>; context: FeaturePageContext }): React.JSX.Element {
  return <>{Object.entries(modules).filter(([, module]) => featurePageApplies(module, context.project, context.uiMode)
    && (!module.pages.length || module.pages.some(page => featurePageApplies(page, context.project, context.uiMode))))
    .flatMap(([id, module]) => (module.backgroundComponents ?? []).map((Component, index) => <FeaturePluginBoundary key={`${id}:${index}:${context.project?.path ?? 'application'}`}><Component {...context} /></FeaturePluginBoundary>))}</>
}

export function FeatureComposerActions({ modules, context, surface }: { modules: Record<string, FeatureRendererModule>; context: FeaturePageContext; surface: FeaturePluginSurface }): React.JSX.Element | null {
  if (!context.project || context.project.draft || !context.visible) return null
  return <>{Object.entries(modules).filter(([, module]) => featurePageApplies(module, context.project, context.uiMode))
    .flatMap(([id, module]) => (module.composerActions ?? []).map((Action, index) => <FeaturePluginBoundary compact key={`${id}:${index}:${context.project!.path}`}><Action {...context} surface={surface} /></FeaturePluginBoundary>))}</>
}

export function FeatureFilePreview({ file, uiMode, navigate }: { file: FeatureFileSnapshot; uiMode: UiMode; navigate?: FeaturePageContext['navigate'] }): React.JSX.Element | null {
  const { modules } = useFeaturePlugins()
  const [opened, setOpened] = React.useState(false)
  const [selection, setSelection] = React.useState('')
  const path = file.path.replaceAll('\\', '/')
  if (!path || path.startsWith('/') || path.includes(':') || path.includes('\0') || path.split('/').some(part => !part || part === '.' || part === '..')
    || file.project.draft || (file.origin === 'review' && file.content === undefined)) return null
  const item = { ...file, path }
  const providers = Object.entries(modules).flatMap(([id, module]) => {
    if (!featurePageApplies(module, file.project, uiMode)) return []
    return (module.filePreviews ?? []).flatMap(provider => {
      try {
        const canOpen = Boolean(file.origin === 'project' && navigate && provider.openView)
        return (provider.component || canOpen) && provider.matches(item) ? [{ key: `${id}:${provider.id}`, provider, canOpen }] : []
      } catch { return [] }
    })
  })
  if (!providers.length) return null
  const previews = providers.filter(entry => entry.provider.component)
  const current = previews.find(entry => entry.key === selection) ?? previews[0]
  const Preview = current?.provider.component
  return <div className="feature-file-tools">
    {Preview && <button className="secondary-button compact" type="button" aria-expanded={opened} onClick={() => setOpened(value => !value)}>文件预览</button>}
    {providers.filter(entry => entry.canOpen).map(({ key, provider }) => <button key={key} className="secondary-button compact" type="button" onClick={() => {
      const target = provider.openView?.(item)
      if (target && featurePages(modules).some(page => page.id === target.view && featurePageApplies(page, file.project, uiMode))) navigate?.(target.view, target.routeData)
    }}>用{provider.label}打开</button>)}
    {opened && Preview && <div className="feature-file-preview" aria-label="文件预览">
      {previews.length > 1 && <select aria-label="预览方式" value={current.key} onChange={event => setSelection(event.target.value)}>{previews.map(({ key, provider }) => <option key={key} value={key}>{provider.label}</option>)}</select>}
      <FeaturePluginBoundary key={current.key}><React.Suspense fallback={<span role="status">正在载入预览…</span>}><Preview {...item} /></React.Suspense></FeaturePluginBoundary>
    </div>}
  </div>
}

export function FeatureSettingsSection({ definition, context }: { id?: string; definition: FeatureSettingsDefinition; context: FeaturePageContext }): React.JSX.Element | null {
  if (!featurePageApplies(definition, context.project, context.uiMode)) return null
  const Settings = definition.component
  return <section id={definition.id} className={`settings-section ${definition.className ?? ''}`}><FeaturePluginBoundary><Settings {...context} /></FeaturePluginBoundary></section>
}

export class FeaturePluginBoundary extends React.Component<{ children: React.ReactNode; compact?: boolean }, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError(error: Error): { error: string } { return { error: error.message } }
  render(): React.ReactNode {
    if (!this.state.error) return this.props.children
    if (this.props.compact) return null
    return <div role="alert" className="settings-section"><p>插件界面加载失败：{this.state.error}</p><button className="secondary-button" onClick={() => this.setState({ error: '' })}>重试</button></div>
  }
}
