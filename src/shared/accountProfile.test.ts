import { describe, expect, it } from 'vitest'
import { accountAppearance, accountImageUrl } from './accountProfile'

describe('account image protocol', () => {
  it('resolves site-relative avatars and accepts HTTPS CDN images', () => {
    expect(accountImageUrl('/avatar/me.webp', 'https://site.example')).toBe('https://site.example/avatar/me.webp')
    expect(accountImageUrl('https://cdn.example/me.png')).toBe('https://cdn.example/me.png')
  })
  it.each(['javascript:alert(1)', 'data:image/svg+xml,test', 'file:///private/avatar.png', 'https://user:password@site.example/me', 'http://cdn.example/me'])('rejects unsafe image source %s', source => {
    expect(accountImageUrl(source, 'https://site.example')).toBeNull()
  })
  it('drops removed, expired and malformed Helper decorations without changing the photo', () => {
    const now = Date.now(), photo = 'https://cdn.example/me.png', frame = 'https://cdn.example/frame.png'
    expect(accountAppearance({ avatarUrl: photo, avatarFrameUrl: frame, helperExpiresAt: new Date(now + 1000).toISOString() }, undefined, now).avatarFrameUrl).toBe(frame)
    for (const helperExpiresAt of [null, 'invalid', new Date(now).toISOString()]) {
      expect(accountAppearance({ avatarUrl: photo, avatarFrameUrl: frame, helperExpiresAt }, undefined, now)).toMatchObject({ avatarUrl: photo, avatarFrameUrl: null })
    }
    expect(accountAppearance({})).toEqual({ avatarUrl: null, avatarFrameUrl: null, helperExpiresAt: null })
  })
})
