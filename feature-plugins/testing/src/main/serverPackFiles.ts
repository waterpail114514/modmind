import { app, dialog } from 'electron'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { NativeFeatureHost } from '../../../../src/main/index'
import { isModpackProject } from '../../../../src/main/modpackService'
import { addServerPackMods, createServerPackArchive, readServerPackManifest, removeServerPackMod } from './serverPackService'

function currentPack(host: NativeFeatureHost) {
  const project = host.requireProject()
  if (!isModpackProject(project)) throw new Error('请先打开整合包项目')
  return project
}

export function serverPackFiles(host: NativeFeatureHost) {
  return {
    manifest: () => readServerPackManifest(currentPack(host)),
    remove: (fileName: string) => removeServerPackMod(currentPack(host), fileName),
    add: async () => {
      const project = currentPack(host)
      const selected = await dialog.showOpenDialog(host.mainWindow!, {
        title: '添加服务端 Mod', properties: ['openFile', 'multiSelections'],
        filters: [{ name: 'Minecraft Mod JAR', extensions: ['jar'] }]
      })
      if (selected.canceled || !selected.filePaths.length) return null
      if (host.requireProject().path !== project.path) throw new Error('项目已切换，请重新选择文件')
      return addServerPackMods(project, selected.filePaths)
    },
    exportArchive: async () => {
      const project = currentPack(host)
      const selected = await dialog.showSaveDialog(host.mainWindow!, {
        title: '导出服务端包', defaultPath: path.join(app.getPath('downloads'), `${project.namespace}-server-${project.minecraftVersion}.zip`),
        filters: [{ name: 'Server Pack ZIP', extensions: ['zip'] }]
      })
      if (selected.canceled || !selected.filePath) return null
      if (host.requireProject().path !== project.path) throw new Error('项目已切换，请重新导出')
      const archive = await createServerPackArchive(project)
      await fs.writeFile(selected.filePath, archive)
      return selected.filePath
    }
  }
}
