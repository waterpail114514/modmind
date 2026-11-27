import configuration from '../../resources/release-config.json'
import type { AppVersionCheckResult } from '../shared/types'
import { findAppRelease, selectAppRelease, type ReleaseSource } from '../shared/releaseCatalog'
import { fetchReleaseCatalog } from './releaseCatalogClient'
import { decideAppUpdate } from './appUpdatePolicy'
import { networkFetch } from './networkRequest'

export const appReleaseSource = configuration as ReleaseSource

export async function checkPublishedAppVersion(currentVersion: string, { offerStable20 = false, platform = process.platform, arch = process.arch } = {}): Promise<AppVersionCheckResult> {
  const catalog = await fetchReleaseCatalog(appReleaseSource, networkFetch)
  const currentLine = selectAppRelease(catalog, appReleaseSource, platform, arch)
  const { series, channel } = appReleaseSource
  const canMigrate = offerStable20 && appReleaseSource.product === 'modmind-desktop'
    && (series === '1.4' && channel === 'stable' || series === '2.0' && channel === 'snapshot')
  const successor = canMigrate ? findAppRelease(catalog, { ...appReleaseSource, series: '2.0', channel: 'stable' }, platform, arch) : undefined
  const upgrade = successor?.feedUrl && decideAppUpdate(currentVersion, successor.version)?.updateAvailable ? successor : undefined
  const release = upgrade ?? currentLine
  const decision = decideAppUpdate(currentVersion, release.version)
  if (!decision || !release.feedUrl) throw new Error('当前平台发行清单不完整')
  return { ...decision, signedRelease: release, feedUrl: release.feedUrl, downloadUrl: release.files[0].url, ...(upgrade ? { upgradeToStable20: true, reinstallVersion: currentLine.version } : {}) }
}
