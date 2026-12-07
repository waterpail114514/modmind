import { describe, expect, it } from 'vitest'
import type { FeatureStoreEntry } from '../../shared/featureStore'
import { appearsInMyExtensions, featureInstallPlan, isLocalFeatureEntry, isOfficialCatalogEntry } from './featureInstallPlan'

const entry = (id: string, size: number, dependencies: string[] = []): FeatureStoreEntry => ({
  id, name: id, version: '1.0.0', description: '', groups: [], enabled: false, installed: false,
  available: false, state: 'not-installed', installHint: '', updateAvailable: false,
  release: { id, name: id, description: '', version: '1.0.0', apiVersion: 2, hostVersion: '1.5.0-plugintest', path: '', sha256: '', size, publishedAt: '', changelog: [], dependencies, groups: [] }
})

describe('feature catalog membership', () => {
  const local: FeatureStoreEntry = { ...entry('tool', 10), installed: true, installationSource: 'local' }

  it('keeps published features and studios visible with a local copy installed', () => {
    for (const groups of [['工具'], ['工作台']]) {
      const installed = { ...local, groups }
      expect(isOfficialCatalogEntry(installed)).toBe(true)
      expect(isLocalFeatureEntry(installed)).toBe(true)
      expect(appearsInMyExtensions(installed)).toBe(false)
      expect(appearsInMyExtensions({ ...installed, installed: false })).toBe(false)
    }
  })

  it('keeps unlisted local imports in my extensions and official withdrawals in the official tab', () => {
    const offline = { ...local, release: undefined }
    const hostEntry = { ...offline, inHostCatalog: true, hostCatalogVersion: '1.0.0' }
    expect(isOfficialCatalogEntry({ ...hostEntry, installed: false })).toBe(false)
    expect(isOfficialCatalogEntry(hostEntry)).toBe(false)
    expect(appearsInMyExtensions(hostEntry)).toBe(true)
    expect(appearsInMyExtensions({ ...hostEntry, version: '1.1.0' })).toBe(true)
    expect(isOfficialCatalogEntry(offline)).toBe(false)
    expect(appearsInMyExtensions(offline)).toBe(true)
    const withdrawn = { ...offline, installationSource: 'official' as const, withdrawn: true }
    expect(isOfficialCatalogEntry(withdrawn)).toBe(true)
    expect(appearsInMyExtensions(withdrawn)).toBe(false)
  })

  it('compares installed extensions to the published version', () => {
    for (const version of ['1.0.1', '0.9.0', '1.0.0-preview.1']) {
      const variant = { ...local, version, hostCatalogVersion: version }
      expect(appearsInMyExtensions(variant)).toBe(true)
      expect(isOfficialCatalogEntry(variant)).toBe(true)
    }
    expect(appearsInMyExtensions({ ...local, hostCatalogVersion: '0.9.0' })).toBe(false)
    expect(appearsInMyExtensions({ ...local, installationSource: 'official', version: '0.9.0' })).toBe(false)
  })
})

describe('feature installation download estimate', () => {
  it('counts shared and transitive downloads only once', () => {
    const entries = [entry('a', 10, ['shared']), entry('b', 20, ['shared']), entry('shared', 30, ['data']), entry('data', 40)]
    const plan = featureInstallPlan(entries, ['a', 'b'])
    expect(plan.bytes).toBe(100)
    expect(plan.dependencies.map(item => item.id)).toEqual(['data', 'shared'])
    expect(plan.error).toBeUndefined()
  })

  it('skips ready dependencies but counts an explicitly selected update', () => {
    const ready = { ...entry('shared', 30), available: true, installed: true, enabled: true, updateAvailable: true }
    const entries = [entry('a', 10, ['shared']), ready]
    expect(featureInstallPlan(entries, ['a']).bytes).toBe(10)
    expect(featureInstallPlan(entries, ['a', 'shared']).bytes).toBe(40)
  })

  it('reports unavailable and cyclic dependencies instead of a valid estimate', () => {
    expect(featureInstallPlan([entry('a', 10, ['missing'])], ['a']).error).toContain('missing')
    expect(featureInstallPlan([entry('a', 10, ['b']), entry('b', 20, ['a'])], ['a']).error).toContain('循环')
  })
})
