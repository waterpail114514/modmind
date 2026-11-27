export interface AccountAppearance {
  avatarUrl?: string | null
  avatarFrameUrl?: string | null
  helperExpiresAt?: string | null
}

export interface AccountProfile extends AccountAppearance {
  accountId?: string
  username: string
}

/** Account images may live on the site's CDN. Never pass credentials to image requests. */
export function accountImageUrl(value: unknown, site?: string): string | null {
  if (typeof value !== 'string' || !value.trim() || value.length > 4096) return null
  try {
    const url = new URL(value, site)
    const local = ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
    if (url.username || url.password || (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) return null
    return url.href
  } catch { return null }
}

/** A fresh profile replaces decorations, including explicit nulls and removed fields. */
export function accountAppearance(value: AccountAppearance, site?: string, now = Date.now()): AccountAppearance {
  const expires = typeof value.helperExpiresAt === 'string' ? Date.parse(value.helperExpiresAt) : NaN
  return {
    avatarUrl: accountImageUrl(value.avatarUrl, site),
    avatarFrameUrl: expires > now ? accountImageUrl(value.avatarFrameUrl, site) : null,
    helperExpiresAt: Number.isFinite(expires) ? value.helperExpiresAt : null
  }
}
