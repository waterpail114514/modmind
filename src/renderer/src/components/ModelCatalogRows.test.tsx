import { bundledModelPolicy, setModelPolicy } from '../../../shared/modelPolicy'
import type { QuotaModelCatalog } from '../../../shared/quotaModels'
import { onboardingRouteFor } from './MokoModelPanel'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import ModelCatalogRows, { filterModelCatalog, filterWorkbenchModelCatalog, groupModelCatalog, isVisibleCatalogModel, modelCatalogCurrent, modelCatalogDefaultSelection, modelCatalogFamilies, modelCatalogFailure, modelCatalogForProvider, modelCatalogKey, modelCatalogProvider, modelCatalogProviders, modelCatalogRouteLabel, modelCatalogSelection, partitionModelCatalog, readModelRouteChoices, rememberModelRoutes } from './ModelCatalogRows'
import { quotaModelFamilyCharacter } from './QuotaModelPicker'
import ModelProviderSelect from './ModelProviderSelect'
import { quotaModelDisplayMetadata, quotaModelOptionKey } from '../../../shared/quotaModels'
import type { AiModelInfo } from '../../../shared/types'

const option = (id: string, account = 'ls', group: string | null = '25', extra: Partial<AiModelInfo> = {}): AiModelInfo => ({
  id, account, group, billing: account.startsWith('trial:') ? 'free' : 'quota', available: true, modelEvidence: 'verified',
  optionKey: quotaModelOptionKey(id, account.startsWith('trial:') ? 'free' : 'quota', account, group), ...extra
})

describe('unified model and precise line choices', () => {
  it('labels only the route using the last successful website model list', () => {
    const cached = option('gpt-6.2-sol', 'secondary', '2', { providerLabel: 'WAW', groupLabel: '分组 2', cachedCatalogUpdatedAt: '2026-11-29T03:19:27Z' })
    const fresh = option('gpt-6.2-astra', 'ls', '25', { providerLabel: 'LS' })
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: [cached, fresh], onSelect: () => undefined }))
    expect(markup.match(/>旧列表</g)).toHaveLength(1)
    expect(markup).toContain('WAW · 分组 2 · 显示上次成功的模型列表（')
    expect(markup).not.toContain('LS · 25 · 显示上次成功的模型列表')
  })
  it('shows distinct GPT descriptions for catalog entries with only an ID and preserves provider copy', () => {
    const ids = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.1-luna', 'gpt-6-astra']
    const models = ids.map(id => option(id, 'ls', '25', { name: id, description: ' ' }))
    const descriptions = models.map(model => quotaModelDisplayMetadata(model).description)
    expect(descriptions.every(text => text.trim().length > 0)).toBe(true)
    expect(new Set(descriptions).size).toBe(ids.length)
    expect(filterModelCatalog(models, '推荐', '').slice(0,2).map(model => model.id)).toEqual(ids.slice(0,2))
    for (const compact of [true,false]) {
      const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models, compact, onSelect: () => undefined }))
      for (const description of descriptions) expect(markup).toContain(description)
    }
    expect(quotaModelDisplayMetadata({ ...models[0], description: '此线路的补充说明' }).description).toBe('此线路的补充说明')
  })

  it('shortlists available workbench models with Astra first, one Gemini, and an explicitly free DeepSeek route', () => {
    const astra = option('gpt-6.2-astra'), sol = option('gpt-6.2-sol')
    const hydrogen = option('gemini-4-hydrogen'), carbon = option('gemini-4-carbon')
    const alias = option('google/gemini-4-hydrogen')
    const paid = option('deepseek-v4.1-flash'), free = option(paid.id, 'trial:one', null)
    const legacy = option('gpt-6.1-sol')
    const models = [legacy, paid, sol, carbon, alias, hydrogen, free, astra]
    expect(filterWorkbenchModelCatalog(models, '推荐', '', modelCatalogKey(legacy))).toEqual([astra, hydrogen, sol, free])
    expect(filterWorkbenchModelCatalog(models, '推荐', '', modelCatalogKey(alias))).toEqual([astra, alias, sol, free])
    // An unverified candidate is still listed: the catalog did not confirm it, which
    // is not the same as the route being absent. The alias wins the Gemini slot, so
    // the older Carbon ID is not shortlisted alongside it.
    const unverifiedAlias = { ...alias, modelEvidence: 'unknown' as const }
    expect(filterWorkbenchModelCatalog([paid, { ...hydrogen, available: false }, unverifiedAlias, carbon], '推荐', '')).toEqual([unverifiedAlias])
    expect(filterWorkbenchModelCatalog([paid, { ...free, available: false }], '推荐', '')).toEqual([])
    expect(filterWorkbenchModelCatalog(models, '全部', '')).toHaveLength(models.length)
    expect(filterWorkbenchModelCatalog(models, 'Gemini', '')).toContain(carbon)
    expect(filterWorkbenchModelCatalog(models, '推荐', '6.1-sol')).toEqual([legacy])
  })

  it('ranks Gemini 4 Carbon first and keeps the 4 family visible ahead of older models', () => {
    const models = ['gemini-2.5-pro', 'gemini-3.1-pro-preview', 'gemini-3.8-flash', 'gemini-4-hydrogen', 'gemini-4-argon', 'gemini-4-carbon', 'gemini-4-carbon-developer', 'gemini-4-neon', 'gemini-5-new'].map(id => option(id))
    const sorted = filterModelCatalog(models, 'Gemini', '')
    const { primary, additionalGemini } = partitionModelCatalog(groupModelCatalog(sorted))
    expect(primary.map(group => group.id)).toEqual(['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-hydrogen', 'gemini-5-new', 'gemini-4-neon', 'gemini-3.8-flash'])
    expect(additionalGemini.map(group => group.id)).toEqual(['gemini-4-carbon-developer', 'gemini-3.1-pro-preview', 'gemini-2.5-pro'])
    expect(quotaModelDisplayMetadata(models[5])).toMatchObject({ name: 'Gemini 4 Carbon', family: 'Gemini', recommended: true })
  })

  it('adds Gemini descriptions including prefixed IDs and preserves explicit upstream metadata', () => {
    for (const id of ['gemini-4-carbon', 'google/gemini-4-argon', 'gemini-3.5-flash', 'gemini-2.5-flash-lite-preview-09-2025', 'gemini-3-pro-image', 'gemini-3.8-flash-tts']) {
      expect(quotaModelDisplayMetadata(option(id, 'ls', '25', { description: ' ' }))).toMatchObject({ id, family: 'Gemini', description: expect.stringMatching(/\S/) })
    }
    expect(quotaModelDisplayMetadata(option('gemini-4-carbon', 'ls', '25', { description: '上游补充说明', name: 'Carbon 定制名称' }))).toMatchObject({ description: '上游补充说明', name: 'Carbon 定制名称' })
    expect(quotaModelDisplayMetadata(option('gemini-3-pro-image')).description).toContain('图像生成')
    expect(quotaModelDisplayMetadata(option('gemini-3.8-flash-tts')).description).toContain('语音合成')
    expect(quotaModelDisplayMetadata(option('gemini-3.1-pro-high')).description).toContain('长文推理')
    expect(quotaModelDisplayMetadata(option('gemini-4-carbon-high')).description).toContain('高思考强度版本')
    expect(quotaModelDisplayMetadata(option('google/gemini-4-neon-high'))).toMatchObject({ name: 'Gemini 4 Neon High', description: expect.stringContaining('多步开发') })
    expect(quotaModelDisplayMetadata(option('gemini-4-carbon', 'ls', '25', { name: 'gemini-4-carbon' })).name).toBe('Gemini 4 Carbon')
  })

  it('folds repeated Gemini 4 thinking variants while retaining exact IDs and all base models', () => {
    const ids = ['gemini-4-carbon', 'gemini-4-carbon-high', 'gemini-4-carbon-low', 'gemini-4-carbon-medium', 'gemini-4-argon', 'gemini-4-argon-high', 'gemini-4-hydrogen', 'gemini-4-hydrogen-xhigh']
    const models = ids.map(id => option(id))
    const groups = groupModelCatalog(filterModelCatalog(models, 'Gemini', ''))
    const result = partitionModelCatalog(groups)
    expect(result.primary.map(group => group.id)).toEqual(['gemini-4-carbon', 'gemini-4-argon', 'gemini-4-hydrogen'])
    expect(new Set([...result.primary, ...result.additionalGemini].map(group => group.id))).toEqual(new Set(ids))
    expect(result.additionalGemini.slice(0, 3).map(group => group.id)).toEqual(['gemini-4-carbon-high', 'gemini-4-carbon-medium', 'gemini-4-carbon-low'])
    expect(partitionModelCatalog(groups, modelCatalogKey(models[1])).primary.map(group => group.id)).toContain('gemini-4-carbon-high')
    expect(filterModelCatalog(models, 'Gemini', 'carbon-high').map(model => model.id)).toEqual(['gemini-4-carbon-high'])
  })

  it('folds older Gemini models without losing paid and free routes, and promotes selected, failing or searched models', () => {
    const older = option('gemini-3.1-pro-preview')
    const failed = option('gemini-2.5-pro')
    const models = [option('gemini-4-carbon'), older, option(older.id, 'secondary', 'other'), option(older.id, 'trial:one', null), failed, option('gemini-3.6-flash')]
    const groups = groupModelCatalog(models)
    const result = partitionModelCatalog(groups)
    expect(result.primary.map(group => group.id)).toEqual(['gemini-4-carbon'])
    expect(result.additionalGemini[0].routes).toHaveLength(3)
    const pinned = partitionModelCatalog(groups, modelCatalogKey(older), '', failed.id)
    expect(pinned.primary.map(group => group.id)).toEqual(['gemini-4-carbon', older.id, failed.id])
    expect(pinned.additionalGemini.map(group => group.id)).toEqual(['gemini-3.6-flash'])
    expect(partitionModelCatalog(groups, undefined, 'gemini').additionalGemini).toEqual([])
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models, onSelect: () => undefined }))
    expect(markup).toContain('更多 Gemini 模型')
    expect(markup).not.toContain('<sup')
    expect(markup).not.toContain('可免费')
    expect(markup.indexOf('data-model-id="gemini-4-carbon"')).toBeLessThan(markup.indexOf('<details class="model-catalog-more">'))
  })

  it('folds undescribed GPT variants while preserving every supplier and free route', () => {
    const models = [option('gpt-6.1-sol'), option('gpt-4o'), option('gpt-4o', 'secondary', 'other'), option('gpt-4o', 'trial:one', null), option('gpt-unlisted-variant'), option('future-model')]
    const result = partitionModelCatalog(groupModelCatalog(models))
    expect(result.primary.map(group => group.id)).toEqual(['gpt-6.1-sol', 'future-model'])
    expect(result.additionalGpt.map(group => group.id)).toEqual(['gpt-4o', 'gpt-unlisted-variant'])
    expect(result.additionalGpt[0].routes).toHaveLength(3)
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models, onSelect: () => undefined }))
    expect(markup).toContain('<details class="model-catalog-more"><summary>')
    expect(markup).toContain('更多 GPT 模型')
  })

  it('keeps selected or failing supplementary models outside the collapsed section', () => {
    const selected = option('gpt-4o'), failed = option('gpt-unlisted-variant')
    const result = partitionModelCatalog(groupModelCatalog([selected, failed, option('gpt-4o-mini')]), modelCatalogKey(selected), '', failed.id)
    expect(result.primary.map(group => group.id)).toEqual(['gpt-4o', 'gpt-unlisted-variant'])
    expect(result.additionalGpt.map(group => group.id)).toEqual(['gpt-4o-mini'])
  })

  it('searches supplementary models directly and honors upstream descriptions and recommendations', () => {
    const groups = groupModelCatalog([option('gpt-4o'), option('gpt-unlisted-variant'), option('gpt-new', 'ls', '25', { description: '上游模型说明' }), option('gpt-recommended', 'ls', '25', { recommended: true })])
    expect(partitionModelCatalog(groups).primary.map(group => group.id)).toEqual(['gpt-new', 'gpt-recommended'])
    expect(partitionModelCatalog(groups, undefined, 'gpt').additionalGpt).toEqual([])
    expect(partitionModelCatalog(groups, undefined, 'gpt').primary).toEqual(groups)
  })

  it('orders curated Claude models, folds undescribed Claude variants, and avoids empty Claude lists', () => {
    const curatedIds = ['claude-fable-5-1', 'claude-sonnet-5', 'claude-opus-5', 'claude-haiku-5-5', 'claude-fable-5-2', 'claude-sonnet-5-5', 'claude-opus-5-5']
    const curatedModels = curatedIds.map(id => option(id, 'ls', '38', { name: id, description: ' ' }))
    const sorted = filterModelCatalog(curatedModels, 'Claude', '')
    expect(sorted.map(model => model.id)).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5-1'])
    expect(sorted.map(model => quotaModelDisplayMetadata(model).name)).toEqual(['Claude Opus 5.5', 'Claude Sonnet 5.5', 'Claude Fable 5.2', 'Claude Haiku 5.5', 'Claude Opus 5', 'Claude Sonnet 5', 'Claude Fable 5.1'])
    expect(new Set(sorted.map(model => quotaModelDisplayMetadata(model).description)).size).toBe(curatedIds.length)
    expect(quotaModelDisplayMetadata({ ...sorted[0], description: '线路自定义说明' }).description).toBe('线路自定义说明')

    const oldMultiRoute = [option('claude-opus-4-8', 'ls', '38'), option('claude-opus-4-8', 'secondary', '6')]
    const dated = option('claude-3-7-sonnet-20250219', 'ls', '100056')
    const mixed = [sorted[0], ...oldMultiRoute, dated]
    const partitioned = partitionModelCatalog(groupModelCatalog(mixed))
    expect(partitioned.primary.map(group => group.id)).toEqual(['claude-opus-5-5'])
    expect(partitioned.additionalClaude.map(group => group.id)).toEqual(['claude-opus-4-8', 'claude-3-7-sonnet-20250219'])
    expect(partitioned.additionalClaude[0].routes).toHaveLength(2)
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: mixed, onSelect: () => undefined }))
    expect(markup).toContain('更多 Claude 模型')
    expect(markup.indexOf('data-model-id="claude-opus-5-5"')).toBeLessThan(markup.indexOf('<details class="model-catalog-more">'))

    const pinned = partitionModelCatalog(groupModelCatalog(mixed), modelCatalogKey(oldMultiRoute[0]), '', dated.id)
    expect(pinned.primary.map(group => group.id)).toEqual(['claude-opus-5-5', 'claude-opus-4-8', 'claude-3-7-sonnet-20250219'])
    expect(pinned.additionalClaude).toEqual([])
    expect(partitionModelCatalog(groupModelCatalog(mixed), undefined, 'opus').additionalClaude).toEqual([])

    const undescribedOnly = groupModelCatalog([option('claude-unlisted-a', 'ls', '38'), option('claude-unlisted-b', 'ls', '38')])
    expect(partitionModelCatalog(undescribedOnly).primary.map(group => group.id)).toEqual(['claude-unlisted-a', 'claude-unlisted-b'])
    expect(partitionModelCatalog(undescribedOnly).additionalClaude).toEqual([])
  })

  it('merges the same model across suppliers without losing any exact route', () => {
    const models = [option('claude-future-model'), option('claude-future-model', 'ls', '74'), option('claude-future-model', 'trial:one', null), option('claude-future-model', 'secondary', 'other')]
    const grouped = groupModelCatalog(models)
    expect(grouped).toHaveLength(1)
    expect(grouped[0].routes).toHaveLength(4)
    expect(new Set(grouped.flatMap(group => group.routes.map(modelCatalogKey))).size).toBe(4)
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models, onSelect: () => undefined }))
    expect(markup.match(/data-model-id=/g)).toHaveLength(1)
    expect(markup).toContain('选择 claude-future-model 的线路')
    expect(markup).not.toContain('<sup')
    expect(markup).not.toContain('可免费')
    expect(modelCatalogForProvider(models, 'ls')).toEqual(models.slice(0, 2))
    expect(filterModelCatalog(models, '全部', 'trial:one')).toEqual(models)
  })

  it('keeps the selected free route, its paid alternatives and a working line chooser in one row', () => {
    const paid = option('glm-5.3', 'secondary', 'GLM', { providerLabel: '供应商2', groupLabel: 'GLM线路' })
    const free = option('glm-5.3', 'trial:one', null, { providerLabel: '免费套餐' })
    const key = modelCatalogKey(free)
    const group = groupModelCatalog([paid, free], key)[0]
    expect(group.preferred).toBe(free)
    expect(modelCatalogSelection(free)).toEqual({ account: 'trial:one', billing: 'free' })
    expect(modelCatalogSelection({ ...free, group: 'stale-paid-group' })).not.toHaveProperty('group')
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: [paid, free], currentKey: key, onSelect: () => undefined }))
    expect(markup).not.toContain('quota-free-mark')
    expect(markup).not.toContain('<sup')
    expect(markup).toContain('选择 GLM 5.3 的线路')
    expect(markup).toContain('免费套餐')
    expect(markup).not.toContain('额度')
    expect(markup).not.toContain('可免费')
  })

  it('keeps both paid suppliers distinct when upstream group IDs are identical', () => {
    const ls = option('gpt-6.1-sol', 'ls', 'shared-group', { providerLabel: 'LS', groupLabel: '标准组' })
    const secondary = option('gpt-6.1-sol', 'secondary', 'shared-group', { providerLabel: '供应商 2', groupLabel: '标准组' })
    const free = option('gpt-6.1-sol', 'trial:one', null, { providerLabel: '免费套餐' })
    const selected = modelCatalogKey(secondary)
    const group = groupModelCatalog([ls, secondary, free], selected)[0]
    expect(group.routes.map(modelCatalogKey)).toHaveLength(3)
    expect(new Set(group.routes.map(modelCatalogKey)).size).toBe(3)
    expect(group.preferred).toBe(secondary)
    expect(modelCatalogSelection(group.preferred)).toEqual({ account: 'secondary', group: 'shared-group', billing: 'quota' })
    expect(modelCatalogCurrent(group.routes, 'gpt-6.1-sol', 'ls', 'shared-group')).toBe(ls)
    expect(filterModelCatalog(group.routes, '全部', 'LS', selected)).toEqual(group.routes)
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: group.routes, currentKey: selected, onSelect: () => undefined }))
    expect(markup.match(/data-model-id=/g)).toHaveLength(1)
    expect(markup).toContain('供应商 2 · 标准组')
    expect(markup).not.toContain('<sup')
    expect(markup).not.toContain('可免费')
    expect(markup).not.toContain('model-provider-picker')
  })

  it('never advertises a broken free route as a usable free alternative', () => {
    const paid = option('glm-5.3', 'secondary', 'GLM')
    const free = option('glm-5.3', 'trial:one', null, { available: false })
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: [paid, free], onSelect: () => undefined }))
    expect(markup).not.toContain('model-catalog-free')
    expect(groupModelCatalog([paid, free])[0].routes).toHaveLength(2)
  })

  it('prefers the selected exact group and keeps each model selection precise', () => {
    const standard = option('future-model', 'ls', '25', { groupLabel: '标准组', providerLabel: 'LS' })
    const stable = option('future-model', 'ls', '74', { groupLabel: '稳定组', providerLabel: 'LS', routeCurrent: true })
    expect(groupModelCatalog([standard, stable], modelCatalogKey(standard))[0].preferred).toBe(standard)
    expect(groupModelCatalog([standard, stable])[0].preferred).toBe(stable)
    expect(modelCatalogSelection(stable)).toEqual({ account: 'ls', billing: 'quota', group: '74' })
    expect(modelCatalogRouteLabel(stable)).toBe('LS · 稳定组')
    expect(modelCatalogSelection(stable)).not.toHaveProperty('allowModelChange')
  })

  it('keeps another model on its own prepared route when the active model changes groups or suppliers', () => {
    const standard = option('current', 'ls', '25', { routeCurrent: true })
    const switched = option('current', 'secondary', 'other')
    const nextStandard = option('next', 'ls', '25', { routeCurrent: true })
    const nextSwitched = option('next', 'secondary', 'other')
    const models = [standard, switched, nextStandard, nextSwitched]
    const choices = rememberModelRoutes({}, groupModelCatalog(models, modelCatalogKey(standard)))
    const updated = models.map(model => ({ ...model, routeCurrent: model.account === 'secondary' }))
    const groups = groupModelCatalog(updated, modelCatalogKey(switched), choices)
    expect(groups.find(group => group.id === 'current')?.preferred.account).toBe('secondary')
    expect(groups.find(group => group.id === 'next')?.preferred.account).toBe('ls')
    const remembered = rememberModelRoutes(choices, groups)
    expect(remembered.next).toBe(modelCatalogKey(nextStandard))
    expect(remembered.current).toBe(modelCatalogKey(switched))
  })

  it('keeps a locally chosen free route until activation and only then prefers the confirmed current route', () => {
    const paid = option('next'), free = option('next', 'trial:one', null)
    const choices = { next: modelCatalogKey(free) }
    expect(groupModelCatalog([paid, free], undefined, choices)[0].preferred).toBe(free)
    expect(modelCatalogSelection(groupModelCatalog([paid, free], undefined, choices)[0].preferred)).toEqual({ account: 'trial:one', billing: 'free' })
    expect(groupModelCatalog([paid, free], modelCatalogKey(paid), choices)[0].preferred).toBe(paid)
  })

  it('preserves an unavailable prepared route for an explicit new choice instead of silently changing billing', () => {
    const paid = option('next'), free = option('next', 'trial:one', null, { available: false })
    const group = groupModelCatalog([paid, free], undefined, { next: modelCatalogKey(free) })[0]
    expect(group.preferred).toBe(free)
    expect(modelCatalogDefaultSelection(group)).toBeUndefined()
  })

  it('bounds and validates local route preferences while preserving choices hidden by a filter', () => {
    expect(readModelRouteChoices('invalid')).toEqual({})
    expect(readModelRouteChoices('["invalid"]')).toEqual({})
    expect(readModelRouteChoices('{"valid":"route","bad":false}')).toEqual({ valid: 'route' })
    const saved = readModelRouteChoices(JSON.stringify(Object.fromEntries(Array.from({ length: 1100 }, (_, i) => ['model-' + i, 'route-' + i]))))
    expect(Object.keys(saved)).toHaveLength(1024)
    const next = rememberModelRoutes(saved, groupModelCatalog([option('visible')]))
    expect(Object.keys(next)).toHaveLength(1024)
    expect(next['model-1099']).toBe('route-1099')
    expect(rememberModelRoutes(next, groupModelCatalog([option('visible')], undefined, next))).toBe(next)
  })

  it('offers an unverified group as a selectable candidate and prefers a verified route once it appears', () => {
    const models = [option('claude-future-model', 'ls', '74', { modelEvidence: 'unknown' }), option('claude-future-model', 'ls', 'other', { modelEvidence: 'unknown' })]
    // Unverified means unconfirmed, not unavailable: the group is selectable and is
    // marked instead of being dropped from the list.
    expect(modelCatalogDefaultSelection(groupModelCatalog(models)[0])).toBe(models[0])
    expect(modelCatalogForProvider(models, 'ls')).toEqual(models)
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models, onSelect: () => undefined }))
    expect(markup).toContain('待验证')
    expect(markup).not.toContain('disabled=""')
    const verified = option('claude-future-model', 'ls', '25')
    expect(modelCatalogDefaultSelection(groupModelCatalog([...models, verified])[0])).toBe(verified)
  })

  it('keeps connected empty suppliers visible and scopes hundreds without adding model placeholders', () => {
    const models = [option('known', 'ls', '25')]
    const connections = [{ account: 'ls', label: 'LS', kind: 'paid' as const }, ...Array.from({ length: 255 }, (_, index) => ({ account: `trial:${index}`, label: `免费套餐 ${index}`, kind: 'free' as const }))]
    const providers = modelCatalogProviders(models, connections)
    expect(providers).toHaveLength(256)
    expect(modelCatalogProvider(models, 'ls', 'trial:254', providers)).toBe('trial:254')
    expect(modelCatalogForProvider(models, 'trial:254')).toEqual([])
    expect(modelCatalogProvider(models, 'retired', undefined, providers)).toBe('ls')
    expect(modelCatalogProviders(models, [])).toEqual([])
    expect(modelCatalogProvider(models, 'ls', undefined, [])).toBeUndefined()
    expect(modelCatalogProviders(models, connections).filter(provider => provider.billing === 'free')).toHaveLength(255)
    const single = renderToStaticMarkup(createElement(ModelProviderSelect, { providers: providers.slice(0, 1), value: 'ls', onChange: () => undefined }))
    expect(single).not.toContain('button')
    expect(single).toContain('LS')
  })

  it('shows short business errors without Electron transport wrappers', () => {
    expect(modelCatalogFailure(new Error("Error invoking remote method 'device:selectModel': Error: 已切换线路，但本组不支持所选模型"))).toBe('这条线路暂不支持这个模型，请选择其他模型。')
    expect(modelCatalogFailure(new Error("Error invoking remote method 'device:selectModel': Error: 请在官网切换付费供应商后重新同步"))).toBe('请在官网切换付费供应商后重新同步')
  })

  it('honors a saved group pin without treating another active group as the same selection', () => {
    const pinned = option('future-model', 'ls', '25', { routeCurrent: false })
    const actual = option('future-model', 'ls', '74', { routeCurrent: true })
    expect(modelCatalogCurrent([pinned, actual], 'future-model', 'ls', '25')).toBe(pinned)
    expect(modelCatalogCurrent([pinned, actual], 'future-model', 'ls', 'missing')).toBeUndefined()
    expect(modelCatalogCurrent([pinned, actual], 'future-model', 'ls')).toBe(actual)
    expect(modelCatalogCurrent([pinned, actual], 'future-model', 'secondary', '25')).toBeUndefined()
  })

  it('finds a route by label without hiding other routes for the same model', () => {
    const standard = option('claude-future-model', 'ls', '25', { groupLabel: '标准组' })
    const stable = option('claude-future-model', 'ls', '74', { groupLabel: '稳定组' })
    expect(filterModelCatalog([standard, stable], '全部', '稳定组')).toEqual([standard, stable])
  })

  it('hides models categorized as 其他 from families, lists, and search while preserving custom connections', () => {
    const otherModels = [option('new-chat'), option('future-model'), option('explicit-other', 'ls', '25', { family: '其他' })]
    const known = option('gpt-6.1-sol')
    const customConnection: AiModelInfo = { id: 'my-local-model', codexProfileId: 'profile-1', providerLabel: '本地连接' }
    const customProvider: AiModelInfo = { id: 'ollama-llama' }
    expect(otherModels.every(model => !isVisibleCatalogModel(model))).toBe(true)
    expect(isVisibleCatalogModel(known)).toBe(true)
    expect(isVisibleCatalogModel(customConnection)).toBe(true)
    expect(isVisibleCatalogModel(customProvider)).toBe(true)
    expect(modelCatalogFamilies(otherModels)).toEqual(['推荐', '全部'])
    expect(modelCatalogFamilies([...otherModels, known])).toEqual(['推荐', 'GPT', '全部'])
    expect(filterModelCatalog(otherModels, '推荐', '')).toEqual([])
    expect(filterModelCatalog(otherModels, '全部', '')).toEqual([])
    expect(filterModelCatalog(otherModels, '其他', '')).toEqual([])
    expect(filterModelCatalog(otherModels, '全部', 'future')).toEqual([])
    expect(filterWorkbenchModelCatalog([...otherModels, known], '全部', '')).toEqual([known])
    expect(filterModelCatalog([customConnection, customProvider], '全部', '')).toEqual([customProvider, customConnection])
    const markup = renderToStaticMarkup(createElement(ModelCatalogRows, { models: [...otherModels, known], onSelect: () => undefined }))
    expect(markup).toContain('data-model-id="gpt-6.1-sol"')
    expect(markup).not.toContain('data-model-id="new-chat"')
    expect(markup).not.toContain('data-model-id="future-model"')
    expect(markup).not.toContain('data-model-id="explicit-other"')
  })

  it('retains bounded upstream display metadata instead of requiring a bundled model ID', () => {
    const model = option('vendor/custom-chat', 'ls', '25', { name: 'New upstream model', family: 'Custom', description: 'Provider description', recommended: true })
    expect(quotaModelDisplayMetadata(model)).toMatchObject({ name: 'New upstream model', family: 'Custom', recommended: true })
    expect(modelCatalogFamilies([model])).toContain('Custom')
    expect(filterModelCatalog([model], 'GPT', 'new upstream')).toEqual([model])
  })

  it('classifies, orders, and maps character art for Claude and MiniMax model families', () => {
    const models = [
      option('gpt-6.2-sol'),
      option('claude-sonnet-4'),
      option('anthropic/claude-opus-4.6'),
      option('MiniMax-M2.7'),
      option('MiniMaxAI/MiniMax-M3'),
      option('minimax/minimax-m3'),
      option('qwen3.8-flash')
    ]
    expect(quotaModelDisplayMetadata(models[1]).family).toBe('Claude')
    expect(quotaModelDisplayMetadata(models[2]).family).toBe('Claude')
    expect(quotaModelDisplayMetadata(models[3]).family).toBe('MiniMax')
    expect(quotaModelDisplayMetadata(models[4]).family).toBe('MiniMax')
    expect(quotaModelDisplayMetadata(models[5]).family).toBe('MiniMax')
    expect(modelCatalogFamilies(models)).toEqual(['推荐', 'GPT', 'Claude', 'Qwen', 'MiniMax', '全部'])
    expect(filterModelCatalog(models, 'Claude', '').map(model => model.id)).toEqual(['claude-sonnet-4', 'anthropic/claude-opus-4.6'])
    expect(filterModelCatalog(models, 'MiniMax', '').map(model => model.id)).toEqual(['MiniMaxAI/MiniMax-M3', 'minimax/minimax-m3', 'MiniMax-M2.7'])
    expect(quotaModelFamilyCharacter('Claude')).toContain('claude.webp')
    expect(quotaModelFamilyCharacter('MiniMax')).toContain('minimax.webp')
    expect(quotaModelFamilyCharacter('Minimax')).toBe(quotaModelFamilyCharacter('MiniMax'))
  })
})

it('updates existing recommendation rows and onboarding choices when replacement IDs arrive from the website', () => {
  const paid = option('gpt-policy-test'), free = option('deepseek-policy-test', 'trial:test')
  const catalog = { models: [paid, free] } as QuotaModelCatalog
  const policy = structuredClone(bundledModelPolicy)
  policy.recommendations = [{ ids: [paid.id] }, { ids: [free.id], billing: 'free' }]
  policy.onboarding.deepseek = { name: 'New card', models: [free.id] }
  try {
    setModelPolicy(policy)
    expect(filterWorkbenchModelCatalog(catalog.models, '推荐', '')).toEqual(catalog.models)
    expect(onboardingRouteFor(catalog, 'deepseek')?.id).toBe(free.id)
    setModelPolicy(bundledModelPolicy)
    expect(filterWorkbenchModelCatalog(catalog.models, '推荐', '')).toEqual([])
    expect(onboardingRouteFor(catalog, 'deepseek')).toBeUndefined()
  } finally { setModelPolicy(bundledModelPolicy) }
})
