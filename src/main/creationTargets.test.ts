import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { CreationFeedbackService } from './creationFeedbackService'
import { createModpackManifest, MODPACK_MANIFEST } from './modpackService'
import type { ProjectInfo } from '../shared/types'
const roots: string[] = []
afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }) })
it('records real child-project changes and missing delivery inputs, not only active-project files', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-project-')); roots.push(root)
  const project: ProjectInfo = { path: root, name: 'engine', namespace: 'engine', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: '' }
  const service = new CreationFeedbackService(project)
  await fs.mkdir(path.join(root, 'cards'))
  await fs.writeFile(path.join(root, 'cards/card.json'), '{}')
  await fs.writeFile(path.join(root, 'cards/settings.gradle'), "include(':missing')\nproject(':missing').projectDir = file('data-pack')\n")
  await service.begin('batch', '改造卡牌子项目', 'a')
  await service.target('batch', 'cards')
  await fs.writeFile(path.join(root, 'cards/card.json'), '{"effect":1}')
  await fs.mkdir(path.join(root, 'cards/build')); await fs.writeFile(path.join(root, 'cards/build/cards.jar'), 'cards')
  const target = await service.target('batch', 'cards', ['build/cards.jar']) as { changedFiles: string[]; artifacts: Array<{ sha256: string }>; missing: string[] }
  expect(target.changedFiles).toEqual(['card.json'])
  expect(target.artifacts[0].sha256).toHaveLength(64)
  expect(target.missing[0]).toContain('data-pack')
  await expect(service.delivery('batch', { status: 'complete', remaining: [], evidenceIds: [] })).rejects.toThrow('缺失')
  await expect(service.target('batch', os.tmpdir())).rejects.toThrow('目标必须')
  await expect(service.target('batch', 'cards', ['../../outside.jar'])).rejects.toThrow()
  await fs.mkdir(path.join(root, 'cards/data-pack'))
  const finished = await service.finishTargets('batch')
  expect(finished[0].missing).toEqual([])
  expect(finished[0].changedFiles).toEqual(['card.json'])
  await service.delivery('batch', { status: 'complete', remaining: [], evidenceIds: [] })
  await fs.writeFile(path.join(root, 'cards/build/cards.jar'), 'replaced artifact')
  await service.finishTargets('batch')
  expect((await service.state()).tasks[0].delivery?.status).toBe('blocked')
  await fs.writeFile(path.join(root, 'cards/build.gradle'), "dependencies { implementation files('libs/missing.jar') }")
  const checked = await service.finishTargets('batch')
  expect(checked[0].missing?.join('\n')).toContain('libs/missing.jar')
})

it('rechecks pack inputs, Gradle tree filters and previously blocked deliveries against disk', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pack-inputs-')); roots.push(root)
  const project: ProjectInfo = { path: root, kind: 'modpack', name: 'Pack', namespace: 'pack', loader: 'neoforge', minecraftVersion: '1.21.1', createdAt: '' }
  await fs.writeFile(path.join(root, MODPACK_MANIFEST), JSON.stringify(createModpackManifest(project)))
  const module = 'modules/temperature_core_create'
  const libs = path.join(root, 'modules/temperature_core/build/libs')
  const jar = path.join(libs, 'temperature_core-0.1.0.jar')
  const create = path.join(root, 'mods/create-1.21.1-6.0.10.jar')
  for (const dir of [path.join(root, module), libs, path.dirname(create)]) await fs.mkdir(dir, { recursive: true })
  const gradle = [
    "/* compileOnly files('old.jar') */",
    'dependencies {',
    "  compileOnly files('../../mods/create-1.21.1-6.0.10.jar')",
    "  compileOnly files(fileTree('../temperature_core/build/libs') {",
    "    include 'temperature_core-*.jar'",
    "    exclude '*-sources.jar'",
    '  })',
    '}'
  ].join('\n')
  await fs.writeFile(path.join(root, module, 'build.gradle'), gradle)
  await fs.writeFile(create, 'create')
  await fs.writeFile(jar, 'core')
  await fs.writeFile(path.join(libs, 'temperature_core-0.1.0-sources.jar'), 'sources')
  const service = new CreationFeedbackService(project)
  await service.begin('bridge', '核验模块')
  expect(await service.target('bridge', module)).toMatchObject({ missing: [], inputNotes: [] })
  await service.target('bridge', 'modules/temperature_core')
  await service.target('bridge', 'modules/temperature_core', ['build/libs/temperature_core-0.1.0.jar'])
  await service.mutate(state => { state.tasks[0].targets![0].missing = ['build.gradle: 外部依赖须单独记录 ../temperature_core/build/libs'] })
  const complete = () => service.delivery('bridge', { status: 'complete', remaining: [], evidenceIds: [] })
  expect((await complete()).tasks[0]).toMatchObject({ targets: [{ missing: [] }, { missing: [] }], delivery: { status: 'complete' } })
  await fs.unlink(jar)
  await expect(complete()).rejects.toThrow('temperature_core-0.1.0.jar')
  expect((await service.state()).tasks[0]).toMatchObject({ delivery: { status: 'blocked' },
    targets: [{ missing: [], inputNotes: ['依赖目录没有匹配文件 ../temperature_core/build/libs (temperature_core-*.jar)'] },
      { missing: [expect.stringContaining('temperature_core-0.1.0.jar')] }] })
  await service.begin('optional', '核验可选文件集合')
  expect(await service.target('optional', module)).toMatchObject({ missing: [], inputNotes: [expect.stringContaining('没有匹配文件')] })
  await service.delivery('optional', { status: 'complete', remaining: [], evidenceIds: [] })
  await fs.unlink(create)
  expect((await service.finishTargets('bridge'))[0].missing).toEqual(['build.gradle: 缺少本地依赖 ../../mods/create-1.21.1-6.0.10.jar'])
  expect((await service.state()).tasks[0].delivery?.status).toBe('blocked')
})

it('accepts real inputs in linked roots and rejects unlinked roots and redirected inputs', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'input-scope-')); roots.push(root)
  const project: ProjectInfo = { path: path.join(root, 'pack'), name: 'test', namespace: 'test', loader: 'fabric', minecraftVersion: '1.21.1', createdAt: '' }
  for (const dir of ['pack/bridge', 'linked/libs', 'other/libs']) await fs.mkdir(path.join(root, dir), { recursive: true })
  for (const dir of ['linked', 'other']) await fs.writeFile(path.join(root, dir, 'libs/core.jar'), dir)
  await fs.writeFile(path.join(project.path, 'modmind.relationships.json'), JSON.stringify({ relationships: [{ provider: 'modmind-project', linkedProjectPath: path.join(root, 'linked') }] }))
  await fs.symlink(path.join(root, 'other'), path.join(project.path, 'redirect'), 'junction')
  const script = path.join(project.path, 'bridge/build.gradle.kts')
  const service = new CreationFeedbackService(project)
  await service.begin('scope', '核验依赖')
  await fs.writeFile(script, 'dependencies { compileOnly(fileTree("../../linked/libs") { include("*.jar") }) }')
  expect(await service.target('scope', 'bridge')).toMatchObject({ missing: [] })
  for (const name of ['../../other/libs/core.jar', '../redirect/libs/core.jar']) {
    await fs.writeFile(script, 'dependencies { compileOnly(files("' + name + '")) }')
    expect((await service.finishTargets('scope'))[0].missing).toEqual(['build.gradle.kts: 输入位于当前项目及关联项目范围外 ' + name])
  }
  await fs.symlink(path.join(root, 'other/libs'), path.join(root, 'linked/libs/redirect'), 'junction')
  await fs.writeFile(script, 'dependencies { compileOnly(fileTree("../../linked/libs") { include("**/*.jar") }) }')
  expect((await service.finishTargets('scope'))[0].missing?.join()).toContain('链接指向项目范围外')
})
