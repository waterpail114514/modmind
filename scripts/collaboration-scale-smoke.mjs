import assert from 'node:assert/strict'
import { randomBytes, createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import { build } from 'esbuild'

const root = path.resolve(import.meta.dirname, '..')
const output = path.join(root, 'test-results/collaboration/scale')
await fs.mkdir(output, { recursive: true })
const bundle = path.join(output, 'fixture.cjs')
await build({ stdin: { contents: "export { createCollaborationFixture } from './src/main/__fixtures__/collaboration'; export { uploadVersion } from './feature-plugins/collaboration/src/main/collaborationIgnore'", resolveDir: root, loader: 'ts' }, bundle: true, platform: 'node', packages: 'external', outfile: bundle })
const { createCollaborationFixture, uploadVersion } = createRequire(import.meta.url)(bundle)
const MiB = 1024 ** 2
const cases = {
  screenshot: { bytes: 190_521_192, configs: 500, largest: 48 * MiB },
  gib: { bytes: 1024 ** 3, configs: 2000, largest: 144 * MiB }
}

async function fileHash(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function run(name) {
  const sample = cases[name]
  assert.ok(sample, 'Unknown sample')
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-collab-scale-'))
  const fixture = await createCollaborationFixture(temp)
  fixture.state.independentTransfers = true
  const members = []
  const report = { sample: name, stages: {} }
  const timed = async (stage, fn) => {
    const start = performance.now()
    const result = await fn()
    report.stages[stage] = Math.round(performance.now() - start)
    console.log(name, stage, report.stages[stage], 'ms')
    return result
  }
  const job = async (client, input) => {
    await client.service.command(client.root, input)
    const deadline = Date.now() + 20 * 60_000
    do {
      const result = await client.service.status(client.root)
      if (result.status !== 'running') {
        assert.equal(result.status, 'succeeded', result.errorCode + ' ' + result.error)
        return result.result
      }
      await delay(80)
    } while (Date.now() < deadline)
    throw Error('Timed out during ' + input.operation)
  }
  try {
    for (const id of ['maker', 'peer']) {
      const dir = path.join(temp, id)
      await fs.mkdir(dir)
      await fs.writeFile(path.join(dir, 'modmind.project.json'), JSON.stringify({ projectId: id, name: 'Scale', kind: 'modpack', loader: 'fabric', minecraftVersion: '1.21.1', namespace: 'scale', createdAt: '', path: dir }))
      members.push(await fixture.client(id, dir))
    }
    const [maker, peer] = members
    const checks = new Map()
    await timed('generate', async () => {
      let remaining = sample.bytes
      for (const dir of ['mods', 'config']) await fs.mkdir(path.join(maker.root, dir))
      const write = async (relative, data) => {
        await fs.writeFile(path.join(maker.root, relative), data)
        checks.set(relative, createHash('sha256').update(data).digest('hex'))
        remaining -= data.length
      }
      for (let i = 0; i < sample.configs; i++) await write('config/entry-' + i + '.json', Buffer.from(JSON.stringify({ id: i, enabled: true, value: randomBytes(128).toString('hex') })))
      for (let i = 0; remaining > 0; i++) {
        const size = Math.min(remaining, i === 0 ? sample.largest : (1 + (i * 7) % 23) * MiB)
        await write('mods/sample-' + i + '.jar', randomBytes(size))
      }
    })
    const version = await uploadVersion(maker.root, new AbortController().signal)
    Object.assign(report, { projectBytes: version.sizeBytes, files: version.files.length, largestFileBytes: sample.largest })
    await maker.service.command(maker.root, { operation: 'create', spaceId: 'private-maker', name: 'Scale' })
    fixture.bucket.interruptPutAfter = fixture.state.uploads + 3
    const previous = fixture.state.uploadBytes
    await timed('initialUpload', () => job(maker, { operation: 'publishInitial' }))
    report.initialUploadedBytes = fixture.state.uploadBytes - previous
    report.interruptedUploadAfterBytes = fixture.bucket.interruptedPutBytes
    assert.ok(report.interruptedUploadAfterBytes >= 256 * 1024)
    const invite = await maker.service.command(maker.root, { operation: 'invite', role: 'contributor' })
    await peer.service.command(peer.root, { operation: 'import', bundle: invite.bundle })
    let interrupt = true
    fixture.bucket.beforeTransfer = async (method, id) => {
      if (method === 'GET' && interrupt && fixture.objects.get(id)?.sizeBytes >= 4 * MiB) {
        interrupt = false
        fixture.bucket.interruptNextGet = true
      }
    }
    await timed('download', () => job(peer, { operation: 'pull', confirmReplace: true }))
    report.resumedDownloadOffsets = fixture.bucket.ranges
    assert.ok(report.resumedDownloadOffsets.some(n => n >= 2 * MiB))
    await timed('verifyAllFiles', async () => {
      for (const [relative, expected] of checks) assert.equal(await fileHash(path.join(peer.root, relative)), expected, relative)
      assert.equal((await uploadVersion(peer.root, new AbortController().signal)).revision, version.revision)
    })
    const edit = '{"enabled":false,"reason":"team update"}'
    await fs.writeFile(path.join(peer.root, 'config/entry-0.json'), edit)
    const start = fixture.state.uploadBytes
    const submitted = await timed('smallConfigSubmit', () => job(peer, { operation: 'submit', title: 'Tune config' }))
    report.configBytes = Buffer.byteLength(edit)
    report.configUploadedBytes = fixture.state.uploadBytes - start
    assert.ok(report.configUploadedBytes < 2 * MiB, 'Increment unexpectedly uploaded the modpack')
    await timed('accept', () => job(maker, { operation: 'accept', ownerId: 'peer', id: submitted.recordId, expectedVersion: 1 }))
    const status = await maker.service.teamActivity(maker.root)
    assert.equal(status.pending, true)
    // Edit one byte in a previously shared large file, including when the peer did not upload the base.
    const jar = await fs.open(path.join(peer.root, 'mods/sample-0.jar'), 'r+')
    try {
      const pos = 10 * MiB + 17
      const byte = Buffer.alloc(1)
      await jar.read(byte, 0, 1, pos)
      byte[0] ^= 127
      await jar.write(byte, 0, 1, pos)
    } finally { await jar.close() }
    await fs.rename(path.join(peer.root, 'mods/sample-1.jar'), path.join(peer.root, 'mods/renamed.jar'))
    const beforeBinary = fixture.state.uploadBytes
    const binary = await timed('oneByteJarSubmit', () => job(peer, {operation: 'submit', title: 'Patch one binary block'}))
    report.singleByteJarUploadedBytes = fixture.state.uploadBytes - beforeBinary
    assert.ok(report.singleByteJarUploadedBytes < 10 * MiB, 'Unchanged blocks were uploaded again')
    await timed('acceptBinary', () => job(maker, {operation: 'accept', ownerId: 'peer', id: binary.recordId, expectedVersion: 1}))
    const receiver = await maker.service.autoSync(maker.root)
    assert.ok(receiver?.id)
    const until = Date.now() + 20 * 60_000
    while ((await maker.service.status(maker.root)).status === 'running' && Date.now() < until) await delay(100)
    const applied = await maker.service.status(maker.root)
    assert.equal(applied.status, 'succeeded', applied.error)
    assert.equal(await fileHash(path.join(maker.root, 'mods/sample-0.jar')), await fileHash(path.join(peer.root, 'mods/sample-0.jar')))
    assert.equal(await fs.readFile(path.join(maker.root, 'config/entry-0.json'), 'utf8'), edit)
    assert.equal(await fileHash(path.join(maker.root, 'mods/renamed.jar')), checks.get('mods/sample-1.jar'))
    await assert.rejects(fs.stat(path.join(maker.root, 'mods/sample-1.jar')), { code: 'ENOENT' })
    report.peakProcessMiB = Math.round(process.resourceUsage().maxRSS / 1024)
    await fs.writeFile(path.join(output, name + '.json'), JSON.stringify(report, null, 2))
    console.log(JSON.stringify(report))
  } finally {
    for (const client of members) client.service.dispose()
    await fixture.close()
    assert.equal(path.dirname(temp), path.resolve(os.tmpdir()))
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 6 })
  }
}
for (const name of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(cases)) await run(name)
