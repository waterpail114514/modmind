import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import { promises as fs, createWriteStream } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { pipeline } from 'node:stream/promises'
import { ZipFile } from 'yazl'
import type { CommunityService } from './communityService'
import type { CommunitySource, CommunityDraft, CommunityCategory } from '../shared/community'

export interface CommunityIpcHost {
  service(): CommunityService
  assertWindow(event: Electron.IpcMainInvokeEvent): void
  prepareProject(projectPath: string): Promise<CommunitySource>
}
export async function archiveCommunityArtifact(service: CommunityService, artifact: string, scope: string, category: CommunityCategory, draft: CommunityDraft): Promise<CommunitySource> {
  const directory = await fs.mkdtemp(path.join(app.getPath('temp'), 'modmind-community-'))
  const file = path.join(directory, 'release.zip')
  try {
    const zip = new ZipFile()
    zip.addFile(artifact, path.basename(artifact))
    zip.addBuffer(Buffer.from(JSON.stringify({ format: 'modmind-community-artifact', version: 1, category, artifact: path.basename(artifact) })), 'modmind-work.json')
    const writing = pipeline(zip.outputStream, createWriteStream(file, { flags: 'wx' }))
    zip.end(); await writing
    return await service.prepare(file, scope, category, draft)
  } finally { await fs.rm(file, { force: true }); await fs.rmdir(directory).catch(() => undefined) }
}
export function registerCommunityIpc(host: CommunityIpcHost): void {
  const handle = (name: string, run: (event: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown) => ipcMain.handle('community:' + name, (event, ...args) => { host.assertWindow(event); return run(event, ...args) })
  handle('installedExtensions', () => host.service().installedExtensions())
  handle('overview', () => host.service().overview())
  handle('terms', () => host.service().terms())
  handle('acceptTerms', (_event, version) => host.service().acceptTerms(version))
  handle('list', (_event, query) => host.service().list(query))
  handle('detail', (_event, id) => host.service().detail(id))
  handle('prepareProject', (_event, projectPath) => host.prepareProject(projectPath))
  handle('prepareFile', async event => {
    const selected = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender)!, { title: '选择要发布的功能或工作台包', properties: ['openFile'], filters: [{ name: 'ModMind 扩展', extensions: ['mmfeature', 'mmstudio', 'zip'] }] })
    if (selected.canceled || !selected.filePaths[0]) return null
    return host.service().prepare(selected.filePaths[0], await fs.realpath(selected.filePaths[0]))
  })
  handle('publish', (_event, sourceId, draft) => host.service().publish(sourceId, draft))
  handle('download', (_event, id) => host.service().download(id))
  handle('install', (_event, id) => host.service().install(id))
  handle('cancel', () => host.service().cancel())
  handle('save', async (event, id) => {
    const entry = await host.service().downloaded(id)
    const extension = entry.kind === 'feature' ? 'mmfeature' : entry.kind === 'studio' ? 'mmstudio' : 'zip'
    const selected = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender)!, { title: '保存社区作品', defaultPath: (entry.packageId ?? 'community-work') + '.' + extension, filters: [{ name: '社区作品', extensions: [extension] }] })
    if (selected.canceled || !selected.filePath) return null
    const checked = await host.service().downloaded(id)
    if (path.resolve(selected.filePath) === path.resolve(checked.file)) throw new Error('请选择其他保存位置')
    const temporary = path.join(path.dirname(selected.filePath), '.modmind-community-' + randomUUID() + '.tmp')
    try { await fs.copyFile(checked.file, temporary, fs.constants.COPYFILE_EXCL); await fs.rename(temporary, selected.filePath) }
    finally { await fs.rm(temporary, { force: true }) }
    return { path: selected.filePath }
  })
}
