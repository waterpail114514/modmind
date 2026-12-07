import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import builtinCatalog from './codexBuiltinModels.json'
import legacyCatalog from './codexLegacyModels.json'
import { CODEX_RUNTIME_VERSION } from './runtimeTarget'
import { buildCodexModelCatalog, CODEX_MODEL_CATALOG_VERSION, prepareCodexModelCatalog, resolveCodexAutoCompactTokenLimit, THIRD_PARTY_CONTEXT_BUDGET } from './codexModelCatalog'
import { resolveModelContextBudget, STANDARD_AUTO_COMPACT_LIMIT } from './modelContextRegistry'

describe('managed Codex model metadata', () => {
  it('resolves the threshold actually used by native, registered, and overridden models', () => {
    expect(resolveCodexAutoCompactTokenLimit('codex-auto-review', {})).toBe(244800)
    expect(resolveCodexAutoCompactTokenLimit('gpt-6-sol', {})).toBe(STANDARD_AUTO_COMPACT_LIMIT)
    expect(resolveCodexAutoCompactTokenLimit('gpt-6-sol', { allowLongerContext: true })).toBe(788310)
    expect(resolveCodexAutoCompactTokenLimit('private', { contextWindow: 512000 })).toBe(STANDARD_AUTO_COMPACT_LIMIT)
    expect(resolveCodexAutoCompactTokenLimit('private', { contextWindow: 512000, allowLongerContext: true })).toBe(437760)
    expect(resolveCodexAutoCompactTokenLimit('private', { contextWindow: 512000 }, 200000)).toBe(200000)
    expect(() => resolveCodexAutoCompactTokenLimit('private', { contextWindow: 512000 }, 470000)).toThrow('90%')
  })
  it('pins the built-in catalog to the managed runtime', () => {
    expect(CODEX_MODEL_CATALOG_VERSION).toBe(CODEX_RUNTIME_VERSION)
    expect(builtinCatalog.models.some(model => model.slug === 'codex-auto-review')).toBe(true)
    expect(buildCodexModelCatalog('codex-auto-review')).toBeUndefined()
    for (const native of builtinCatalog.models) {
      const catalog = buildCodexModelCatalog(native.slug)
      if (!catalog) continue
      const { context_window, max_context_window, auto_compact_token_limit, ...metadata } = catalog.models.at(-1)!
      const { context_window: _context, max_context_window: _max, auto_compact_token_limit: _compact, ...original } = native
      expect(metadata).toEqual(original)
      expect(context_window).toBe(resolveModelContextBudget(native.slug).contextWindow)
      expect(max_context_window).toBe(context_window)
      expect(auto_compact_token_limit).toBeLessThan(context_window)
      expect(catalog.models.find(model => model.slug === 'codex-auto-review')).toEqual(builtinCatalog.models.find(model => model.slug === 'codex-auto-review'))
    }
  })

  it.each(['gpt-6.2-sol', 'gpt-6.2-astra'])('exposes scoped MCP tools eagerly for a managed workflow using %s', model => {
    const options = { contextWindow: 512000 }
    const original = buildCodexModelCatalog(model, options)!.models.at(-1)!
    const catalog = buildCodexModelCatalog(model, { ...options, directWorkflowTools: true })!
    expect(catalog.models.at(-1)).toEqual({
      ...original, tool_mode: 'direct', supports_search_tool: false, multi_agent_version: null,
      experimental_supported_tools: original.experimental_supported_tools.filter(tool => tool !== 'multi_agent_v2_in_code_mode')
    })
    expect(catalog.models.find(entry => entry.slug === 'codex-auto-review')).toEqual(builtinCatalog.models.find(entry => entry.slug === 'codex-auto-review'))
    expect(buildCodexModelCatalog(model, options)!.models.at(-1)).toMatchObject({ tool_mode: 'code_mode_only', multi_agent_version: 'v2' })
  })

  it.each(['grok-4', 'google/gemini-2.5-pro', 'deepseek-chat', 'qwen/qwen3-coder', 'nvidia/nemotron-3-ultra-550b-a55b:free', 'custom-model'])('registers the exact upstream name %s while retaining native metadata', model => {
    const catalog = buildCodexModelCatalog(model)!
    expect(buildCodexModelCatalog(model, { directWorkflowTools: true })).toEqual(catalog)
    expect(catalog.models.slice(0, -1)).toEqual(builtinCatalog.models)
    const budget = resolveModelContextBudget(model)
    expect(catalog.models.at(-1)).toMatchObject({
      slug: model, context_window: budget.contextWindow,
      auto_compact_token_limit: budget.autoCompactTokenLimit,
      supports_reasoning_summaries: false, support_verbosity: false,
      supports_parallel_tool_calls: false, apply_patch_tool_type: null
    })
  })

  it('uses the registry for large models, keeps legacy small limits and permits explicit private deployments', () => {
    expect(buildCodexModelCatalog('deepseek-v4-flash')!.models.at(-1)!.context_window).toBe(1_000_000)
    expect(buildCodexModelCatalog('gpt-4-0314')!.models.at(-1)!.context_window).toBe(8192)
    expect(buildCodexModelCatalog('custom-model')!.models.at(-1)!.context_window).toBe(THIRD_PARTY_CONTEXT_BUDGET)
    expect(buildCodexModelCatalog('private', { contextWindow: 524288 })!.models.at(-1)!.context_window).toBe(524288)
  })

  it('lets an advertised window outrank registry guesses without replacing a typed one', () => {
    expect(buildCodexModelCatalog('deepseek-chat', { declaredContextWindow: 65536 })!.models.at(-1)!.context_window).toBe(65536)
    // A typed window stays authoritative over the advertised capacity.
    expect(buildCodexModelCatalog('deepseek-chat', { contextWindow: 512000, declaredContextWindow: 65536 })!.models.at(-1)!.context_window).toBe(512000)
    // The advertised output ceiling reserves space inside the window.
    const advertised = buildCodexModelCatalog('deepseek-chat', { declaredContextWindow: 65536, declaredMaxOutputTokens: 8192 })!
    expect(advertised.models.at(-1)!.auto_compact_token_limit).toBe(54476)
  })

  it('does not apply native capabilities to arbitrary lookalike suffixes', () => {
    expect(buildCodexModelCatalog('gpt-5.4-mini-private')!.models.at(-1)!.supports_reasoning_summaries).toBe(false)
  })

  it('overrides only the selected native model, retaining internal helper entries exactly', () => {
    const catalog = buildCodexModelCatalog('gpt-5.4-mini', { contextWindow: 65536 })!
    expect(catalog.models.filter(m => m.slug === 'gpt-5.4-mini')).toHaveLength(1)
    expect(catalog.models.find(m => m.slug === 'codex-auto-review')).toEqual(builtinCatalog.models.find(m => m.slug === 'codex-auto-review'))
    expect(catalog.models.at(-1)!.context_window).toBe(65536)
  })

  it('preserves the capabilities and instructions of native dated variants', () => {
    const base = legacyCatalog.models.find(model => model.slug === 'gpt-5.4-mini')!
    const budget = resolveModelContextBudget('gpt-5.4-mini-2026-03-17')
    expect(buildCodexModelCatalog('gpt-5.4-mini-2026-03-17')!.models.at(-1)).toEqual({
      ...base, slug: 'gpt-5.4-mini-2026-03-17', display_name: 'gpt-5.4-mini-2026-03-17',
      context_window: budget.contextWindow, max_context_window: budget.contextWindow, auto_compact_token_limit: budget.autoCompactTokenLimit
    })
  })

  it('uses the refreshed and inferred budgets in actual catalog entries without renaming models', () => {
    for (const model of ['gpt-6-sol', 'gpt-7-sol']) {
      const entry = buildCodexModelCatalog(model)!.models.at(-1)!
      expect(entry).toMatchObject({ slug: model, context_window: 1050000, auto_compact_token_limit: STANDARD_AUTO_COMPACT_LIMIT })
      expect(entry.supports_reasoning_summaries).toBe(builtinCatalog.models.find(native => native.slug === model)?.supports_reasoning_summaries ?? false)
    }
    expect(buildCodexModelCatalog('gpt-7-sol')!.models.at(-1)!.description).toContain('Estimated')
    expect(buildCodexModelCatalog('gpt-6-astra', { baseUrl: 'https://api.openai.com/v1' })!.models.at(-1)).toMatchObject({ context_window: 1050000, max_context_window: 1050000 })
  })

  it.each([
    'gpt-6-sol', 'gpt-6-luna', 'claude-opus-5-5', 'anthropic/claude-sonnet-4.6',
    'gemini-2.5-pro', 'google/gemini-2.5-flash', 'grok-4',
    'grok-3', 'deepseek-chat', 'qwen3-coder',
    'qwen/qwen2.5-vl-72b-instruct', 'unknown-model'
  ])('allows image transport without guessing third-party capabilities from %s', model => {
    expect(buildCodexModelCatalog(model)!.models.at(-1)!.input_modalities).toEqual(['text', 'image'])
  })

  it('isolates model switches, skips identical writes and repairs corrupted catalogs', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-model-catalog-'))
    try {
      const first = await prepareCodexModelCatalog(home, 'deepseek-chat')
      const second = await prepareCodexModelCatalog(home, 'gemini-2.5-pro')
      expect(first.changed).toBe(true)
      expect(second.path).not.toBe(first.path)
      expect(await prepareCodexModelCatalog(home, 'deepseek-chat')).toEqual({path: first.path, changed: false})
      expect(JSON.parse(await fs.readFile(first.path!, 'utf8')).models.at(-1).slug).toBe('deepseek-chat')
      await fs.writeFile(first.path!, '{broken')
      expect((await prepareCodexModelCatalog(home, 'deepseek-chat')).changed).toBe(true)
      expect(JSON.parse(await fs.readFile(first.path!, 'utf8')).models.at(-1).slug).toBe('deepseek-chat')
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })
})
