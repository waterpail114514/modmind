import { ChildProcess } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'
import { buildMavenPlugin } from './mavenBuild'
import { spawnManaged } from './processTree'
import type { ProjectInfo } from '../shared/types'

vi.mock('./processTree', () => ({ spawnManaged: vi.fn(), terminateProcessTree: vi.fn() }))

it('preserves UTF-8 split across stdout and stderr chunks in both live output and the saved log', async () => {
  const project = await fs.mkdtemp(path.join(os.tmpdir(), 'maven-output-'))
  try {
    const cacheRoot = path.join(project, 'cache')
    const maven = path.join(cacheRoot, 'apache-maven-3.9.9')
    for (const file of ['bin/mvn', 'bin/mvn.cmd', 'boot/plexus-classworlds-2.8.0.jar', '.modmind-complete']) {
      const target = path.join(maven, file)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, '')
    }
    const stdout = new PassThrough(), stderr = new PassThrough()
    const child = Object.assign(new ChildProcess(), { stdout, stderr })
    vi.mocked(spawnManaged).mockImplementationOnce(() => {
      setImmediate(() => {
        const first = Buffer.from('编译'), second = Buffer.from('警告')
        stdout.write(first.subarray(0, 2))
        stderr.write(second.subarray(0, 1))
        stdout.end(first.subarray(2))
        stderr.end(second.subarray(1))
        child.emit('close', 0)
      })
      return child
    })
    const chunks: string[] = []
    await buildMavenPlugin({ path: project } as ProjectInfo, { cacheRoot, javaPath: 'java', official: true, onOutput: text => chunks.push(text) })
    expect(chunks.join('')).toBe('编译警告')
    expect(await fs.readFile(path.join(project, '.modmind/builds/maven-build-official.log'), 'utf8')).toBe('编译警告')
  } finally {
    await fs.rm(project, { recursive: true, force: true })
  }
})
