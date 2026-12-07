import type { AiRunTiming } from '../../../shared/aiRunTiming'
import { formatRunSeconds, useRunSeconds } from '../workbenchElapsed'
import './activity-elapsed.css'

export default function ActivityElapsed({ timing }: { timing?: AiRunTiming }): React.JSX.Element | null {
  const seconds = useRunSeconds(timing?.runId, timing?.startMs)
  if (seconds === undefined || seconds < 5) return null
  return <time className="agent-activity-elapsed" dateTime={`PT${seconds}S`}>已用时 {formatRunSeconds(seconds)}</time>
}

export function RunElapsed({ sessionId }: { sessionId?: string }): React.JSX.Element | null {
  const seconds = useRunSeconds(sessionId)
  return seconds === undefined ? null : <time dateTime={`PT${seconds}S`}>{formatRunSeconds(seconds)}</time>
}
