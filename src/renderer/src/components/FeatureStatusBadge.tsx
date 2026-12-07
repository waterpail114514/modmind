import './feature-status-badge.css'

export const featureStatusLabels = { new: '上新', update: '可更新' } as const

export function FeatureStatusBadge({ kind }: { kind: keyof typeof featureStatusLabels }) {
  return <span className="feature-status-badge" data-kind={kind} aria-hidden="true">{featureStatusLabels[kind]}</span>
}
