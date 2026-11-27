import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { expect, it } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { WORKBENCH_REQUIRED_SKILL_RULES, workbenchSkillNames, workbenchSkillPrompt } from './workbenchSkillPolicy'
import { syncWorkbenchSkills } from './workbenchSkills'
import { planWorkbenchTurn } from './smartWorkflow'

it('syncs combat skills and selects them for Java mod animation and effects', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-combat-'))
  const source = path.resolve('resources/codex-skills')
  const target = path.join(root, 'skills')
  const animation = 'minecraft-combat-animation', vfx = 'minecraft-combat-vfx'
  try {
    const project = { kind: 'mod', loader: 'fabric' } as ProjectInfo
    const names = workbenchSkillNames(project)!
    await syncWorkbenchSkills(source, target, names)
    for (const [skill, guide] of [[animation, 'heavy-sword.md'], [vfx, 'renderers.md']]) {
      expect(await fs.readFile(path.join(target, skill, 'SKILL.md'), 'utf8')).toContain(skill)
      expect(await fs.readFile(path.join(target, skill, 'references', guide), 'utf8')).toEqual(
        await fs.readFile(path.join(source, skill, 'references', guide), 'utf8'))
    }
    expect(planWorkbenchTurn('给双人处决加受击动作', project, names).skill).toBe(animation)
    expect(planWorkbenchTurn('把击杀黑白闪改短，只留刀光', project, names).skill).toBe(vfx)
    expect(planWorkbenchTurn('给 Boss 做横斩的预备动作', project, names).skill).toBe(animation)
    expect(planWorkbenchTurn('给场景落雷加落点预警', project, names).skill).toBe(vfx)
    expect(workbenchSkillNames(project, true, 'inspiration')).not.toContain(animation)
    for (const loader of ['bedrock', 'netease-mobile'] as const) {
      const filtered = workbenchSkillNames({ ...project, loader })!
      await syncWorkbenchSkills(source, target, filtered)
      expect(await fs.readdir(target)).not.toContain(animation)
      expect(await fs.readdir(target)).not.toContain(vfx)
    }
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('isolates pack and module skill catalogs and removes stale bundled skills without removing custom ones', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-skills-'))
  try {
    const source = path.join(root, 'source'), target = path.join(root, 'target')
    for (const name of ['minecraft-mod-development', 'minecraft-modpack-authoring', 'minecraft-build-repair', 'modmind-inspiration', 'custom-workflow']) {
      await fs.mkdir(path.join(source, name), { recursive: true })
      await fs.writeFile(path.join(source, name, 'SKILL.md'), name)
    }
    const pack = { kind: 'modpack', loader: 'fabric' } as ProjectInfo
    const module = { kind: 'mod', loader: 'fabric' } as ProjectInfo
    await syncWorkbenchSkills(source, target)
    await syncWorkbenchSkills(source, target, workbenchSkillNames(pack))
    expect((await fs.readdir(target)).sort()).toEqual(['custom-workflow', 'minecraft-modpack-authoring'])
    const packPrompt = workbenchSkillPrompt(target, pack)
    expect(packPrompt).toContain('modmind_modpack_delegate_module')
    expect(packPrompt).not.toContain('- minecraft-mod-development：')
    expect(packPrompt).not.toContain('- minecraft-build-repair：')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(module))
    expect((await fs.readdir(target)).sort()).toEqual(['custom-workflow', 'minecraft-build-repair', 'minecraft-mod-development'])
    expect(workbenchSkillPrompt(target, module)).toContain('- minecraft-mod-development：')
    expect(workbenchSkillPrompt(target, module)).not.toContain('- minecraft-modpack-authoring：')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(module, true, 'inspiration'))
    expect((await fs.readdir(target)).sort()).toEqual(['custom-workflow', 'modmind-inspiration'])
    const draft = { ...module, draft: { target: {} } } as ProjectInfo
    await syncWorkbenchSkills(source, target, workbenchSkillNames(draft))
    expect(await fs.readdir(target)).not.toContain('modmind-inspiration')
    expect(workbenchSkillPrompt(target, draft)).not.toContain('- modmind-inspiration：')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('removes the image skill and its routing for unavailable plugins, including drafts', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'feature-skill-'))
  try {
    const source = path.join(root, 'source'), target = path.join(root, 'target')
    await fs.mkdir(path.join(source, 'modmind-image-assets'), { recursive: true })
    await fs.writeFile(path.join(source, 'modmind-image-assets/SKILL.md'), 'image tools')
    await syncWorkbenchSkills(source, target)
    const project = { loader: 'fabric', kind: 'mod' } as ProjectInfo
    expect(workbenchSkillNames(project, false)).not.toContain('modmind-image-assets')
    expect(workbenchSkillPrompt(target, project, false)).not.toContain('modmind-image-assets')
    expect(workbenchSkillNames({ ...project, draft: {} } as ProjectInfo, false)).not.toContain('modmind-image-assets')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(project, false))
    expect(await fs.readdir(target)).toEqual([])
    await syncWorkbenchSkills(source, target, workbenchSkillNames(project, true))
    expect(await fs.readdir(target)).toEqual(['modmind-image-assets'])
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('refreshes managed AGENTS routing from synchronized skills while preserving surrounding user instructions', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-agents-'))
  try {
    const source = path.join(root, 'source'), target = path.join(root, 'managed-home', 'skills')
    for (const name of ['modmind-blockbench-modeling', 'modmind-image-assets']) {
      await fs.mkdir(path.join(source, name), { recursive: true })
      await fs.writeFile(path.join(source, name, 'SKILL.md'), 'SKILL_BODY_STAYS_ON_DISK')
    }
    const agents = path.join(root, 'managed-home', 'AGENTS.md')
    await fs.mkdir(path.dirname(agents), { recursive: true })
    const prefix = '# My instructions\r\nKeep my conventions.\r\n'
    await fs.writeFile(agents, prefix)
    await syncWorkbenchSkills(source, target)
    await fs.appendFile(agents, '\r\nMy later notes stay here.\r\n')
    const first = await fs.readFile(agents, 'utf8')
    expect(first).toContain(WORKBENCH_REQUIRED_SKILL_RULES)
    expect(first).toContain('- modmind-blockbench-modeling：')
    expect(first).toContain('- modmind-image-assets：')
    expect(first).toContain(JSON.stringify(target.replaceAll('\\', '/')))
    expect(first).toContain('modmind-image:?path=')
    expect(first).toContain('modmind-model:?path=')
    expect(first).not.toContain('SKILL_BODY_STAYS_ON_DISK')

    await syncWorkbenchSkills(source, target, ['modmind-blockbench-modeling'])
    const updated = await fs.readFile(agents, 'utf8')
    expect(updated.startsWith(prefix)).toBe(true)
    expect(updated.endsWith('\r\nMy later notes stay here.\r\n')).toBe(true)
    expect(updated).toContain('- modmind-blockbench-modeling：')
    expect(updated).not.toContain('- modmind-image-assets：')
    expect(updated.split('<!-- modmind:skill-routing:start -->')).toHaveLength(2)
    await syncWorkbenchSkills(source, target, ['modmind-blockbench-modeling'])
    expect(await fs.readFile(agents, 'utf8')).toBe(updated)
    await expect(fs.stat(path.join(root, 'AGENTS.md'))).rejects.toThrow()
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('leaves a damaged AGENTS managed block intact and reports the repair needed', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-agents-damaged-'))
  try {
    const source = path.join(root, 'source'), target = path.join(root, 'managed-home', 'skills')
    await fs.mkdir(source)
    await fs.mkdir(path.dirname(target))
    const agents = path.join(path.dirname(target), 'AGENTS.md')
    const content = '# Keep this\n<!-- modmind:skill-routing:start -->\nMy draft'
    await fs.writeFile(agents, content)
    await expect(syncWorkbenchSkills(source, target)).rejects.toThrow('托管区块标记不完整')
    expect(await fs.readFile(agents, 'utf8')).toBe(content)
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
