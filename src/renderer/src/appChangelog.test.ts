import { describe, expect, it } from 'vitest'
import { APP_CHANGELOG, appChangelogGuide, type AppChangelogHighlight, type AppChangelogRelease } from '../../shared/appChangelog'
import { buildChangelogTourSteps, changelogTourTrack, findNextSkipIndex, findPrevStepIndex, isMajorRelease20, supportsChangelogTour } from './changelogTour'
import { computeShieldSegments, unionRects } from './components/AppChangelogTour'
import { appChangelogSettingsTargets, settingsSections } from './settingsDefinitions'

const highlight = (id: string, important = false): AppChangelogHighlight => ({ id, title: id, impact: '说明实际影响', icon: 'workbench', important })
const release = (version: string, highlights: AppChangelogHighlight[]): AppChangelogRelease => ({ version, highlights, summary: ['摘要'], sections: [{ title: '改进', items: ['完整记录'] }] })

describe('app changelog guide', () => {
  it('shows the two preview.6 highlight cards on direct and skipped upgrades and keeps the detailed summary', () => {
    const index = APP_CHANGELOG.findIndex(item => item.version === '2.0.0-preview.6')
    expect(index).toBeGreaterThanOrEqual(0)
    const releases = APP_CHANGELOG.slice(index)
    const latest = releases[0]
    for (const updatedVersions of [[latest.version], releases.slice(0, 3).map(item => item.version)]) {
      const guide = appChangelogGuide({ currentVersion: latest.version, releases, automatic: true, updatedVersions })
      expect(guide.highlights.map(item => item.title)).toEqual(['优化智能工作流', '优化模型切换'])
      expect(guide.releases[0].summary).toEqual(expect.arrayContaining([expect.stringContaining('功能页'), expect.stringContaining('协作审查')]))
      expect(guide.releases.map(item => item.version)).toEqual(updatedVersions)
      expect(guide.releases[0].sections.map(section => section.title)).toEqual(expect.arrayContaining(['智能工作流', '模型切换', '项目协作']))
    }
  })

  it('merges skipped versions, keeps every important change, and limits ordinary highlights', () => {
    const newest = release('2.0.0-preview.3', [highlight('models'), ...Array.from({ length: 5 }, (_, index) => highlight('new-' + index))])
    const skipped = release('2.0.0-preview.2', [highlight('automatic-install', true), highlight('models', true), highlight('older', true)])
    const old = release('2.0.0-preview.1', [highlight('seen', true)])
    const guide = appChangelogGuide({ currentVersion: newest.version, automatic: true, releases: [newest, skipped, old], updatedVersions: [newest.version, skipped.version] })
    expect(guide.releases).toEqual([newest, skipped])
    expect(guide.history).toEqual([old])
    expect(guide.highlights.map(item => item.id)).toEqual(['automatic-install', 'older', 'models', 'new-0', 'new-1', 'new-2'])
    expect(guide.highlights.find(item => item.id === 'models')?.important).toBe(false)
  })

  it('shows only the latest guide for a fresh install or legacy snapshot', () => {
    const releases = [release('2.0.0-preview.3', [highlight('new')]), release('2.0.0-preview.2', [highlight('old', true)])]
    expect(appChangelogGuide({ currentVersion: releases[0].version, automatic: false, releases }).highlights.map(item => item.id)).toEqual(['new'])
    expect(appChangelogGuide({ currentVersion: '1.0.0', automatic: false, releases: [] })).toEqual({ releases: [], history: [], highlights: [] })
  })

  it('ships valid structured notes with existing settings destinations and explicit defaults', () => {
    const sectionIds = new Set<string>(settingsSections.map(section => section.id))
    for (const entry of APP_CHANGELOG) {
      const highlights = entry.highlights ?? []
      expect(new Set(highlights.map(item => item.id)).size).toBe(highlights.length)
      for (const item of highlights) {
        expect(item.title.trim()).not.toBe('')
        expect(item.impact.trim()).not.toBe('')
        if (item.action) expect(sectionIds.has(appChangelogSettingsTargets[item.action.target].section)).toBe(true)
        if (item.setting) {
          expect(item.important).toBe(true)
          expect(item.defaultLabel?.trim()).toBeTruthy()
          expect(item.action?.target).toBe(item.setting === 'smartWorkflow' ? 'ai-models' : 'feature-install')
        }
      }
    }
  })

  it('builds unified full click-guided 2.0 UI tour for both 1.x and 2.0-preview upgrades', () => {
    expect(isMajorRelease20('2.0.0')).toBe(true)
    expect(isMajorRelease20('2.0.0-preview.6')).toBe(false)
    expect(isMajorRelease20('2.0.1')).toBe(false)
    expect(isMajorRelease20('2.0.1', '2.0.0')).toBe(false)
    expect(isMajorRelease20('2.0.1', '1.4.31')).toBe(true)
    expect(isMajorRelease20('2.0.1', '1.5.0-preview.4')).toBe(true)
    expect(isMajorRelease20('2.0.1', '2.0.0-preview.6')).toBe(true)
    expect(isMajorRelease20('2.0.1', '2.0.0-preview.7')).toBe(true)
    expect(isMajorRelease20('2.0.2', '1.4.31')).toBe(true)
    expect(isMajorRelease20('2.0.12', '2.0.0-preview.7')).toBe(true)
    expect(isMajorRelease20('2.0.2', '2.0.0')).toBe(false)
    expect(isMajorRelease20('2.0.2', '2.0.1')).toBe(false)
    expect(isMajorRelease20('2.1.0', '1.4.31')).toBe(false)
    expect(isMajorRelease20('2.1.0', '2.0.0-preview.7')).toBe(false)
    expect(isMajorRelease20('1.4.31')).toBe(false)
    expect(supportsChangelogTour('2.0.0')).toBe(true)
    expect(supportsChangelogTour('2.0.0-preview.6')).toBe(true)
    expect(supportsChangelogTour('2.0.1', '1.4.31')).toBe(true)
    expect(supportsChangelogTour('2.0.1', '2.0.0-preview.7')).toBe(true)
    expect(supportsChangelogTour('2.0.2', '1.4.31')).toBe(true)
    expect(supportsChangelogTour('2.0.1', '2.0.0')).toBe(false)
    expect(supportsChangelogTour('2.0.2', '2.0.1')).toBe(false)
    expect(supportsChangelogTour('2.0.1')).toBe(false)
    expect(supportsChangelogTour('2.1.0', '1.4.31')).toBe(false)
    expect(supportsChangelogTour('1.4.31')).toBe(false)
    expect(changelogTourTrack('1.4.31')).toBe('from-1x')
    expect(changelogTourTrack('2.0.0-preview.4')).toBe('from-2x-preview')
    expect(changelogTourTrack('2.0.0-preview.6')).toBe('from-2x-preview')
    expect(changelogTourTrack(undefined)).toBe('from-1x')

    const legacyWithProject = buildChangelogTourSteps('from-1x', { hasProject: true })
    const previewWithProject = buildChangelogTourSteps('from-2x-preview', { hasProject: true })
    const expectedFullIds = [
      'rail-account-click', 'account-menu-hover', 'account-menu-settings-click',
      'settings-cat-ai-click', 'settings-ai-explore',
      'rail-tools-click', 'features-store-explore',
      'rail-home-click', 'home-cloud-tab-click',
      'rail-chats-click', 'workbench-tab-click',
      'workbench-feature-open', 'workbench-smart-workflow-inspect',
      'workbench-model-pill-open', 'workbench-model-panel-inspect',
      'workbench-panel-open', 'workbench-inspiration-tab-click',
      'inspiration-feature-open', 'inspiration-multi-role-finish',
      'titlebar-replay-20-finish'
    ]
    expect(legacyWithProject.map(step => step.id)).toEqual(expectedFullIds)
    expect(previewWithProject.map(step => step.id)).toEqual(expectedFullIds)
    expect(legacyWithProject.find(step => step.id === 'settings-cat-ai-click')?.body).toContain('1.4')
    expect(previewWithProject.find(step => step.id === 'settings-cat-ai-click')?.body).not.toContain('1.4')
    expect(legacyWithProject.find(step => step.id === 'settings-ai-explore')?.selector).toBe('#settings-ai')
    expect(legacyWithProject.find(step => step.id === 'features-store-explore')?.selector).toBe('.features-page')
    expect(legacyWithProject.find(step => step.id === 'workbench-feature-open')?.selector).toBe('[data-tour="workbench-feature-trigger"]')
    expect(legacyWithProject.find(step => step.id === 'workbench-smart-workflow-inspect')?.selector).toBe('[data-tour="smart-workflow-toggle"]')
    expect(legacyWithProject.find(step => step.id === 'workbench-smart-workflow-inspect')?.isolateMenu).toBe(true)
    expect(legacyWithProject.find(step => step.id === 'workbench-model-panel-inspect')?.selector).toBe('.composer-ai-panel')
    expect(legacyWithProject.find(step => step.id === 'inspiration-feature-open')?.selector).toBe('[data-tour="inspiration-feature-trigger"]')
    expect(legacyWithProject.find(step => step.id === 'inspiration-multi-role-finish')?.selector).toBe('[data-tour="multi-role-review-toggle"]')
    expect(legacyWithProject.find(step => step.id === 'inspiration-multi-role-finish')?.isolateMenu).toBe(true)
    expect(legacyWithProject.at(-1)?.selector).toBe('[data-tour="titlebar-replay-20"]')

    const legacyWithRecent = buildChangelogTourSteps('from-1x', { hasProject: false, hasRecentProjects: true })
    expect(legacyWithRecent.find(step => step.id === 'home-open-project-click')?.stopIfSkipped).toBe(true)
    expect(legacyWithRecent.some(step => step.id === 'workbench-smart-workflow-inspect')).toBe(true)

    const legacyWithoutAnyProject = buildChangelogTourSteps('from-1x', { hasProject: false, hasRecentProjects: false })
    expect(legacyWithoutAnyProject.slice(-2).map(step => step.id)).toEqual(['home-no-project-finish', 'titlebar-replay-20-finish'])
    expect(legacyWithoutAnyProject.find(step => step.id === 'settings-ai-explore')?.body).not.toContain('智能工作流')

    // Hover popover child steps keep a union cutout covering both trigger and popover so hover never breaks
    expect(legacyWithProject.find(step => step.id === 'account-menu-settings-click')?.shieldUnionSelectors).toEqual([
      '[data-tour="rail-account"]',
      '.popover[data-kind="account"]'
    ])
    expect(legacyWithRecent.find(step => step.id === 'home-open-project-click')?.selector).toBe('.recent-project-list')
  })

  it('computes four-edge click-blocking shields cleanly around a target cutout and union corridor', () => {
    const union = unionRects([
      { top: 700, left: 4, right: 44, bottom: 740, width: 40, height: 40 },
      { top: 580, left: 53, right: 240, bottom: 740, width: 187, height: 160 }
    ])
    expect(union).toEqual({ top: 580, left: 4, right: 240, bottom: 740, width: 236, height: 160 })

    const shields = computeShieldSegments(union!, 1440, 900)
    expect(shields.top).toEqual({ top: 42, left: 0, width: 1440, height: 538 })
    expect(shields.bottom).toEqual({ top: 740, left: 0, width: 1440, height: 160 })
    expect(shields.left).toEqual({ top: 580, left: 0, width: 4, height: 160 })
    expect(shields.right).toEqual({ top: 580, left: 240, width: 1200, height: 160 })
  })

  it('navigates skip and previous cleanly across paired popover children and bridges', () => {
    const steps = buildChangelogTourSteps('from-1x', { hasProject: true })
    const idx = (id: string): number => steps.findIndex(step => step.id === id)

    // Skipping a popover opener jumps past its ephemeral child to the next milestone
    expect(steps[findNextSkipIndex(steps, idx('rail-tools-click'))!]?.id).toBe('features-store-explore')
    expect(steps[findNextSkipIndex(steps, idx('workbench-feature-open'))!]?.id).toBe('workbench-model-pill-open')
    expect(steps[findNextSkipIndex(steps, idx('workbench-model-pill-open'))!]?.id).toBe('workbench-inspiration-tab-click')
    expect(steps[findNextSkipIndex(steps, idx('account-menu-hover'))!]?.id).toBe('settings-cat-ai-click')
    expect(steps[findNextSkipIndex(steps, idx('inspiration-feature-open'))!]?.id).toBe('titlebar-replay-20-finish')

    // Going previous lands on stable entry steps rather than closed popover children or bridges
    expect(findPrevStepIndex(steps, 0)).toBeNull()
    expect(steps[findPrevStepIndex(steps, idx('settings-cat-ai-click'))!]?.id).toBe('rail-account-click')
    expect(steps[findPrevStepIndex(steps, idx('workbench-model-pill-open'))!]?.id).toBe('workbench-feature-open')
    expect(steps[findPrevStepIndex(steps, idx('workbench-inspiration-tab-click'))!]?.id).toBe('workbench-model-pill-open')
    expect(steps[findPrevStepIndex(steps, idx('inspiration-feature-open'))!]?.id).toBe('workbench-inspiration-tab-click')
    expect(steps[findPrevStepIndex(steps, idx('inspiration-multi-role-finish'))!]?.id).toBe('inspiration-feature-open')
    expect(steps[findPrevStepIndex(steps, idx('titlebar-replay-20-finish'))!]?.id).toBe('inspiration-feature-open')

    // Skipping the optional recent-project opener finishes the tour cleanly
    const recentSteps = buildChangelogTourSteps('from-1x', { hasProject: false, hasRecentProjects: true })
    expect(findNextSkipIndex(recentSteps, recentSteps.findIndex(step => step.id === 'home-open-project-click'))).toBeNull()
  })
})
