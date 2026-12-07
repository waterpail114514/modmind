import type { AiModelInfo, BeginnerAiPreferences, BeginnerReasoningLevel } from '../../../shared/types'
import type { WorkbenchModelChoices } from './workbenchModelChoices'
import ComposerAiControl from './ComposerAiControl'
import { selectedReasoningEfforts } from '../../../shared/modelReasoning'
import type { ComposerModelRoute } from '../../../shared/aiSelection'
import type { QuotaModelSelection } from '../../../shared/quotaModels'
import type { CatalogProvider } from './ModelCatalogRows'

export default function QuotaPreferenceControls({ preferences, codexProfileId, models, managedModel, connectedProviders, scanning, catalogLoading, disabled, managedCodex = true, onModelChange, onReasoningLevelChange, onReset, onRefresh, switching, message, onCancelWaiting }: {
  managedModel?: WorkbenchModelChoices
  preferences: BeginnerAiPreferences
  models: AiModelInfo[]
  connectedProviders?: CatalogProvider[]
  scanning?: boolean
  catalogLoading?: boolean
  disabled: boolean
  managedCodex?: boolean
  codexProfileId?: string
  onModelChange?: (model: string, selection?: QuotaModelSelection & ComposerModelRoute) => void
  onRefresh?: () => void
  switching?: boolean; message?: string
  onCancelWaiting?: () => void
  onReasoningLevelChange?: (level: BeginnerReasoningLevel) => void
  onReset?: () => void
}): React.JSX.Element {
  return <ComposerAiControl codexProfileId={codexProfileId} workbenchRecommendations={Boolean(managedModel) || preferences.billing === 'free'} managedModel={managedModel} model={preferences.model} effort={preferences.reasoningLevel} models={models} connectedProviders={connectedProviders} scanning={scanning} catalogLoading={catalogLoading}
    allowedEfforts={managedCodex ? selectedReasoningEfforts(preferences.model, preferences.reasoningEffortOptions) : undefined}
    account={preferences.account} group={preferences.group} switching={switching} message={message} onCancelWaiting={onCancelWaiting} onRefresh={onRefresh} disabled={disabled} onModelChange={onModelChange} onEffortChange={onReasoningLevelChange} onReset={onReset} />
}
