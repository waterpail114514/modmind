import { describe, expect, it } from 'vitest'
import { autoApproveFeatureSubmission } from './featureSubmissionApproval'

describe('staged feature submission approval', () => {
  it('skips the dialog only for an explicit YOLO workbench turn', () => {
    expect(autoApproveFeatureSubmission('yolo', 'workbench')).toBe(true)
    expect(autoApproveFeatureSubmission(undefined, 'workbench')).toBe(true)
    expect(autoApproveFeatureSubmission('manual', 'workbench')).toBe(false)
    expect(autoApproveFeatureSubmission('auto-review', 'workbench')).toBe(false)
  })

  it('keeps the dialog for inspiration and background links', () => {
    expect(autoApproveFeatureSubmission('yolo', 'inspiration')).toBe(false)
    expect(autoApproveFeatureSubmission('yolo', 'workbench', true)).toBe(false)
  })
})
