import path from 'node:path'
import { app, clipboard, dialog, shell } from 'electron'
import { accessBundleLimit, inviteLinkPrefix } from './src/main/accessBundle'
import type { NativeFeatureHost } from '../../src/main/index'
import type { ProjectInfo } from '../../src/shared/types'
import { CollaborationService } from './src/main/collaborationService'
import { isLinkError, LinkError } from '../../src/main/linkApi'
import type { FeaturePluginInvocationContext } from '../../src/shared/featurePlugins'
import { collaborationSubmissionLabels, type CollaborationEntry, type CollaborationSubmissionKind } from '../../src/shared/collaboration'

const humanActions = new Set(['task', 'knowledge', 'deleteKnowledge', 'proposeKnowledge', 'submit', 'decision', 'accept', 'reviewPolicy', 'autoSyncPolicy', 'reconnect', 'publishInitial'])
const noteEntry = (note: CollaborationEntry) => ({
  id: note.recordId, title: String(note.state.title ?? '未命名条目'), content: typeof note.content?.body === 'string' ? note.content.body : undefined,
  updatedAt: note.updatedAt, revision: String(note.version), contentError: note.contentError
})

export function activate(options: { host: NativeFeatureHost; userDataDir: string; emitEvent?: (event: string, value: unknown) => void }) {
  const host = options.host
  const service = new CollaborationService(host.collaborationApi(), path.join(options.userDataDir, 'collaboration-v1'), host.assertCollaborationMutation, () => options.emitEvent?.('changed', {}), async root => {
    const project = await host.readProjectInfo(root)
    if (project) await host.rememberRecentProject(project)
    if (project && host.currentProject?.path === root) { host.currentProject = project; host.emitProjectChanged() }
    return project
  })
  const root = () => host.requireProject().path
  let listening = false, handling = false
  const remember = async (root: string) => {
    const project = await host.readProjectInfo(root)
    if (!project) throw new LinkError('LOCAL_PROJECT_MISSING', '本地协作项目已移动，请重新加入')
    await host.rememberRecentProject(project)
  }
  const join = async (bundle: unknown, restoreProjectId?: string) => {
    host.assertProjectSwitchAllowed()
    const joined = await service.join(bundle, host.allocateProjectDirectory, restoreProjectId)
    await remember(joined.path)
    await service.finishRestore(joined.projectId)
    return joined
  }
  const receiveLink = async (link: string) => {
    if (handling || !link.startsWith(inviteLinkPrefix) || link.length > accessBundleLimit) return
    handling = true
    try {
      const choice = await dialog.showMessageBox({ type: 'question', title: '加入协作', message: '打开协作邀请？', detail: '如果本机还没有该项目，将在默认项目位置创建本地副本。', buttons: ['加入协作', '取消'], defaultId: 0, cancelId: 1 })
      if (choice.response !== 0) return
      const result = await join(link)
      await dialog.showMessageBox({ type: 'info', title: '已加入协作', message: '可以从「最近项目」打开协作项目', detail: result.warning || result.path })
    } catch (error) {
      await dialog.showMessageBox({ type: 'warning', title: '加入协作', message: (error as Error).message })
    } finally { handling = false }
  }
  const receiveArgs = (args: string[]) => {
    let link: string | undefined
    for (const [index, arg] of args.entries()) {
      if (!arg.startsWith(inviteLinkPrefix)) continue
      link ??= arg
      args[index] = '[collaboration-invite]'
    }
    if (link) void receiveLink(link)
  }
  const secondInstance = (_event: unknown, args: string[]) => receiveArgs(args)
  const actions = {
    teamActivity: (input: {seen?: string}, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('团队动态提醒仅限桌面')
      return service.teamActivity(root(),input.seen)
    },
    autoSync: (_input: unknown,context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('自动同步仅限桌面')
      return service.autoSync(root())
    },
    listenInvites: () => {
      if (!listening && process.platform === 'win32') {
        listening = true
        if (app.isPackaged) app.setAsDefaultProtocolClient('modmind-collab')
        app.on('second-instance', secondInstance)
        receiveArgs(process.argv)
      }
      return { ready: listening }
    },
    syncMemberPhotos: () => service.syncMemberPhotos(root()),
    memberPhoto: (input: Record<string, unknown>) => service.memberPhoto(root(), String(input.accountId)),
    lobby: () => service.lobby(),
    teamRenameInfo: (input: {id: string; bundle?: string}, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('请在主页打开团队项目属性')
      return service.teamRenameInfo(input.id, input.bundle)
    },
    teamRename: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('请在主页确认共享改名')
      const result = await service.renameTeamProject(input)
      if (!result.pending && input.applyLocal === true) {
        try { return { ...result, conflict: await service.applyHomeRename(String(input.id)) } }
        catch { return { ...result, localPending: true } }
      }
      return result
    },
    join: async (input: Record<string, unknown>) => {
      try { return await join(input.bundle, input.restoreProjectId as string | undefined) }
      catch (error) {
        if (isLinkError(error) && error.code === 'DEVICE_RECOVERY_PENDING') return { needsKey: true }
        throw error
      }
    },
    shareDeviceRecovery: (input: { paths: string[] }, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('仅桌面应用可同步协作恢复密钥')
      return service.shareDeviceRecovery(input.paths)
    },
    restoreRecentProjects: async (input: { paths: string[] }, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('仅桌面应用可后台恢复协作项目')
      const result = await service.restoreRecentProjects(input.paths, host.allocateProjectDirectory, remember)
      if (result.recovered) options.emitEvent?.('changed', {})
      return result
    },
    query: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      switch (input.operation) {
        case 'status': return service.status(root())
        case 'detail': return service.detail(root(), String(input.id), String(input.scope ?? 'shared'), typeof input.ownerId === 'string' ? input.ownerId : undefined)
        case 'review': return service.review(root(), String(input.id), String(input.ownerId), input)
        case 'uploadPreview': return service.uploadPreview(root(), input)
        case 'syncPreview': return service.syncPreview(root(), input)
        case 'syncFile': return service.syncFile(root(), input)
        case 'syncStatus': return service.syncStatus(root())
        case 'projectIdentity': return service.sharedProjectIdentity(root())
        case 'submissionDraft': return service.draft(root(), context.submissionSurface ?? context.surface ?? (input.surface === 'inspiration' ? 'inspiration' : 'workbench'))
        case 'submissionEntry': return service.submissionEntry(root())
        default: return context.surface ? service.overview(root(), input.cached === true) : service.desktopOverview(root(), input.cached === true)
      }
    },
    manage: (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      if (context.surface && input.operation === 'deleteKnowledge') throw new Error('请在项目协作中确认删除团队知识')
      if (context.surface && humanActions.has(String(input.operation))) throw new Error('请用 modmind_collaboration_submit 起草或提交审查，团队正式记录由成员在协作页处理')
      return service.command(root(), input)
    },
    submission: (input: Record<string, unknown>, context: FeaturePluginInvocationContext) =>
      service.submit(root(), input, { surface: context.submissionSurface ?? context.surface, authorization: context.submissionAuthorization }),
    copyAccess: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('请在协作页面复制邀请或访问密钥')
      const result = await service.command(root(), { ...input, shortLink: input.operation === 'invite' && host.supportsShortCollaborationInvites === true }) as { bundle: string; invitationId?: string; expiresAt?: string }
      clipboard.writeText(result.bundle)
      return { copied: true, invitationId: result.invitationId, expiresAt: result.expiresAt }
    },
    localKnowledge: () => host.collaborationLocalKnowledge(root()),
    projectKnowledge: async (input: Record<string, unknown>) => {
      if (!await service.submissionEntry(root())) return null
      if (input.audience === 'ai') {
        const notes = await service.knowledge(root())
        return { scope: 'ai', entries: notes.map(note => ({ ...note, title: note.title.replace(/^团队 · /, '') })) }
      }
      const overview = await service.overview(root())
      if (!overview.project) return null
      return {
        scope: overview.project.projectId, entries: overview.knowledge.map(noteEntry),
        writable: overview.keyReady && !overview.offline && (overview.project.permissions?.manage ?? overview.project.role === 'manager'),
        status: overview.offline ? '正在查看团队知识缓存' : !overview.keyReady ? '请在项目协作中更新访问密钥' : undefined,
        detail: overview.error
      }
    },
    updateProjectKnowledge: async (input: Record<string, unknown>, context: FeaturePluginInvocationContext) => {
      if (context.surface) throw new Error('请通过提交审查提出团队知识修订')
      const saved = await service.command(root(), {
        operation: 'knowledge', id: input.id, expectedScope: input.scope, expectedVersion: Number(input.revision), title: input.title, body: input.content
      }) as CollaborationEntry
      return noteEntry({ ...saved, content: { body: String(input.content).trim() } })
    },
    revealRecovery: async () => { const directory = await service.recovery(root()); const error = await shell.openPath(directory); if (error) throw new Error(error); return { opened: true } }
  }
  const describeSubmission = (_action: string, input: Record<string, unknown>) => {
    const kind = input.kind as CollaborationSubmissionKind
    const titles = Array.isArray(input.tasks) ? input.tasks.map(task => String(task.title)) : []
    const summary = titles.length ? titles.join('\n') : String(input.body ?? '')
    const commandKind = { plan: '计划', result: '结果', knowledge: '知识', files: '文件' }[kind]
    const label = collaborationSubmissionLabels[kind]
    return {
      title: '允许 AI 提交审查？', confirmLabel: '提交审查', userCommand: `/协作提交 ${commandKind}`,
      subjectLabel: label, subject: String(input.title ?? ''),
      ...(titles.length ? { items: titles.slice(0, 200) } : {}),
      note: kind === 'files' ? '将上传当前项目的受版本管理文件。提交后由项目管理者审查。' : '提交后由项目管理者审查。',
      detail: [label, String(input.title), summary.slice(0, 1200),
        kind === 'files' ? '将上传当前项目的受版本管理文件。' : '提交后由项目管理者审查。'].filter(Boolean).join('\n\n')
    }
  }
  const recentProjectStatus = async (project: ProjectInfo) => {
    const status = await service.cachedProjectStatus(project.path)
    return status ? { label: status.pending ? '待同步' : '协作', attention: status.pending, data: { linked: true } } : null
  }
  return { actions, describeSubmission, recentProjectStatus, isBusy: () => service.isBusy(), dispose: () => {
    if (listening) app.off('second-instance', secondInstance)
    service.dispose()
  } }
}
