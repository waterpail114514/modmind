import semver from 'semver'

export type AppReleaseChannel = 'stable' | 'beta'

export interface AppUpdateDecision {
  currentVersion: string
  latestVersion: string
  currentChannel: AppReleaseChannel
  targetChannel: AppReleaseChannel
  updateAvailable: boolean
}

export function parseAppVersion(value: string) {
  const parsed = semver.parse(value.trim())
  if (!parsed) return null
  return { raw: value.trim(), numbers: [parsed.major, parsed.minor, parsed.patch], prerelease: parsed.prerelease.map(String), channel: (parsed.prerelease.length ? 'beta' : 'stable') as AppReleaseChannel }
}

export function compareSemanticAppVersions(left: string, right: string): number | null {
  return semver.valid(left) && semver.valid(right) ? semver.compare(left, right) : null
}

export function decideAppUpdate(currentVersion: string, latestVersion: string): AppUpdateDecision | null {
  const current = parseAppVersion(currentVersion)
  const latest = parseAppVersion(latestVersion)
  if (!current || !latest) return null
  return {
    currentVersion: current.raw,
    latestVersion: latest.raw,
    currentChannel: current.channel,
    targetChannel: latest.channel,
    updateAvailable: !(current.channel === 'stable' && latest.channel === 'beta') && semver.gt(latest.raw, current.raw)
  }
}
