import assert from 'node:assert/strict'
import { spawn, execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'

// Run after building the desktop, bundled studios and item-editor feature.
// Optional environment variables point to installed Codex/Claude executables or the Gemini CLI JS entry.
const root = fileURLToPath(new URL('../', import.meta.url))
const run = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-application-mcp-')))
const profile = path.join(run, 'profile')
const documents = path.join(run, 'Documents')
const bootstrap = path.join(run, 'boot.cjs')
const children = []
const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RENDERER_URL
delete env.MODMIND_NODE
const execute = promisify(execFile)
let app, page

async function launch() {
  app = await electron.launch({
    cwd: root,
    env,
    args: [bootstrap, '--user-data-dir=' + profile, '--disable-background-networking']
  })
  page = await app.firstWindow()
  await page.waitForFunction(() => Boolean(window.modmind?.mcpBridge))
  assert.equal(await app.evaluate(({ app }) => app.getPath('userData')), profile)
}

function client(command, args, extraEnv) {
  const child = spawn(command, args, {
    cwd: run,
    env: { ...env, ...extraEnv },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit']
  })
  children.push(child)
  const pending = new Map()
  let sequence = 0
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n')
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line)
    pending.get(msg.id)?.(msg)
  })
  child.on('error', (error) => {
    for (const done of pending.values()) done({ error })
  })
  child.on('exit', (code) => {
    for (const done of pending.values()) done({ error: { message: 'Client exited ' + code } })
  })
  const request = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(Error('Timeout: ' + method))
      }, 30000)
      pending.set(id, (msg) => {
        clearTimeout(timer)
        pending.delete(id)
        if (msg.error) reject(Error(method + ': ' + msg.error.message))
        else resolve(msg.result)
      })
      send({ jsonrpc: '2.0', id, method, params })
    })
  return { request, send }
}

function value(result) {
  assert.ok(!result.isError, result.content?.[0]?.text)
  return JSON.parse(result.content[0].text)
}

async function codex(config, projectPath) {
  const home = path.join(run, 'codex')
  await fs.mkdir(home)
  await fs.writeFile(
    path.join(home, 'config.toml'),
    [
      '[mcp_servers.modmind]',
      'command = ' + JSON.stringify(config.command),
      'args = ' + JSON.stringify(config.args),
      '[mcp_servers.modmind.env]',
      ...Object.entries(config.env ?? {}).map(([k, v]) => k + ' = ' + JSON.stringify(v))
    ].join('\n')
  )
  const { request, send } = client(process.env.MODMIND_SMOKE_CODEX, ['app-server', '--listen', 'stdio://'], {
    CODEX_HOME: home
  })
  await request('initialize', {
    clientInfo: { name: 'modmind-smoke', version: '1' },
    capabilities: { experimentalApi: true }
  })
  send({ method: 'initialized' })
  const { thread } = await request('thread/start', {
    cwd: run,
    ephemeral: true,
    approvalPolicy: 'never',
    sandbox: 'read-only'
  })
  const invoke = async (tool, args = {}) =>
    value(await request('mcpServer/tool/call', { threadId: thread.id, server: 'modmind', tool, arguments: args }))
  await invoke('modmind_guide')
  await invoke('modmind_projects', { operation: 'select', path: projectPath })
  assert.ok((await invoke('modmind_skills', { operation: 'list' })).skills.length)
  const result = await invoke('modmind_tools', {
    operation: 'call',
    name: 'modmind_read_project_file',
    input: { path: 'sample.txt' }
  })
  assert.ok(JSON.stringify(result).includes('EXTERNAL_SMOKE_A'))
  console.log('Installed Codex discovered ModMind, selected A, listed skills and read sample.txt.')
}

try {
  await fs.mkdir(profile)
  await fs.writeFile(path.join(profile, 'recent-projects.json'), '[]')
  // A fresh, populated local loader cache keeps scaffold validation offline.
  await fs.writeFile(
    path.join(profile, 'loader-catalog.json'),
    JSON.stringify({
      revision: 3,
      updatedAt: new Date().toISOString(),
      options: [{ loader: 'fabric', minecraftVersion: '1.21.1', loaderVersion: '0.16.14', javaVersion: 21, notes: [] }]
    })
  )
  await fs.cp(path.join(root, 'feature-plugin-dist', 'item-editor'), path.join(profile, 'feature-plugins', 'item-editor'), {
    recursive: true
  })
  await fs.mkdir(documents)
  await fs.writeFile(
    bootstrap,
    [
      "const {app}=require('electron')",
      "app.setName('ModMind External MCP QA')",
      'app.setPath("userData",' + JSON.stringify(profile) + ')',
      'app.setPath("documents",' + JSON.stringify(documents) + ')',
      'app.setPath("logs",' + JSON.stringify(path.join(run, 'logs')) + ')',
      'app.setAppPath(' + JSON.stringify(root) + ')',
      'require(' + JSON.stringify(path.join(root, 'out/main/index.js')) + ')'
    ].join('\n')
  )
  for (const name of ['A', 'B']) {
    const folder = path.join(run, name)
    await fs.mkdir(folder)
    await fs.writeFile(
      path.join(folder, 'modmind.project.json'),
      JSON.stringify({
        name,
        path: folder,
        kind: 'mod',
        studioId: 'minecraft-mod',
        namespace: 'external_smoke',
        loader: 'fabric',
        minecraftVersion: '1.21.1',
        loaderVersion: '0.16.14',
        projectVersion: '1.1.3',
        toolDataDirectory: '.modmind',
        createdAt: new Date().toISOString()
      })
    )
    await fs.writeFile(path.join(folder, 'sample.txt'), 'EXTERNAL_SMOKE_' + name)
  }
  await launch()
  await page.setViewportSize({ width: 1080, height: 680 })
  await page.getByRole('button', { name: '更多操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '打开设置' }).click()
  await page.getByRole('searchbox', { name: '搜索设置' }).fill('MCP')
  const settings = page.locator('#settings-mcp')
  await settings.getByRole('switch').click()
  await settings.getByRole('button', { name: '复制配置' }).waitFor()
  const bridge = await page.evaluate(() => window.modmind.mcpBridge.getState())
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value) => {
          window.qaClipboard = value
        }
      },
      configurable: true
    })
  )
  await settings.getByRole('button', { name: '复制配置' }).click()
  assert.equal(await page.evaluate(() => window.qaClipboard), bridge.clientConfig)
  await settings.screenshot({ path: path.join(run, 'settings.png') })
  assert.ok(bridge.running && !bridge.projectPath)
  const config = JSON.parse(bridge.clientConfig).mcpServers.modmind
  const { request } = client(config.command, config.args, config.env)
  const invoke = (name, args = {}) => request('tools/call', { name, arguments: args }).then(value)
  assert.match(
    (
      await request('initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'smoke', version: '1' }
      })
    ).instructions,
    /modmind_guide/
  )
  assert.deepEqual(
    (await request('tools/list')).tools.map((t) => t.name),
    ['modmind_guide', 'modmind_projects', 'modmind_skills', 'modmind_tools']
  )
  assert.equal((await invoke('modmind_guide')).desktopProject, null)
  const meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'smoke', version: '1' },
    'io.modelcontextprotocol/clientCapabilities': {}
  }
  assert.ok((await request('server/discover', { _meta: meta })).capabilities.extensions['io.modelcontextprotocol/skills'])
  await page.evaluate(() =>
    window.modmind.skills.save({ content: '---\nname: qa-example\ndescription: Smoke fixture\n---\n\nEXTERNAL_USER_SKILL' })
  )
  if (process.env.MODMIND_SMOKE_CLAUDE) {
    const options = {
      cwd: run,
      windowsHide: true,
      timeout: 30000,
      env: { ...env, CLAUDE_CONFIG_DIR: path.join(run, 'claude'), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' }
    }
    await execute(
      process.env.MODMIND_SMOKE_CLAUDE,
      ['mcp', 'add-json', '--scope', 'user', 'modmind', JSON.stringify(config)],
      options
    )
    const { stdout } = await execute(process.env.MODMIND_SMOKE_CLAUDE, ['mcp', 'get', 'modmind'], options)
    assert.match(stdout, /\bConnected\b/i)
    console.log('Installed Claude Code connected before opening a project.')
  }
  if (process.env.MODMIND_SMOKE_GEMINI) {
    const home = path.join(run, 'gemini')
    await fs.mkdir(path.join(home, '.gemini'), { recursive: true })
    await fs.writeFile(path.join(home, '.gemini', 'settings.json'), bridge.clientConfig)
    await fs.writeFile(path.join(home, '.gemini', 'trustedFolders.json'), JSON.stringify({ [run]: 'TRUST_FOLDER' }))
    const { stdout, stderr } = await execute(process.execPath, [process.env.MODMIND_SMOKE_GEMINI, 'mcp', 'list'], {
      cwd: run,
      windowsHide: true,
      timeout: 45000,
      env: { ...env, GEMINI_CLI_HOME: home }
    })
    assert.match(stdout + stderr, /modmind[^\n]*\bconnected\b/i)
    console.log('Installed Gemini CLI connected before opening a project.')
  }
  if (process.env.MODMIND_SMOKE_CODEX) await codex(config, path.join(run, 'A'))
  const draft = (await invoke('modmind_projects', { operation: 'create', idea: 'MCP smoke draft' })).project
  assert.ok(draft.draft && path.resolve(draft.path).startsWith(documents + path.sep))
  assert.ok(
    (await invoke('modmind_tools', { operation: 'list', query: 'modmind_project_setup' })).tools.some(
      (t) => t.name === 'modmind_project_setup'
    )
  )
  const initialized = await invoke('modmind_project_setup', { kind: 'mod', loader: 'bedrock', minecraftVersion: '1.21.100' })
  assert.equal(initialized.project.loader, 'bedrock')
  const onDisk = JSON.parse(await fs.readFile(path.join(draft.path, 'modmind.project.json'), 'utf8'))
  assert.equal(onDisk.minecraftVersion, '1.21.100')
  assert.ok(!onDisk.draft)
  assert.ok((await invoke('modmind_projects', { operation: 'list' })).projects.some((p) => p.path === draft.path))
  await invoke('modmind_projects', { operation: 'select', path: path.join(run, 'A') })
  const discovered = await invoke('modmind_tools', { operation: 'list', query: 'modmind_items_query' })
  assert.ok(discovered.tools.some((t) => t.name === 'modmind_items_query'))
  await invoke('modmind_items_query', { operation: 'list' })
  assert.ok(
    JSON.stringify(await invoke('modmind_research', { operation: 'text', path: 'sample.txt' })).includes('EXTERNAL_SMOKE_A')
  )
  const list = (await request('skills/list', { _meta: meta })).skills
  for (const name of ['qa-example', 'minecraft-mod-development']) {
    const item = list.find((s) => s.frontmatter.name === name)
    assert.ok(item, name)
    const { skill } = await request('skills/get', { uri: item.uri, _meta: meta })
    assert.deepEqual(skill.resources, item.resources)
    const file = skill.resources.find((f) => f.uri !== item.uri) ?? skill.resources[0]
    const [resource] = (await request('resources/read', { uri: file.uri, _meta: meta })).contents
    const data = resource.text === undefined ? Buffer.from(resource.blob, 'base64') : Buffer.from(resource.text)
    assert.equal('sha256:' + createHash('sha256').update(data).digest('hex'), file.digest)
    assert.ok((await invoke('modmind_skills', { operation: 'read', uri: item.uri })).contents[0].text.includes(name))
  }
  const custom = list.find(skill => skill.frontmatter.name === 'qa-example')
  await page.evaluate(() => window.modmind.skills.setEnabled('qa-example', false))
  assert.ok(!(await invoke('modmind_skills', { operation: 'list' })).skills.some(skill => skill.uri === custom.uri))
  await assert.rejects(request('resources/read', { uri: custom.uri, _meta: meta }))
  const tasks = [{ id: 'mcp', title: 'Read sample', status: 'completed' }]
  assert.deepEqual((await invoke('modmind_update_todo', { tasks })).tasks, tasks)
  assert.deepEqual((await invoke('modmind_guide')).progress.tasks, tasks)
  assert.deepEqual(await page.evaluate(async () => (await window.modmind.ai.getProjectTaskState()).externalTodo), tasks)
  const standalone = client(process.execPath, [
    path.join(root, 'modmind-mcp-open-source/src/mcp-server.mjs'),
    '--app-config',
    bridge.mcpConfigPath
  ])
  assert.equal(value(await standalone.request('tools/call', { name: 'modmind_project_info' })).name, 'A')
  await page.evaluate((p) => window.modmind.project.openRecent(p), path.join(run, 'B'))
  const edits = [{ path: 'sample.txt', oldText: 'EXTERNAL_SMOKE_B', newText: 'CHANGED' }]
  assert.ok((await request('tools/call', { name: 'modmind_apply_edits', arguments: { edits } })).isError)
  assert.equal(await fs.readFile(path.join(run, 'B', 'sample.txt'), 'utf8'), 'EXTERNAL_SMOKE_B')
  await invoke('modmind_projects', { operation: 'select', path: path.join(run, 'B') })
  await invoke('modmind_apply_edits', { edits })
  assert.equal(await fs.readFile(path.join(run, 'B', 'sample.txt'), 'utf8'), 'CHANGED')
  assert.ok(JSON.stringify(await invoke('modmind_read_project_file', { path: 'sample.txt' })).includes('CHANGED'))
  await page.evaluate(() => window.modmind.mcpBridge.setEnabled(false))
  assert.equal((await invoke('modmind_guide')).connected, false)
  await page.evaluate(() => window.modmind.mcpBridge.setEnabled(true))
  assert.equal((await invoke('modmind_project_info')).name, 'B')
  await app.close()
  await launch()
  await page.waitForFunction(async () => (await window.modmind.mcpBridge.getState()).running)
  assert.equal((await page.evaluate(() => window.modmind.mcpBridge.getState())).mcpConfigPath, bridge.mcpConfigPath)
  await invoke('modmind_projects', { operation: 'select', path: path.join(run, 'A') })
  assert.deepEqual((await invoke('modmind_guide')).progress.tasks, tasks)
  console.log(
    'Passed application MCP smoke: empty workspace, draft, project tools, bundled/user skills, scoped edits, persisted progress, restart and standalone launcher.'
  )
} finally {
  for (const child of children) {
    child.stdin.end()
    if (child.exitCode === null) child.kill()
  }
  await app?.close().catch(() => {})
}
