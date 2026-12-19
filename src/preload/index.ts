import { contextBridge, ipcRenderer, webUtils } from 'electron'
import { MAX_INLINE_ATTACHMENT_BYTES, type AiAttachmentSource } from '../shared/aiAttachments'
import { diagnosticErrorPayload } from '../shared/diagnostics'
import { presentClientResult } from '../shared/clientResult'
import type { AiModelSelection } from '../shared/aiSelection'
import type { AgentSettings, AiCreateCodeOptions, AiExecutionProfile, AiOutputEvent, AppDialogRequest, BeginnerAiPreferences, BeginnerCodexProgress, ConversationCreateInput, ConversationDocument, ConversationForkInput, ConversationSummary, DetectedJavaHome, DeviceConnectionState, DetachedWindowTarget, DiagnosticPageSnapshot, ExistingProjectAdoptInput, ExistingProjectInspectionProgress, ExternalAgentConfiguration, ExternalAgentKind, CodexProfileInput, JavaProbeOutcome, McpBridgeState, ModMindApi, ModpackModuleSide, PipelineEvent, ProjectCreateInput, ProjectInfo, ProjectMigrationInput, ProjectRenameInput, RemoteConnectionState, SidebarViewId, AiSurface, SnapshotStorageInfo } from '../shared/types'
import type { ImageGenerationRequest, ImageProcessingOptions, ImageStudioSettingsInput } from '../shared/imageStudio'
import type { BlockbenchAction, BlockbenchAssetMetadata, BlockbenchAssetSaveRequest, BlockbenchBounds, BlockbenchCaptureRequest } from '../shared/blockbench'
import type { AssetIntentProgram, AssetRefinementProgram } from '../shared/assetIntent'
import type {AdvancedAssetPreviewOptions, AdvancedAssetProgram, ReferenceImageAssetProgram} from '../shared/advancedAsset'
import type { LocalServerEvent, LocalServerState, LocalTestOptions, LocalTestState, MinecraftLaunchOptions, MinecraftRuntimeEvent, MinecraftRuntimeState } from '../shared/minecraft'
import type { AddonImportSelection, AddonPlatformInstallInput, AddonPrepareInput, AddonRelationshipRole, AddonSearchProvider, AudioImportInput, ContentCreateInput, DependencyInstallInput, GitCommitInput, MavenDependencyInput, ReleasePublishInput, ReleaseSettings, TestTarget } from '../shared/production'

const platformInfo = Object.freeze(ipcRenderer.sendSync('app:platformInfo')) as Readonly<import('../shared/platform').RuntimePlatformInfo>
window.addEventListener('DOMContentLoaded', () => { document.documentElement.dataset.platform = platformInfo.os }, { once: true })

let pendingCloseRequest = false
const closeRequestListeners = new Set<() => void>()
ipcRenderer.on('window:closeRequested', () => {
  if (!closeRequestListeners.size) { pendingCloseRequest = true; return }
  closeRequestListeners.forEach(listener => listener())
})

const rawInvoke = ipcRenderer.invoke.bind(ipcRenderer)
let nativeFeatureRoutes: Promise<Map<string, string>> | undefined
ipcRenderer.on('feature-plugins:changed', () => { nativeFeatureRoutes = undefined })
function featureRoutes(): Promise<Map<string, string>> {
  return nativeFeatureRoutes ??= rawInvoke('feature-plugins:catalog').then((catalog: import('../shared/featurePlugins').FeaturePluginCatalogEntry[]) => {
    const routes = new Map<string, string>()
    for (const plugin of catalog) for (const action of plugin.manifest?.actions ?? []) if (action.id.includes(':')) routes.set(action.id, plugin.id)
    return routes
  }).catch(() => new Map<string, string>())
}

const rendererError = diagnosticErrorPayload

function sendRendererDiagnostic(payload: Record<string, unknown>): void {
  try { ipcRenderer.send('diagnostics:rendererEvent', payload) }
  catch { /* Keep the original failure when a window is closing. */ }
}

const recentResultErrors = new Map<string, unknown>()
function presentResult<T>(value: T, channel: string): T {
  return presentClientResult(value, channel, (path, original) => {
    if (recentResultErrors.get(path) === original) return
    recentResultErrors.set(path, original)
    if (recentResultErrors.size > 200) recentResultErrors.delete(recentResultErrors.keys().next().value!)
    sendRendererDiagnostic({ subsystem: 'client', operation: channel, phase: 'error', level: 'error', message: 'Result error before user-facing translation', data: { path }, error: rendererError(original) })
  })
}

// Main-process handlers own operation IDs and completion records, even if this renderer exits.
const invoke: typeof ipcRenderer.invoke = async (channel, ...args) => {
  try {
    const pluginId = channel.startsWith('feature-plugins:') ? undefined : (await featureRoutes()).get(channel)
    return presentResult(await (pluginId ? rawInvoke('feature-plugins:invoke', pluginId, channel, { args }) : rawInvoke(channel, ...args)), channel)
  }
  catch (error) {
    // Main records the original exception before Electron strips its custom fields.
    // Also retain transport failures that never reached a main-process handler.
    sendRendererDiagnostic({ subsystem: 'ipc', operation: channel, phase: 'error', level: 'error', message: 'IPC request failed', error: rendererError(error) })
    throw error
  }
}

window.addEventListener('error', (event) => {
  sendRendererDiagnostic({ subsystem: 'renderer', operation: 'window-error', phase: 'error', level: 'error', message: event.message || 'Renderer window error', data: { filename: event.filename, lineno: event.lineno, colno: event.colno }, error: event.error ? rendererError(event.error) : undefined })
})

window.addEventListener('unhandledrejection', (event) => {
  sendRendererDiagnostic({ subsystem: 'renderer', operation: 'unhandled-rejection', phase: 'error', level: 'error', message: 'Renderer unhandled promise rejection', error: rendererError(event.reason) })
})

window.addEventListener('DOMContentLoaded', () => {
  let bucketStart = Date.now(), count = 0, suppressed = 0
  const capture = (event: Event) => {
    const now = Date.now()
    if (now - bucketStart > 60_000) {
      if (suppressed) sendRendererDiagnostic({ subsystem: 'renderer-ui', operation: 'interaction-suppressed', message: 'Repeated interactions omitted', data: { count: suppressed } })
      bucketStart = now; count = 0; suppressed = 0
    }
    if (++count > 120) { suppressed++; return }
    const target = event.target instanceof Element ? event.target.closest('button,a,input,select,textarea,[role="tab"],[role="option"],[role="treeitem"]') : null
    if (!target) return
    sendRendererDiagnostic({ subsystem: 'renderer-ui', operation: 'interaction', message: `${event.type} ${target.tagName.toLowerCase()}`, data: {
      kind: event.type, element: target.tagName, id: target.id, role: target.getAttribute('role'),
      label: (target.getAttribute('aria-label') ?? target.getAttribute('title') ?? (target.tagName === 'BUTTON' ? target.textContent : '') ?? '').slice(0, 160),
      objectId: target.getAttribute('data-id'), selected: target.getAttribute('aria-selected'),
      type: target.getAttribute('type'), checked: target instanceof HTMLInputElement && target.type === 'checkbox' ? target.checked : undefined
    } })
  }
  document.addEventListener('click', capture, true)
  document.addEventListener('change', capture, true)
}, { once: true })

const api: ModMindApi = {
  community: {
    overview: () => invoke('community:overview'),
    terms: () => invoke('community:terms'),
    acceptTerms: version => invoke('community:acceptTerms', version),
    list: query => invoke('community:list', query),
    detail: id => invoke('community:detail', id),
    installedExtensions: () => invoke('community:installedExtensions'),
    prepareProject: projectPath => invoke('community:prepareProject', projectPath),
    prepareFile: () => invoke('community:prepareFile'),
    publish: (id, draft) => invoke('community:publish', id, draft),
    download: id => invoke('community:download', id),
    install: id => invoke('community:install', id),
    save: id => invoke('community:save', id),
    cancel: () => invoke('community:cancel'),
    onJob: callback => {
      const listener = (_event: Electron.IpcRendererEvent, job: import('../shared/community').CommunityJob) => callback(job)
      ipcRenderer.on('community:job', listener)
      return () => ipcRenderer.removeListener('community:job', listener)
    }
  },
  developer: {
    recent: () => invoke('developer:recent'),
    editorTypes: () => invoke('developer:editorTypes'),
    create: input => invoke('developer:create', input),
    open: root => invoke('developer:open', root),
    importPackage: () => invoke('developer:importPackage'),
    importCommunity: id => invoke('developer:importCommunity', id),
    prepareCommunity: session => invoke('developer:prepareCommunity', session),
    close: session => invoke('developer:close', session),
    state: session => invoke('developer:state', session),
    read: (session, file) => invoke('developer:read', session, file),
    write: (session, file, content, revision) => invoke('developer:write', session, file, content, revision),
    remove: (session, file, revision) => invoke('developer:remove', session, file, revision),
    importAssets: session => invoke('developer:importAssets', session),
    build: session => invoke('developer:build', session),
    preview: (session, page, dark, readOnly) => invoke('developer:preview', session, page, dark, readOnly),
    debug: (session, input) => invoke('developer:debug', session, input),
    previewInvoke: (session, channel, args, readOnly) => invoke('developer:previewInvoke', session, channel, args, readOnly),
    onPreviewEvent: callback => {
      const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]): void => callback(value)
      ipcRenderer.on('developer:previewEvent', listener)
      return () => ipcRenderer.removeListener('developer:previewEvent', listener)
    },
    export: session => invoke('developer:export', session),
    cancel: session => invoke('developer:cancel', session),
    drafts: session => invoke('developer:drafts', session),
    saveDrafts: (session, drafts) => invoke('developer:saveDrafts', session, drafts),
    restoreCheckpoint: session => invoke('developer:restoreCheckpoint', session),
    conversations: session => invoke('developer:conversations', session),
    saveConversation: (session, conversation) => invoke('developer:saveConversation', session, conversation),
    deleteConversation: (session, id) => invoke('developer:deleteConversation', session, id),
    runAi: (session, conversationId, prompt, backend, selection) => invoke('developer:runAi', session, conversationId, prompt, backend, selection),
    stopAi: session => invoke('developer:stopAi', session),
    onAi: callback => {
      const listener = (_event: Electron.IpcRendererEvent, value: import('../shared/developerWorkbench').DeveloperAiEvent): void => callback(value)
      ipcRenderer.on('developer:ai', listener)
      return () => { ipcRenderer.removeListener('developer:ai', listener) }
    }
  },
  skills: {
    list: () => invoke('skills:list'),
    read: name => invoke('skills:read', name),
    save: input => invoke('skills:save', input),
    import: kind => invoke('skills:import', kind),
    setEnabled: (name, enabled) => invoke('skills:setEnabled', name, enabled),
    remove: (name, revision) => invoke('skills:remove', name, revision)
  },
  itemEditor: {
    onChanged: listener => {
      const handler = (_event: Electron.IpcRendererEvent, change: import('../shared/itemEditor').ItemEditorChange): void => listener(change)
      ipcRenderer.on('itemEditor:changed', handler)
      return () => ipcRenderer.removeListener('itemEditor:changed', handler)
    },
    list: (projectPath: string) => invoke('itemEditor:list', projectPath),
    catalog: (projectPath: string) => invoke('itemEditor:catalog', projectPath),
    save: (projectPath: string, input: import('../shared/itemEditor').ItemEditorSaveInput) => invoke('itemEditor:save', projectPath, input),
    remove: (projectPath: string, id: string, revision: number) => invoke('itemEditor:remove', projectPath, id, revision),
    importTexture: (projectPath: string) => invoke('itemEditor:importTexture', projectPath)
  },
  resourcePacks: {
    list: root => invoke('resource-packs:list', root),
    makeEditable: (root, id) => invoke('resource-packs:makeEditable', root, id),
    create: (root, input) => invoke('resource-packs:create', root, input),
    import: (root, directory) => invoke('resource-packs:import', root, directory),
    read: (root, id, file) => invoke('resource-packs:read', root, id, file),
    previewModel: (root, id, file) => invoke('resource-packs:previewModel', root, id, file),
    thumbnail: (root, id, file) => invoke('resource-packs:thumbnail', root, id, file),
    openModel: (root, id, file) => invoke('resource-packs:openModel', root, id, file),
    saveModel: target => invoke('resource-packs:saveModel', target),
    write: (root, id, file, content, baseline) => invoke('resource-packs:write', root, id, file, content, baseline),
    importAssets: (root, id, directory) => invoke('resource-packs:importAssets', root, id, directory),
    removeFile: (root, id, file, baseline) => invoke('resource-packs:removeFile', root, id, file, baseline),
    validate: (root, id) => invoke('resource-packs:validate', root, id),
    export: (root, id) => invoke('resource-packs:export', root, id),
    deploy: (root, id) => invoke('resource-packs:deploy', root, id)
  },
  serverPlugin: {
    search: (root, query) => invoke('server-plugin:search', root, query),
    dependencyVersions: (root, id) => invoke('server-plugin:dependencyVersions', root, id),
    downloadDependency: (root, versionId) => invoke('server-plugin:downloadDependency', root, versionId),
    profile: projectPath => invoke('server-plugin:profile', projectPath),
    saveProfile: (projectPath, profile) => invoke('server-plugin:saveProfile', projectPath, profile),
    versions: core => invoke('server-plugin:versions', core),
    builds: (core, version) => invoke('server-plugin:builds', core, version),
    importCore: projectPath => invoke('server-plugin:importCore', projectPath),
    dependencies: projectPath => invoke('server-plugin:dependencies', projectPath),
    importDependencies: projectPath => invoke('server-plugin:importDependencies', projectPath),
    removeDependency: (projectPath, fileName) => invoke('server-plugin:removeDependency', projectPath, fileName),
    inspect: projectPath => invoke('server-plugin:inspect', projectPath)
  },
  app: {
    getPlatformInfo: () => platformInfo,
    getVersion: () => invoke('app:version'),
    getChangelog: () => invoke('app:getChangelog'),
    markChangelogPresented: () => invoke('app:markChangelogPresented'),
    checkForUpdates: () => invoke('app:checkForUpdates'),
    getUpdateState: () => invoke('app:getUpdateState'),
    downloadUpdate: () => invoke('app:downloadUpdate'),
    installUpdate: () => invoke('app:installUpdate'),
    updateNow: () => invoke('app:updateNow'),
    reinstallLatest: (confirmed) => invoke('app:reinstallLatest', confirmed),
    onUpdateState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, state: Parameters<typeof listener>[0]): void => listener(presentResult(state, 'app:updateState'))
      ipcRenderer.on('app:updateState', handler)
      return () => ipcRenderer.removeListener('app:updateState', handler)
    },
    onOpenSettings: (listener: () => void) => {
      const handler = (): void => listener()
      ipcRenderer.on('app:openSettings', handler)
      return () => ipcRenderer.removeListener('app:openSettings', handler)
    },
    onOpenView: (listener: (view: SidebarViewId) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: SidebarViewId): void => listener(presentResult(value, 'app:openView'))
      ipcRenderer.on('app:openView', handler)
      return () => ipcRenderer.removeListener('app:openView', handler)
    },
    onDialogRequest: (listener: (request: AppDialogRequest) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, request: AppDialogRequest): void => listener(presentResult(request, 'app:dialogRequested'))
      ipcRenderer.on('app:dialogRequested', handler)
      return () => ipcRenderer.removeListener('app:dialogRequested', handler)
    },
    resolveDialog: (requestId: string, confirmed: boolean) => invoke('app:resolveDialog', requestId, confirmed),
    onCloseRequested: (listener: () => void) => {
      closeRequestListeners.add(listener)
      if (pendingCloseRequest) {
        pendingCloseRequest = false
        listener()
      }
      return () => { closeRequestListeners.delete(listener) }
    },
    resolveClose: (choice, remember) => invoke('window:resolveClose', choice, remember),
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    getFullScreen: () => invoke('window:getFullScreen'),
    setFullScreen: value => invoke('window:setFullScreen', value),
    onFullScreenChanged: listener => {
      const handle = (_event: Electron.IpcRendererEvent, value: boolean) => listener(value)
      ipcRenderer.on('window:fullScreenChanged', handle)
      return () => { ipcRenderer.removeListener('window:fullScreenChanged', handle) }
    },
    close: () => invoke('window:close'),
    openDetachedWindow: (target: DetachedWindowTarget, title: string) => invoke('window:openDetached', target, title),
    getDetachedWindowState: () => invoke('window:getDetachedState'),
    setDetachedWindowAlwaysOnTop: (alwaysOnTop: boolean) => invoke('window:setDetachedAlwaysOnTop', alwaysOnTop)
  },
  downloads: {
    list: () => invoke('downloads:list'),
    retry: (id: string) => invoke('downloads:retry', id),
    cancel: (id: string) => invoke('downloads:cancel', id),
    restart: (id: string) => invoke('downloads:restart', id),
    dismiss: (id: string) => invoke('downloads:dismiss', id),
    clearFinished: () => invoke('downloads:clearFinished'),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: Parameters<typeof listener>[0]): void => listener(presentResult(snapshot, 'downloads:changed'))
      ipcRenderer.on('downloads:changed', handler)
      return () => ipcRenderer.removeListener('downloads:changed', handler)
    }
  },
  project: {
    listLoaderVersions: (refresh?: boolean) => invoke('project:listLoaderVersions', refresh),
    create: (input: ProjectCreateInput) => invoke('project:create', input),
    getDirectory: () => invoke('project:getDirectory'),
    chooseDirectory: () => invoke('project:chooseDirectory'),
    resetDirectory: () => invoke('project:resetDirectory'),
    relocate: (projectPath: string) => invoke('project:relocate', projectPath),
    relocateTo: (projectPath: string) => invoke('project:relocateTo', projectPath),
    relink: (projectPath: string) => invoke('project:relink', projectPath),
    duplicate: (projectPath: string) => invoke('project:duplicate', projectPath),
    listLibrary: () => invoke('project:listLibrary'),
    pinRecent: (projectPath: string, pinned: boolean) => invoke('project:pinRecent', projectPath, pinned),
    checkLocation: (projectPath: string) => invoke('project:checkLocation', projectPath),
    exportBackup: (projectPath: string) => invoke('project:exportBackup', projectPath),
    restoreBackup: () => invoke('project:restoreBackup'),
    createDraft: (message: string) => invoke('project:createDraft', message),
    recordDraftMessage: (message: string, projectPath: string) => invoke('project:recordDraftMessage', message, projectPath),
    initializeDraft: (projectPath: string, backend?: AgentSettings['codingBackend'], modelSelection?: import('../shared/aiSelection').AiModelSelection) => invoke('project:initializeDraft', projectPath, backend, modelSelection),
    rename: (input: ProjectRenameInput) => invoke('project:rename', input),
    open: () => invoke('project:open'),
    openRecent: (projectPath: string) => invoke('project:openRecent', projectPath),
    listRecent: () => invoke('project:listRecent'),
    removeRecent: (projectPath: string) => invoke('project:removeRecent', projectPath),
    deleteProject: (projectPath: string) => invoke('project:delete', projectPath),
    deleteProjectPermanent: (projectPath: string) => invoke('project:deletePermanent', projectPath),
    inspectExisting: (sourceType?: 'folder' | 'zip') => invoke('project:inspectExisting', sourceType),
    onInspectionProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: ExistingProjectInspectionProgress): void => listener(presentResult(progress, 'project:inspectionProgress'))
      ipcRenderer.on('project:inspectionProgress', handler)
      return () => ipcRenderer.removeListener('project:inspectionProgress', handler)
    },
    onAdoptionProgress: listener => {
      const handle = (_event: Electron.IpcRendererEvent, progress: import('../shared/types').AdoptionProgress) => listener(progress)
      ipcRenderer.on('project:adoptionProgress', handle)
      return () => { ipcRenderer.removeListener('project:adoptionProgress', handle) }
    },
    cancelAdoption: id => invoke('project:cancelAdoption', id),
    adoptExisting: (input: ExistingProjectAdoptInput) => invoke('project:adoptExisting', input),
    current: () => invoke('project:current'),
    listChildren: (projectPath: string, relative: string) => invoke('project:listChildren', projectPath, relative),
    listFiles: (projectPath?: string) => invoke('project:listFiles', projectPath),
    listImageAssets: () => invoke('project:listImageAssets'),
    readImageAsset: (relativePath, projectPath, rendition) => invoke('project:readImageAsset', relativePath, projectPath, rendition),
    readModelAsset: (relativePath: string, projectPath: string) => invoke('project:readModelAsset', relativePath, projectPath),
    readFile: (relativePath: string, projectPath?: string) => invoke('project:readFile', relativePath, projectPath),
    writeFile: (relativePath: string, content: string, projectPath?: string) => invoke('project:writeFile', relativePath, content, projectPath),
    readWorkbenchData: (relativePath: string, projectPath?: string) => invoke('project:readWorkbenchData', relativePath, projectPath),
    writeWorkbenchData: (relativePath: string, content: string, projectPath?: string) => invoke('project:writeWorkbenchData', relativePath, content, projectPath),
    createFile: (relativePath: string, content?: string, projectPath?: string) => invoke('project:createFile', relativePath, content, projectPath),
    createDirectory: (relativePath: string, projectPath?: string) => invoke('project:createDirectory', relativePath, projectPath),
    renamePath: (from: string, to: string, projectPath?: string) => invoke('project:renamePath', from, to, projectPath),
    deletePath: (relativePath: string, projectPath?: string) => invoke('project:deletePath', relativePath, projectPath),
    deletePathPermanent: (relativePath: string, projectPath?: string) => invoke('project:deletePathPermanent', relativePath, projectPath),
    deleteWorkbenchData: (relativePath: string, projectPath?: string) => invoke('project:deleteWorkbenchData', relativePath, projectPath),
    reveal: (relativePath?: string, projectPath?: string) => invoke('project:reveal', relativePath, projectPath),
    buildArtifacts: projectPath => invoke('project:buildArtifacts', projectPath),
    fileLinkAction: (projectPath, target, action) => invoke('project:fileLinkAction', projectPath, target, action),
    hasExportArtifact: (projectPath?: string) => invoke('project:hasExportArtifact', projectPath),
    exportArtifact: (input?: { existing: true; projectPath: string }) => invoke('project:exportArtifact', input),
    prepareIde: () => invoke('project:prepareIde'),
    openIde: (projectPath?: string) => invoke('project:openIde', projectPath),
    captureIdea: (prompt: string, projectPath?: string) => invoke('project:captureIdea', prompt, projectPath),
    previewMigration: (input: ProjectMigrationInput) => invoke('project:previewMigration', input),
    migrate: (input: ProjectMigrationInput) => invoke('project:migrate', input),
    onChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: ProjectInfo | null): void => listener(presentResult(value, 'project:changed'))
      ipcRenderer.on('project:changed', handler)
      return () => ipcRenderer.removeListener('project:changed', handler)
    }
  },
  modpack: {
    get: () => invoke('modpack:get'),
    readModsManifest: () => invoke('modpack:readModsManifest'),
    refreshMods: () => invoke('modpack:refreshMods'),
    resumeImport: () => invoke('modpack:resumeImport'),
    cancelImport: () => invoke('modpack:cancelImport'),
    importStatus: () => invoke('modpack:importStatus'),
    getServerPackManifest: () => invoke('modpack:getServerPackManifest'),
    addServerPackMods: () => invoke('modpack:addServerPackMods'),
    removeServerPackMod: (fileName: string) => invoke('modpack:removeServerPackMod', fileName),
    exportServerPack: () => invoke('modpack:exportServerPack'),
    importMods: () => invoke('modpack:importMods'),
    removeMod: (fileName: string) => invoke('modpack:removeMod', fileName),
    createModule: (name: string) => invoke('modpack:createModule', name),
    importModule: (mode: 'copy' | 'link') => invoke('modpack:importModule', mode),
    updateModuleSide: (namespace: string, side: ModpackModuleSide) => invoke('modpack:updateModuleSide', namespace, side),
    removeModule: (namespace: string) => invoke('modpack:removeModule', namespace),
    openModule: (namespace: string) => invoke('modpack:openModule', namespace),
    sync: () => invoke('modpack:sync'),
    listContent: (refresh?: boolean) => invoke('modpack:listContent', refresh),
    configModIdentities: root => invoke('modpack:configModIdentities', root),
    onModsChanged: listener => {
      const handler = (_event: Electron.IpcRendererEvent, projectPath: string): void => listener(presentResult(projectPath, 'modpack:modsChanged'))
      ipcRenderer.on('modpack:modsChanged', handler)
      return () => ipcRenderer.removeListener('modpack:modsChanged', handler)
    },
    contentProjectPath: (contentPath) => invoke('modpack:contentProjectPath', contentPath),
    importContent: (kind, scope) => invoke('modpack:importContent', kind, scope),
    downloadContent: (input) => invoke('modpack:downloadContent', input),
    removeContent: (id) => invoke('modpack:removeContent', id),
    getKeybinds: () => invoke('modpack:getKeybinds'),
    readLock: () => invoke('modpack:readLock'),
    auditLock: () => invoke('modpack:auditLock'),
    manageLock: (operation, projectPath) => invoke('modpack:manageLock', { operation }, projectPath),
    providers: () => invoke('modpack:providers'),
    recommendProviders: () => invoke('modpack:recommendProviders'),
    recommendMcmod: () => invoke('modpack:recommendMcmod'),
    searchProviders: (query, providers, options) => options ? invoke('modpack:searchProviders', query, providers, options) : invoke('modpack:searchProviders', query, providers),
    providerDetails: (provider, projectId) => invoke('modpack:providerDetails', provider, projectId),
    providerReleaseNotes: (provider, projectId, versionId) => invoke('modpack:providerReleaseNotes', provider, projectId, versionId),
    listProviderFiles: (provider, projectId) => invoke('modpack:listProviderFiles', provider, projectId),
    installProviderFile: (provider, projectId, versionId) => invoke('modpack:installProviderFile', provider, projectId, versionId),
    previewMigration: (input) => invoke('modpack:previewMigration', input),
    selectMigrationJar: (input) => invoke('modpack:selectMigrationJar', input),
    createMigration: (input) => invoke('modpack:createMigration', input),
    undoMigration: (migrationId) => invoke('modpack:undoMigration', migrationId),
    migrationHistory: () => invoke('modpack:migrationHistory'),
    onMigrationProgress: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, progress: Parameters<typeof listener>[0]): void => listener(presentResult(progress, 'modpack:migrationProgress'))
      ipcRenderer.on('modpack:migrationProgress', handler)
      return () => ipcRenderer.removeListener('modpack:migrationProgress', handler)
    },
    plan: (concept: unknown) => invoke('modpack:plan', concept),
    applyPlan: (plan: unknown) => invoke('modpack:applyPlan', plan),
    readFtbQuestBook: (projectPath) => invoke('modpack:readFtbQuestBook', projectPath),
    listFtbQuestBackups: (projectPath) => invoke('modpack:listFtbQuestBackups', projectPath),
    restoreFtbQuestBackup: (projectPath, id, baseline) => invoke('modpack:restoreFtbQuestBackup', projectPath, id, baseline),
    ftbQuestIcon: (itemId, projectPath) => invoke('modpack:ftbQuestIcon', itemId, projectPath),
    inspectFtbQuestIcon: (input, projectPath, remote) => invoke('modpack:inspectFtbQuestIcon', input, projectPath, remote),
    refreshFtbQuestResources: (projectPath, input) => invoke('modpack:refreshFtbQuestResources', projectPath, input),
    ftbQuestItemNames: (itemIds, projectPath) => invoke('modpack:ftbQuestItemNames', itemIds, projectPath),
    ftbDependencyTexture: (projectPath) => invoke('modpack:ftbQuestDependencyTexture', projectPath),
    ftbQuestShapes: (projectPath) => invoke('modpack:ftbQuestShapes', projectPath),
    saveFtbQuestBook: (book, projectPath) => invoke('modpack:saveFtbQuestBook', book, projectPath),
    writeFtbQuest: (input: unknown) => invoke('modpack:writeFtbQuest', input),
    writePatchouliBook: (input: unknown) => invoke('modpack:writePatchouliBook', input),
    readPatchouliBooks: () => invoke('modpack:readPatchouliBooks'),
    applyKeybindPreset: (input: unknown, allowConflicts?: boolean) => invoke('modpack:applyKeybindPreset', input, allowConflicts),
    buildServerPack: (input: unknown) => invoke('modpack:buildServerPack', input),
    installServerRuntime: (input: unknown) => invoke('modpack:installServerRuntime', input),
    verifyServerJoin: (input: unknown) => invoke('modpack:verifyServerJoin', input),
    runServerScenario: (input: unknown) => invoke('modpack:runServerScenario', input),
    pickScenarioJars: () => invoke('modpack:pickScenarioJars'),
    removeScenarioJar: (file: string) => invoke('modpack:removeScenarioJar', file),
    getServerState: () => invoke('modpack:getServerState'),
    startServer: (input: unknown) => invoke('modpack:startServer', input),
    stopServer: () => invoke('modpack:stopServer'),
    restartServer: (input: unknown) => invoke('modpack:restartServer', input),
    sendServerCommand: (command: string) => invoke('modpack:sendServerCommand', command),
    onServerState: (listener: (state: LocalServerState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: LocalServerState): void => listener(presentResult(value, 'local-server:state'))
      ipcRenderer.on('local-server:state', handler)
      return () => ipcRenderer.removeListener('local-server:state', handler)
    },
    onServerEvent: (listener: (event: LocalServerEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: LocalServerEvent): void => listener(presentResult(value, 'local-server:event'))
      ipcRenderer.on('local-server:event', handler)
      return () => ipcRenderer.removeListener('local-server:event', handler)
    },
    listOptimizationProfiles: () => invoke('modpack:listOptimizationProfiles'),
    applyOptimizationProfile: (input: unknown) => invoke('modpack:applyOptimizationProfile', input),
    listManualMods: () => invoke('modpack:listManualMods'),
    searchMcmod: (query: string) => invoke('modpack:searchMcmod', query),
    listMcmodFiles: (projectId: string) => invoke('modpack:listMcmodFiles', projectId),
    beginMcmodDownload: (projectId: string, fileKey: string) => invoke('modpack:beginMcmodDownload', projectId, fileKey),
    refreshMcmodCaptcha: (sessionId: string) => invoke('modpack:refreshMcmodCaptcha', sessionId),
    submitMcmodCaptcha: (sessionId: string, captcha: string) => invoke('modpack:submitMcmodCaptcha', sessionId, captcha)
  },
  build: {
    preflight: (projectPath?: string) => invoke('build:preflight', projectPath),
    onProgress: (listener: (event: PipelineEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: PipelineEvent): void => listener(presentResult(value, 'build:progress'))
      ipcRenderer.on('build:progress', handler)
      return () => ipcRenderer.removeListener('build:progress', handler)
    }
  },
  snapshots: {
    create: (label: string, projectPath?: string) => invoke('snapshots:create', label, projectPath),
    list: (projectPath?: string) => invoke('snapshots:list', projectPath),
    storage: (projectPath?: string) => invoke('snapshots:storage', projectPath),
    onStorageChanged: (listener: (status: SnapshotStorageInfo) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, status: SnapshotStorageInfo): void => listener(presentResult(status, 'snapshots:storageChanged'))
      ipcRenderer.on('snapshots:storageChanged', handler)
      return () => ipcRenderer.removeListener('snapshots:storageChanged', handler)
    },
    restore: (id: string, projectPath?: string) => invoke('snapshots:restore', id, projectPath),
    delete: (id: string, projectPath?: string) => invoke('snapshots:delete', id, projectPath),
    deleteMany: (ids: string[], projectPath?: string) => invoke('snapshots:deleteMany', ids, projectPath)
  },
  settings: {
    pickBackground: () => invoke('settings:pickBackground'),
    revealSecret: (key) => invoke('settings:revealSecret', key),
    getAgent: () => invoke('settings:getAgent'),
    saveAgent: (settings) => invoke('settings:saveAgent', settings),
    onAppearanceChanged: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, appearance: import('../shared/appTheme').AppAppearance): void => listener(appearance)
      ipcRenderer.on('settings:appearance', handler)
      return () => ipcRenderer.removeListener('settings:appearance', handler)
    },
    listAgentModels: (kind: ExternalAgentKind, configuration: ExternalAgentConfiguration) => invoke('settings:listAgentModels', kind, configuration),
    scanGradle: () => invoke('settings:scanGradle'),
    scanJavaHomes: (): Promise<DetectedJavaHome[]> => invoke('settings:scanJavaHomes'),
    probeJavaHome: (home: string): Promise<JavaProbeOutcome> => invoke('settings:probeJavaHome', home),
    pickJavaHome: (): Promise<string | null> => invoke('settings:pickJavaHome')
  },
  contributions: {
    getState: () => invoke('contributions:getState'),
    beginConsent: () => invoke('contributions:beginConsent'),
    enable: (token, version) => invoke('contributions:enable', token, version),
    disable: () => invoke('contributions:disable'),
    preview: () => invoke('contributions:preview')
  },
  diagnostics: {
    reportError: (error, operation = 'page-error') => sendRendererDiagnostic({ subsystem: 'renderer', operation, phase: 'error', level: 'error', message: error.message, error }),
    reportEvent: event => sendRendererDiagnostic({ subsystem: 'renderer-ui', operation: event.operation, phase: 'event', message: event.operation, data: event.data }),
    savePageSnapshot: page => invoke('diagnostics:savePageSnapshot', page),
    pickAttachments: () => invoke('diagnostics:pickAttachments'),
    readState: limit => invoke('diagnostics:readState', limit),
    exportLogs: (pages, options) => invoke('diagnostics:exportLogs', pages, options)
  },
  device: {
    getState: () => invoke('device:getState'),
    getProfile: (force?: boolean) => invoke('device:getProfile', force),
    authorize: () => invoke('device:authorize'),
    cancelAuthorization: () => invoke('device:cancelAuthorization'),
    disconnectLocal: () => invoke('device:disconnectLocal'),
    refreshUsage: (options?: { force?: boolean; account?: string; balanceOnly?: boolean }) => invoke('device:refreshUsage', options),
    getAiPreferences: () => invoke('device:getAiPreferences'),
    saveAiPreferences: (preferences: BeginnerAiPreferences) => invoke('device:saveAiPreferences', preferences),
    listModels: (force?: boolean) => invoke('device:listModels', force),
    getModelPolicy: () => invoke('device:getModelPolicy'),
    onModelPolicy: listener => {
      const handler = (_event: Electron.IpcRendererEvent, value: import('../shared/modelPolicy').ModelPolicy) => listener(value)
      ipcRenderer.on('device:modelPolicy', handler)
      return () => ipcRenderer.removeListener('device:modelPolicy', handler)
    },
    getModelCatalog: (force?: boolean, cached?: boolean) => invoke('device:getModelCatalog', force, cached),
    discoverModels: () => invoke('device:discoverModels'),
    refreshConnections: () => invoke('device:refreshConnections'),
    resetModelSelection: (surface: 'workspace' | 'inspiration') => invoke('device:resetModelSelection', surface),
    onAiSelection: (listener: (value: { surface: 'workspace' | 'inspiration'; selection?: import('../shared/aiSelection').AiModelSelection }) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]): void => listener(value)
      ipcRenderer.on('device:aiSelection', handler)
      return () => ipcRenderer.removeListener('device:aiSelection', handler)
    },
    onAiPreferences: (listener: (value: BeginnerAiPreferences) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BeginnerAiPreferences): void => listener(value)
      ipcRenderer.on('device:aiPreferences', handler)
      return () => ipcRenderer.removeListener('device:aiPreferences', handler)
    },
    selectModel: (model: string, selection?: import('../shared/quotaModels').QuotaModelSelection, target?: { projectPath: string; conversationId: string }) => invoke('device:selectModel', model, selection, target),
    prepareModelForSend: (selection: import('../shared/aiSelection').AiModelSelection) => invoke('device:prepareModelForSend', selection),
    openSite: (path?: string) => invoke('device:openSite', path),
    onState: (listener: (state: DeviceConnectionState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: DeviceConnectionState): void => listener(presentResult(value, 'device:state'))
      ipcRenderer.on('device:state', handler)
      return () => ipcRenderer.removeListener('device:state', handler)
    }
  },
  remote: {
    collaborationInvite: {
      current: () => ipcRenderer.invoke('collaboration-invite:current'),
      advance: (id, login) => ipcRenderer.invoke('collaboration-invite:advance', id, login),
      finish: id => ipcRenderer.invoke('collaboration-invite:finish', id),
      onChanged: listener => {
        const changed = () => listener()
        ipcRenderer.on('collaboration-invite:changed', changed)
        return () => ipcRenderer.removeListener('collaboration-invite:changed', changed)
      }
    },
    getState: () => invoke('remote:getState'),
    start: () => invoke('remote:start'),
    stop: () => invoke('remote:stop'),
    overview: (refresh) => invoke('remote:overview', refresh),
    register: (reauthorize?: boolean) => invoke('remote:register', reauthorize),
    disconnect: () => invoke('remote:disconnect'),
    cloud: {
      connect: () => invoke('remote:cloud:connect'),
      overview: () => invoke('remote:cloud:overview'),
      prices: () => invoke('remote:cloud:prices'),
      quote: spec => invoke('remote:cloud:quote', spec),
      orders: cursor => invoke('remote:cloud:orders', cursor),
      order: id => invoke('remote:cloud:order', id),
      openOrder: id => invoke('remote:cloud:openOrder', id),
      openSite: destination => invoke('remote:cloud:openSite', destination),
      rememberKey: (projectId, recoveryKey, versionId) => invoke('remote:cloud:rememberKey', projectId, recoveryKey, versionId),
      migrateLegacyKeys: approve => invoke('remote:cloud:migrateLegacyKeys', approve),
      uploadProject: path => invoke('remote:cloud:uploadProject', path),
      openProject: (id, key) => invoke('remote:cloud:openProject', id, key),
    },
    exchange: {
      activePhoneTransfer: () => invoke('remote:exchange:activePhoneTransfer'),
      cancelPhoneTransfer: id => invoke('remote:exchange:cancelPhoneTransfer', id),
      onPhoneTransfer: listener => {
        const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]) => listener(value)
        ipcRenderer.on('remote:project-transfer', handler)
        return () => ipcRenderer.removeListener('remote:project-transfer', handler)
      },
      overview: () => invoke('remote:exchange:overview'),
      progress: () => invoke('remote:exchange:progress'),
      projects: () => invoke('remote:exchange:projects'),
      projectId: path => invoke('remote:exchange:projectId', path),
      conversations: projectId => invoke('remote:exchange:conversations', projectId),
      prepare: (projectId, conversations, baseRevision) => invoke('remote:exchange:prepare', projectId, conversations, baseRevision),
      localPackages: () => invoke('remote:exchange:localPackages'),
      previewReceived: (id, projectPath) => invoke('remote:exchange:previewReceived', id, projectPath),
      removeLocal: id => invoke('remote:exchange:removeLocal', id),
      pause: () => invoke('remote:exchange:pause'),
      saveStorage: (packageId, kind, recoveryKey, retentionDays) => invoke('remote:exchange:saveStorage', packageId, kind, recoveryKey, retentionDays),
      restoreStorage: (id, recoveryKey, projectPath) => invoke('remote:exchange:restoreStorage', id, recoveryKey, projectPath),
      installCopy: id => invoke('remote:exchange:installCopy', id),
      apply: (id, localRevision) => invoke('remote:exchange:apply', id, localRevision),
      applyStorage: (id, localRevision, projectPath) => invoke('remote:exchange:applyStorage', id, localRevision, projectPath),
      deleteStorageVersion: id => invoke('remote:exchange:deleteStorageVersion', id),
      openStorage: () => invoke('remote:exchange:openStorage'),
    },
    onState: (listener: (state: RemoteConnectionState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: RemoteConnectionState): void => listener(presentResult(value, 'remote:state'))
      ipcRenderer.on('remote:state', handler)
      return () => ipcRenderer.removeListener('remote:state', handler)
    }
  },
  stagedPlans: {
    list: projectPath => invoke('stagedPlans:list', projectPath),
    create: (projectPath, input) => invoke('stagedPlans:create', projectPath, input),
    updateStage: (projectPath, planId, stageId, patch) => invoke('stagedPlans:updateStage', projectPath, planId, stageId, patch),
    addStage: (projectPath, planId, input, afterStageId) => invoke('stagedPlans:addStage', projectPath, planId, input, afterStageId),
    removeStage: (projectPath, planId, stageId) => invoke('stagedPlans:removeStage', projectPath, planId, stageId),
    moveStage: (projectPath, planId, stageId, toIndex) => invoke('stagedPlans:moveStage', projectPath, planId, stageId, toIndex),
    setAutoAdvance: (projectPath, planId, enabled) => invoke('stagedPlans:setAutoAdvance', projectPath, planId, enabled),
    remove: (projectPath, planId) => invoke('stagedPlans:remove', projectPath, planId),
    startStage: (projectPath, planId) => invoke('stagedPlans:startStage', projectPath, planId),
    retryStage: (projectPath, planId) => invoke('stagedPlans:retryStage', projectPath, planId),
    skipStage: (projectPath, planId) => invoke('stagedPlans:skipStage', projectPath, planId)
  },
  mcpBridge: {
    getState: () => invoke('mcp-bridge:getState'),
    setEnabled: (enabled: boolean) => invoke('mcp-bridge:setEnabled', enabled),
    onState: (listener: (state: McpBridgeState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: McpBridgeState): void => listener(presentResult(value, 'mcp-bridge:state'))
      ipcRenderer.on('mcp-bridge:state', handler)
      return () => ipcRenderer.removeListener('mcp-bridge:state', handler)
    }
  },
  ai: {
    listQuestions: () => invoke('ai:listQuestions'),
    answerQuestion: (context, answers) => invoke('ai:answerQuestion', context, answers),
    dismissQuestion: context => invoke('ai:dismissQuestion', context),
    onQuestionsChanged: listener => {
      const handler = (): void => listener()
      ipcRenderer.on('ai:questionsChanged', handler)
      return () => ipcRenderer.removeListener('ai:questionsChanged', handler)
    },
    listApprovals: () => invoke('ai:listApprovals'),
    respondApproval: (id, decision) => invoke('ai:respondApproval', id, decision),
    onApprovalsChanged: listener => {
      const handler = (): void => listener()
      ipcRenderer.on('ai:approvalsChanged', handler)
      return () => ipcRenderer.removeListener('ai:approvalsChanged', handler)
    },
    createCode: (prompt: string, sessionId?: string, backend?: AgentSettings['codingBackend'], executionProfile?: AiExecutionProfile, options?: AiCreateCodeOptions) => invoke('ai:createCode', prompt, sessionId, backend, executionProfile, options),
    pickAttachments: (kind, projectPath) => invoke('ai:pickAttachments', kind, projectPath),
    importAttachments: async (files, projectPath) => {
      if (!Array.isArray(files)) throw new Error('附件数据无效')
      const sources: AiAttachmentSource[] = await Promise.all(files.map(async (file) => {
        const filePath = webUtils.getPathForFile(file)
        if (filePath) return { path: filePath }
        if (file.size > MAX_INLINE_ATTACHMENT_BYTES) throw new Error('粘贴的单个附件不能超过 32 MB，请保存为文件后拖入')
        return { name: file.name || 'clipboard.png', bytes: new Uint8Array(await file.arrayBuffer()) }
      }))
      return invoke('ai:importAttachments', sources, projectPath)
    },
    validateAttachments: (attachments, projectPath) => invoke('ai:validateAttachments', attachments, projectPath),
    cancelCode: (sessionId?: string, projectPath?: string, conversationId?: string, expectedRunId?: string) => invoke('ai:cancelCode', sessionId, projectPath, conversationId, expectedRunId),
    clearQuotaCredentials: () => invoke('ai:clearQuotaCredentials'),
    onRunElapsed: listener => {
      const handler = (_event: Electron.IpcRendererEvent, values: import('../shared/aiRunTiming').LiveRunElapsed[]): void => listener(values)
      ipcRenderer.on('ai:runElapsed', handler)
      return () => ipcRenderer.removeListener('ai:runElapsed', handler)
    },
    onTaskStateChanged: listener => {
      const handler = (_event: Electron.IpcRendererEvent, projectPath: string, revision: number, conversationId?: string): void => listener(projectPath, revision, conversationId)
      ipcRenderer.on('ai:taskStateChanged', handler)
      return () => ipcRenderer.removeListener('ai:taskStateChanged', handler)
    },
    getRecovery: (projectPath?: string, conversationId?: string) => invoke('ai:getRecovery', projectPath, conversationId),
    steer: (project, id, generation, input) => invoke('ai:steer', project, id, generation, input),
    followups: (project, id, generation, action, value) => invoke('ai:followups', project, id, generation, action, value),
    getProjectTaskState: (projectPath?: string, conversationId?: string) => invoke('ai:getProjectTaskState', projectPath, conversationId),
    updateModelSelection: (selection: import('../shared/aiSelection').SurfaceAiSelection, target: { projectPath: string; surface: 'workspace' | 'inspiration'; conversationId: string }) => invoke('ai:updateModelSelection', selection, target),
    resumeRecovery: (projectPath?: string, conversationId?: string, features?: import('../shared/workbenchFeatures').WorkbenchFeatures, modelSelection?: import('../shared/aiSelection').SurfaceAiSelection, request?: import('../shared/types').AiRecoveryRequest) => invoke('ai:resumeRecovery', projectPath, conversationId, features, modelSelection, request),
    switchBackend: (backend: AgentSettings['codingBackend'], projectPath?: string, sessionScope?: string, switchId?: number, modelSelection?: import('../shared/aiSelection').SurfaceAiSelection) => invoke('ai:switchBackend', backend, projectPath, sessionScope, switchId, modelSelection),
    onBackendReady: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]): void => listener(presentResult(value, 'ai:backendReady'))
      ipcRenderer.on('ai:backendReady', handler)
      return () => ipcRenderer.removeListener('ai:backendReady', handler)
    },
    restoreRecovery: (conversationId?: string, projectPath?: string) => invoke('ai:restoreRecovery', conversationId, projectPath),
    onProgress: (listener: (event: PipelineEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: PipelineEvent): void => listener(presentResult(value, 'ai:progress'))
      ipcRenderer.on('ai:progress', handler)
      return () => ipcRenderer.removeListener('ai:progress', handler)
    },
    onOutput: (listener: (event: AiOutputEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: AiOutputEvent): void => listener(presentResult(value, 'ai:output'))
      ipcRenderer.on('ai:output', handler)
      return () => ipcRenderer.removeListener('ai:output', handler)
    }
  },
  conversations: {
    specialistSession: (projectPath: string, taskId: string, offset?: number, limit?: number) => invoke('specialists:session', projectPath, taskId, offset, limit),
    onRemoteUser: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]): void => listener(value)
      ipcRenderer.on('conversations:remoteUser', handler)
      return () => ipcRenderer.removeListener('conversations:remoteUser', handler)
    },
    onTitleUpdated: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]): void => listener(value)
      ipcRenderer.on('conversations:titleUpdated', handler)
      return () => ipcRenderer.removeListener('conversations:titleUpdated', handler)
    },
    list: (projectPath: string, surface?: AiSurface, includeArchived?: boolean) => invoke('conversations:list', projectPath, surface, includeArchived),
    read: (projectPath: string, conversationId: string) => invoke('conversations:read', projectPath, conversationId),
    readProjection: (projectPath: string, conversationId: string) => invoke('conversations:readProjection', projectPath, conversationId),
    turnPreviews: (projectPath: string, conversationId: string, generation: number, anchors: import('../shared/types').ConversationTurnAnchor[]) => invoke('conversations:turnPreviews', projectPath, conversationId, generation, anchors),
    historyPage: (projectPath: string, conversationId: string, input?: import('../shared/types').ConversationHistoryPageInput) => invoke('conversations:historyPage', projectPath, conversationId, input),
    saveHistoryWindow: (projectPath: string, conversationId: string, generation: number, token: string, start: number, items: unknown[]) => invoke('conversations:saveHistoryWindow', projectPath, conversationId, generation, token, start, items),
    deleteHistoryItem: (projectPath: string, conversationId: string, generation: number, itemId: string) => invoke('conversations:deleteHistoryItem', projectPath, conversationId, generation, itemId),
    create: (projectPath: string, input: ConversationCreateInput) => invoke('conversations:create', projectPath, input),
    ensureProjection: (projectPath: string, input: ConversationCreateInput) => invoke('conversations:ensureProjection', projectPath, input),
    saveView: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view'], title?: string) => invoke('conversations:saveView', projectPath, conversationId, generation, view, title),
    saveProjection: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view'], title?: string) => invoke('conversations:saveProjection', projectPath, conversationId, generation, view, title),
    replaceView: (projectPath: string, conversationId: string, generation: number, view: ConversationDocument['view']) => invoke('conversations:replaceView', projectPath, conversationId, generation, view),
    recentReplyRate: (projectPath: string, conversationId: string) => invoke('conversations:recentReplyRate', projectPath, conversationId),
    eventsSince: (projectPath: string, conversationId: string, generation: number, afterSequence?: number, limit?: number) => invoke('conversations:eventsSince', projectPath, conversationId, generation, afterSequence, limit),
    fork: (projectPath: string, input: ConversationForkInput) => invoke('conversations:fork', projectPath, input),
    move: (source, target, id) => invoke('conversations:move', source, target, id),
    archive: (projectPath: string, conversationId: string, archived: boolean) => invoke('conversations:archive', projectPath, conversationId, archived),
    rename: (projectPath: string, conversationId: string, title: string) => invoke('conversations:rename', projectPath, conversationId, title),
    pin: (projectPath: string, conversationId: string, pinned: boolean) => invoke('conversations:pin', projectPath, conversationId, pinned),
    generateTitle: (projectPath: string, conversationId: string, userText: string, answer: string, backend: import('../shared/types').CodingBackend, modelSelection?: import('../shared/aiSelection').AiModelSelection) => invoke('conversations:generateTitle', projectPath, conversationId, userText, answer, backend, modelSelection),
    delete: (projectPath: string, conversationId: string) => invoke('conversations:delete', projectPath, conversationId),
    flush: () => invoke('conversations:flush')
  },
  beginnerCodex: {
    prepare: (projectPath, selection, conversationId) => invoke('beginner-codex:prepare', projectPath, selection, conversationId),
    onProgress: (listener: (progress: BeginnerCodexProgress) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: BeginnerCodexProgress): void => listener(presentResult(value, 'beginner-codex:progress'))
      ipcRenderer.on('beginner-codex:progress', handler)
      return () => ipcRenderer.removeListener('beginner-codex:progress', handler)
    }
  },
  externalAgents: {
    detect: () => invoke('external-agents:detect'),
    scanLocal: (readOnly) => invoke('external-agents:scanLocal', readOnly),
    configure: (kind: ExternalAgentKind, settings: ExternalAgentConfiguration) => invoke('external-agents:configure', kind, settings),
    history: (kind: ExternalAgentKind) => invoke('external-agents:history', kind),
    install: (kind: ExternalAgentKind) => invoke('external-agents:install', kind),
    openDocs: (kind: ExternalAgentKind) => invoke('external-agents:openDocs', kind),
    launch: (kind: ExternalAgentKind) => invoke('external-agents:launch', kind),
    listProfiles: () => invoke('external-agents:listProfiles'),
    saveProfile: (profile: CodexProfileInput) => invoke('external-agents:saveProfile', profile),
    deleteProfile: (id: string) => invoke('external-agents:deleteProfile', id),
    setActiveProfile: (id: string) => invoke('external-agents:setActiveProfile', id),
    testConnection: (input: { baseUrl: string; apiKey?: string; id?: string }) => invoke('external-agents:testConnection', input)
  },
  blockbench: {
    show: (bounds: BlockbenchBounds) => invoke('blockbench:show', bounds),
    hide: () => invoke('blockbench:hide'),
    openProject: () => invoke('blockbench:openProject'),
    openYsm: () => invoke('blockbench:openYsm'),
    saveProject: () => invoke('blockbench:saveProject'),
    setTheme: (theme: 'light' | 'dark', preset?: import('../shared/appTheme').ThemePreset, custom?: import('../shared/appTheme').CustomThemeColors) => invoke('blockbench:setTheme', theme, preset, custom),
    runAction: (action: string) => invoke('blockbench:runAction', action),
    execute: (action: BlockbenchAction) => invoke('blockbench:execute', action),
    executeActions: (actions: BlockbenchAction[], expectedRevision?: string) => invoke('blockbench:executeActions', actions, expectedRevision),
    projectState: () => invoke('blockbench:projectState'),
    validate: () => invoke('blockbench:validate'),
    captureViews: (request = {}) => invoke('blockbench:captureViews', request),
    setAssetMetadata: (metadata: BlockbenchAssetMetadata) => invoke('blockbench:setAssetMetadata', metadata),
    saveAssetBundle: (request: BlockbenchAssetSaveRequest) => invoke('blockbench:saveAssetBundle', request),
    history: () => invoke('blockbench:history'),
    createCheckpoint: (label?: string) => invoke('blockbench:createCheckpoint', label),
    restoreHistory: (id: string) => invoke('blockbench:restoreHistory', id),
    getState: () => invoke('blockbench:getState'),
    onState: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, value: Parameters<typeof listener>[0]): void => listener(presentResult(value, 'blockbench:state'))
      ipcRenderer.on('blockbench:state', handler)
      void invoke('blockbench:getState').then(listener)
      return () => ipcRenderer.removeListener('blockbench:state', handler)
    }
  },
  assetIntent: {
    compile: (intent: AssetIntentProgram) => invoke('asset-intent:compile', intent),
    preview: (intent: AssetIntentProgram, request: BlockbenchCaptureRequest = {}, expectedRevision?: string) => invoke('asset-intent:preview', intent, request, expectedRevision),
    apply: (intent: AssetIntentProgram, expectedRevision?: string) => invoke('asset-intent:apply', intent, expectedRevision)
  },
  assetRefinement: {
    compile: (refinement: AssetRefinementProgram) => invoke('asset-refinement:compile', refinement),
    preview: (refinement: AssetRefinementProgram, request: BlockbenchCaptureRequest = {}, expectedRevision?: string) => invoke('asset-refinement:preview', refinement, request, expectedRevision),
    apply: (refinement: AssetRefinementProgram, expectedRevision?: string) => invoke('asset-refinement:apply', refinement, expectedRevision)
  },
  advancedAsset: {
    compile: (program: AdvancedAssetProgram, variantId = 'base') => invoke('advanced-asset:compile', program, variantId),
    preview: (program: AdvancedAssetProgram, request: BlockbenchCaptureRequest = {}, options: AdvancedAssetPreviewOptions = {}, expectedRevision?: string) => invoke('advanced-asset:preview', program, request, options, expectedRevision),
    apply: (program: AdvancedAssetProgram, variantId = 'base', expectedRevision?: string) => invoke('advanced-asset:apply', program, variantId, expectedRevision)
  },
  referenceAsset: {
    compile: (program: ReferenceImageAssetProgram) => invoke('reference-asset:compile', program),
    preview: (program: ReferenceImageAssetProgram, request: BlockbenchCaptureRequest = {}, expectedRevision?: string) => invoke('reference-asset:preview', program, request, expectedRevision),
    apply: (program: ReferenceImageAssetProgram, expectedRevision?: string) => invoke('reference-asset:apply', program, expectedRevision)
  },
  assetVisualReview: {
    current: (request: BlockbenchCaptureRequest = {}) => invoke('asset-visual-review:current', request)
  },
  mappings: {
    search: (version: string, query: string, limit?: number) => invoke('mappings:search', version, query, limit),
    getClass: (version: string, className: string, memberQuery?: string) =>
      invoke('mappings:getClass', version, className, memberQuery),
    openSource: (version: string) => invoke('mappings:openSource', version),
    openLoaderDocs: (loader) => invoke('mappings:openLoaderDocs', loader)
  },
  localTest: {
    getState: () => invoke('local-test:getState'),
    start: (options: LocalTestOptions) => invoke('local-test:start', options),
    stop: () => invoke('local-test:stop'),
    onState: (listener: (state: LocalTestState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, state: LocalTestState): void => listener(presentResult(state, 'local-test:state'))
      ipcRenderer.on('local-test:state', handler)
      return () => ipcRenderer.removeListener('local-test:state', handler)
    }
  },
  minecraft: {
    playerTest: (projectPath: string, category: 'session' | 'observe' | 'action' | 'capture' | 'scenario', input: Record<string, unknown>) => invoke('minecraft:playerTest', projectPath, category, input),
    getState: () => invoke('minecraft:getState'),
    prepare: () => invoke('minecraft:prepare'),
    cancelPreparation: () => invoke('minecraft:cancelPreparation'),
    restartPreparation: () => invoke('minecraft:restartPreparation'),
    buildProject: (projectPath?: string) => invoke('minecraft:buildProject', projectPath),
    launch: (options: MinecraftLaunchOptions) => invoke('minecraft:launch', options),
    testLaunch: (options: MinecraftLaunchOptions) => invoke('minecraft:testLaunch', options),
    headlessSmokeTest: () => invoke('minecraft:headlessSmokeTest'),
    openHeadlessMcLogin: () => invoke('minecraft:openHeadlessMcLogin'),
    stop: () => invoke('minecraft:stop'),
    syncProjectMod: () => invoke('minecraft:syncProjectMod'),
    syncModpack: () => invoke('minecraft:syncModpack'),
    syncKubeJsServerScripts: () => invoke('minecraft:syncKubeJsServerScripts'),
    importMods: () => invoke('minecraft:importMods'),
    removeMod: (name: string) => invoke('minecraft:removeMod', name),
    listMods: () => invoke('minecraft:listMods'),
    onState: (listener: (state: MinecraftRuntimeState) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: MinecraftRuntimeState): void => listener(presentResult(value, 'minecraft:state'))
      ipcRenderer.on('minecraft:state', handler)
      return () => ipcRenderer.removeListener('minecraft:state', handler)
    },
    onEvent: (listener: (event: MinecraftRuntimeEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: MinecraftRuntimeEvent): void => listener(presentResult(value, 'minecraft:event'))
      ipcRenderer.on('minecraft:event', handler)
      return () => ipcRenderer.removeListener('minecraft:event', handler)
    }
  },
  production: {
    sounds: {
      list: (projectPath: string, refresh?: boolean) => invoke('sounds:list', projectPath, refresh),
      preview: (projectPath: string, id: string, download?: boolean) => invoke('sounds:preview', projectPath, id, download),
      saveEvent: (projectPath: string, input: import('../shared/soundLibrary').SoundEventSave) => invoke('sounds:saveEvent', projectPath, input),
      import: (projectPath: string, input: import('../shared/soundLibrary').SoundImportOptions) => invoke('sounds:import', projectPath, input),
      addFolder: (projectPath: string, minecraft?: boolean) => invoke('sounds:addFolder', projectPath, minecraft),
      removeFolder: (projectPath: string, id: string) => invoke('sounds:removeFolder', projectPath, id),
      fetchVanilla: (projectPath: string) => invoke('sounds:fetchVanilla', projectPath),
      cancel: (projectPath: string) => invoke('sounds:cancel', projectPath),
      process: (projectPath: string, input: import('../shared/soundLibrary').SoundProcessOptions) => invoke('sounds:process', projectPath, input),
      saveRendered: (projectPath: string, eventId: string, wav: Uint8Array, stream: boolean) => invoke('sounds:saveRendered', projectPath, eventId, wav, stream),
      renderEffect: (projectPath: string, draft: import('../shared/soundStudio').StudioDraft) => invoke('sounds:renderEffect', projectPath, draft),
      onRenderRequest: (listener: (request: { id: string; draft: import('../shared/soundStudio').StudioDraft }) => void) => {
        const handler = (_event: Electron.IpcRendererEvent, request: { id: string; draft: import('../shared/soundStudio').StudioDraft }): void => listener(request)
        ipcRenderer.on('sounds:renderRequest', handler)
        return () => ipcRenderer.removeListener('sounds:renderRequest', handler)
      },
      completeRender: (id: string, bytes?: Uint8Array, error?: string) => ipcRenderer.send('sounds:renderComplete', id, bytes, error),
      readDraft: (projectPath: string) => invoke('sounds:readDraft', projectPath),
      saveDraft: (projectPath: string, value: string) => invoke('sounds:saveDraft', projectPath, value),
      exportMidi: (projectPath: string, bytes: Uint8Array) => invoke('sounds:exportMidi', projectPath, bytes),
      undo: (projectPath: string) => invoke('sounds:undo', projectPath),
      clearCache: (projectPath: string) => invoke('sounds:clearCache', projectPath)
    },
    relationships: {
      list: () => invoke('relationships:list'),
      providers: () => invoke('relationships:providers'),
      search: (query: string, providers?: AddonSearchProvider[]) => invoke('relationships:search', query, providers),
      recommendations: () => invoke('relationships:recommendations'),
      versions: (provider: AddonSearchProvider, projectId: string) => invoke('relationships:versions', provider, projectId),
      installPlatform: (input: AddonPlatformInstallInput) => invoke('relationships:installPlatform', input),
      prepare: (input: AddonPrepareInput) => invoke('relationships:prepare', input),
      beginImport: () => invoke('relationships:beginImport'),
      confirmImport: (batchId: string, selections: AddonImportSelection[]) => invoke('relationships:confirmImport', batchId, selections),
      cancelImport: (batchId: string) => invoke('relationships:cancelImport', batchId),
      linkProject: () => invoke('relationships:linkProject'),
      importSource: (relationshipId: string, sourceType: 'archive' | 'folder') => invoke('relationships:importSource', relationshipId, sourceType),
      setRole: (relationshipId: string, role: AddonRelationshipRole) => invoke('relationships:setRole', relationshipId, role),
      remove: (relationshipId: string) => invoke('relationships:remove', relationshipId),
      audit: () => invoke('relationships:audit'),
      beginMcmodDownload: (projectId: string, fileKey: string) => invoke('relationships:beginMcmodDownload', projectId, fileKey),
      refreshMcmodCaptcha: (sessionId: string) => invoke('relationships:refreshMcmodCaptcha', sessionId),
      submitMcmodCaptcha: (sessionId: string, captcha: string, role: AddonRelationshipRole) => invoke('relationships:submitMcmodCaptcha', sessionId, captcha, role)
    },
    dependencies: {
      search: (query: string, offset?: number) => invoke('dependencies:search', query, offset),
      versions: (projectId: string) => invoke('dependencies:versions', projectId),
      list: () => invoke('dependencies:list'),
      install: (input: DependencyInstallInput) => invoke('dependencies:install', input),
      installMaven: (input: MavenDependencyInput) => invoke('dependencies:installMaven', input),
      audit: () => invoke('dependencies:audit'),
      remove: (projectId: string) => invoke('dependencies:remove', projectId)
    },
    git: {
      status: () => invoke('git:status'),
      initialize: () => invoke('git:initialize'),
      diff: (relativePath?: string) => invoke('git:diff', relativePath),
      commit: (input: GitCommitInput) => invoke('git:commit', input),
      createBranch: (name: string) => invoke('git:createBranch', name),
      listRemotes: () => invoke('git:listRemotes'),
      addRemote: (name: string, url: string) => invoke('git:addRemote', name, url),
      removeRemote: (name: string) => invoke('git:removeRemote', name),
      fetch: (remote?: string) => invoke('git:fetch', remote),
      pull: (remote?: string, branch?: string) => invoke('git:pull', remote, branch),
      push: (remote?: string, branch?: string) => invoke('git:push', remote, branch),
      merge: (branch: string) => invoke('git:merge', branch),
      rebase: (branch: string) => invoke('git:rebase', branch),
      pullRequestUrl: (remote?: string) => invoke('git:pullRequestUrl', remote)
    },
    remoteBuild: {
      getGiteeSettings: () => invoke('remote-build:gitee:getSettings'),
      saveGiteeSettings: (settings) => invoke('remote-build:gitee:saveSettings', settings),
      validateGitee: (settings) => invoke('remote-build:gitee:validate', settings),
      triggerGitee: () => invoke('remote-build:gitee:trigger')
    },
    content: {
      create: (input: ContentCreateInput) => invoke('content:create', input),
      importAudio: (input: AudioImportInput) => invoke('content:importAudio', input),
      validate: () => invoke('content:validate')
    },
    tests: {
      runMatrix: (targets: TestTarget[]) => invoke('tests:runMatrix', targets),
      generateWorkflow: () => invoke('tests:generateWorkflow')
    },
    release: {
      getSettings: () => invoke('release:getSettings'),
      saveSettings: (settings: ReleaseSettings) => invoke('release:saveSettings', settings),
      prepareExport: () => invoke('release:prepareExport'),
      markExported: () => invoke('release:markExported'),
      suggestSummary: () => invoke('release:suggestSummary'),
      preflight: () => invoke('release:preflight'),
      publish: (input: ReleasePublishInput) => invoke('release:publish', input)
    }
  }
  ,
  studios: {
    list: () => invoke('studios:list'),
    context: (surface, projectPath) => invoke('studios:context', surface, projectPath)
  },
  featurePlugins: {
    store: () => invoke('feature-plugins:store'),
    refreshStore: () => invoke('feature-plugins:refreshStore'),
    installOfficial: (id: string) => invoke('feature-plugins:installOfficial', id),
    cancelDownload: () => invoke('feature-plugins:cancelDownload'),
    onStoreChanged: (callback: (snapshot: import('../shared/featureStore').FeatureStoreSnapshot) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/featureStore').FeatureStoreSnapshot): void => callback(snapshot)
      ipcRenderer.on('feature-plugins:storeChanged', listener)
      return () => ipcRenderer.removeListener('feature-plugins:storeChanged', listener)
    },
    list: () => invoke('feature-plugins:list'),
    catalog: () => invoke('feature-plugins:catalog'),
    recentProjectStatuses: () => invoke('feature-plugins:recentProjectStatuses'),
    invoke: (id: string, action: string, input: Record<string, unknown>, expectedProjectPath?: string) => invoke('feature-plugins:invoke', id, action, input, expectedProjectPath),
    onEvent: (id: string, name: string, callback: (value: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, pluginId: string, event: string, value: unknown): void => { if (pluginId === id && event === name) callback(presentResult(value, `feature-plugins:${id}:${name}`)) }
      ipcRenderer.on('feature-plugins:event', listener)
      return () => { ipcRenderer.removeListener('feature-plugins:event', listener) }
    },
    install: (expectedId?: string) => expectedId === undefined ? invoke('feature-plugins:install') : invoke('feature-plugins:install', expectedId),
    onInstallPreview: (callback: (requestId: string, preview: import('../shared/featurePlugins').FeaturePluginInstallPreview) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, requestId: string, preview: import('../shared/featurePlugins').FeaturePluginInstallPreview): void => callback(requestId, preview)
      ipcRenderer.on('feature-plugins:installPreview', listener)
      return () => ipcRenderer.removeListener('feature-plugins:installPreview', listener)
    },
    confirmInstall: (requestId: string, accepted: boolean) => ipcRenderer.send('feature-plugins:confirmInstall', requestId, accepted),
    setEnabled: (id: string, enabled: boolean) => invoke('feature-plugins:setEnabled', id, enabled),
    uninstall: (id: string) => invoke('feature-plugins:uninstall', id),
    onChanged: (callback: () => void) => { const listener = (): void => callback(); ipcRenderer.on('feature-plugins:changed', listener); return () => ipcRenderer.removeListener('feature-plugins:changed', listener) }
  },
  imageStudio: {
    getSettings: () => invoke('image-studio:getSettings'),
    saveSettings: (settings: ImageStudioSettingsInput) => invoke('image-studio:saveSettings', settings),
    capabilities: (route) => route === undefined ? invoke('image-studio:capabilities') : invoke('image-studio:capabilities', route),
    cancelGeneration: (cancelRequestId: string) => invoke('image-studio:generate', { cancelRequestId }),
    generate: (request: ImageGenerationRequest) => invoke('image-studio:generate', request),
    process: (operation: 'perfect-pixel' | 'remove-background', dataUrl: string, options?: ImageProcessingOptions) => invoke('image-studio:process', operation, dataUrl, options),
    history: () => invoke('image-studio:history'),
    saveAsset: (dataUrl: string, suggestedName: string) => invoke('image-studio:saveAsset', dataUrl, suggestedName),
    saveToProject: (dataUrl: string, suggestedName: string) => invoke('image-studio:saveToProject', dataUrl, suggestedName)
  }
  ,
  inspiration: {
    readWorkflow: (projectPath, identity) => invoke('inspiration:readWorkflow', projectPath, identity),
    commitWorkflow: (projectPath, identity, edits, undo) => invoke('inspiration:commitWorkflow', projectPath, identity, edits, undo),
    listModels: (backend: import('../shared/types').CodingBackend, codexProfileId?: string) => invoke('inspiration:listModels', backend, codexProfileId),
    onKnowledgeChanged: listener => {
      const handler = (_event: Electron.IpcRendererEvent, change: Parameters<typeof listener>[0]): void => listener(presentResult(change, 'inspiration:knowledgeChanged'))
      ipcRenderer.on('inspiration:knowledgeChanged', handler)
      return () => ipcRenderer.removeListener('inspiration:knowledgeChanged', handler)
    },
    readEvidence: (projectPath: string, input: import('../shared/inspirationEvidence').InspirationEvidenceRequest) => invoke('inspiration:readEvidence', projectPath, input) as Promise<import('../shared/inspirationEvidence').InspirationEvidence>,
    readKnowledge: (projectPath: string) => invoke('inspiration:readKnowledge', projectPath) as Promise<import('../shared/inspirationKnowledge').InspirationNote[]>,
    updateKnowledge: (projectPath: string, input: import('../shared/inspirationKnowledge').InspirationKnowledgeUpdate) => invoke('inspiration:updateKnowledge', projectPath, input) as Promise<import('../shared/inspirationKnowledge').InspirationNote[]>
  },
  decompile: {
    pickJar: () => invoke('decompile:pickJar'),
    inspect: (jarPath: string) => invoke('decompile:inspect', jarPath) as Promise<import('../shared/decompile').DecompileInspectResult>,
    start: (input: { jarPath: string; skipRemap?: boolean; minecraftVersion?: string }) => invoke('decompile:start', input) as Promise<import('../shared/decompile').DecompileRunResult>,
    cancel: (jarPath: string) => invoke('decompile:cancel', jarPath) as Promise<boolean>,
    listFiles: (sourceSha256: string) => invoke('decompile:listFiles', sourceSha256) as Promise<import('../shared/decompile').DecompileFileEntry[]>,
    readFile: (sourceSha256: string, relativePath: string) => invoke('decompile:readFile', sourceSha256, relativePath) as Promise<string>,
    scanReferences: (jarPath: string, knownPackages?: Array<{ modId: string; packages: string[] }>) => invoke('decompile:scanReferences', jarPath, knownPackages) as Promise<import('../shared/decompile').DecompileReferenceReport & { scannedClasses: number }>,
    onProgress: (listener: (event: import('../shared/decompile').DecompileProgressEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: import('../shared/decompile').DecompileProgressEvent): void => listener(presentResult(value, 'decompile:event'))
      ipcRenderer.on('decompile:event', handler)
      return () => ipcRenderer.removeListener('decompile:event', handler)
    },
    getTerms: (sourceFileName?: string) => invoke('decompile:getTerms', sourceFileName) as Promise<import('../shared/decompileModuleExport').DecompileTermsPayload>,
    createModuleFromJar: (input: { sourceSha256: string; moduleName: string; termsAcknowledgement: { termsVersion: string; acknowledged: true; origin?: 'user-workspace' | 'ai-action' } }) =>
      invoke('decompile:createModuleFromJar', input) as Promise<import('../shared/decompileModuleExport').CreatedModuleFromDecompiled>,
    createProjectFromJar: (input: import('../shared/decompileModuleExport').CreateProjectFromDecompiledInput) =>
      invoke('decompile:createProjectFromJar', input) as Promise<ProjectInfo | null>
  }
  ,
  plugins: {
    list: () => invoke('plugins:list'),
    setEnabled: (pluginId: string, enabled: boolean) => invoke('plugins:setEnabled', pluginId, enabled),
    importZip: async (scope, confirm) => {
      const requestId = crypto.randomUUID()
      const listener = async (_event: Electron.IpcRendererEvent, id: string, preview: import('../shared/plugins').PluginImportPreview): Promise<void> => {
        if (id !== requestId) return
        let accepted = false
        try { accepted = await confirm(preview) === true }
        catch { accepted = false }
        finally { ipcRenderer.send('plugins:confirmImport', requestId, accepted) }
      }
      ipcRenderer.on('plugins:importPreview', listener)
      try { return await invoke('plugins:importZip', scope, requestId) }
      finally { ipcRenderer.removeListener('plugins:importPreview', listener) }
    },
    reload: () => invoke('plugins:reload'),
    openDirectory: () => invoke('plugins:openDirectory'),
    invokeTool: (pluginId: string, toolName: string, input?: unknown) => invoke('plugins:invokeTool', pluginId, toolName, input),
    activate: (pluginId: string) => invoke('plugins:activate', pluginId),
    restart: (pluginId: string) => invoke('plugins:restart', pluginId),
    diagnostics: (pluginId: string) => invoke('plugins:diagnostics', pluginId),
    clearDiagnostics: (pluginId: string) => invoke('plugins:clearDiagnostics', pluginId),
    recordLog: (pluginId: string, source: import('../shared/plugins').PluginLogSource, level: 'info' | 'warn' | 'error', message: string) => invoke('plugins:recordLog', pluginId, source, level, message),
    handleContextOp: (pluginId: string, op: string, args?: Record<string, unknown>) => invoke('plugins:handleContextOp', pluginId, op, args),
    getProjectInfo: (pluginId: string) => invoke('plugins:getProjectInfo', pluginId),
    copyToClipboard: (pluginId: string, text: string) => invoke('plugins:copyToClipboard', pluginId, text),
    export: (pluginId: string) => invoke('plugins:export', pluginId),
    exportDoc: (content: string) => invoke('plugins:exportDoc', content),
    delete: (pluginId: string) => invoke('plugins:delete', pluginId),
    getOverlayWindows: () => invoke('plugins:getOverlayWindows'),
    setOverlayVisible: (pluginId: string, visible: boolean) => invoke('plugins:setOverlayVisible', pluginId, visible),
    onWorkbenchRequest: (listener: (request: import('../shared/plugins').PluginWorkbenchRequest) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, request: import('../shared/plugins').PluginWorkbenchRequest): void => listener(request)
      ipcRenderer.on('plugins:workbenchRequest', handler)
      return () => ipcRenderer.removeListener('plugins:workbenchRequest', handler)
    },
    respondWorkbench: (result: import('../shared/plugins').PluginWorkbenchResult) => ipcRenderer.send('plugins:workbenchResult', result),
    openOverlayWindow: (pluginId: string) => invoke('plugins:openOverlayWindow', pluginId),
    closeOverlayWindow: (pluginId: string) => invoke('plugins:closeOverlayWindow', pluginId),
    setOverlayAlwaysOnTop: (pluginId: string, alwaysOnTop: boolean) => invoke('plugins:setOverlayAlwaysOnTop', pluginId, alwaysOnTop),
    onChanged: (listener: (snapshot: import('../shared/plugins').PluginSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: import('../shared/plugins').PluginSnapshot): void => listener(presentResult(snapshot, 'plugins:changed'))
      ipcRenderer.on('plugins:changed', handler)
      return () => ipcRenderer.removeListener('plugins:changed', handler)
    },
    onDiagnosticsChanged: (listener: (diagnostics: import('../shared/plugins').PluginDiagnostics) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, diagnostics: import('../shared/plugins').PluginDiagnostics): void => listener(presentResult(diagnostics, 'plugins:diagnostics'))
      ipcRenderer.on('plugins:diagnostics', handler)
      return () => ipcRenderer.removeListener('plugins:diagnostics', handler)
    },
    onOverlayWindowsChanged: (listener: (states: import('../shared/plugins').PluginOverlayWindowState[]) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, states: import('../shared/plugins').PluginOverlayWindowState[]): void => listener(presentResult(states, 'plugins:overlayWindowsChanged'))
      ipcRenderer.on('plugins:overlayWindowsChanged', handler)
      return () => ipcRenderer.removeListener('plugins:overlayWindowsChanged', handler)
    }
  }
}

contextBridge.exposeInMainWorld('modmind', api)
