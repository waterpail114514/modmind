import type { AccountAppearance } from './accountProfile'
export type CommunityCategory = 'PLUGIN' | 'MOD' | 'MODPACK'
export type CommunityDownloadUnavailableReason = 'FROZEN' | 'NOT_ACTIVE' | 'NOT_VERIFIED' | 'NO_VERSION' | 'CHECKSUM_UNAVAILABLE'
export const COMMUNITY_PLUGIN_MAX_MIB = 64
const COMMUNITY_ARTIFACT_MAX_MIB = 500
export interface CommunityVersion {
  id: string; version: string; fileName: string; sizeBytes: string; sha256: string | null
  manifestVersion?: number | null; entryFile?: string | null; minClientVersion?: string | null; maxClientVersion?: string | null; releaseNotes?: string
}
export interface CommunityWork {
  id: string; name: string; category: CommunityCategory; summary: string; description?: string
  reviewStatus: 'COMMUNITY' | 'VERIFIED'; marketStatus: 'ACTIVE' | 'HIDDEN' | 'REMOVED'; frozenUntil: string | null
  author: { id: string; username: string } & AccountAppearance; latestVersion: CommunityVersion | null
  canDownload: boolean; ownedByMe: boolean; downloadCount?: number; versions?: CommunityVersion[]
  downloadUnavailableReason?: CommunityDownloadUnavailableReason | null
  clientCompatible?: boolean
  installation?: { version: string; versionId: string; kind: CommunityPackageKind; packageId: string }
}
export interface CommunityOverview {
  protocolVersion: number; termsVersion: string; termsAccepted: boolean; canUpload: boolean; maxFileBytes: number
  user: { id: string; username: string } & AccountAppearance
}
export interface CommunityTerms { version: string; accepted: boolean; sections: { title: string; text: string }[] }
export interface CommunityQuery { scope?: 'verified' | 'mine'; category?: CommunityCategory; q?: string; cursor?: string; limit?: number }
export interface CommunityPage { items: CommunityWork[]; nextCursor: string | null }
export interface CommunityDraft { name: string; summary: string; description: string; version: string; releaseNotes?: string }
export type CommunityPackageKind = 'feature' | 'studio' | 'legacy' | 'artifact'
export interface CommunitySource {
  sourceId: string; kind: CommunityPackageKind; category: CommunityCategory; fileName: string; bytes: number; sha256: string
  packageId?: string; workId?: string; draft: CommunityDraft
}
export interface CommunityDownload { downloadId: string; workId: string; versionId: string; kind: CommunityPackageKind; name: string; version: string; bytes: number; packageId?: string }
export interface CommunityJob { phase: 'uploading' | 'publishing' | 'downloading' | 'done' | 'error' | 'cancelled'; completed: number; total: number; message?: string }
export interface CommunityApi {
  overview(): Promise<CommunityOverview>
  terms(): Promise<CommunityTerms>
  acceptTerms(version: string): Promise<CommunityOverview>
  list(query?: CommunityQuery): Promise<CommunityPage>
  detail(id: string): Promise<CommunityWork>
  prepareProject(projectPath: string): Promise<CommunitySource>
  prepareFile(): Promise<CommunitySource | null>
  publish(sourceId: string, draft: CommunityDraft): Promise<CommunityWork>
  download(workId: string): Promise<CommunityDownload>
  save(downloadId: string): Promise<{ path: string } | null>
  install(downloadId: string): Promise<{ status: 'installed' | 'cancelled'; kind: CommunityPackageKind }>
  cancel(): Promise<void>
  onJob(callback: (job: CommunityJob) => void): () => void
}
export function communityStatus(work: CommunityWork): string {
  if (work.marketStatus === 'REMOVED') return '已下架'
  if (work.frozenUntil && Date.parse(work.frozenUntil) > Date.now()) return '冻结至 ' + new Date(work.frozenUntil).toLocaleString('zh-CN')
  if (work.marketStatus === 'HIDDEN') return '已隐藏'
  return work.reviewStatus === 'VERIFIED' ? '已认证' : '待认证'
}

export function communitySizeBytes(value: string): number | undefined {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return undefined
  const bytes = Number(value)
  return Number.isSafeInteger(bytes) && bytes > 0 ? bytes : undefined
}

export const communitySizeLabel = (bytes: number): string => (bytes / 1024 ** 2).toFixed(2) + ' MiB'

export function communityDownloadBlock(work: CommunityWork): string | undefined {
  if (!work.canDownload) {
    switch (work.downloadUnavailableReason) {
      case 'FROZEN': return '当前版本审核冻结中'
      case 'NOT_ACTIVE': return '作品暂未上架'
      case 'NOT_VERIFIED': return '认证后可下载'
      case 'NO_VERSION': return '作品暂无可下载版本'
      case 'CHECKSUM_UNAVAILABLE': return '文件校验信息尚未就绪'
      default: return '当前版本暂不可下载'
    }
  }
  const version = work.latestVersion
  if (!version) return '作品暂无可下载版本'
  const bytes = communitySizeBytes(version.sizeBytes)
  if (bytes === undefined) return '下载大小无效，请重新下载作品'
  const plugin = work.category === 'PLUGIN'
  const limit = plugin ? COMMUNITY_PLUGIN_MAX_MIB : COMMUNITY_ARTIFACT_MAX_MIB
  if (bytes > limit * 1024 ** 2) return `${plugin ? '插件包' : '作品包'}超过当前客户端的 ${limit} MiB 上限（${communitySizeLabel(bytes)}）`
  if (work.clientCompatible === false) return '此作品与当前客户端版本不兼容'
}
