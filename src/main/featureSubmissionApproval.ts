import { normalizeAgentApprovalMode, type AgentApprovalMode } from '../shared/agentApproval'
import type { FeaturePluginSurface } from '../shared/featurePlugins'

/**
 * Whether a staged feature submission may skip the confirmation dialog.
 *
 * Only YOLO — the user's explicit "完全绕过审批" choice for the workbench — skips
 * it. Automatic review judges tool risk, not whether the user agreed to publish
 * to their team, so it keeps the dialog; inspiration is read-only and always
 * keeps the dialog because its submission starts from an explicit composer action.
 * Project, account, fingerprint and one-submission-per-turn checks stay in force
 * outside this decision.
 */
export function autoApproveFeatureSubmission(
  mode: AgentApprovalMode | undefined,
  surface: FeaturePluginSurface,
  backgroundLink = false
): boolean {
  return !backgroundLink && surface === 'workbench' && normalizeAgentApprovalMode(mode) === 'yolo'
}
