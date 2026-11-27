import { promises as fs } from 'node:fs'
import yauzl from 'yauzl'
import { validatePluginManifest } from '../shared/plugins'
import { prepareFeaturePlugin } from './featurePluginPackage'
import { COMMUNITY_PLUGIN_MAX_MIB, type CommunityPackageKind } from '../shared/community'

export const communityManifestRequired = '请检查 ZIP 根目录是否有 manifest.json，或根目录和一级子目录内是否只有一个 plugin.json'
export const communityManifestInvalid = '插件清单必须是 128 KiB 以内的有效 UTF-8 JSON，并包含字符串 version'
const manifestLimit = 128 * 1024
const legacyManifestPath = /^(?:[^/]+\/)?plugin\.json$/

function readCommunityManifest(bytes: Buffer): object {
  let manifest: unknown
  try { manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) }
  catch { throw new Error(communityManifestInvalid) }
  if (!manifest || typeof manifest !== 'object' || !('version' in manifest) || typeof manifest.version !== 'string') throw new Error(communityManifestInvalid)
  return manifest
}

/** Read manifests without extracting or executing downloaded code. */
export async function inspectCommunityPackage(file: string): Promise<{ kind: CommunityPackageKind; id: string; name: string; version: string }> {
  if ((await fs.stat(file)).size > COMMUNITY_PLUGIN_MAX_MIB * 1024 ** 2) throw new Error(`插件包超过当前客户端的 ${COMMUNITY_PLUGIN_MAX_MIB} MiB 上限`)
  const manifest = await new Promise<{ native: boolean; data: object }>((resolve, reject) => {
    yauzl.open(file, { autoClose: false, lazyEntries: true, validateEntrySizes: true, strictFileNames: true }, (error, zip) => {
      if (error || !zip) return reject(new Error('社区功能包不是有效 ZIP'))
      let count = 0, total = 0, ended = false
      const legacyEntries: yauzl.Entry[] = [], names = new Set<string>()
      let nativeEntry: yauzl.Entry | undefined
      const fail = (reason: string) => { if (!ended) { ended = true; zip.close(); reject(new Error(reason)) } }
      zip.on('error', () => fail('社区功能包读取失败'))
      zip.on('entry', entry => {
        const name: string = entry.fileName, mode = (entry.externalFileAttributes >>> 16) & 0o170000
        if (++count > 2048 || name.length > 512 || name.includes('\\') || name.startsWith('/') || /:/.test(name) || name.replace(/\/$/, '').split('/').some(p => !p || p === '.' || p === '..') || names.has(name.toLowerCase()) || ![0, 0o100000, 0o040000].includes(mode)) return fail('社区功能包包含不安全的路径、链接或过多条目')
        total += entry.uncompressedSize
        if (total > 128 * 1024 ** 2) return fail('插件包解压后超过当前客户端的 128 MiB 上限')
        names.add(name.toLowerCase())
        if (name === 'manifest.json') nativeEntry = entry
        else if (legacyManifestPath.test(name)) legacyEntries.push(entry)
        zip.readEntry()
      })
      zip.on('end', () => {
        const entry = nativeEntry ?? (legacyEntries.length === 1 ? legacyEntries[0] : undefined)
        if (!entry) return fail(communityManifestRequired)
        if (entry.uncompressedSize > manifestLimit) return fail(communityManifestInvalid)
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) return fail('社区功能清单读取失败')
          const chunks: Buffer[] = []; let bytes = 0
          stream.on('data', chunk => { bytes += chunk.length; if (bytes > manifestLimit) { stream.destroy(); fail(communityManifestInvalid) } else chunks.push(chunk) })
          stream.on('error', () => fail('社区功能清单读取失败'))
          stream.on('end', () => {
            if (ended) return
            let data: object
            try { data = readCommunityManifest(Buffer.concat(chunks)) }
            catch { return fail(communityManifestInvalid) }
            ended = true
            zip.close()
            resolve({ native: Boolean(nativeEntry), data })
          })
        })
      })
      zip.readEntry()
    })
  })
  if (manifest.native) {
    const { manifest } = await prepareFeaturePlugin(file)
    return { kind: manifest.studios?.length ? 'studio' : 'feature', id: manifest.id, name: manifest.name, version: manifest.version }
  }
  const result = validatePluginManifest(manifest.data)
  if (!result.manifest) throw new Error(result.errors.join('；'))
  return { kind: 'legacy', id: result.manifest.id, name: result.manifest.name, version: result.manifest.version }
}
