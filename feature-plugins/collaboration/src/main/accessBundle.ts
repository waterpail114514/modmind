import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { LinkError, linkId } from '../../../../src/main/linkApi'

export const inviteLinkPrefix = 'modmind-collab://join/#'
const compactInvitePrefix = inviteLinkPrefix + '2.'
const compactKeyPrefix = 'modmind-collab:v2:'
const legacyKeyPrefix = 'modmind-collab:v1:'
export const accessBundleLimit = 24000
export const groupCapacity = 20

export interface AccessBundle {
  projectId: string
  epoch: string
  keys: Record<string, string>
  token?: string
  tokens?: string[]
}

export function encodeAccessBundle(site: string, bundle: AccessBundle): string {
  const invitation = bundle.tokens ?? bundle.token
  const data = [site, bundle.projectId, bundle.epoch, bundle.keys, invitation]
  const prefix = invitation ? compactInvitePrefix : compactKeyPrefix
  const value = prefix + deflateRawSync(JSON.stringify(data)).toString('base64url')
  if (value.length > accessBundleLimit) throw new LinkError('INVALID_INPUT', '协作访问包超过长度上限')
  return value
}

const validToken = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512

export function readAccessBundle(value: unknown, origin: string): AccessBundle {
  const raw = typeof value === 'string' ? value.trim() : ''
  const prefix = [compactInvitePrefix, compactKeyPrefix, inviteLinkPrefix, legacyKeyPrefix].find(candidate => raw.startsWith(candidate))
  if (!prefix || raw.length > accessBundleLimit) throw new LinkError('INVALID_INPUT', '请粘贴完整的协作邀请或访问密钥包')
  let bundle: Partial<AccessBundle> & { site?: string }
  try {
    const encoded = raw.slice(prefix.length)
    if (!/^[a-zA-Z0-9_-]+$/.test(encoded)) throw Error()
    const bytes = Buffer.from(encoded, 'base64url')
    const compact = prefix === compactInvitePrefix || prefix === compactKeyPrefix
    const parsed: unknown = JSON.parse((compact ? inflateRawSync(bytes, { maxOutputLength: accessBundleLimit }) : bytes).toString('utf8'))
    if (compact) {
      if (!Array.isArray(parsed) || parsed.length !== 5) throw Error()
      const [site, projectId, epoch, keys, invitation] = parsed
      if (prefix === compactInvitePrefix ? !validToken(invitation) && !Array.isArray(invitation) : invitation !== null) throw Error()
      bundle = { site, projectId, epoch, keys, ...(Array.isArray(invitation) ? { tokens: invitation } : { token: invitation ?? undefined }) }
    } else {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
      bundle = parsed
      if (prefix === inviteLinkPrefix && !Array.isArray(bundle.tokens)) throw Error()
    }
  } catch { throw new LinkError('INVALID_INPUT', '协作邀请格式无效') }
  const { site, projectId, epoch, keys, token, tokens } = bundle
  if (site !== origin || typeof projectId !== 'string' || !/^[a-f0-9]{32}$/.test(projectId)) throw new LinkError('INVALID_INPUT', '邀请的站点或项目标识无效')
  if (!keys || typeof keys !== 'object' || Array.isArray(keys) || !linkId(epoch) || !Object.hasOwn(keys, epoch)
    || Object.keys(keys).length > 64 || Object.entries(keys).some(([id, key]) => !linkId(id) || typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key))) {
    throw new LinkError('INVALID_INPUT', '项目访问密钥无效')
  }
  if (token !== undefined && !validToken(token)) throw new LinkError('INVALID_INPUT', '邀请无效')
  if (tokens !== undefined && (!Array.isArray(tokens) || tokens.length < 2 || tokens.length > groupCapacity || new Set(tokens).size !== tokens.length || !tokens.every(validToken))) {
    throw new LinkError('INVALID_INPUT', '群邀请名额无效')
  }
  return { projectId, epoch, keys, token, tokens }
}
