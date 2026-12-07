import { useLayoutEffect, useRef, useState } from 'react'
import { Github, Star, X } from 'lucide-react'
import { claimProjectStarInvite } from '../projectStarInvite'
import './modmind-star.css'

const repository = 'https://github.com/waterpail114514/modmind'

export function ModMindStarLink(): React.JSX.Element {
  return <a className="secondary-button compact modmind-star-link" href={repository} target="_blank" rel="noreferrer">
    <Github size={15} aria-hidden="true" />在 GitHub 点 Star
  </a>
}

export function ModMindStarInvite({ onDismiss }: { onDismiss: () => void }): React.JSX.Element {
  return <aside className="modmind-star-invite" aria-label="支持 ModMind">
    <Star size={16} aria-hidden="true" />
    <span>如果 ModMind 对你有帮助，欢迎<a href={repository} target="_blank" rel="noreferrer">在 GitHub 点个 Star</a>。</span>
    <button className="icon-button" type="button" aria-label="关闭 Star 邀请" title="关闭 Star 邀请" onClick={onDismiss}>
      <X size={16} aria-hidden="true" />
    </button>
  </aside>
}

export function useProjectStarInvite(scope: string | undefined): {
  showStarInvite: boolean
  offerAfterExport: () => boolean
  dismissStarInvite: () => void
} {
  const activeScope = useRef(scope)
  const [offerScope, setOfferScope] = useState<string>()
  useLayoutEffect(() => {
    activeScope.current = scope
    setOfferScope(undefined)
    return () => { activeScope.current = undefined }
  }, [scope])

  return {
    showStarInvite: scope !== undefined && offerScope === scope,
    offerAfterExport: () => {
      if (!scope || activeScope.current !== scope || !claimProjectStarInvite()) return false
      setOfferScope(scope)
      return true
    },
    dismissStarInvite: () => setOfferScope(undefined)
  }
}
