import { modelPolicy, type ManagedModelLevel } from '../shared/modelPolicy'
import { isReasoningEffort } from '../shared/modelReasoning'
import type { AiModelSelection } from '../shared/aiSelection'
import type { QuotaModelCatalog, QuotaModelOption } from '../shared/quotaModels'
import { DEFAULT_SPECIALIST_LEVEL, managedModelId, managedRouteRank, SPECIALIST_LEVELS, workbenchTierAllowsModel, type SpecialistLevel, type WorkbenchTier } from '../shared/smartWorkflow'
import type { WorkbenchFeatures } from '../shared/workbenchFeatures'
import type { CreationState } from '../shared/creationFeedback'

export function allowedWorkflowSkills(names: readonly string[], features?: WorkbenchFeatures) {
  return names.filter(name => !(features && (
    name === 'modmind-blockbench-modeling' && !features.modeling ||
    name === 'modmind-image-assets' && !features.imageGeneration ||
    name === 'headless-minecraft-testing' && !features.headlessTesting)))
}

/** A coordinator can inspect a model in the editor. Creating a candidate or writing
 * a model belongs to its author, so the published bytes go through the review gate. */
export function needsModelAuthor(action: string, input: Record<string, unknown>): boolean {
  if (/^asset_(?:compile|preview|apply)_(?:intent|refinement|advanced|reference)$/.test(action) || action === 'blockbench_restore_history') return true
  if (action === 'apply_edits') return Array.isArray(input.edits) && input.edits.some(edit => /\.bbmodel$/i.test(String(edit?.path ?? '')))
  if (action !== 'blockbench_actions' || !Array.isArray(input.actions)) return false
  return input.actions.some(item => item?.type !== 'load-source-document' &&
    !(item?.type === 'run-command' && ['frame-all', 'toggle-grid', 'toggle-animate', 'mode-edit', 'mode-paint', 'mode-animate', 'open-project'].includes(item.command)))
}

/** A standalone editable draft can be a specialist's requested output. */
export function requestsEditableDraft(request: string): boolean {
  const draft = '(?:第一版|初版|首版|初稿|草稿|雏形|first draft|editable draft|rough draft)'
  const stop = new RegExp('(?:只(?:要|需|交|做)|仅(?:需|交|做|要)?)\\s*(?:一(?:个|份|版))?[^。！？\\n]{0,20}' + draft + '|' +
    draft + '\\s*(?:即(?:可|止)|就(?:好|行|够了)|为止|only|is enough)|(?:only|just)\\b[^.!?\\n]{0,22}' + draft, 'i')
  if (!stop.test(request)) return false
  // Additional model-specific work needs the specialist's own acceptance.
  const rejectDraft = /(?:不要|不接受|不能|不止|不只|而非)\s*(?:只|仅)?(?:交|做|给|出|要)?(?:首版|初版|初稿|草稿|第一版)|not (?:just |only )?(?:an? )?(?:editable |first )?draft/i
  const furtherModelWork = /(?:然后|之后|接着|继续|还要|再)(?:做|交付|制作)?[^。！？\n]{0,12}(?:精修|上色|绑定|动画|贴图|打磨|成品)|(?:必须|还要|还需|同时|另外|并|再|逐一|逐个|附上|提供|给我|导出|提交|检查|核对|验证).{0,10}(?:截图|三视图|逐视角|正面.{0,4}侧面|纹理文件|动画文件)|(?:and then|followed by|also (?:provide|export)).{0,25}(?:polish|finish|texture|animation|screenshots?)/i
  return !rejectDraft.test(request) && !furtherModelWork.test(request)
}

/** Attachment contents are evidence for the worker. Only the user's words and presence of an image affect routing. */
export function workflowRequestText(input: string): string {
  const marker = '\n\nUSER ATTACHMENTS\n'
  const end = input.indexOf(marker)
  if (end < 0) return input
  const hasImage = /^- [^\n]+ \(image, [^\n]+\)$/m.test(input.slice(end + marker.length))
  return input.slice(0, end) + (hasImage ? '\n附参考图' : '')
}

function isWorkflowDiscussion(request: string): boolean {
  if (/仅讨论|只(?:讨论|解释|问问)|先别(?:做|改)|discussion only/i.test(request)) return true
  const asks = /^(?:请问|什么是|如何理解|解释一下|what is |explain )|(?:怎么做|如何处理|有什么区别|是什么意思)[？?\s]*$/i.test(request.replace(/\n附参考图$/, '').trim())
  return asks && !/(?:帮我|请你|顺便|please).{0,10}(?:做|制作|修改|实现|建模|核对|build|create|check)/i.test(request)
}

export function planWorkbenchTurn(request: string) {
  const small = !isWorkflowDiscussion(request) && /配方|recipe/i.test(request) &&
    /产量|数量|count|个数|产出|输出.{0,5}\d/i.test(request) && request.length < 500 &&
    !/新建|新增|并且|同时|另外|多人|迁移|create|also/i.test(request)
  const concurrency = /跨玩家|多人.{0,12}(同步|共享|一致|竞争)|服务端并发|race condition|cross.player|multiplayer.{0,15}sync/i.test(request)
  return { small, concurrency }
}

function managedCandidates(catalog: QuotaModelCatalog, tier: WorkbenchTier) {
  return catalog.models.filter(model => model.available && model.modelEvidence === 'verified' && workbenchTierAllowsModel(tier, model, catalog.routes))
}

function pickManagedModel(choices: QuotaModelOption[], profile: ManagedModelLevel) {
  for (const id of profile.models) {
    let fallback: { selection: AiModelSelection; group: string | null; current: boolean } | undefined
    for (const model of choices) {
      const pid = managedModelId(model.id)
      const suffix = id.startsWith('gemini-') && pid.startsWith(id + '-') ? pid.slice(id.length + 1) : undefined
      const variantEffort = isReasoningEffort(suffix) ? suffix : undefined
      if (!model.account || (pid !== id && !variantEffort)) continue
      const reasoning = model.reasoning
      if (reasoning?.source === 'provider' && reasoning.supported === false) continue
      const advertised = reasoning?.source === 'provider' ? reasoning.efforts : []
      if (variantEffort && advertised.length && !advertised.includes(variantEffort)) continue
      const supported = variantEffort ? [variantEffort] : advertised
      const preferred = profile.preferAdvertisedXhigh && supported.includes('xhigh') ? 'xhigh' : profile.effort
      const effort = !supported.length || supported.includes(preferred) ? preferred : profile.fallbackEffort
      if (!effort || (supported.length && !supported.includes(effort))) continue
      const selection: AiModelSelection = { model: model.id, account: model.account, billing: 'quota', reasoningLevel: effort, ...(model.group ? { group: model.group } : {}) }
      const candidate = { selection, group: model.group ?? null, current: model.routeCurrent === true }
      if (effort === (profile.preferAdvertisedXhigh ? 'xhigh' : profile.effort)) return candidate
      fallback ??= candidate
    }
    if (fallback) return fallback
  }
}

export function managedWorkbenchSelection(catalog: QuotaModelCatalog, tier: WorkbenchTier, plan: ReturnType<typeof planWorkbenchTurn>, runningRoute?: AiModelSelection, level?: SpecialistLevel, surface: 'workspace' | 'inspiration' = 'workspace') {
  if (!catalog.connected || catalog.recoveryRequired || catalog.billing === 'custom' || runningRoute?.billing === 'free') return
  const defaultLevel = tier === 'quick' ? 2 : DEFAULT_SPECIALIST_LEVEL
  const selectedLevel = level ?? (surface === 'inspiration' ? 2
    : plan.concurrency ? 5 : plan.small ? 1 : defaultLevel)
  const levels = !level && surface === 'workspace' && plan.concurrency ? [5, 4, 3] as const : [selectedLevel]
  const choices = managedCandidates(catalog, tier)
  const current = choices.filter(m => m.routeCurrent === true && (!runningRoute || (m.account === runningRoute.account && (m.group ?? undefined) === runningRoute.group)))
  const alternatives = runningRoute || catalog.stale || !catalog.canSwitch ? [] : choices.filter(m => m.routeCurrent === false && m.group)
  const preferCurrent = tier === 'gemini' || modelPolicy().managedRoutes[tier].preferCurrent
  const ranked = preferCurrent ? alternatives : [...current, ...alternatives]
  if (tier !== 'gemini') ranked.sort((a, b) => managedRouteRank(tier, a) - managedRouteRank(tier, b))
  const profiles = modelPolicy().levels[tier]
  for (const candidate of levels) {
    const profile = profiles[candidate - 1]
    const route = (preferCurrent ? pickManagedModel(current, profile) : undefined) ?? pickManagedModel(ranked, profile)
    if (route) return { ...route, level: candidate }
  }
}

export function managedSpecialistLevels(catalog: QuotaModelCatalog, tier: WorkbenchTier, route: AiModelSelection): Partial<Record<SpecialistLevel, AiModelSelection>> {
  const choices = managedCandidates(catalog, tier).filter(model => model.account === route.account && (model.group ?? undefined) === route.group)
  const result: Partial<Record<SpecialistLevel, AiModelSelection>> = {}
  for (const level of SPECIALIST_LEVELS) {
    const pick = pickManagedModel(choices, modelPolicy().levels[tier][level - 1])
    if (pick) result[level] = pick.selection
  }
  return result
}

export function repeatedSemanticFailure(state: CreationState, ids: unknown, startedAt: string) {
  if (!Array.isArray(ids) || ids.length !== 2 || ids[0] === ids[1]) return false
  const [a,b] = ids.map(id => state.checks.find(check => check.id === id && !check.passed && check.stage === 'interaction' && check.createdAt >= startedAt))
  if (!a || !b || a.detail !== b.detail) return false
  const sources = [a,b].map(check => state.builds.find(build => build.id === check.buildId)?.sourceHash)
  return Boolean(sources[0] && sources[1] && sources[0] !== sources[1])
}

export function isModpackInstallRequest(request: string): boolean {
  return !isWorkflowDiscussion(request) && /(?:分发|安装)清单|模组|modpack|\bmods?\b/i.test(request)
    && /(?:帮忙|帮我)?落地|安装|补齐|加装|补装|解决冲突|\binstall\b/i.test(request)
    && !/只(?:查|看|列|调研|验证)|(?:不要|不用|先别)(?:自动)?安装/i.test(request)
}

export function continuesModpackInstall(request: string): boolean {
  if (/只(?:讨论|解释|问问)|(?:不要|先别|不用)(?:继续)?(?:装|安装|落地)/i.test(request)) return false
  return /^(?:继续(?:吧|做)?|接着做|继续落地|继续安装)[。！!\s]*$/i.test(request.trim())
    || /(?:让你|要你|我说的是).{0,12}(?:落地|安装|补齐)/i.test(request)
}

export const MODPACK_INSTALL_GUIDANCE = '整合包清单由主代理使用当前项目的托管工具落地。先用项目知识 search 按标题找条目，再以返回的 ID 用 get 取得全文；逐项对照现有锁和目标版本。调查若依赖清单，把相关条目原文随工单交给专员。按依赖分批预览与安装，精确目录预览只传 plan: {catalogPlanId} 应用，回读锁与文件确认每批结果，继续处理剩余项。收到调查报告后按证据补查或派工，安装工具仍由主代理调用。先完成清单中的安装和冲突处理，再做整包客户端或服务端验收。有真实阻塞项就指出项名和具体原因，继续其他获准项。'

export const SMART_WORKFLOW_GUIDANCE = [
  '你负责理解用户需求和决定分工。先遵循用户指定的工作方式，再判断哪些交付项可以独立完成和验收。',
  '两个互不依赖的实质交付项就达到日常委派门槛。只要可以各自实施并验证，先派出其中一项，主代理同时做另一项。例如分别调整一组配方的产量与另一组的材料规则，或修改玩法代码并制作独立资源。更多独立工作按依赖和可验收的阶段分批交付。',
  '单个小改、同一规则批量改值、一次导入成品数据，直接完成并回读。只有一项交付时，若它必须独立使用专门的编辑器、整理大量证据或做多步验证，也可以直接派一名专员。',
  '用 modmind_workflow_delegate 的 start 派一个工单，有多个独立工单时用 batch。工单写明目标、交付路径和验收条件，只要草稿时明确传 fileMode=draft。专员可在项目内查资料，读范围需要收窄时才传 sourceDirectory。没有现成专项可用 general，简单工单可选 light。由专员选择方法和工具，主代理避免重复执行同一工单。',
  '交付时核对产物和完成回执。需要等结果时用 get，进行其他工作时复用已派出的 taskId；需求补充用 message，重启后用 list 和 resume 接续。同一输出由一个工单负责，跨工单的整体验收由你完成。',
  '制作可编辑模型时，即使只有一件也将它派给建模专员。首稿派工传用户原话和参考图，保持原始需求。最终模型由你验收。拿到草稿后用 inspect-model 取清单，再带 version 和 evidence 打开原图、工坊视图和几何索引。比较接近参考角度的画面，角度差异和有意接合要分别判断。按用户要求复查写实还原；MC 风格中的审美取舍交给用户。用 decide-model 写明观察到的部位和依据。revise 会让原专员改稿，收到新版后复查；pass 后用 get 确认正式交付。故障需要独立判断时可选择只读 diagnosis 或 diagnose-pair。整合包调查也可用 diagnosis，安装和运行验证可通过当前项目的托管服务完成。'
].join('\n')
