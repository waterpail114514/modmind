import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AGENT_PROTECTION_INSTRUCTIONS } from './agentProtection'
import { communityTools } from './communityTools'
import { inspectModpackModules } from './modpackModuleTools'
import { createModpackTemplate } from './modpackService'
import { activate as activateModpackAutomation } from '../../feature-plugins/modpack-automation/main'
import { activate as activateModpackContent } from '../../feature-plugins/modpack-content/main'
import { activate as activateFtbQuests } from '../../feature-plugins/ftb-quests/main'
import { activate as activateVersions } from '../../feature-plugins/versions/main'
import { activate as activateRelationships } from '../../feature-plugins/relationships/main'
import collabContrib from '../../feature-plugins/collaboration/main-contributions.json'
import versionsContrib from '../../feature-plugins/versions/main-contributions.json'
import type { ProjectInfo } from '../shared/types'

vi.mock('electron', () => ({
  app: { getPath: () => os.tmpdir() },
  dialog: { showOpenDialog: vi.fn() },
  shell: { openExternal: vi.fn() }
}))

describe('MCP coverage gaps and explicit-user-request guardrails', () => {
  it('enforces explicit-user-request guardrails in agent protection and high-impact tool descriptions', () => {
    expect(AGENT_PROTECTION_INSTRUCTIONS).toContain('Never automate, focus, capture, click, or drive the ModMind desktop window')
    expect(AGENT_PROTECTION_INSTRUCTIONS).toContain('modmind_community_manage')
    expect(AGENT_PROTECTION_INSTRUCTIONS).toContain('modmind_cloud_project')
    const communityManage = communityTools.find(tool => tool.name === 'modmind_community_manage')!
    expect(communityManage.description).toContain('ONLY when the user explicitly requests')
    const versionManageTool = versionsContrib.tools.find(tool => tool.name === 'modmind_version_manage')!
    expect(versionManageTool.description).toContain('Never proactively call push')
    const collabManageTool = collabContrib.tools.find(tool => tool.name === 'modmind_collaboration_manage')!
    expect(collabManageTool.action).toBe('manage_mcp')
    const collabManageAction = collabContrib.actions.find(action => action.id === 'manage_mcp')!
    const ops = (collabManageAction.inputSchema.properties as { operation?: { enum?: string[] } }).operation?.enum ?? []
    for (const humanOnly of ['task', 'knowledge', 'deleteKnowledge', 'proposeKnowledge', 'submit', 'decision', 'accept', 'publishInitial']) {
      expect(ops).not.toContain(humanOnly)
    }
  })

  it('supports create, update-side, and confirmed remove on modpack self-authored modules', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'modpack-modules-mcp-')))
    try {
      const pack: ProjectInfo = { kind: 'modpack', path: root, name: 'Test Pack', namespace: 'test_pack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: new Date().toISOString() }
      await createModpackTemplate(pack)
      const deps = {
        slugify: (value: string) => value.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'mod',
        writeProjectTemplate: async (module: ProjectInfo) => {
          await fs.mkdir(path.join(module.path, 'src'), { recursive: true })
          await fs.writeFile(path.join(module.path, 'modmind.project.json'), JSON.stringify(module))
        },
        trash: async (target: string) => { await fs.rm(target, { recursive: true, force: true }) }
      }
      const created = await inspectModpackModules(pack, { operation: 'create', name: '农业核心', namespace: 'farming_core' }, deps) as any
      expect(created.created).toBe(true)
      const updated = await inspectModpackModules(pack, { operation: 'update-side', namespace: 'farming_core', side: 'server' }, deps) as any
      expect(updated.modules.find((m: any) => m.namespace === 'farming_core').side).toBe('server')
      await expect(inspectModpackModules(pack, { operation: 'remove', namespace: 'farming_core' }, deps)).rejects.toThrow('confirmed=true')
      const removed = await inspectModpackModules(pack, { operation: 'remove', namespace: 'farming_core', confirmed: true }, deps) as any
      expect(removed.removed).toBe(true)
      expect(removed.modules).toHaveLength(0)
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('exposes optimization profiles, modpack content query/manage, and FTB quests query/restore', async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'modpack-plugins-mcp-')))
    try {
      const pack: ProjectInfo = { kind: 'modpack', path: root, name: 'Test Pack', namespace: 'test_pack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: new Date().toISOString() }
      await createModpackTemplate(pack)
      const host = { requireProject: () => pack, requireMinecraftRuntime: () => ({ syncModpack: vi.fn(async () => ({ synced: true })) }) } as any
      const ctx = { projectPath: pack.path, surface: 'workbench' as const }

      const automation = activateModpackAutomation({ host })
      const profiles = await automation.actions.modpack_list_optimization_profiles({}, ctx) as any
      expect(Array.isArray(profiles.profiles)).toBe(true)
      expect(profiles.profiles.length).toBeGreaterThan(0)

      const content = activateModpackContent({ host })
      const manifest = await content.actions.modpack_content_query({ operation: 'manifest' }, ctx) as any
      expect(manifest.name).toBe('Test Pack')
      const keybinds = await content.actions.modpack_content_query({ operation: 'keybinds' }, ctx) as any
      expect(keybinds).toHaveProperty('bindings')
      await expect(content.actions.modpack_content_manage({ operation: 'remove-mod', fileName: 'a.jar' }, ctx)).rejects.toThrow('确认')
      await expect(content.actions.modpack_content_manage({ operation: 'remove-content', id: 'c1' }, ctx)).rejects.toThrow('确认')

      const ftb = activateFtbQuests({ host })
      const book = await ftb.actions.modpack_ftb_quests_query({ operation: 'book' }, ctx) as any
      expect(book).toHaveProperty('chapters')
      const backups = await ftb.actions.modpack_ftb_quests_query({ operation: 'backups' }, ctx) as any
      expect(Array.isArray(backups)).toBe(true)
      await expect(ftb.actions.modpack_restore_ftb_quest_backup({ id: 'b1', baseline: 'h1' }, ctx)).rejects.toThrow('confirmed=true')
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('supports createSnapshot and confirmed restoreSnapshot in versions plugin, and guards relationships removal', async () => {
    const project: ProjectInfo = { kind: 'mod', path: '/tmp/mod', name: 'Mod', namespace: 'mod', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
    const createProjectSnapshot = vi.fn(async (label: string) => ({ id: 'snap-1', label, createdAt: '', fileCount: 3 }))
    const restoreProjectSnapshot = vi.fn(async (id: string) => ({ restoredId: id, backupId: 'auto-1', restoredFiles: 3 }))
    const versions = activateVersions({
      host: {
        requireProject: () => project,
        assertProjectMutationAllowed: vi.fn(),
        createProjectSnapshot,
        restoreProjectSnapshot
      } as any
    })
    const ctx = { projectPath: project.path, surface: 'workbench' as const }
    const created = await versions.actions.manage({ operation: 'createSnapshot', label: '重构前' }, ctx)
    expect(created).toMatchObject({ id: 'snap-1', label: '重构前' })
    expect(() => versions.actions.manage({ operation: 'restoreSnapshot', id: 'snap-1' }, ctx)).toThrow('confirmed=true')
    const restored = await versions.actions.manage({ operation: 'restoreSnapshot', id: 'snap-1', confirmed: true }, ctx)
    expect(restored).toMatchObject({ restoredId: 'snap-1' })

    const relationships = activateRelationships({ host: { requireProject: () => project } as any })
    await expect(relationships.actions.relationships_manage({ operation: 'remove-relationship', relationshipId: 'rel-1' }, ctx)).rejects.toThrow('confirmed=true')
    await expect(relationships.actions.relationships_manage({ operation: 'remove-dependency', projectId: 'dep-1' }, ctx)).rejects.toThrow('confirmed=true')
  })
})
