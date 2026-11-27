import http from 'node:http'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

type StdioRuntime = { command: string; env?: Record<string, string> }

/** Some MCP clients block Electron's runtime environment variable. Prefer an installed Node for those clients. */
async function clientRuntime(fallback: StdioRuntime): Promise<StdioRuntime> {
  if (!fallback.env?.ELECTRON_RUN_AS_NODE) return fallback
  try {
    const { stdout } = await promisify(execFile)('node', ['-p', 'JSON.stringify([process.versions.node, process.execPath])'], {
      cwd: path.dirname(process.execPath),
      windowsHide: true,
      timeout: 2500,
      maxBuffer: 4096
    })
    const [version, command] = JSON.parse(stdout)
    const [major, minor] = version.split('.').map(Number)
    if ((major > 18 || (major === 18 && minor >= 18)) && typeof command === 'string' && path.isAbsolute(command)) {
      return { command }
    }
  } catch { /* The desktop runtime is available on machines without Node. */ }
  return fallback
}

export async function writeMcpFile(file: string, content: string): Promise<void> {
  const temporary = file + '.' + randomUUID() + '.tmp'
  try {
    await fs.writeFile(temporary, content, { mode: 0o600, flag: 'wx' })
    await fs.rename(temporary, file)
  } finally {
    await fs.rm(temporary, { force: true })
  }
}

/** Local discovery and project selection. Project tools keep their existing host and permissions. */
export class PublicMcpGateway {
  private readonly token = randomUUID()
  private readonly server = http.createServer((req, res) => {
    void this.handle(req, res)
  })
  readonly startedAt = new Date().toISOString()
  transportRevision?: string
  clientConfig?: string
  readonly configPath: string

  constructor(
    private readonly directory: string,
    private readonly dispatch: (action: string, input: Record<string, unknown>) => Promise<unknown>
  ) {
    this.configPath = path.join(directory, 'mcp-config.json')
  }

  async start(
    appScript: string,
    projectScript: string,
    runtime: StdioRuntime,
    version: string
  ): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 })
    this.transportRevision = createHash('sha256').update(projectScript).digest('hex')
    const serverPath = path.join(this.directory, 'app-server.mjs')
    await writeMcpFile(path.join(this.directory, 'project-mcp.mjs'), projectScript)
    await writeMcpFile(serverPath, appScript)
    const launcher = await clientRuntime(runtime)
    this.clientConfig = JSON.stringify({ mcpServers: { modmind: { ...launcher, args: [serverPath] } } }, null, 2)
    await writeMcpFile(this.configPath, this.clientConfig)
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    const address = this.server.address()
    if (!address || typeof address === 'string') throw new Error('外部 MCP 监听失败')
    await writeMcpFile(
      path.join(this.directory, 'application.json'),
      JSON.stringify({ port: address.port, token: this.token, version })
    )
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    if (this.server.listening) await new Promise<void>((resolve) => this.server.close(() => resolve()))
    await fs.rm(path.join(this.directory, 'application.json'), { force: true })
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    if (req.method !== 'POST' || req.url !== '/app' || req.headers['x-modmind-token'] !== this.token) {
      res.writeHead(404).end()
      return
    }
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        size += chunk.length
        if (size > 128 * 1024) throw new Error('外部 MCP 请求过大')
        chunks.push(chunk)
      }
      const { action, input = {} } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      if (typeof action !== 'string' || !input || Array.isArray(input) || typeof input !== 'object')
        throw new Error('无效的 MCP 操作')
      const data = await this.dispatch(action, input)
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(data))
    } catch (error) {
      res.writeHead(400).end(error instanceof Error ? error.message : '外部 MCP 操作失败')
    }
  }
}
