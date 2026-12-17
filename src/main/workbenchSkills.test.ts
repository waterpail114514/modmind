import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { expect, it } from 'vitest'
import type { ProjectInfo } from '../shared/types'
import { WORKBENCH_REQUIRED_SKILL_RULES, workbenchSkillNames } from './workbenchSkillPolicy'
import { readBundledSkill, syncWorkbenchSkills } from './workbenchSkills'
import { specialistFile } from './workbenchSpecialists'

it('exposes the complete modeling guides to both workbench and specialist readers', async () => {
  const source = path.resolve('resources/codex-skills')
  const skill = 'modmind-blockbench-modeling'
  const localGuide = path.join(source, skill, 'references/ysm-cuboid-craft/guide.md')
  if (!await fs.access(localGuide).then(() => true, () => false)) return
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-modeling-'))
  const target = path.join(root, 'skills')
  const order = { key: 'model', skill, request: '按照截图建模', acceptance: '', inputs: [], outputs: ['model.bbmodel'] }
  const signal = new AbortController().signal
  try {
    const names = workbenchSkillNames({ kind: 'mod', loader: 'fabric' } as ProjectInfo)!
    await syncWorkbenchSkills(source, target, names)
    const read = (file: string) => readBundledSkill(`skill:${skill}/${file}`, names, [target])
    const entry = await read('SKILL.md')
    const guides = ['references/ysm-cuboid-craft/guide.md', 'references/reference-model-rebuild.md']
    const files = new Set([...guides, 'references/uv-scale-and-distortion.md'])
    for (const file of files) expect(entry.content).toContain(`(${file})`)
    for (const file of guides) {
      const guide = await read(file)
      const links = guide.content.matchAll(/\]\(([\w./-]+\.(?:md|json))\)/g)
      for (const [, link] of links) files.add(path.posix.join(path.posix.dirname(file), link))
    }
    expect([...files]).toEqual(expect.arrayContaining([
      'references/ysm-cuboid-craft/references/ysm-cuboid-craft-v1.md',
      'references/ysm-cuboid-craft/references/hair-self-check-v1.md',
      'references/ysm-cuboid-craft/references/pixel-relief-face-20261004.md',
      'references/observation-and-audit.md', 'references/calibration-and-review.md',
      'references/cube-placement-and-curves.md', 'references/continuous-parts-and-layers.md',
      'references/blockbench-editing-and-validation.md', 'references/uv-and-surface-patterns.md'
    ]))
    for (const relative of files) {
      const original = await fs.readFile(path.join(source, skill, relative), 'utf8')
      expect(await read(relative)).toMatchObject({ content: original.replaceAll('\r\n', '\n'), truncated: false })
      const input = { operation: 'read', path: 'skill:' + relative }
      expect(await specialistFile(order, root, input, signal, path.join(target, skill))).toMatchObject({ text: original, nextOffset: null })
    }
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('makes combat animation and effect skills available for Java mods', async () => {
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
    const prompt = await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')
    expect(prompt).toContain(animation)
    expect(prompt).toContain(vfx)
    expect(workbenchSkillNames(project, true, 'inspiration')).not.toContain(animation)
    for (const loader of ['bedrock', 'netease-mobile'] as const) {
      const filtered = workbenchSkillNames({ ...project, loader })!
      await syncWorkbenchSkills(source, target, filtered)
      expect(await fs.readdir(target)).not.toContain(animation)
      expect(await fs.readdir(target)).not.toContain(vfx)
    }
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})

it('makes the YSM model workflow skill available for Java mods', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workbench-ysm-'))
  const source = path.resolve('resources/codex-skills')
  const target = path.join(root, 'skills')
  const skill = 'ysm-model-creator'
  try {
    const project = { kind: 'mod', loader: 'fabric' } as ProjectInfo
    expect(workbenchSkillNames(project)).toContain(skill)
    await syncWorkbenchSkills(source, target, workbenchSkillNames(project)!)
    expect(await fs.readFile(path.join(target, skill, 'SKILL.md'), 'utf8')).toContain('ysm-model-creator')
    expect(await fs.readFile(path.join(target, skill, 'references', 'ysm-spec2-and-pitfalls.md'), 'utf8')).toEqual(
      await fs.readFile(path.join(source, skill, 'references', 'ysm-spec2-and-pitfalls.md'), 'utf8'))
    const prompt = await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')
    expect(prompt).toContain('- ysm-model-creator：')
    expect(workbenchSkillNames(project, true, 'inspiration')).not.toContain(skill)
    expect(workbenchSkillNames({ ...project, loader: 'bedrock' })).not.toContain(skill)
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
    const guide = () => fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')
    const packPrompt = await guide()
    expect(packPrompt).toContain('- minecraft-modpack-authoring：')
    expect(packPrompt).not.toContain('- minecraft-mod-development：')
    expect(packPrompt).not.toContain('- minecraft-build-repair：')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(module))
    expect((await fs.readdir(target)).sort()).toEqual(['custom-workflow', 'minecraft-build-repair', 'minecraft-mod-development'])
    expect(await guide()).toContain('- minecraft-mod-development：')
    expect(await guide()).not.toContain('- minecraft-modpack-authoring：')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(module, true, 'inspiration'))
    expect((await fs.readdir(target)).sort()).toEqual(['custom-workflow', 'modmind-inspiration'])
    const draft = { ...module, draft: { target: {} } } as ProjectInfo
    await syncWorkbenchSkills(source, target, workbenchSkillNames(draft))
    expect(await fs.readdir(target)).not.toContain('modmind-inspiration')
    expect(await guide()).not.toContain('- modmind-inspiration：')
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
    expect(workbenchSkillNames({ ...project, draft: {} } as ProjectInfo, false)).not.toContain('modmind-image-assets')
    await syncWorkbenchSkills(source, target, workbenchSkillNames(project, false))
    expect(await fs.readFile(path.join(root, 'AGENTS.md'), 'utf8')).not.toContain('modmind-image-assets')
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
    expect(first).toContain('skill:<名称>/SKILL.md')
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

it('reuses verified skill files and restores a missing or changed nested file', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-skill-refresh-'))
  try {
    const source = path.join(root, 'bundled'), target = path.join(root, 'skills')
    const nested = path.join('minecraft-build-repair', 'references', 'guide.md')
    await fs.mkdir(path.dirname(path.join(source, nested)), { recursive: true })
    await fs.writeFile(path.join(source, nested), 'version one')
    const destination = path.join(target, nested)
    await syncWorkbenchSkills(source, target)
    const first = await fs.stat(destination)
    await syncWorkbenchSkills(source, target)
    expect((await fs.stat(destination)).mtimeMs).toBe(first.mtimeMs)
    await fs.writeFile(path.join(source, nested), 'version two updated')
    await syncWorkbenchSkills(source, target)
    expect(await fs.readFile(destination, 'utf8')).toBe('version two updated')
    await fs.writeFile(destination, 'local change')
    await syncWorkbenchSkills(source, target)
    expect(await fs.readFile(destination, 'utf8')).toBe('version two updated')
    await fs.unlink(destination)
    await syncWorkbenchSkills(source, target)
    expect(await fs.readFile(destination, 'utf8')).toBe('version two updated')
  } finally { await fs.rm(root, { recursive: true, force: true }) }
})
