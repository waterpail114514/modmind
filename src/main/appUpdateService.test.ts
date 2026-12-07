import { EventEmitter } from 'node:events'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AppUpdater, UpdateCheckResult } from 'electron-updater'
import { AppUpdateService, normalizeAppUpdateUrl } from './appUpdateService'

class FakeUpdater extends EventEmitter {
  autoDownload = true
  autoInstallOnAppQuit = true
  autoRunAppAfterInstall = false
  allowPrerelease = false
  allowDowngrade = false
  disableDifferentialDownload = false
  channel: string | null = null
  feed: unknown
  feeds: unknown[] = []
  checkCalls = 0
  downloadCalls = 0
  failuresBeforeSuccess = 0
  quitAndInstall = vi.fn()

  constructor(private readonly result: UpdateCheckResult, private readonly installerPath: string) {
    super()
  }

  setFeedURL(value: unknown): void {
    this.feed = value
    this.feeds.push(value)
  }

  async checkForUpdates(): Promise<UpdateCheckResult> {
    this.checkCalls += 1
    return this.result
  }

  async downloadUpdate(): Promise<string[]> {
    this.downloadCalls += 1
    if (this.downloadCalls <= this.failuresBeforeSuccess) throw new Error(`download mode ${this.downloadCalls} failed`)
    const stat = await fs.stat(this.installerPath)
    this.emit('download-progress', { total: stat.size, delta: stat.size, transferred: stat.size, percent: 100, bytesPerSecond: 4 * 1024 * 1024 })
    return [this.installerPath]
  }
}

const temporaryRoots: string[] = []
const originalLocalAppData = process.env.LOCALAPPDATA

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  process.env.LOCALAPPDATA = originalLocalAppData
  await Promise.all(temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

async function fixture(version: string): Promise<{ root: string; userData: string; installer: string; sha512: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-update-'))
  temporaryRoots.push(root)
  process.env.LOCALAPPDATA = root
  const userData = path.join(root, 'user-data')
  const installer = path.join(root, 'modmind-updater', 'pending', `ModMind-Setup-${version}.exe`)
  const bytes = Buffer.alloc(10 * 1024 * 1024 + 1, 7)
  await fs.mkdir(path.dirname(installer), { recursive: true })
  await fs.writeFile(installer, bytes)
  return { root, userData, installer, sha512: createHash('sha512').update(bytes).digest('base64') }
}

describe('AppUpdateService', () => {
  async function maintenanceFixture(isPackaged = true) {
    const files = await fixture('1.4.11')
    const info = { version: '1.4.11', files: [{ url: 'ModMind-Setup-1.4.11.exe', sha512: files.sha512, size: 10 * 1024 * 1024 + 1 }], path: 'ModMind-Setup-1.4.11.exe', sha512: files.sha512, releaseDate: '2026-09-26T00:00:00.000Z' }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo: info, versionInfo: info }, files.installer)
    const quit = vi.fn(), beforeInstall = vi.fn(), notifyDownloaded = vi.fn()
    const service = new AppUpdateService({ currentVersion: '1.4.10', updateUrl: 'https://updates.example.com/', userDataPath: files.userData, isPackaged, platform: 'win32', updater: updater as unknown as AppUpdater, beforeInstall, quit, notifyDownloaded })
    const result = { currentVersion: '1.4.10', latestVersion: '1.4.11', currentChannel: 'stable' as const, targetChannel: 'stable' as const, updateAvailable: true }
    return { files, updater, service, quit, beforeInstall, notifyDownloaded, result }
  }

  it('checks without downloading and distinguishes no update from a network failure', async () => {
    const { service, updater, result } = await maintenanceFixture()
    await service.checkForUpdates(async () => ({ ...result, latestVersion: result.currentVersion, updateAvailable: false }))
    expect(service.snapshot().phase).toBe('up-to-date')
    expect(updater.downloadCalls).toBe(0)
    await expect(service.checkForUpdates(async () => { throw new Error('offline') })).rejects.toThrow('offline')
    expect(service.snapshot()).toMatchObject({ phase: 'error', message: 'offline' })
  })

  it('checks every 30 minutes, retains a known update offline, and stops on quit', async () => {
    const { service, result, updater } = await maintenanceFixture()
    const check = vi.fn(async () => result)
    const interval = 30 * 60_000
    vi.useFakeTimers()
    const stop = service.startPeriodicChecks(check)
    await vi.advanceTimersByTimeAsync(interval - 1)
    expect(check).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(service.snapshot()).toMatchObject({ phase: 'available', latestVersion: result.latestVersion })
    check.mockRejectedValueOnce(new Error('offline'))
    await vi.advanceTimersByTimeAsync(interval)
    expect(service.snapshot().phase).toBe('available')
    check.mockResolvedValueOnce({ ...result, latestVersion: result.currentVersion, updateAvailable: false })
    await vi.advanceTimersByTimeAsync(interval)
    expect(service.snapshot().phase).toBe('up-to-date')
    stop()
    await vi.advanceTimersByTimeAsync(interval)
    expect(check).toHaveBeenCalledTimes(3)
    expect(updater.downloadCalls).toBe(0)
  })

  it('ignores a late background result after a manual update and keeps a downloaded installer ready', async () => {
    const { service, result } = await maintenanceFixture()
    let resolve!: (value: typeof result) => void
    const check = vi.fn(() => new Promise<typeof result>(done => { resolve = done }))
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const stop = service.startPeriodicChecks(check)
    vi.advanceTimersByTime(60 * 60_000)
    expect(check).toHaveBeenCalledOnce()
    await service.checkForUpdates(async () => result)
    await service.downloadUpdate()
    resolve({ ...result, latestVersion: result.currentVersion, updateAvailable: false })
    await Promise.resolve()
    vi.advanceTimersByTime(30 * 60_000)
    expect(check).toHaveBeenCalledOnce()
    expect(service.snapshot().phase).toBe('downloaded')
    stop()
  })

  it('keeps the install action after checking the same downloaded version or checking offline', async () => {
    const { service, result } = await maintenanceFixture()
    service.setAvailableUpdate(result)
    await service.downloadUpdate()
    const listener = vi.fn()
    service.subscribe(listener)
    await service.checkForUpdates(async () => result)
    await expect(service.checkForUpdates(async () => { throw new Error('offline') })).rejects.toThrow('offline')
    expect(service.hasDownloadedUpdate()).toBe(true)
    expect(listener).not.toHaveBeenCalled()
  })

  it('checks, downloads, and silently installs in one action without a second update dialog', async () => {
    const { service, updater, result, notifyDownloaded, beforeInstall } = await maintenanceFixture()
    const states: unknown[] = []
    service.subscribe(state => states.push(state))
    await expect(service.updateNow(async () => result)).resolves.toMatchObject({ phase: 'installing' })
    expect(updater.downloadCalls).toBe(1)
    expect(updater.quitAndInstall).toHaveBeenCalledWith(true, true)
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(notifyDownloaded).not.toHaveBeenCalled()
    expect(states).toContainEqual(expect.objectContaining({ phase: 'downloaded', installAfterDownload: true }))
  })

  it('does not download or quit when one-click update finds the current version', async () => {
    const { service, updater, result, quit } = await maintenanceFixture()
    await expect(service.updateNow(async () => ({ ...result, updateAvailable: false, latestVersion: result.currentVersion }))).resolves.toMatchObject({ phase: 'up-to-date' })
    expect(updater.downloadCalls).toBe(0)
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
  })

  it('shows confirmation and checks versions before validating the installation record', async () => {
    const { service, result } = await maintenanceFixture(false)
    const confirm = vi.fn(async () => false), prepare = vi.fn()
    await expect(service.reinstallLatest(confirm, prepare)).resolves.toBeNull()
    expect(confirm).toHaveBeenCalledOnce()
    expect(prepare).not.toHaveBeenCalled()
    await expect(service.updateNow(async () => ({ ...result, updateAvailable: false }))).resolves.toMatchObject({ phase: 'up-to-date' })
  })

  it('cancels reinstall before preparing or downloading anything', async () => {
    const { service, quit, beforeInstall } = await maintenanceFixture()
    const prepare = vi.fn()
    await expect(service.reinstallLatest(async () => false, prepare)).resolves.toBeNull()
    expect(prepare).not.toHaveBeenCalled()
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    expect(service.snapshot().phase).toBe('idle')
  })

  it('waits for the helper to be ready before shutdown and blocks concurrent maintenance', async () => {
    const { service, quit, result } = await maintenanceFixture()
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const prepare = vi.fn(async () => async () => ready)
    const pending = service.reinstallLatest(async () => true, prepare)
    await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce())
    expect(quit).not.toHaveBeenCalled()
    await expect(service.updateNow(async () => result)).rejects.toThrow('正在进行')
    await expect(service.downloadUpdate()).rejects.toThrow('正在进行')
    await expect(service.installDownloadedUpdate()).rejects.toThrow('正在进行')
    release()
    await expect(pending).resolves.toMatchObject({ phase: 'installing', operation: 'reinstall' })
    expect(quit).toHaveBeenCalledOnce()
  })

  it('keeps the app running if preparing the reinstall or launching its helper fails', async () => {
    const { service, quit, beforeInstall } = await maintenanceFixture()
    await expect(service.reinstallLatest(async () => true, async () => { throw new Error('hash mismatch') })).rejects.toThrow('hash mismatch')
    await expect(service.reinstallLatest(async () => true, async () => async () => { throw new Error('permission denied') })).rejects.toThrow('permission denied')
    expect(quit).not.toHaveBeenCalled()
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(service.snapshot()).toMatchObject({ phase: 'error', operation: 'reinstall' })
  })

  it('normalizes only trusted HTTPS update bases', () => {
    expect(normalizeAppUpdateUrl('https://updates.example.com/modmind')).toBe('https://updates.example.com/modmind/')
    expect(() => normalizeAppUpdateUrl('http://updates.example.com/')).toThrow(/HTTPS/)
    expect(() => normalizeAppUpdateUrl('https://user:secret@updates.example.com/')).toThrow(/HTTPS/)
  })

  it.each(['prepare', 'launch'])('falls back after clean %s fails and shuts down only after overwrite launches', async failure => {
    const { service, quit, beforeInstall, result } = await maintenanceFixture()
    const states: unknown[] = []
    service.subscribe(state => states.push(state))
    let release!: () => void
    const ready = new Promise<void>(resolve => { release = resolve })
    const clean = vi.fn(async () => {
      if (failure === 'prepare') throw new Error('missing resources')
      return async () => { throw new Error('helper blocked') }
    })
    const overwriteLaunch = vi.fn(async () => ready)
    const overwrite = vi.fn(async () => overwriteLaunch)
    const pending = service.reinstallLatest(async () => true, clean, overwrite)
    await vi.waitFor(() => expect(overwriteLaunch).toHaveBeenCalledOnce())
    expect(quit).not.toHaveBeenCalled()
    expect(beforeInstall).not.toHaveBeenCalled()
    await expect(service.updateNow(async () => result)).rejects.toThrow('正在进行')
    release()
    await expect(pending).resolves.toMatchObject({ phase: 'installing', operation: 'reinstall', message: expect.stringContaining('覆盖安装') })
    expect(quit).toHaveBeenCalledOnce()
    expect(beforeInstall).toHaveBeenCalledOnce()
    expect(states).toContainEqual(expect.objectContaining({ phase: 'downloading', message: expect.stringContaining('保留现有数据') }))
  })

  it('reports both errors and stays open when overwrite fallback fails', async () => {
    const { service, quit, beforeInstall } = await maintenanceFixture()
    const overwrite = vi.fn(async () => async () => { throw new Error('installer blocked') })
    await expect(service.reinstallLatest(async () => true, async () => { throw new Error('missing resources') }, overwrite))
      .rejects.toThrow('清理重装失败：missing resources；覆盖安装也失败：installer blocked')
    expect(quit).not.toHaveBeenCalled()
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(service.snapshot()).toMatchObject({ phase: 'error', operation: 'reinstall' })
  })

  it('does not fall back after cancellation or successful clean preparation', async () => {
    const { service } = await maintenanceFixture()
    const clean = vi.fn(async () => async () => undefined)
    const overwrite = vi.fn()
    await service.reinstallLatest(async () => false, clean, overwrite)
    expect(clean).not.toHaveBeenCalled()
    await service.reinstallLatest(async () => true, clean, overwrite)
    expect(overwrite).not.toHaveBeenCalled()
    expect(service.snapshot().message).toContain('清理重装')
  })

  it('downloads a stable release, reports progress, and persists the verified metadata', async () => {
    const files = await fixture('1.5.0')
    const updateInfo = {
      version: '1.5.0',
      files: [{ url: 'ModMind-Setup-1.5.0.exe', sha512: files.sha512, size: 10 * 1024 * 1024 + 1 }],
      path: 'ModMind-Setup-1.5.0.exe',
      sha512: files.sha512,
      releaseDate: '2026-08-25T00:00:00.000Z'
    }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo, versionInfo: updateInfo }, files.installer)
    const notifyDownloaded = vi.fn()
    const service = new AppUpdateService({
      currentVersion: '1.5.0-preview.1',
      updateUrl: 'https://updates.example.com/',
      userDataPath: files.userData,
      isPackaged: true,
      platform: 'win32',
      updater: updater as unknown as AppUpdater,
      beforeInstall: vi.fn(),
      quit: vi.fn(),
      notifyDownloaded
    })
    service.setAvailableUpdate({
      currentVersion: '1.5.0-preview.1',
      latestVersion: '1.5.0',
      currentChannel: 'beta',
      targetChannel: 'stable',
      updateAvailable: true
    })

    await expect(service.downloadUpdate()).resolves.toMatchObject({
      phase: 'downloaded', latestVersion: '1.5.0', downloadedBytes: 10 * 1024 * 1024 + 1
    })
    expect(updater.feed).toMatchObject({ provider: 'generic', channel: 'latest', url: 'https://updates.example.com/' })
    expect(updater.allowPrerelease).toBe(false)
    expect(updater.allowDowngrade).toBe(false)
    expect(notifyDownloaded).toHaveBeenCalledWith('1.5.0')
    await expect(fs.readFile(path.join(files.userData, 'pending-app-update.json'), 'utf8')).resolves.toContain('ModMind-Setup-1.5.0.exe')

    const beforeImmediateInstall = vi.fn()
    const immediateService = new AppUpdateService({
      currentVersion: '1.5.0-preview.1',
      updateUrl: 'https://updates.example.com/',
      userDataPath: files.userData,
      isPackaged: true,
      platform: 'win32',
      updater: updater as unknown as AppUpdater,
      beforeInstall: beforeImmediateInstall,
      quit: vi.fn(),
      notifyDownloaded: vi.fn()
    })
    immediateService.setAvailableUpdate({
      currentVersion: '1.5.0-preview.1', latestVersion: '1.5.0', currentChannel: 'beta', targetChannel: 'stable', updateAvailable: true
    })
    await immediateService.downloadUpdate()
    await expect(immediateService.installDownloadedUpdate()).resolves.toBe(true)
    expect(beforeImmediateInstall).toHaveBeenCalledOnce()
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)

    const launchInstaller = vi.fn(async () => undefined)
    const beforeRestartInstall = vi.fn()
    const quit = vi.fn()
    const restartedService = new AppUpdateService({
      currentVersion: '1.5.0-preview.1',
      updateUrl: 'https://updates.example.com/',
      userDataPath: files.userData,
      isPackaged: true,
      platform: 'win32',
      updater: new FakeUpdater({ isUpdateAvailable: true, updateInfo, versionInfo: updateInfo }, files.installer) as unknown as AppUpdater,
      beforeInstall: beforeRestartInstall,
      quit,
      notifyDownloaded: vi.fn(),
      launchInstaller
    })
    await expect(restartedService.installPendingUpdateOnStartup()).resolves.toBe(true)
    expect(launchInstaller).toHaveBeenCalledWith(files.installer)
    expect(beforeRestartInstall).toHaveBeenCalledOnce()
    expect(quit).toHaveBeenCalledOnce()
  })

  it.each(['startup', 'manual'] as const)('rejects an older stable installer cached before the preview upgrade during %s installation', async trigger => {
    const files = await fixture('1.4.14')
    const info = { version: '1.4.14', files: [], path: '', sha512: files.sha512, releaseDate: '' }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo: info, versionInfo: info }, files.installer)
    const launchInstaller = vi.fn(async () => undefined), beforeInstall = vi.fn(), quit = vi.fn()
    const service = new AppUpdateService({
      currentVersion: '1.5.0-preview.1', updateUrl: 'https://updates.example.com/', userDataPath: files.userData,
      isPackaged: true, platform: 'win32', updater: updater as unknown as AppUpdater,
      beforeInstall, quit, notifyDownloaded: vi.fn(), launchInstaller
    })
    await fs.mkdir(files.userData, { recursive: true })
    const marker = path.join(files.userData, 'pending-app-update.json')
    await fs.writeFile(marker, JSON.stringify({
      schemaVersion: 1, targetVersion: '1.4.14', installerPath: files.installer,
      sha512: files.sha512, downloadedAt: new Date().toISOString()
    }))
    await expect(trigger === 'startup' ? service.installPendingUpdateOnStartup() : service.installDownloadedUpdate()).resolves.toBe(false)
    expect(launchInstaller).not.toHaveBeenCalled()
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
    expect(beforeInstall).not.toHaveBeenCalled()
    expect(quit).not.toHaveBeenCalled()
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('refuses downloads that were not offered by the version policy', async () => {
    const files = await fixture('1.4.0-beta.2')
    const updateInfo = { version: '1.4.0-beta.2', files: [], path: '', sha512: files.sha512, releaseDate: '' }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo, versionInfo: updateInfo }, files.installer)
    const service = new AppUpdateService({
      currentVersion: '1.3.12',
      updateUrl: 'https://updates.example.com/',
      userDataPath: files.userData,
      isPackaged: true,
      platform: 'win32',
      updater: updater as unknown as AppUpdater,
      beforeInstall: vi.fn(),
      quit: vi.fn(),
      notifyDownloaded: vi.fn()
    })
    service.setAvailableUpdate({
      currentVersion: '1.3.12',
      latestVersion: '1.4.0-beta.2',
      currentChannel: 'stable',
      targetChannel: 'beta',
      updateAvailable: false
    })
    await expect(service.downloadUpdate()).rejects.toThrow(/没有可下载/)
  })

  it('falls back from multi-range to single-range and then full installer download', async () => {
    const files = await fixture('1.4.1')
    const updateInfo = {
      version: '1.4.1',
      files: [{ url: 'ModMind-Setup-1.4.1.exe', sha512: files.sha512, size: 10 * 1024 * 1024 + 1 }],
      path: 'ModMind-Setup-1.4.1.exe',
      sha512: files.sha512,
      releaseDate: '2026-08-31T00:00:00.000Z'
    }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo, versionInfo: updateInfo }, files.installer)
    updater.failuresBeforeSuccess = 2
    const service = new AppUpdateService({
      currentVersion: '1.4.0',
      updateUrl: 'https://updates.example.com/',
      userDataPath: files.userData,
      isPackaged: true,
      platform: 'win32',
      updater: updater as unknown as AppUpdater,
      beforeInstall: vi.fn(),
      quit: vi.fn(),
      notifyDownloaded: vi.fn()
    })
    service.setAvailableUpdate({
      currentVersion: '1.4.0', latestVersion: '1.4.1', currentChannel: 'stable', targetChannel: 'stable', updateAvailable: true
    })

    await expect(service.downloadUpdate()).resolves.toMatchObject({ phase: 'downloaded' })
    expect(updater.downloadCalls).toBe(3)
    expect(updater.checkCalls).toBe(3)
    expect(updater.feeds.map((feed) => (feed as { useMultipleRangeRequest?: boolean }).useMultipleRangeRequest)).toEqual([true, true, false, false])
    expect(updater.feed).toMatchObject({ useMultipleRangeRequest: false })
    expect(updater.disableDifferentialDownload).toBe(true)
  })

  it.each(['darwin', 'linux'] as const)('resumes a %s update offline through its native updater, even if the updater rebuilds its cache', async platform => {
    const files = await fixture('1.4.11')
    vi.spyOn(os, 'homedir').mockReturnValue(files.root)
    const originalXdg = process.env.XDG_CACHE_HOME
    if (platform === 'linux') process.env.XDG_CACHE_HOME = path.join(files.root, 'custom-xdg-cache')
    try {
      const cache = platform === 'darwin' ? path.join(files.root, 'Library', 'Caches') : process.env.XDG_CACHE_HOME!
      const name = platform === 'darwin' ? 'ModMind-1.4.11-x64.zip' : 'ModMind-1.4.11.AppImage'
      const installer = path.join(cache, 'modmind-updater', 'pending', name)
      await fs.mkdir(path.dirname(installer), { recursive: true })
      await fs.rename(files.installer, installer)
      await fs.mkdir(files.userData, { recursive: true })
      await fs.writeFile(path.join(files.userData, 'pending-app-update.json'), JSON.stringify({ schemaVersion: 1, targetVersion: '1.4.11', installerPath: installer, sha512: files.sha512, downloadedAt: '2026-10-10T00:00:00.000Z' }))
      const info = { version: '1.4.11', files: [{ url: name, sha512: files.sha512, size: 10 * 1024 * 1024 + 1 }], path: name, sha512: files.sha512, releaseDate: '' }
      const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo: info, versionInfo: info }, installer)
      let localManifest: typeof info
      vi.spyOn(updater, 'checkForUpdates').mockImplementation(async () => {
        const base = (updater.feed as { url: string }).url
        expect(base).toMatch(/^http:\/\/127\.0\.0\.1:/)
        localManifest = await (await fetch(new URL(platform === 'darwin' ? 'latest-mac.yml' : 'latest-linux.yml', base))).json() as typeof info
        return { isUpdateAvailable: true, updateInfo: localManifest, versionInfo: localManifest } as UpdateCheckResult
      })
      vi.spyOn(updater, 'downloadUpdate').mockImplementation(async () => {
        await fs.rm(installer)
        const body = Buffer.from(await (await fetch(new URL(localManifest.files[0].url, (updater.feed as { url: string }).url))).arrayBuffer())
        expect(createHash('sha512').update(body).digest('base64')).toBe(files.sha512)
        await fs.writeFile(installer, body)
        return [installer]
      })
      const launchInstaller = vi.fn(), quit = vi.fn(), beforeInstall = vi.fn()
      const service = new AppUpdateService({ currentVersion: '1.4.10', updateUrl: 'https://unreachable.invalid/', userDataPath: files.userData, isPackaged: true, platform, updater: updater as unknown as AppUpdater, beforeInstall, quit, notifyDownloaded: vi.fn(), launchInstaller })
      expect(await service.installPendingUpdateOnStartup()).toBe(true)
      expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true)
      expect(beforeInstall).toHaveBeenCalledOnce()
      expect(launchInstaller).not.toHaveBeenCalled()
      expect(quit).not.toHaveBeenCalled()
      expect((await fs.readdir(files.userData)).filter(name => name.startsWith('update-resume-'))).toEqual([])
    } finally {
      if (originalXdg === undefined) delete process.env.XDG_CACHE_HOME
      else process.env.XDG_CACHE_HOME = originalXdg
    }
  })

  it('preserves the verified download and marker when native cache recovery fails', async () => {
    const files = await fixture('1.4.11')
    const installer = files.installer.replace(/\.exe$/, '.zip')
    await fs.rename(files.installer, installer)
    await fs.mkdir(files.userData, { recursive: true })
    const marker = path.join(files.userData, 'pending-app-update.json')
    await fs.writeFile(marker, JSON.stringify({ schemaVersion: 1, targetVersion: '1.4.11', installerPath: installer, sha512: files.sha512, downloadedAt: '2026-10-10T00:00:00.000Z' }))
    const info = { version: '1.4.11', files: [{ url: path.basename(installer), sha512: files.sha512, size: 10 * 1024 * 1024 + 1 }], path: path.basename(installer), sha512: files.sha512, releaseDate: '' }
    const updater = new FakeUpdater({ isUpdateAvailable: true, updateInfo: info, versionInfo: info }, installer)
    vi.spyOn(updater, 'downloadUpdate').mockImplementation(async () => { await fs.rm(installer); throw new Error('cache rewrite failed') })
    const service = new AppUpdateService({ currentVersion: '1.4.10', updateUrl: 'https://unreachable.invalid/', userDataPath: files.userData, updateCachePath: path.dirname(installer), isPackaged: true, platform: 'darwin', updater: updater as unknown as AppUpdater, beforeInstall: vi.fn(), quit: vi.fn(), notifyDownloaded: vi.fn() })
    expect(await service.installPendingUpdateOnStartup()).toBe(false)
    expect(createHash('sha512').update(await fs.readFile(installer)).digest('base64')).toBe(files.sha512)
    expect(await fs.readFile(marker, 'utf8')).toContain('1.4.11')
    expect(service.snapshot()).toMatchObject({ phase: 'downloaded', message: expect.stringContaining('cache rewrite failed') })
    expect(updater.quitAndInstall).not.toHaveBeenCalled()
  })
})
