import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { LinkError } from '../../../../src/main/linkApi'
import { readAccessBundle } from './accessBundle'

const secretPattern = /^[A-Za-z0-9_-]{21}[AQgw]$/
const domain = 'ModMind collaboration invite v1'

function material(secret: string) {
  if (!secretPattern.test(secret)) throw new LinkError('INVALID_INPUT', '协作短链接不完整')
  const seed = Buffer.from(secret, 'base64url')
  const lookup = createHash('sha256').update(domain + '/lookup\0').update(seed).digest('hex')
  const key = Buffer.from(hkdfSync('sha256', seed, domain, 'envelope', 32))
  return { lookup, key }
}

export function sharedInvitationSecret(input: unknown, origin: string) {
  if (typeof input !== 'string' || input.length > 24000) return undefined
  const links = input.trim().match(/https?:\/\/[^\s<>]+/g)
  if (links?.length !== 1) return undefined
  try {
    const url = new URL(links[0])
    const key = url.hash.slice(1)
    if (url.origin === origin && !url.username && !url.password && !url.search && /^\/i\/?$/.test(url.pathname) && secretPattern.test(key)) return key
  } catch { /* Ordinary access bundles use a different format. */ }
  return undefined
}

export function sealInvitation(origin: string, projectId: string, bundle: string) {
  const secret = randomBytes(16).toString('base64url')
  const { lookup, key } = material(secret)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(JSON.stringify([origin, projectId, lookup])))
  const bytes = Buffer.concat([cipher.update(bundle, 'utf8'), cipher.final()])
  return { url: origin + '/i/#' + secret, lookup, sealed: Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString('base64url') }
}

export async function redeemInvitation(secret: string, origin: string, redeem: (lookup: string) => Promise<{projectId: string; sealed: string}>) {
  const { lookup, key } = material(secret)
  const { projectId, sealed } = await redeem(lookup)
  try {
    if (!/^[a-f0-9]{32}$/.test(projectId) || typeof sealed !== 'string' || sealed.length > 32768) throw Error()
    const pack = Buffer.from(sealed, 'base64url')
    const cipher = createDecipheriv('aes-256-gcm', key, pack.subarray(0, 12))
    cipher.setAAD(Buffer.from(JSON.stringify([origin, projectId, lookup])))
    cipher.setAuthTag(pack.subarray(12, 28))
    const bundle = readAccessBundle(Buffer.concat([cipher.update(pack.subarray(28)), cipher.final()]).toString('utf8'), origin)
    if (bundle.projectId !== projectId || bundle.token || bundle.tokens) throw Error()
    return bundle
  } catch { throw new LinkError('INVALID_INVITATION', '邀请内容校验失败，请向邀请人索取新的链接') }
}
