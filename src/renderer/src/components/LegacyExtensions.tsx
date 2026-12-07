import MoreActions from './MoreActions'
import { usePluginInstallDialog } from './PluginInstallDialog'
import { describeClientFailure } from '../../../shared/clientFailure'
import { reportClientFailure } from '../lib/clientFailure'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { marked } from 'marked'
import {
  BookOpen,
  Bug,
  Check,
  Download,
  Eraser,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  PackagePlus,
  Play,
  RefreshCw,
  RotateCw,
  Terminal,
  Trash2,
  Puzzle,
  X
} from 'lucide-react'
import type { PluginDiagnostics, PluginRecord } from '../../../shared/plugins'
import pluginDevelopmentDocument from '../../../../docs/plugin-development.zh-CN.md?raw'

interface LegacyExtensionsProps {
  plugins: PluginRecord[]
  total: number
  children: ReactNode
  locked: boolean
  selectedId?: string
  communityIds: ReadonlySet<string> | null
  onRefresh: () => void
  onOpenPanel: (pluginId: string) => void
  confirmDelete: (pluginId: string, pluginName: string) => Promise<boolean>
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character)
}

const pluginDocumentationHtml = (() => {
  const renderer = new marked.Renderer()
  renderer.html = ({ text }) => escapeHtml(text)
  renderer.link = ({ href, text }) => {
    const safeText = escapeHtml(text)
    if (!/^https?:\/\//i.test(href)) return safeText
    return `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${safeText}</a>`
  }
  return marked.parse(pluginDevelopmentDocument, { async: false, gfm: true, breaks: true, renderer }) as string
})()

const runtimeStatusLabels: Record<PluginDiagnostics['status'], string> = {
  idle: '尚未启动',
  starting: '正在启动',
  running: '运行中',
  stopped: '已停止',
  failed: '启动失败'
}

export function LegacyExtensions({ plugins, total, children, locked, selectedId, communityIds, onRefresh, onOpenPanel, confirmDelete }: LegacyExtensionsProps): JSX.Element {
  const selectedRow = useRef<HTMLElement>(null)
  const selectedPlugin = plugins.find(plugin => plugin.manifest.id === selectedId)
  useEffect(() => {
    if (selectedPlugin) {
      selectedRow.current?.focus({ preventScroll: true })
      selectedRow.current?.scrollIntoView({ block: 'nearest' })
    }
  }, [selectedId, selectedPlugin?.directory])
  const [busy, setBusy] = useState(false)
  const { confirmInstall, installDialog } = usePluginInstallDialog()
  const [message, setMessage] = useState<string | null>(null)
  const [docsOpen, setDocsOpen] = useState(false)
  const [docDownloaded, setDocDownloaded] = useState(false)
  const [docDownloading, setDocDownloading] = useState(false)
  const [docToast, setDocToast] = useState<string | null>(null)
  const [developerPlugin, setDeveloperPlugin] = useState<PluginRecord | null>(null)
  const [diagnostics, setDiagnostics] = useState<PluginDiagnostics | null>(null)
  const [developerBusy, setDeveloperBusy] = useState(false)

  useEffect(() => {
    if (!message || message.startsWith('失败')) return
    const timer = setTimeout(() => setMessage(null), 5000)
    return () => clearTimeout(timer)
  }, [message])

  useEffect(() => {
    if (!docToast) return
    const timer = setTimeout(() => setDocToast(null), 3500)
    return () => clearTimeout(timer)
  }, [docToast])

  useEffect(() => window.modmind.plugins.onDiagnosticsChanged((next) => {
    if (next.pluginId === developerPlugin?.manifest.id) setDiagnostics(next)
  }), [developerPlugin?.manifest.id])

  const openDeveloper = async (plugin: PluginRecord): Promise<void> => {
    setDeveloperPlugin(plugin)
    setDeveloperBusy(true)
    try {
      setDiagnostics(await window.modmind.plugins.diagnostics(plugin.manifest.id))
      if (plugin.manifest.backend && plugin.enabled && !plugin.error) {
        setDiagnostics(await window.modmind.plugins.activate(plugin.manifest.id))
      }
    } catch (error) {
      setMessage(`失败：${reportClientFailure(error)}`)
      setDiagnostics(await window.modmind.plugins.diagnostics(plugin.manifest.id).catch(() => null))
    } finally {
      setDeveloperBusy(false)
    }
  }

  const restartDeveloperPlugin = async (): Promise<void> => {
    if (!developerPlugin?.manifest.backend) return
    setDeveloperBusy(true)
    try {
      setDiagnostics(await window.modmind.plugins.restart(developerPlugin.manifest.id))
    } catch (error) {
      setMessage(`失败：${reportClientFailure(error)}`)
    } finally {
      setDeveloperBusy(false)
    }
  }

  const downloadDoc = async (): Promise<void> => {
    if (docDownloading) return
    setDocDownloading(true)
    try {
      await window.modmind.plugins.exportDoc(pluginDevelopmentDocument)
      setDocDownloaded(true)
      setDocToast('已保存到「下载」文件夹')
      setTimeout(() => setDocDownloaded(false), 2500)
    } catch (error) {
      setDocToast(`下载失败：${reportClientFailure(error)}`)
    } finally {
      setDocDownloading(false)
    }
  }

  const runAction = async (action: () => Promise<boolean | void>, label: string): Promise<void> => {
    setBusy(true)
    setMessage(null)
    try {
      const completed = await action()
      if (completed === false) return
      setMessage(label)
      onRefresh()
    } catch (error) {
      setMessage(`失败：${reportClientFailure(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="my-extensions">
      <div className="feature-custom-toolbar">
        <span role="status">{message && !message.startsWith('失败') ? message : total + ' 项扩展'}</span>
        <div className="extension-import-actions">
          <button className="primary-button compact" disabled={busy || locked} onClick={() => void runAction(async () => !('cancelled' in await window.modmind.plugins.importZip('auto', confirmInstall)), '已导入扩展')}><PackagePlus size={15} />从文件导入</button>
          <MoreActions label="扩展管理更多操作">
            <button disabled={busy} onClick={() => void window.modmind.plugins.openDirectory()}><FolderOpen size={14} />打开插件目录</button>
            <button onClick={() => setDocsOpen(true)}><BookOpen size={14} />插件制作文档</button>
            <button disabled={busy} onClick={() => void runAction(async () => { await window.modmind.plugins.reload() }, '已重新扫描')}><RefreshCw size={14} />重新扫描插件</button>
          </MoreActions>
        </div>
      </div>
      {message?.startsWith('失败') && <div className="feature-store-notice" role="alert">{message}<button onClick={() => setMessage(null)}>关闭</button></div>}
      {children}
      {plugins.map(plugin => {
        const { id, name, version, panel, overlay, backend } = plugin.manifest
        const available = plugin.enabled && !plugin.error
        const error = plugin.error || plugin.runtimeError
        return <article key={plugin.scope + ':' + id} data-legacy-extension={id} tabIndex={-1}
          ref={id === selectedId ? selectedRow : undefined} className="feature-store-row legacy-extension-row">
          <span className="feature-store-icon">{plugin.manifest.icon
            ? <img src={`modmind-plugin://${id}/${plugin.manifest.icon}?revision=${plugin.revision ?? 0}`} alt="" />
            : <Puzzle size={21} />}</span>
          <div className="feature-store-copy">
            <strong className="feature-store-name">{name}</strong>
            {error ? <span className="plugin-card-error">{describeClientFailure(error)}</span>
              : <span className="feature-store-description">{plugin.manifest.description}</span>}
            <span className="feature-store-meta">{plugin.scope === 'project' ? '当前项目' : '全局'} · {version}
              {communityIds && (plugin.scope === 'global' && communityIds.has(id) ? ' · 来自社区' : ' · 本地导入')}
              {!!backend?.tools.length && ' · ' + backend.tools.length + ' 个工具'}
            </span>
          </div>
          <div className="extension-row-actions">
            {available && panel && <button className="secondary-button compact" onClick={() => onOpenPanel(id)}>打开面板</button>}
            {available && overlay && <button className="secondary-button compact" onClick={() => void runAction(async () => { await window.modmind.plugins.setOverlayVisible(id, true) }, '悬浮界面已显示')}>显示悬浮界面</button>}
            <label className="plugin-switch" title={plugin.enabled ? '停用扩展' : '启用扩展'}>
              <input type="checkbox" checked={plugin.enabled} disabled={busy} aria-label={(plugin.enabled ? '停用' : '启用') + name}
                onChange={event => { const enabled = event.target.checked; void runAction(async () => { await window.modmind.plugins.setEnabled(id, enabled) }, enabled ? '已启用' : '已停用') }} />
              <span className="plugin-switch-track"><span className="plugin-switch-thumb" /></span>
            </label>
            <MoreActions label={name + '更多操作'}>
              {available && overlay && <button disabled={busy} onClick={() => void runAction(async () => { await window.modmind.plugins.openOverlayWindow(id) }, '悬浮窗已弹到桌面')}><ExternalLink size={14} />弹到桌面</button>}
              {available && overlay && <button disabled={busy} onClick={() => void runAction(async () => { await window.modmind.plugins.setOverlayVisible(id, false) }, '悬浮界面已隐藏')}>隐藏悬浮界面</button>}
              <button disabled={busy} onClick={() => void openDeveloper(plugin)}><Bug size={14} />开发者控制台</button>
              <button disabled={busy} onClick={() => void runAction(async () => Boolean(await window.modmind.plugins.export(id)), '已导出')}><PackagePlus size={14} />导出 ZIP</button>
              <button className="danger" disabled={busy} onClick={() => void (async () => {
                if (await confirmDelete(id, name)) await runAction(async () => { await window.modmind.plugins.delete(id) }, '已删除')
              })()}><Trash2 size={14} />删除插件</button>
            </MoreActions>
          </div>
        </article>
      })}

      {docsOpen ? (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDocsOpen(false)}>
          <div className="dialog plugin-docs-dialog" role="dialog" aria-modal="true" aria-label="插件制作文档" onMouseDown={(event) => event.stopPropagation()}>
            <div className="dialog-header plugin-docs-dialog-header">
              <div>
                <h2>插件制作文档</h2>

              </div>
              <div className="plugin-docs-dialog-actions">
                <button className={`icon-button${docDownloaded ? ' success' : ''}`} type="button" title={docDownloaded ? '已保存到「下载」文件夹' : '下载文档到「下载」文件夹'} disabled={docDownloading} onClick={() => void downloadDoc()}>
                  {docDownloading ? <LoaderCircle className="spin" size={16} /> : docDownloaded ? <Check size={16} /> : <Download size={16} />}
                </button>
                <button className="icon-button" type="button" title="关闭" onClick={() => setDocsOpen(false)}>
                  <X size={17} />
                </button>
              </div>
            </div>
            <div className="plugin-docs-content markdown-message" dangerouslySetInnerHTML={{ __html: pluginDocumentationHtml }} />
          </div>
        </div>
      ) : null}

      {developerPlugin ? (
        <div className="plugin-developer-backdrop" role="presentation" onMouseDown={() => setDeveloperPlugin(null)}>
          <aside className="plugin-developer-drawer" role="dialog" aria-modal="true" aria-label={`${developerPlugin.manifest.name} 开发者控制台`} onMouseDown={(event) => event.stopPropagation()}>
            <header className="plugin-developer-header">
              <div>
                <h2><Terminal size={17} />{developerPlugin.manifest.name}</h2>
                <p>{developerPlugin.manifest.id} · {diagnostics ? runtimeStatusLabels[diagnostics.status] : '正在读取状态'}{diagnostics?.pid ? ` · PID ${diagnostics.pid}` : ''}</p>
              </div>
              <button className="icon-button" type="button" title="关闭" onClick={() => setDeveloperPlugin(null)}><X size={17} /></button>
            </header>

            <div className="plugin-developer-actions">
              {developerPlugin.manifest.backend ? (
                <>
                  <button className="secondary-button compact" type="button" disabled={developerBusy || diagnostics?.status === 'running'} onClick={() => void openDeveloper(developerPlugin)}>
                    {developerBusy ? <LoaderCircle className="spin" size={14} /> : <Play size={14} />}启动
                  </button>
                  <button className="secondary-button compact" type="button" disabled={developerBusy} onClick={() => void restartDeveloperPlugin()}><RotateCw size={14} />重启</button>
                </>
              ) : null}
              <button className="secondary-button compact" type="button" disabled={!diagnostics?.logs.length} onClick={() => void window.modmind.plugins.clearDiagnostics(developerPlugin.manifest.id).then(setDiagnostics)}><Eraser size={14} />清空</button>
              <button className="secondary-button compact" type="button" onClick={() => void window.modmind.plugins.openDirectory()}><FolderOpen size={14} />插件目录</button>
            </div>

            {diagnostics?.error ? <div className="plugin-developer-error">{describeClientFailure(diagnostics.error)}</div> : null}
            <div className="plugin-developer-meta">
              <span>入口：{developerPlugin.manifest.backend?.entry ?? developerPlugin.manifest.overlay?.entry ?? developerPlugin.manifest.panel?.entry ?? '无'}</span>
              <span>权限：{developerPlugin.manifest.permissions.join(', ') || '无'}</span>
              {diagnostics?.startedAt ? <span>启动：{new Date(diagnostics.startedAt).toLocaleString()}</span> : null}
              {diagnostics?.exitCode !== undefined ? <span>退出码：{diagnostics.exitCode}</span> : null}
            </div>

            <div className="plugin-developer-console" role="log" aria-live="polite">
              {diagnostics?.logs.length ? diagnostics.logs.map((entry) => (
                <div className={`plugin-console-line ${entry.level}`} key={entry.id}>
                  <time>{new Date(entry.time).toLocaleTimeString()}</time>
                  <span className="plugin-console-source">{entry.source}</span>
                  <pre>{entry.message}</pre>
                </div>
              )) : <div className="plugin-console-empty">暂无日志</div>}
            </div>
          </aside>
        </div>
      ) : null}

      {installDialog}
      {docToast ? <div className="plugin-doc-toast">{docToast}</div> : null}
    </div>
  )
}
