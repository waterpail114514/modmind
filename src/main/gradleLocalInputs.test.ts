import { expect, it } from 'vitest'
import { gradleLocalInputs, gradlePathPattern, gradleProjectDirectories } from './gradleLocalInputs'

it('reads literal collection arguments and keeps examples and filter strings out of the input paths', () => {
  const source = [
    '/* implementation files("old.jar") */',
    'def example = """implementation files("example.jar")"""',
    'dependencies {',
    '  implementation(files(',
    '    file("libs/first.jar"), "libs/second.jar"',
    '  ))',
    "  compileOnly fileTree(dir: '../libs', includes: ['**/core[1]-?.jar'], excludes: ['backup/'])",
    '  compileOnly(fileTree("../other").matching { include("*.jar") })',
    '  compileOnly files("libs/$version.jar")',
    '}'
  ].join('\n')
  expect(gradleLocalInputs(source)).toEqual([
    { kind: 'file', path: 'libs/first.jar' }, { kind: 'file', path: 'libs/second.jar' },
    { kind: 'tree', path: '../libs', include: ['**/core[1]-?.jar'], exclude: ['backup/'] },
    { kind: 'tree', path: '../other', include: ['*.jar'], exclude: [] },
    { kind: 'unverified', path: 'libs/$version.jar' }
  ])
  const include = gradlePathPattern('**/core[1]-?.jar')
  expect(include.test('nested/core[1]-1.jar')).toBe(true)
  expect(include.test('core[1]-1.jar')).toBe(true)
  expect(include.test('core1-1.jar')).toBe(false)
  expect(gradlePathPattern('backup\\').test('backup/nested/core[1]-1.jar')).toBe(true)
})

it('resolves multiline child projects and composite builds without interpreting comments or example strings', () => {
  expect(gradleProjectDirectories([
    '/* include(":removed") */',
    'def example = """include(":example")"""',
    'pluginManagement { includeBuild("../plugins") }',
    'include("core",',
    '  ":bridge")',
    'project(":bridge").projectDir = file("../bridge")'
  ].join('\n'))).toEqual(['../plugins', 'core', '../bridge'])
})
