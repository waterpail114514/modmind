import { describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { adoptiumMetadataUrl, jdkDownloadSources, ensureManagedJdk } from './jdkDownload'
import { httpTransport } from './networkRequest'
import { verifiedDownload } from './downloadService'

describe('managed build JDK downloads', () => {
  it('cancels before provisioning a JDK when the caller is already aborted', async () => {
    const controller = new AbortController(); controller.abort()
    await expect(ensureManagedJdk('unused-cache', 21, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('selects both native Mac architectures and rejects unsupported targets', () => {
    expect(adoptiumMetadataUrl(21, 'darwin', 'arm64')).toContain('architecture=aarch64')
    expect(adoptiumMetadataUrl(21, 'darwin', 'x64')).toContain('os=mac')
    expect(() => adoptiumMetadataUrl(21, 'darwin', 'ia32')).toThrow(/架构/)
    expect(() => adoptiumMetadataUrl(21, 'freebsd', 'x64')).toThrow(/平台/)
  })
  it('selects a full JDK and domestic mirror before the official source', () => {
    expect(adoptiumMetadataUrl(8, 'win32', 'x64')).toContain('/latest/8/hotspot?')
    expect(adoptiumMetadataUrl(8, 'win32', 'x64')).toContain('image_type=jdk')
    const sources = jdkDownloadSources('OpenJDK8U-jdk_x64_windows_hotspot_8u.zip', 8, 'https://github.com/adoptium/temurin8-binaries/releases/download/jdk8/file.zip', 'win32', 'x64')
    expect(sources[0]).toEqual({
      label: '清华大学 TUNA Adoptium 镜像',
      url: 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium/8/jdk/x64/windows/OpenJDK8U-jdk_x64_windows_hotspot_8u.zip'
    })
    expect(sources[1].label).toBe('中国科学技术大学 Adoptium 镜像')
    expect(sources[2].label).toBe('Eclipse Adoptium 官方源')
  })
  it.each([true, false])('uses the official release digest only for a matching GitHub asset (matching origin: %s)', async matching => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-jdk-metadata-'))
    const platform = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'mac' : 'linux'
    const architecture = process.arch === 'arm64' ? 'aarch64' : 'x64'
    const extension = platform === 'windows' ? 'zip' : 'tar.gz'
    const name = `OpenJDK21U-jdk_${architecture}_${platform}_hotspot_21.0.13_9.${extension}`
    const checksum = 'a'.repeat(64)
    const tag = 'jdk-21.0.13+9'
    const url = `https://${matching ? 'github.com' : 'fixture.invalid'}/adoptium/temurin21-binaries/releases/download/${encodeURIComponent(tag)}/${name}`
    const hits: string[] = []
    const server = createServer((request, response) => {
      hits.push(request.url ?? '')
      if (request.url === '/primary') { response.writeHead(503); response.end('offline'); return }
      response.end(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets: [
        { name: `${name}.json`, browser_download_url: `${url}.json`, digest: `sha256:${'b'.repeat(64)}`, size: 20 },
        { name, browser_download_url: url, digest: `sha256:${checksum}`, size: 100 }
      ] }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    const transport = httpTransport.request
    const route = vi.spyOn(httpTransport, 'request').mockImplementation((target, options) => {
      const host = new URL(target).hostname
      expect(['api.adoptium.net', 'api.github.com']).toContain(host)
      return transport(`${base}/${host === 'api.adoptium.net' ? 'primary' : 'fallback'}`, options)
    })
    const download = vi.spyOn(verifiedDownload, 'download').mockRejectedValue(new Error('archive fixture boundary'))
    try {
      await expect(ensureManagedJdk(root, 21)).rejects.toThrow(matching ? 'archive fixture boundary' : '无法获取 JDK 21')
      expect(hits).toEqual(['/primary', '/primary', '/fallback'])
      if (matching) {
        expect(download.mock.calls[0][0]).toMatchObject({ expectedHash: { algorithm: 'sha256', value: checksum }, resume: true })
        expect(download.mock.calls[0][0].sources[0].url).toContain(`/Adoptium/21/jdk/${architecture}/${platform}/${name}`)
      } else expect(download).not.toHaveBeenCalled()
    } finally {
      route.mockRestore(); download.mockRestore()
      server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()))
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})
