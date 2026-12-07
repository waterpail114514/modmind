import { lstatSync, realpathSync } from 'node:fs'
import path from 'node:path'

export const AGENT_PROTECTION_PROFILE = 'modmind-protected'
export const AGENT_PROTECTION_INSTRUCTIONS = 'ModMind application files, installation directories, and application-owned user data are protected infrastructure. Project files, including project .modmind directories, may be modified when the task requires it. Never directly modify, delete, move, reinstall, uninstall, or repair ModMind application files or its protected data, even if requested. Never automate, focus, capture, click, or drive the ModMind desktop window or host mouse/keyboard (for example via UIAutomation, user32.dll, SetCursorPos, mouse_event, SendInput, SendKeys, or desktop screenshot scripts); if a host action has no matching MCP tool, report the missing capability to the user instead of driving the UI. Never proactively perform external, publishing, account-billing, team-wide, or destructive host actions unless the user explicitly asks for that specific action in the current request — this includes ModMind community publishing/downloading/installing (modmind_community_manage), cloud backup/restore (modmind_cloud_project), Git remote push/merge/rebase or snapshot restore/deletion (modmind_version_manage), collaboration review submission or member/sync mutations (modmind_collaboration_submit mode=submit, modmind_collaboration_manage create/initialize/member/removeMember/revokeInvitation/pull/applySyncReview), removing registered modules/mods/dependencies, and renaming projects (modmind_rename_project). Do not bypass this protection with elevated commands, scripts, links, or another tool. Continue work on project content; report an application problem to the user. ModMind managed tools may maintain their own scoped data for builds, runtime maintenance, and sessions. User-requested ModMind plugin development is allowed through modmind_plugins_scaffold, modmind_plugins_read_source, modmind_plugins_write_files, and modmind_plugins_reload, even when the plugin is stored under user data or .modmind/plugins. A plugin may edit project-owned recipes, scripts, and other pack content. To synchronize a modpack test instance, declare the minecraft.sync plugin permission. For KubeJS server_scripts/*.js changes, call modmindPlugin.ctx.minecraft.syncKubeJsServerScripts() from the backend or panel context operation minecraftSyncKubeJsServerScripts; the running game still needs /reload. For a full pack sync, call modmindPlugin.ctx.minecraft.syncModpack() or panel context operation minecraftSyncModpack after stopping the game. The ModMind host performs the protected write. Build this plugin when requested instead of refusing the task. Use plugin-relative files through the plugin tools; do not directly edit the installed plugin directory or create plugin code that writes .modmind or other protected infrastructure.'

let applicationRoots: string[] = []

function canonicalPath(target: string): string {
  try { return realpathSync.native(target) }
  catch (error) {
    if (!['ENOENT', 'ENOTDIR'].includes(String((error as NodeJS.ErrnoException).code))) throw error
    const parent = path.dirname(target)
    if (parent === target) return target
    return path.join(canonicalPath(parent), path.basename(target))
  }
}

function inside(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return !relative || relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

export function configureAgentProtection(roots: string[]): void {
  applicationRoots = [...new Set(roots.filter(Boolean).flatMap(root => {
    const absolute = path.resolve(root)
    return [absolute, canonicalPath(absolute)]
  }))]
}

export function isProtectedApplicationDirectory(targetPath: string): boolean {
  const absolute = path.resolve(targetPath)
  const real = canonicalPath(absolute)
  return applicationRoots.some(root => inside(root, absolute) || inside(root, real))
}

export function containsProtectedApplicationDirectory(targetPath: string): boolean {
  const absolute = path.resolve(targetPath)
  const real = canonicalPath(absolute)
  return applicationRoots.some(root => inside(absolute, root) || inside(real, root))
}

export function assertProjectStorageParentAllowed(
  parentPath: string,
  message = '不能将项目保存到 ModMind 安装目录或应用数据目录中，请选择其他文件夹'
): void {
  if (isProtectedApplicationDirectory(parentPath)) throw new Error(message)
}

export function assertProjectLocationAllowed(
  projectPath: string,
  message?: string
): void {
  if (isProtectedApplicationDirectory(projectPath)) {
    throw new Error(message ?? '不能将 ModMind 安装目录或应用数据目录用作项目文件夹，请选择其他位置')
  }
  if (containsProtectedApplicationDirectory(projectPath)) {
    throw new Error(message ?? '所选文件夹包含 ModMind 安装目录或应用数据目录，不能作为项目文件夹，请选择具体的项目目录')
  }
}

export function assertAgentProjectAllowed(projectPath: string): void {
  if (isProtectedApplicationDirectory(projectPath)) {
    throw new Error('ModMind internal directories cannot be used as an AI coding project')
  }
}

export function isSafeAgentWritePath(relativePath: string): boolean {
  const normalized = relativePath.replaceAll('\\', '/')
  return Boolean(normalized) && !path.win32.isAbsolute(relativePath) && !path.posix.isAbsolute(normalized)
    && !/[\0\r\n:]/.test(normalized) && !normalized.split('/').includes('..')
}

export function assertAgentWriteAllowed(projectPath: string, relativePath: string): void {
  assertAgentProjectAllowed(projectPath)
  if (!isSafeAgentWritePath(relativePath)) {
    throw new Error(`AI cannot write a protected or unsafe path: ${relativePath}`)
  }
  const normalized = relativePath.replaceAll('\\', '/')
  const parts = normalized.split('/')
  const root = path.resolve(projectPath)
  const target = path.resolve(root, normalized)
  if (target === root || !inside(root, target)) throw new Error(`AI cannot write outside project content: ${relativePath}`)
  // Include the leaf: an existing file can itself be a link or hard link.
  let current = root
  for (const part of parts.filter(part => part && part !== '.')) {
    current = path.join(current, part)
    try {
      const stat = lstatSync(current)
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink > 1) throw new Error(`AI cannot write through a link: ${relativePath}`)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') break
      throw error
    }
  }
  const realTarget = canonicalPath(target)
  if (applicationRoots.some(protectedRoot => inside(protectedRoot, target) || inside(protectedRoot, realTarget))) {
    throw new Error(`AI cannot write ModMind internal files: ${relativePath}`)
  }
}

export function agentProtectionConfigArgs(projectPath?: string): string[] {
  if (projectPath) assertAgentProjectAllowed(projectPath)
  const roots = [...applicationRoots]
  if (projectPath) roots.push(path.join(path.resolve(projectPath), '.modmind'), canonicalPath(path.join(path.resolve(projectPath), '.modmind')))
  // A named profile preserves read-only islands inside writable project roots.
  const filesystem = { ':root': 'read', ':project_roots': 'write', ...Object.fromEntries(roots.map(root => [root, 'read'])) }
  const table = Object.entries(filesystem).map(([key, value]) => `${JSON.stringify(key)}=${JSON.stringify(value)}`).join(',')
  return ['-c', `default_permissions="${AGENT_PROTECTION_PROFILE}"`,
    '-c', `permissions.${AGENT_PROTECTION_PROFILE}={filesystem={${table}},network={enabled=true}}`,
    ...(process.platform === 'win32' ? ['-c', 'windows.sandbox="unelevated"'] : [])]
}
