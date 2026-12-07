import { useEffect, useState } from 'react'
import { UserRound } from 'lucide-react'
import { accountAppearance, type AccountAppearance } from '../../../shared/accountProfile'
import './account-avatar.css'

export function AccountAvatar({ profile, name, size = 29, className = '' }: {
  profile?: AccountAppearance; name?: string; size?: number; className?: string
}): React.JSX.Element {
  const [clock, tick] = useState(0)
  const [failed, setFailed] = useState<string>()
  const [failedFrame, setFailedFrame] = useState<string>()
  const { avatarUrl, avatarFrameUrl } = accountAppearance(profile ?? {})
  useEffect(() => {
    const expires = Date.parse(profile?.helperExpiresAt ?? '')
    if (!(expires > Date.now())) return
    const timer = setTimeout(() => tick(value => value + 1), Math.min(expires - Date.now() + 1, 2_147_483_647))
    return () => clearTimeout(timer)
  }, [profile?.helperExpiresAt, avatarFrameUrl, clock])
  // Remounting an image after a URL change or explicit refresh permits recovery from an earlier failure.
  useEffect(() => { setFailed(undefined); setFailedFrame(undefined) }, [profile])
  const avatarLabel = name ? `${name}的头像` : '账号头像'
  const frame = avatarFrameUrl && failedFrame !== avatarFrameUrl ? avatarFrameUrl : null
  return <span className={`account-avatar ${className}`} style={{ width: size, height: size, flexBasis: size }} role="img"
    data-helper-frame={frame && new URL(frame).pathname.endsWith('/frames/helper.png') ? 'true' : undefined}
    aria-label={avatarLabel}>
    {avatarUrl && failed !== avatarUrl
      ? <img className="account-avatar-photo" src={avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailed(avatarUrl)} />
      : name ? <span aria-hidden="true">{Array.from(name.trim())[0]?.toLocaleUpperCase()}</span> : <UserRound size={Math.max(12, Math.round(size * .55))} aria-hidden="true" />}
    {frame && <img className="account-avatar-frame" src={frame} alt="" referrerPolicy="no-referrer" onError={() => setFailedFrame(frame)} />}
  </span>
}
