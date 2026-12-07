import { _electron as electron } from 'playwright'
import { mkdir, readFile, writeFile, cp } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import path from 'node:path'
import assert from 'node:assert/strict'
import extractZip from 'extract-zip'
import yazl from 'yazl'

// Shipped Electron host, production IPC/studio adapters and real MCP process.
// Only native file selection is automated. All writes stay in this isolated run.
const root = path.resolve(import.meta.dirname, '..')
const run = path.join(root, 'test-results/support-adoption', String(Date.now()))
const profile = path.join(run, 'profile'), projectRoot = path.resolve(root, '..', 'support-adoption-smoke', path.basename(run), 'host')
await mkdir(profile, { recursive: true }); await mkdir(projectRoot, { recursive: true })
for (const id of ['server-pack-runtime-data', 'server-pack-runtime', 'testing', 'modpack-content', 'modpack-mods']) {
  const directory = path.join(profile, 'feature-plugins', id)
  await mkdir(directory, { recursive: true })
  await extractZip(path.join(root, 'feature-plugin-dist', `${id}.mmfeature`), { dir: directory })
}
const project = { name: '接管回归宿主', namespace: 'adoption_host', kind: 'mod', loader: 'neoforge', minecraftVersion: '1.21.1', loaderVersion: '21.1.265', path: projectRoot, createdAt: new Date().toISOString(), projectVersion: '1.1.3', toolDataDirectory: '.modmind', studioId: 'minecraft-mod' }
await writeFile(path.join(projectRoot, 'modmind.project.json'), JSON.stringify(project))
const fixture = path.join(root, 'src/main/fixtures/adoption-upstream')
const samples = [
  { id: 'quilt', version: '1.20.6', loader: 'quilt' },
  { id: 'neoforge-1204', version: '1.20.4', loader: 'neoforge' },
  { id: 'architectury', version: '1.20', loaders: ['fabric', 'forge'] },
  { id: 'forge-116', versions: ['1.16.4', '1.16.5'], loader: 'forge' },
  { id: 'enigmatica6', kind: 'modpack', unknown: true },
  { id: 'additive/versions/fabric/1.21.1', kind: 'modpack', version: '1.21.1', loader: 'fabric', blocked: true },
  { id: 'forge-1710', version: '1.7.10', loader: 'forge', adopt: true }
]
for (const sample of samples) {
  sample.source = path.join(projectRoot, 'sources', sample.id.replaceAll('/', '-'))
  await cp(path.join(fixture, sample.id), sample.source, { recursive: true })
}
for (const [id, relative] of [['mods-only', 'mods/example.jar'], ['overrides-only', 'overrides/config/example.toml']]) {
  const source = path.join(run, `${id}.zip`), zip = new yazl.ZipFile(), chunks = []
  const finished = new Promise((resolve, reject) => { zip.outputStream.on('data', chunk => chunks.push(chunk)); zip.outputStream.on('error', reject); zip.outputStream.on('end', resolve) })
  zip.addBuffer(Buffer.from(relative.endsWith('.jar') ? 'synthetic layout fixture; not executed' : 'enabled=true'), relative); zip.end()
  await finished; await writeFile(source, Buffer.concat(chunks))
  samples.push({ id, kind: 'modpack', unknown: true, source, sourceType: 'zip' })
}
const artifact = process.argv.find(value => value.startsWith('--artifact='))?.slice('--artifact='.length)
if (artifact) {
  const source = path.join(projectRoot, 'sources', 'packwiz-local')
  await mkdir(path.join(source, 'mods'), { recursive: true })
  await cp(path.resolve(artifact), path.join(source, 'mods/mezz-original.jar'))
  await writeFile(path.join(source, 'pack.toml'), 'name="Local MezzConfig regression"\npack-format="packwiz:1.1.0"\n[index]\nfile="index.toml"\n[versions]\nminecraft="1.21.1"\nneoforge="21.1.265"')
  await writeFile(path.join(source, 'index.toml'), 'hash-format="sha256"\n[[files]]\nfile="mods/mezz-original.jar"\nmetafile=false')
  samples.push({ id: 'packwiz-local', source, kind: 'modpack', version: '1.21.1', loader: 'neoforge', adoptPack: true })
}
const bootstrap = path.join(run, 'bootstrap.cjs')
await writeFile(bootstrap, `const {app}=require('electron');app.setName('modmind-support-adoption-${Date.now()}');app.setPath('userData',${JSON.stringify(profile)});app.setAppPath(${JSON.stringify(root)});require(${JSON.stringify(path.join(root, 'out/main/index.js'))});`)
const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.ELECTRON_RENDERER_URL
const checks = [], errors = []
let app, page, child
try {
  app = await electron.launch({ args: [bootstrap, `--user-data-dir=${profile}`], cwd: root, env })
  page = await app.firstWindow(); page.setDefaultTimeout(30_000)
  page.on('pageerror', error => errors.push(error.message))
  await page.waitForFunction(() => Boolean(window.modmind))
  await page.evaluate(() => {
    localStorage.setItem('modmind-ui-mode', 'advanced')
    localStorage.setItem('modmind-onboarding:v1', JSON.stringify({ version: 1, status: 'skipped', phase: 'experience', fieldIndex: 0 }))
  })
  await page.reload(); await page.waitForFunction(() => Boolean(window.modmind))
  await page.evaluate(p => window.modmind.project.openRecent(p), projectRoot)
  await page.reload(); await page.waitForFunction(() => Boolean(window.modmind))
  await page.setViewportSize({ width: 1080, height: 680 })
  const home = page.locator('.tool-rail').getByRole('button', { name: '主页', exact: true })
  await home.waitFor()
  for (const sample of samples) {
    console.log(`Inspecting ${sample.id}`)
    await app.evaluate(({ dialog }, source) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] }) }, sample.source)
    // Exercise the same native picker/production inspection IPC first.
    const analysis = await page.evaluate(type => window.modmind.project.inspectExisting(type), sample.sourceType ?? 'folder')
    assert.equal(analysis.kind, sample.kind ?? 'complete')
    assert.equal(analysis.inferred.minecraftVersion, sample.version ?? '')
    assert.equal(analysis.inferred.loader, sample.loader)
    if (sample.loaders) assert.deepEqual(analysis.loaders, sample.loaders)
    if (sample.versions) assert.deepEqual(analysis.minecraftVersions, sample.versions)
    if (!await page.getByRole('button', { name: /^导入项目或恢复备份/ }).isVisible()) await home.click()
    await page.getByRole('button', { name: /^导入项目或恢复备份/ }).click()
    await page.getByRole('button', { name: sample.sourceType === 'zip' ? /^压缩包/ : /^项目文件夹/ }).click()
    const dialog = page.locator('.adopt-dialog')
    await dialog.waitFor()
    const versionInput = dialog.locator('[data-onboarding-bind="minecraftVersion"] input').first()
    if (sample.versions) {
      const select = dialog.locator('[data-onboarding-bind="minecraftVersion"] select')
      assert.equal(await select.inputValue(), '')
      for (const version of sample.versions) assert.ok(await select.locator(`option[value="${version}"]`).count())
    } else assert.equal(await versionInput.inputValue(), sample.version ?? '')
    const loaderField = dialog.locator('[data-onboarding-bind="loader"]')
    if (sample.unknown || sample.loaders) {
      assert.equal(await loaderField.locator('[aria-pressed="true"]').count(), 0)
      assert.ok(await dialog.getByRole('button', { name: /^(导入此项目|导入此整合包)$/ }).isDisabled())
    }
    if (sample.blocked) assert.ok(await dialog.getByRole('button', { name: '导入此整合包', exact: true }).isDisabled())
    const overflow = await dialog.evaluate(element => ({ horizontal: element.scrollWidth - element.clientWidth, width: element.getBoundingClientRect().width, right: element.getBoundingClientRect().right }))
    assert.ok(overflow.horizontal <= 2 && overflow.right <= 1080, JSON.stringify(overflow))
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(run, `${sample.id.replaceAll('/', '-')}.png`) })
    if (sample.adoptPack) {
      assert.equal(analysis.modpack.modCount, 1)
      const original = createHash('sha256').update(await readFile(path.join(sample.source, 'mods/mezz-original.jar'))).digest('hex')
      await dialog.getByRole('button', { name: '导入此整合包', exact: true }).click()
      await dialog.waitFor({ state: 'hidden', timeout: 90_000 })
      const manifest = await page.evaluate(() => window.modmind.modpack.get())
      assert.equal(manifest.source.format, 'packwiz'); assert.equal(manifest.mods.length, 1)
      assert.equal(manifest.mods[0].sha256, original)
      const status = await page.evaluate(() => window.modmind.modpack.importStatus())
      assert.equal(status.installed, 1); assert.deepEqual(status.compatibilityWarnings, [])
      await page.evaluate(p => window.modmind.project.openRecent(p), projectRoot)
    } else if (sample.adopt) {
      const original = await readFile(path.join(sample.source, 'gradle.properties'))
      await dialog.getByRole('button', { name: '导入此项目', exact: true }).click()
      await dialog.waitFor({ state: 'hidden' })
      const adopted = await page.evaluate(() => window.modmind.project.current())
      assert.equal(adopted.minecraftVersion, '1.7.10'); assert.equal(adopted.loaderVersion, '10.13.4.1614')
      assert.deepEqual(await readFile(path.join(sample.source, 'gradle.properties')), original)
      await page.evaluate(p => window.modmind.project.openRecent(p), projectRoot)
    } else await dialog.getByRole('button', { name: '取消', exact: true }).click()
    checks.push({ id: sample.id, analysis, overflow })
  }
  const state = await page.evaluate(() => window.modmind.mcpBridge.setEnabled(true))
  assert.equal(state.running, true)
  const config = JSON.parse(await readFile(state.mcpConfigPath, 'utf8')).mcpServers.modmind
  child = spawn(config.command, config.args, { cwd: projectRoot, env: { ...env, ...config.env }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const pending = new Map(), lines = createInterface({ input: child.stdout }); let nextId = 0
  lines.on('line', line => { const response = JSON.parse(line), request = pending.get(response.id); if (!request) return; pending.delete(response.id); clearTimeout(request.timer); response.error ? request.reject(new Error(response.error.message)) : request.resolve(response.result) })
  const call = (method, params) => new Promise((resolve, reject) => { const id = ++nextId, timer = setTimeout(() => { pending.delete(id); reject(new Error(`MCP timeout: ${method}`)) }, 30_000); pending.set(id, { resolve, reject, timer }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
  await call('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'support-adoption-smoke', version: '1' } })
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
  const catalog = await call('tools/list', {})
  assert.match(catalog.tools.find(tool => tool.name === 'modmind_studio_inspect').description, /never invent defaults/)
  const response = await call('tools/call', { name: 'modmind_studio_inspect', arguments: { sourcePath: 'sources/architectury' } })
  assert.ok(!response.isError, JSON.stringify(response))
  const analysis = JSON.parse(response.content.find(item => item.type === 'text').text)
  assert.deepEqual(analysis.loaders, ['fabric', 'forge']); assert.equal(analysis.inferred.loader, undefined)
  assert.equal(analysis.inferred.minecraftVersion, '1.20')
  const outside = await call('tools/call', { name: 'modmind_studio_inspect', arguments: { sourcePath: '../outside' } })
  assert.equal(outside.isError, true)
  checks.push({ mcp: { discovery: true, structuredInspection: true, outsideProjectRejected: true } })
  lines.close()
  await page.evaluate(() => window.modmind.mcpBridge.setEnabled(false))
  assert.deepEqual(errors, [])
  await writeFile(path.join(run, 'evidence.json'), JSON.stringify({ checks, errors }, null, 2))
  console.log(JSON.stringify({ run, cases: samples.length, mcp: true }))
} catch (error) {
  if (page) { await page.screenshot({ path: path.join(run, 'failure.png') }).catch(() => {}); await writeFile(path.join(run, 'failure.txt'), String(error.stack ?? error) + '\n' + (await page.locator('body').innerText()).slice(0, 10000)).catch(() => {}) }
  throw error
} finally { child?.kill(); await app?.close() }
