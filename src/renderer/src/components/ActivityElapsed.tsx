import { useEffect, useState } from 'react'
import { workbenchElapsedSeconds } from '../workbenchElapsed'
import './activity-elapsed.css'

const SHOW_AFTER_SECONDS = 5

export default function ActivityElapsed({ startedAt }: { startedAt?: string }): React.JSX.Element | null {
  const [mountedAt] = useState(Date.now)
  const [now, setNow] = useState(mountedAt)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [])

  const elapsed = workbenchElapsedSeconds(startedAt, now) ?? Math.floor((now - mountedAt) / 1_000)
  if (elapsed < SHOW_AFTER_SECONDS) return null
  return <time className="agent-activity-elapsed" dateTime={`PT${elapsed}S`}>已用时 {elapsed} 秒</time>
}
