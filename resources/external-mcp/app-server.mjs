import { readFile } from 'node:fs/promises'
import readline from 'node:readline'

const guideUri = 'modmind://help/getting-started'
const instructions =
  'ModMind is a local Minecraft creation workbench. Start with modmind_guide for the current project and next step. Use modmind_projects to list, select or create a project. Use modmind_skills to find the workflow for the task and read its instructions and references. Discover available project tools with modmind_tools, then call one by its exact name and schema. Read back changes. Poll managed builds/tests by taskId until terminal. Ask the user to choose when the target project is ambiguous.'
const guide = {
  instructions,
  example: [
    { tool: 'modmind_projects', arguments: { operation: 'list' } },
    { tool: 'modmind_projects', arguments: { operation: 'select', path: '<path from list or supplied by user>' } },
    { tool: 'modmind_skills', arguments: { operation: 'list' } },
    { tool: 'modmind_skills', arguments: { operation: 'read', uri: '<uri from list>' } },
    { tool: 'modmind_tools', arguments: { operation: 'list', query: 'project_info' } },
    { tool: 'modmind_tools', arguments: { operation: 'call', name: 'modmind_project_info', input: {} } }
  ],
  workflows: {
    create:
      'Create a draft with the user’s idea. Inspect modmind_feature_catalog for available studios and project targets. Call modmind_project_setup with the selected kind, platform and version, then continue in the same project.',
    inspect:
      'Use modmind_project_info for project metadata. Use modmind_project_files and modmind_read_project_file for existing source and configuration.',
    edit: 'Read the relevant skill and source, apply the exact project-relative edits, then read back the affected files. For domain tools, search the live catalog by task.',
    verify:
      'Use the listed build or test tool when appropriate for the user’s request. Follow its schema to collect the final task result and artifact.'
  },
  missingCapability:
    'Read modmind_feature_catalog if available to check applicable features and installation state. Select a different project only when the user wants that project.',
  recovery:
    'After ModMind restarts, query modmind_guide again. If the desktop switched project, select your intended project explicitly. Check the result of an interrupted edit or build before repeating it.'
}
const text = (value, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
  ...(isError ? { isError } : {})
})
const str = { type: 'string', minLength: 1 }
const schema = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required })
const choice = (...values) => ({ type: 'string', enum: values })
const tool = (name, description, inputSchema, readOnlyHint = false) => ({
  name,
  description,
  inputSchema,
  annotations: { readOnlyHint }
})
const navigation = [
  tool(
    'modmind_guide',
    'Start here. Read the connection status, selected project and a worked example of the ModMind workflow. Works before a project is opened.',
    schema({}),
    true
  ),
  tool(
    'modmind_projects',
    'List available projects. Select an exact project path to open it in ModMind and bind this client. Create a draft from the user’s idea, then initialize it with modmind_project_setup once the target is known.',
    schema({ operation: choice('list', 'select', 'create'), path: str, idea: str }, ['operation'])
  ),
  tool(
    'modmind_skills',
    'List applicable built-in and enabled user skills. Read a SKILL.md or referenced file by URI. Use files to list the supporting resources of a skill.',
    schema({ operation: choice('list', 'files', 'read'), uri: str }, ['operation']),
    true
  ),
  tool(
    'modmind_tools',
    'Search current project tools by name or description. List returns live input schemas. Call invokes an exact listed tool with its input. Use this when the client caches its initial tool list.',
    schema(
      {
        operation: choice('list', 'call'),
        query: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        name: str,
        input: { type: 'object' }
      },
      ['operation']
    )
  )
]
const versions = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const capabilities = { tools: { listChanged: true }, resources: { listChanged: true } }
const descriptor = new URL('./application.json', import.meta.url)
let selectedPath
let selecting = false
let bindingRevision = 0
let lastCatalogError
let version = 'application'
const write = (message) => process.stdout.write(JSON.stringify(message) + '\n')

async function desktop(action, input = {}) {
  let response
  try {
    const { port, token, version: currentVersion } = JSON.parse(await readFile(descriptor, 'utf8'))
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string') throw Error('invalid descriptor')
    version = currentVersion
    response = await fetch('http://127.0.0.1:' + port + '/app', {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json', 'x-modmind-token': token },
      body: JSON.stringify({ action, input })
    })
  } catch {
    throw Object.assign(
      Error(
        'ModMind is offline or external MCP is disabled. Open ModMind and enable Settings → Integrations → External MCP, then retry.'
      ),
      { offline: true }
    )
  }
  if (!response.ok) throw Error((await response.text()) || 'ModMind connection changed; query modmind_guide.')
  return response.json()
}

async function scope() {
  if (selecting) throw Error('Project selection is in progress. Wait for modmind_projects to finish.')
  const revision = bindingRevision
  const context = await desktop('context')
  if (revision !== bindingRevision)
    throw Error('Project selection changed during this request. Read modmind_guide and retry.')
  if (selectedPath === undefined && context.project) selectedPath = context.project.path
  const matches = selectedPath && context.project?.path === selectedPath
  return { project: context.project, config: matches ? context.config : null, selectedPath: selectedPath ?? null }
}

async function skills(action, uri) {
  const context = await scope()
  if (context.selectedPath && context.selectedPath !== context.project?.path)
    throw Object.assign(Error('The desktop project changed. Use modmind_projects select before reading its skills.'), {
      stale: true
    })
  return desktop('skills', { operation: action, projectPath: context.project?.path ?? null, ...(uri ? { uri } : {}) })
}

// A long-lived client can span a desktop upgrade. Use the transport published by that host.
async function dispatchProject(request, config) {
  const module = new URL('./project-mcp.mjs', import.meta.url)
  module.searchParams.set('revision', config.transportRevision)
  const transport = await import(module.href)
  return transport.dispatchProject(request, config)
}

async function catalog(config) {
  if (!config) return []
  const reply = await dispatchProject({ id: 0, method: 'tools/list' }, config)
  if (reply.error) throw Error(reply.error.message)
  return reply.result.tools
}

function validArgs(args, allowed) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some((k) => !allowed.includes(k)))
    throw Error('Invalid arguments. Read the tool input schema.')
}

async function call(name, args, notifyChanges) {
  if (name === 'modmind_guide') {
    validArgs(args, [])
    try {
      const { project, config, selectedPath } = await scope()
      return text({
        ...guide,
        connected: true,
        desktopProject: project,
        selectedPath,
        ...(lastCatalogError && lastCatalogError.path === project?.path
          ? { toolCatalogError: lastCatalogError.message }
          : {}),
        ...(config ? { progress: await desktop('todo', { projectPath: selectedPath }) } : {}),
        next: config
          ? project.draft
            ? guide.workflows.create
            : 'Inspect modmind_skills or search modmind_tools.'
          : 'Use modmind_projects to select or create a project.'
      })
    } catch (e) {
      return text({ ...guide, connected: false, next: e.message })
    }
  }
  if (name === 'modmind_projects') {
    const { operation, ...input } = args
    if (operation === 'list') {
      validArgs(input, [])
      return text(await desktop('projects'))
    }
    if (!['select', 'create'].includes(operation)) throw Error('Choose list, select or create.')
    validArgs(input, operation === 'select' ? ['path'] : ['idea'])
    if (selecting) throw Error('Another project selection is in progress.')
    let project
    selecting = true
    bindingRevision++
    try {
      project = await desktop(operation, input)
      selectedPath = project.path
      lastCatalogError = undefined
    } finally {
      selecting = false
    }
    if (notifyChanges) {
      write({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
      write({ jsonrpc: '2.0', method: 'notifications/resources/list_changed' })
    }
    return text({
      project,
      next: project.draft
        ? 'Use modmind_project_setup with the confirmed kind, loader and Minecraft version.'
        : 'List the applicable skills and tools.'
    })
  }
  if (name === 'modmind_skills') {
    validArgs(args, args.operation === 'list' ? ['operation'] : ['operation', 'uri'])
    if (args.operation === 'list') return text(await skills('list'))
    if (!['files', 'read'].includes(args.operation) || typeof args.uri !== 'string')
      throw Error('Provide a skill URI from the list.')
    return text(await skills(args.operation === 'files' ? 'get' : 'read', args.uri))
  }
  const { config } = await scope()
  if (!config) throw Error('Select the intended project with modmind_projects before using project tools.')
  const available = await catalog(config)
  if (name === 'modmind_tools') {
    if (args.operation === 'list') {
      validArgs(args, ['operation', 'offset', 'query'])
      if (args.query !== undefined && typeof args.query !== 'string') throw Error('query must be text')
      const query = (args.query || '').toLowerCase(),
        offset = args.offset ?? 0
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('offset must be a nonnegative integer')
      const matches = available.filter((t) => (t.name + ' ' + t.description).toLowerCase().includes(query))
      return text({
        tools: matches.slice(offset, offset + 12),
        total: matches.length,
        nextOffset: offset + 12 < matches.length ? offset + 12 : null
      })
    }
    validArgs(args, ['operation', 'name', 'input'])
    if (args.operation !== 'call' || typeof args.name !== 'string')
      throw Error('Choose list, or call with an exact tool name and input.')
    name = args.name
    args = args.input ?? {}
  }
  if (!available.some((t) => t.name === name))
    throw Error('Tool unavailable in this project. Search modmind_tools or inspect modmind_feature_catalog.')
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Tool input must be an object.')
  const reply = await dispatchProject({ id: 0, method: 'tools/call', params: { name, arguments: args } }, config)
  if (reply.error) throw Error(reply.error.message)
  return reply.result
}

async function handle({ method, params = {} }) {
  const modern = params._meta?.['io.modelcontextprotocol/protocolVersion']
  if (modern && !versions.includes(modern))
    throw Object.assign(Error('Unsupported protocol version'), {
      code: -32022,
      data: { supported: versions, requested: modern }
    })
  if (method === 'ping') return {}
  if (method === 'initialize' || method === 'server/discover') {
    await desktop('version').catch(() => {})
    const serverInfo = { name: 'modmind', version }
    if (method === 'server/discover')
      return {
        supportedVersions: versions,
        capabilities: { tools: {}, resources: {}, extensions: { 'io.modelcontextprotocol/skills': {} } },
        instructions,
        _meta: { 'io.modelcontextprotocol/serverInfo': serverInfo }
      }
    return {
      protocolVersion: versions.slice(1).includes(params.protocolVersion) ? params.protocolVersion : versions[1],
      serverInfo,
      capabilities,
      instructions
    }
  }
  if (method === 'tools/list') {
    let context
    try {
      context = await scope()
    } catch {
      /* Navigation remains available while the desktop is closed. */
    }
    try {
      const available = await catalog(context?.config)
      lastCatalogError = undefined
      return { tools: [...navigation, ...available] }
    } catch (error) {
      lastCatalogError = { path: context?.project?.path, message: error.message }
      return { tools: navigation }
    }
  }
  if (method === 'tools/call') {
    try {
      return await call(params.name, params.arguments ?? {}, !modern)
    } catch (e) {
      return text(e.message, true)
    }
  }
  if (method === 'resources/list') {
    const { skills: available } = await skills('list').catch((error) => {
      if (error.offline || error.stale) return { skills: [] }
      throw error
    })
    return {
      resources: [
        { uri: guideUri, name: 'Getting started with ModMind', mimeType: 'text/plain' },
        ...available.map((s) => ({
          uri: s.uri,
          name: s.frontmatter.name,
          description: s.frontmatter.description,
          mimeType: 'text/markdown'
        }))
      ]
    }
  }
  if (method === 'resources/templates/list') return { resourceTemplates: [] }
  if (method === 'resources/read' && params.uri === guideUri)
    return { contents: [{ uri: guideUri, mimeType: 'text/plain', text: JSON.stringify(guide, null, 2) }] }
  if (method === 'resources/read') return skills('read', params.uri)
  if (method === 'skills/list') return skills('manifest')
  if (method === 'skills/get') return skills('get', params.uri)
  throw Object.assign(Error('Unsupported MCP method'), { code: -32601 })
}

const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
lines.on('line', async (line) => {
  if (!line.trim()) return
  let request
  try {
    request = JSON.parse(line)
  } catch {
    write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } })
    return
  }
  if (!request || typeof request.method !== 'string') {
    write({ jsonrpc: '2.0', id: request?.id ?? null, error: { code: -32600, message: 'Invalid request' } })
    return
  }
  if (request.id == null) return
  try {
    const result = await handle(request)
    if (
      request.method === 'server/discover' ||
      request.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === versions[0]
    ) {
      Object.assign(result, { resultType: 'complete' })
      if (request.method !== 'tools/call') Object.assign(result, { ttlMs: 0, cacheScope: 'private' })
    }
    write({ jsonrpc: '2.0', id: request.id, result })
  } catch (e) {
    write({
      jsonrpc: '2.0',
      id: request.id,
      error: { code: e.code ?? -32602, message: e.message, ...(e.data ? { data: e.data } : {}) }
    })
  }
})
