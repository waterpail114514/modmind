import './conversation-picker-list.css'

export default function HistorySkeleton({ surface }: { surface: 'workbench' | 'inspiration' }) {
  const inspiration = surface === 'inspiration'
  return <div className={`agent-history-skeleton ${surface}`} aria-hidden="true">
    <div className="agent-history-skeleton-user"><i />{!inspiration && <i />}</div>
    {inspiration ? <>
      <div className="agent-history-skeleton-answer"><i /><i /></div>
      <div className="agent-history-skeleton-answer"><i /><i /><i /><i /><i /></div>
    </> : <>
      <div className="agent-history-skeleton-answer"><i /><i /><i /><i /></div>
      <div className="agent-history-skeleton-user short"><i /></div>
      <div className="agent-history-skeleton-answer short"><i /><i /><i /></div>
    </>}
  </div>
}
