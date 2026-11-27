import { diagnosticIpcOperations } from '../../src/main/diagnosticOperations'
import { diagnosticArguments } from '../../src/main/diagnosticContext'
import { applyModpackPlan, planModpack } from "./src/main/modpackPlanner"
import { scanModpackDependencies, installModpackDependencies } from './src/main/modpackDependencies'
import { installProviderFile } from './src/main/installProviderFile'
import { discoverModpackMods } from './src/main/modDiscovery'
import { applyModpackCatalogVersion, previewModpackCatalogVersion } from './src/main/modpackCatalog'
import type { ModpackCatalogCategory, ModpackCatalogSearch } from '../../src/shared/types'
import { curseForgePackResolver, installCurseForgePack, readCurseForgePackState } from "./src/main/curseForgePackService"
import { promises as fs, readFileSync, createReadStream } from "node:fs"
import path from "node:path"
import { onModpackManifestChanged, addModpackFiles, addModpackModule, adoptExternalModpack, createModpackTemplate, createModrinthPackArchive, isModpackProject, readModpackManifest, readModpackImportStatus, removeModpackFile, removeModpackModule, updateModpackModuleSide, auditImportedPackArtifacts } from "../../src/main/modpackService"
import { refreshModpackMods } from '../../src/main/modpackService'
import { downloadActivities } from "../../src/main/downloadActivityService"
import { modpackModsRoot, modpackOverridesRoot } from "../../src/main/modpackPaths"
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Notification, protocol, safeStorage, screen, shell, Tray } from "electron"
import { importModpackModule } from "../../src/main/modpackModuleImport"
import { normalizeProjectName, validateProjectNameInput } from "../../src/shared/projectName"
import type {
  AiAttachment,
  AiAttachmentSelectionKind,
  AiBackendSwitchResult,
  AiOutputEvent,
  AiCreateCodeOptions,
  AiCancellationResult,
  AiProjectTaskState,
  AiRecoveryInfo,
  AiSurface,
  AiModelInfo,
  AiExecutionProfile,
  BeginnerAiPreferences,
  AgentSettings,
  AppVersionCheckResult,
  CodingResult,
  ExistingProjectAdoptInput,
  ExistingProjectAnalysis,
  ExistingProjectInspectionProgress,
  ExternalAgentConfiguration,
  FileNode,
  JavaPreferences,
  ProjectImageAsset,
  GradleInstallation,
  LoaderKind,
  PipelineEvent,
  PreflightResult,
  ProjectCreateInput,
  ProjectInfo,
  ProjectRenameInput,
  ProjectMigrationInput,
  ProjectMigrationPreview,
  ProjectMigrationResult,
  SnapshotInfo,
  SnapshotStorageInfo,
  SnapshotRestoreResult,
  DeviceConnectionState,
  RemoteConnectionState,
  McpBridgeState,
  DeviceUsage,
  DiagnosticPageSnapshot,
  ModpackFileOption,
  ModpackMigrationCreateInput,
  ModpackMigrationCreateResult,
  ModpackMigrationMode,
  ModpackMigrationRecord,
  ModpackMigrationUndoResult,
  ModpackModuleSide,
  ModpackSearchResponse,
  ModpackContentDownloadInput,
  ModpackContentKind,
  ModpackContentScope,
  SidebarViewId,
  DetachedWindowTarget
} from "../../src/shared/types"
import { CURRENT_PROJECT_VERSION, MIGRATABLE_PROJECT_VERSION } from "../../src/main/projectVersion"
import { readModpackModuleProject } from "../../src/main/modpackService"
import { auditModpackLock, readModpackLock } from "../../src/main/modpackLockService"
import { isAddonPlatform, isJavaLoader, isServerPluginPlatform, platformLabel, PROJECT_PLATFORMS } from "../../src/shared/projectPlatform"
import { createHash } from "node:crypto"
import { McmodService, readManualModRequirements, saveManualModRequirements } from "../../src/main/mcmodService"
import type { NativeFeatureHost } from '../../src/main/index'
import type { FeaturePluginInvocationContext } from '../../src/shared/featurePlugins'

export function activate(options: { host: NativeFeatureHost }) {
const host = options.host
const packImportControllers = new Map<string, AbortController>()
const actions: Record<string, (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => unknown> = {}
const diagnosticHandle = (channel: string, handler: (event: import('electron').IpcMainInvokeEvent, ...args: any[]) => unknown): void => { actions[channel] = (input, context) => diagnosticIpcOperations.run('feature-ipc', channel, { input: diagnosticArguments(channel, input.args as unknown[]), projectPath: context.projectPath, pluginId: "modpack-mods" }, () => handler(host.event(), ...(input.args as any[]))) }

diagnosticHandle('modpack:readModsManifest', () => readModpackManifest(host.requireProject()))
actions['modpack:refreshMods'] = () => refreshModpackMods(host.requireProject())
diagnosticHandle('modpack:importStatus', () => readModpackImportStatus(host.requireProject()));
diagnosticHandle('modpack:cancelImport', () => { packImportControllers.get(host.requireProject().path)?.abort(); return undefined; });
diagnosticHandle('modpack:resumeImport', async () => {
    const project = host.requireProject();
    if (!isModpackProject(project))
        throw new Error('当前项目不是整合包');
    if (packImportControllers.has(project.path))
        throw new Error('整合包依赖正在安装');
    const manifest = await readModpackManifest(project);
    const state = await readCurseForgePackState(project.path);
    if (!state || !manifest.source)
        throw new Error('缺少原始导入记录，请重新导入原整合包安装包');
    const controller = new AbortController();
    packImportControllers.set(project.path, controller);
    const activity = downloadActivities.start({ label: `补齐整合包 · ${project.name}`, detail: '正在核对原清单文件' });
    try {
        const result = await installCurseForgePack(project.path, modpackOverridesRoot(project, manifest), state.files, {
            resolve: curseForgePackResolver(host.curseForgeProviderKey, path.join(app.getPath('userData'), 'pack-metadata-cache')), cacheDirectory: path.join(app.getPath('userData'), 'pack-download-cache'), signal: controller.signal,
            trackDownloadActivities: false, onProgress: progress => downloadActivities.update(activity, { detail: host.modpackAdoptionProgressDetail(progress) })
        });
        const updated = await adoptExternalModpack(project, { ...manifest.source, unresolvedDependencies: result.unresolvedDependencyCount || undefined });
        await auditImportedPackArtifacts(project);
        if (result.unresolvedDependencyCount)
            downloadActivities.fail(activity, new Error(`${result.unresolvedDependencyCount} 个必需文件未完成：${result.warnings.slice(0, 3).join('；')}`));
        else
            downloadActivities.complete(activity, '所有必需文件已安装并校验');
        return updated;
    }
    catch (error) {
        await adoptExternalModpack(project, manifest.source);
        downloadActivities.fail(activity, error);
        throw error;
    }
    finally {
        packImportControllers.delete(project.path);
    }
});
diagnosticHandle('modpack:importMods', async () => {
    const project = host.requireProject();
    if (!isModpackProject(project))
        throw new Error('当前项目不是整合包');
    const result = await dialog.showOpenDialog(host.mainWindow!, {
        properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Minecraft Mod JAR', extensions: ['jar'] }]
    });
    if (result.canceled || !result.filePaths.length)
        return readModpackManifest(project);
    return addModpackFiles(project, result.filePaths);
});
diagnosticHandle('modpack:importModule', async (_event, mode: 'copy' | 'link') => {
    const pack = host.requireProject();
    if (!isModpackProject(pack))
        throw new Error('当前项目不是整合包');
    if (mode !== 'copy' && mode !== 'link')
        throw new Error('请选择复制或直接使用原项目');
    const selected = await dialog.showOpenDialog(host.mainWindow!, { title: '导入已有模组项目', properties: ['openDirectory'] });
    if (selected.canceled || !selected.filePaths.length)
        return null;
    const root = selected.filePaths[0];
    let source = await host.readProjectInfo(root);
    if (!source) {
        const { analysis } = await host.analyzeExistingProject(root);
        if (analysis.kind !== 'complete')
            throw new Error('请选择完整的模组源码项目；已编译的 JAR 可通过“导入 Mod”添加');
        if (!analysis.inferred.loader || !analysis.inferred.minecraftVersion)
            throw new Error('该工程有多个目标或缺少版本信息，请先通过“接管现有项目”确认加载器和版本');
        source = { ...analysis.inferred, loader: analysis.inferred.loader, path: root, createdAt: new Date().toISOString() };
    }
    return importModpackModule(pack, source, mode);
});
diagnosticHandle('modpack:createModule', async (_event, value: string) => {
    const pack = host.requireProject();
    if (!isModpackProject(pack))
        throw new Error('当前项目不是整合包');
    const name = validateProjectNameInput(value);
    const namespace = host.slugify(name);
    if ((await readModpackManifest(pack)).modules.some(module => module.namespace === namespace))
        throw new Error('同名自制 Mod 已存在');
    const relativePath = `modules/${namespace}`;
    const modulePath = path.join(pack.path, ...relativePath.split('/'));
    if (await host.pathExists(modulePath))
        throw new Error('同名自制 Mod 已存在');
    const module: ProjectInfo = {
        kind: 'mod',
        name,
        path: modulePath,
        loader: pack.loader,
        minecraftVersion: pack.minecraftVersion,
        namespace,
        createdAt: new Date().toISOString(),
        loaderVersion: pack.loaderVersion,
        apiVersion: pack.apiVersion,
        qslVersion: pack.qslVersion,
        javaVersion: pack.javaVersion,
        projectVersion: CURRENT_PROJECT_VERSION,
        toolDataDirectory: '.modmind'
    };
    await fs.mkdir(modulePath, { recursive: true });
    try {
        await host.writeProjectTemplate(module);
        await fs.mkdir(path.join(modulePath, '.modmind'), { recursive: true });
        return addModpackModule(pack, { name, namespace, path: relativePath, createdAt: module.createdAt });
    }
    catch (error) {
        await fs.rm(modulePath, { recursive: true, force: true });
        throw error;
    }
});
diagnosticHandle('modpack:updateModuleSide', async (_event, namespace: unknown, side: unknown) => {
    const pack = host.requireProject();
    if (!isModpackProject(pack))
        throw new Error('current project is not a modpack');
    if (typeof namespace !== 'string' || !['client', 'server', 'both', 'unknown'].includes(String(side)))
        throw new Error('invalid self-made mod side');
    return updateModpackModuleSide(pack, namespace, side as ModpackModuleSide);
});
diagnosticHandle('modpack:removeModule', (_event, namespace: string) => removeModpackModule(host.requireProject(), namespace, (target) => shell.trashItem(target)));
diagnosticHandle('modpack:openModule', async (_event, namespace: string) => {
    const pack = host.requireProject();
    const manifest = await readModpackManifest(pack);
    const module = manifest.modules.find((entry) => entry.namespace === namespace);
    if (!module)
        throw new Error('找不到自制 Mod');
    const project = await readModpackModuleProject(pack, module);
    if (!await host.pathExists(path.join(project.path, host.currentProjectManifest)))
        throw new Error('自制 Mod 工程文件已缺失');
    host.currentProject = project;
    await host.rememberRecentProject(project);
    return project;
});
diagnosticHandle('modpack:readLock', async () => readModpackLock(host.requireProject()));
diagnosticHandle('modpack:auditLock', async () => auditModpackLock(host.requireProject()));
diagnosticHandle('modpack:providers', () => host.requireModProviderRegistry().list().map((id) => ({ id, label: id === 'modrinth' ? 'Modrinth' : 'CurseForge', configured: true, supportsDependencies: true })));
diagnosticHandle('modpack:recommendProviders', async (): Promise<ModpackSearchResponse[]> => {
    const project = host.requireProject();
    if (!isModpackProject(project) || !isJavaLoader(project.loader))
        throw new Error('只有 Java 整合包支持第三方 Mod 平台搜索');
    const results = await host.requireModProviderRegistry().search({ query: '', minecraftVersion: project.minecraftVersion, loader: project.loader, limit: 12, index: 'downloads' });
    return results.map((result) => ({
        provider: result.provider,
        total: result.total,
        error: result.error,
        hits: result.hits.map((hit) => ({ provider: hit.provider, projectId: hit.projectId, slug: hit.slug, name: hit.name, summary: hit.summary, projectUrl: hit.projectUrl, downloads: hit.downloads, clientSide: hit.clientSide, serverSide: hit.serverSide, ...(hit.iconUrl ? { iconUrl: hit.iconUrl } : {}), ...(hit.updatedAt ? { updatedAt: hit.updatedAt } : {}) }))
    }));
});
diagnosticHandle('modpack:recommendMcmod', async () => {
    const project = host.requireProject();
    if (!isModpackProject(project) || !isJavaLoader(project.loader))
        throw new Error('只有 Java 整合包支持模组推荐');
    return host.mcmodService.recommendations(12, AbortSignal.timeout(8_000));
});
const catalogCategories = new Set<ModpackCatalogCategory>(['optimization', 'utility', 'technology', 'magic', 'adventure', 'worldgen', 'decoration', 'library'])
function catalogOptions(raw: unknown): ModpackCatalogSearch | undefined {
    if (raw === undefined) return undefined
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('模组筛选参数无效')
    const value = raw as ModpackCatalogSearch
    if (!Number.isInteger(value.offset) || value.offset < 0 || value.offset > 9_980) throw new Error('模组结果页码无效')
    if (value.sort !== undefined && !['downloads', 'updated', 'newest'].includes(value.sort)) throw new Error('模组排序参数无效')
    if (value.category !== undefined && !catalogCategories.has(value.category)) throw new Error('模组分类无效')
    if (value.refresh !== undefined && typeof value.refresh !== 'boolean') throw new Error('刷新参数无效')
    return value
}
diagnosticHandle('modpack:searchProviders', async (_event, rawQuery: unknown, rawProviders?: unknown, rawOptions?: unknown): Promise<ModpackSearchResponse[]> => {
    const project = host.requireProject()
    if (!isModpackProject(project) || !isJavaLoader(project.loader)) throw new Error('只有 Java 整合包支持第三方模组搜索')
    const query = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, 120) : ''
    const options = catalogOptions(rawOptions)
    if (!query && !options) return []
    const providers = Array.isArray(rawProviders)
        ? rawProviders.filter((value): value is 'modrinth' | 'curseforge' => value === 'modrinth' || value === 'curseforge')
        : undefined
    return host.requireModProviderRegistry().search({
        query, minecraftVersion: project.minecraftVersion, loader: project.loader, limit: options ? 20 : 30,
        ...(options ? { offset: options.offset, index: options.sort ?? (query ? undefined : 'downloads'), category: options.category, interactive: true } : {})
    }, providers, options?.refresh)
})
function catalogProvider(provider: unknown, projectId: unknown) {
    const project = host.requireProject()
    if (!isModpackProject(project) || !isJavaLoader(project.loader)) throw new Error('只有 Java 整合包支持第三方模组')
    if (provider !== 'modrinth' && provider !== 'curseforge') throw new Error('模组平台无效')
    if (typeof projectId !== 'string' || !/^[A-Za-z0-9._-]{1,160}$/.test(projectId)) throw new Error('模组项目 ID 无效')
    return { provider, projectId, minecraftVersion: project.minecraftVersion, loader: project.loader } as const
}
diagnosticHandle('modpack:providerDetails', async (_event, rawProvider: unknown, rawProjectId: unknown) => {
    const { provider, projectId } = catalogProvider(rawProvider, rawProjectId)
    const { name, projectUrl, description, descriptionFormat, summary, license } = await host.requireModProviderRegistry().details(provider, projectId, true)
    return { name, projectUrl, description, descriptionFormat, summary, license }
})
diagnosticHandle('modpack:providerReleaseNotes', async (_event, rawProvider: unknown, rawProjectId: unknown, versionId: unknown) => {
    const { provider, projectId, minecraftVersion, loader } = catalogProvider(rawProvider, rawProjectId)
    if (typeof versionId !== 'string') throw new Error('模组版本 ID 无效')
    const registry = host.requireModProviderRegistry()
    if (!(await registry.versions(provider, projectId, { minecraftVersion, loader }, true)).some(file => file.versionId === versionId)) throw new Error('当前项目没有该模组版本')
    return registry.releaseNotes(provider, projectId, versionId, true)
})
diagnosticHandle('modpack:listProviderFiles', async (_event, rawProvider: unknown, rawProjectId: unknown): Promise<ModpackFileOption[]> => {
    const project = host.requireProject();
    if (!isModpackProject(project) || !isJavaLoader(project.loader))
        throw new Error('只有 Java 整合包支持第三方 Mod 平台下载');
    if (rawProvider !== 'modrinth' && rawProvider !== 'curseforge')
        throw new Error('不支持的 Mod 平台');
    if (typeof rawProjectId !== 'string' || !rawProjectId.trim())
        throw new Error('Mod 项目 ID 无效');
    const files = await host.requireModProviderRegistry().versions(rawProvider, rawProjectId, { minecraftVersion: project.minecraftVersion, loader: project.loader }, true);
    return files.map((file) => ({ provider: file.provider, projectId: file.projectId, versionId: file.versionId, versionName: file.versionName, filename: file.filename, side: file.side, ...(file.size !== undefined ? { size: file.size } : {}), ...(file.publishedAt ? { publishedAt: file.publishedAt } : {}), ...(file.channel ? { channel: file.channel } : {}) }));
});
diagnosticHandle('modpack:installProviderFile', async (_event, rawProvider: unknown, rawProjectId: unknown, rawVersionId: unknown) => {
    const project = host.requireProject();
    if (rawProvider !== 'modrinth' && rawProvider !== 'curseforge')
        throw new Error('不支持的 Mod 平台');
    if (typeof rawProjectId !== 'string' || typeof rawVersionId !== 'string')
        throw new Error('Mod 版本信息无效');
    return installProviderFile(host.requireModProviderRegistry(), project, rawProvider, rawProjectId, rawVersionId);
});
diagnosticHandle('modpack:plan', async (_event, input: unknown) => {
    const project = host.requireProject();
    if (!isModpackProject(project))
        throw new Error('current project is not a modpack');
    if (!input || typeof input !== 'object')
        throw new Error('modpack concept must be an object');
    if ('catalogVersion' in input) return previewModpackCatalogVersion(host.requireModProviderRegistry(), project, input.catalogVersion);
    if ((input as Record<string, unknown>).scanInstalled === true) return scanModpackDependencies(host.requireModProviderRegistry(), project);
    const plan = await planModpack(host.requireModProviderRegistry(), project, input as Parameters<typeof planModpack>[2], host.mcmodService);
    await saveManualModRequirements(project, plan.manualRequired ?? []);
    return plan;
});
diagnosticHandle('modpack:applyPlan', async (_event, input: unknown) => {
    const project = host.requireProject();
    if (!isModpackProject(project))
        throw new Error('current project is not a modpack');
    if (!input || typeof input !== 'object')
        throw new Error('modpack plan must be an object');
    if ('catalogPlanId' in input) {
        const controller = new AbortController()
        const install = applyModpackCatalogVersion(host.requireModProviderRegistry(), project, input as Record<string, unknown>, controller.signal)
        const activity = downloadActivities.start({
            label: project.name + ' · 加入整合包',
            detail: '正在核对安装计划',
            cancel: async () => { controller.abort(new Error('已停止模组安装')); await install.catch(() => undefined) }
        })
        try {
            const result = await install
            downloadActivities.complete(activity, '已校验 ' + result.audit.checked + ' 个锁定文件')
            return result
        } catch (error) {
            if (!controller.signal.aborted) downloadActivities.fail(activity, error)
            throw error
        }
    }
    if ('dependencyScanId' in input) return installModpackDependencies(host.requireModProviderRegistry(), project, input as Record<string, unknown>);
    return applyModpackPlan(host.requireModProviderRegistry(), project, input as Parameters<typeof applyModpackPlan>[2]);
});
diagnosticHandle('modpack:listManualMods', () => readManualModRequirements(host.requireProject()));
diagnosticHandle('modpack:searchMcmod', (_event, query: string) => host.mcmodService.search(typeof query === 'string' ? query : '', 20, AbortSignal.timeout(8_000)));
diagnosticHandle('modpack:listMcmodFiles', (_event, projectId: string) => host.mcmodService.listFiles(typeof projectId === 'string' ? projectId : ''));
diagnosticHandle('modpack:beginMcmodDownload', (event, projectId: string, fileKey: string) => {
    if (!host.mainWindow || event.sender.id !== host.mainWindow.webContents.id)
        throw new Error('MC百科下载只能由当前客户端窗口发起');
    return host.mcmodService.beginDownload(host.requireProject(), projectId, fileKey);
});
diagnosticHandle('modpack:refreshMcmodCaptcha', (event, sessionId: string) => {
    if (!host.mainWindow || event.sender.id !== host.mainWindow.webContents.id)
        throw new Error('验证码只能由当前客户端窗口刷新');
    return host.mcmodService.refreshCaptcha(host.requireProject(), sessionId);
});
diagnosticHandle('modpack:submitMcmodCaptcha', (event, sessionId: string, captcha: string) => {
    if (!host.mainWindow || event.sender.id !== host.mainWindow.webContents.id)
        throw new Error('验证码只能由当前客户端窗口提交');
    return host.mcmodService.submitCaptcha(host.requireProject(), sessionId, captcha);
});


const createMcpHandlers = (project: import('../../src/shared/types').ProjectInfo, signal = new AbortController().signal): Pick<import('../../src/main/externalAgents').ExternalAgentBridgeHandlers, "modpackPlan" | "modpackApplyPlan" | "mcmodSearch" | "mcmodFiles"> => {
return { modpackPlan: async (concept) => {
    if (!isModpackProject(project))
        throw new Error('current project is not a modpack');
    if ('catalogVersion' in concept) return previewModpackCatalogVersion(host.requireModProviderRegistry(), project, concept.catalogVersion, signal);
    if (concept.scanInstalled === true) return scanModpackDependencies(host.requireModProviderRegistry(), project, signal);
    const plan = await planModpack(host.requireModProviderRegistry(), project, concept as unknown as Parameters<typeof planModpack>[2], host.mcmodService, signal);
    await saveManualModRequirements(project, plan.manualRequired ?? []);
    return plan;
},
modpackApplyPlan: async (plan) => {
    if (!isModpackProject(project))
        throw new Error('current project is not a modpack');
    if ('catalogPlanId' in plan) return applyModpackCatalogVersion(host.requireModProviderRegistry(), project, plan, signal);
    if ('dependencyScanId' in plan) return installModpackDependencies(host.requireModProviderRegistry(), project, plan, signal);
    return applyModpackPlan(host.requireModProviderRegistry(), project, plan as unknown as Parameters<typeof applyModpackPlan>[2], signal);
},
mcmodSearch: (query, limit) => host.mcmodService.search(query, Math.min(Math.max(limit ?? 10, 1), 20), signal),
mcmodFiles: async (projectId) => {
    if (!isModpackProject(project))
        throw new Error('current project is not a modpack');
    const files = await host.mcmodService.listFiles(projectId, signal);
    const loader = project.loader.toLowerCase();
    return files.filter((file) => file.minecraftVersion.split('/').includes(project.minecraftVersion)
        && (!file.loaders.length || file.loaders.some((value) => value.toLowerCase().includes(loader))));
} }
}
actions.modpack_discover = (input, context) => discoverModpackMods(host.requireModProviderRegistry(), host.requireProject(), input, context.signal)
actions["modpack_plan"] = (input, context) => createMcpHandlers(host.requireProject(), context.signal).modpackPlan!(input)
actions["modpack_apply_plan"] = (input, context) => createMcpHandlers(host.requireProject(), context.signal).modpackApplyPlan!((input.plan && typeof input.plan === 'object' ? input.plan : input) as Record<string, unknown>)
actions["mcmod_search"] = (input, context) => createMcpHandlers(host.requireProject(), context.signal).mcmodSearch!(String(input.query ?? ''), Number(input.limit ?? 10))
actions["mcmod_files"] = (input, context) => createMcpHandlers(host.requireProject(), context.signal).mcmodFiles!(String(input.projectId ?? ''))
return { actions, createMcpHandlers, applyModpackPlan, planModpack, curseForgePackResolver, installCurseForgePack, readCurseForgePackState,  }
}
