import './conversation-picker-list.css'

export default function HistorySkeleton() {
  return <div className="agent-history-skeleton" aria-hidden="true">
    <div className="agent-history-skeleton-user"><i /><i /></div>
    <div className="agent-history-skeleton-answer"><i /><i /><i /><i /></div>
    <div className="agent-history-skeleton-user short"><i /></div>
    <div className="agent-history-skeleton-answer short"><i /><i /><i /></div>
  </div>
}
