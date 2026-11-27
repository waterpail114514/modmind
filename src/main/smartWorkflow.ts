import type { AiModelSelection } from '../shared/aiSelection'
import type { QuotaModelCatalog } from '../shared/quotaModels'
import type { WorkbenchTier } from '../shared/smartWorkflow'
import type { ProjectInfo } from '../shared/types'
import type { WorkbenchFeatures } from '../shared/workbenchFeatures'
import type { CreationState } from '../shared/creationFeedback'

export function allowedWorkflowSkills(names: readonly string[], features?: WorkbenchFeatures) {
  return names.filter(name => !(features && (
    name === 'modmind-blockbench-modeling' && !features.modeling ||
    name === 'modmind-image-assets' && !features.imageGeneration ||
    name === 'headless-minecraft-testing' && !features.headlessTesting)))
}

const rules: ReadonlyArray<[RegExp, string]> = [
  [/ModMind.{0,8}插件|modmind plugin/i, 'modmind-plugin-development'],
  [/版本迁移|迁移.{0,20}(版本|loader)|port.{0,10}version/i, 'minecraft-version-migration'],
  [/编译失败|构建失败|启动崩溃|build fail|compile error/i, 'minecraft-build-repair'],
  [/战斗动作|战斗动画|处决(?:动画|动作)|(?:做|加|制作|双人).{0,5}处决|格挡动作|收招|受击动作|命中停顿|(?:挥剑|横斩|重击).{0,6}(?:动作|手感)|combat animation|finisher animation|hit[ -]?stop/i, 'minecraft-combat-animation'],
  [/战斗特效|技能特效|刀光|剑气|武器拖尾|黑白闪|冲击帧|(?:护盾|轨道炮|光束|斩击|法阵|落雷).{0,12}(?:特效|余辉|预警|裂纹)|combat vfx|impact frames?|weapon trails?/i, 'minecraft-combat-vfx'],
  [/建模|模型制作|可编辑模型|(?:做|画|制作|创建|修改|调整).{0,8}模型|高模|bbmodel|精建|骨骼|\buv\b|3d model/i, 'modmind-blockbench-modeling'],
  [/音效|作曲|声音事件|配乐|sound event/i, 'minecraft-sound-authoring'],
  [/图标|贴图|纹理|抠图|pixel art|texture/i, 'modmind-image-assets'],
  [/配方|战利品|语言文件|recipe|loot table/i, 'minecraft-content-assets'],
  [/服务端包|整合包服务端|server pack/i, 'minecraft-server-pack-testing'],
  [/联动|兼容.{0,12}模组|(?:JEI|REI|EMI).{0,12}(?:兼容|适配)|addon/i, 'minecraft-addon-development'],
  [/发布候选|发布预检|release candidate/i, 'minecraft-release'],
  [/无头测试|gametest|headless/i, 'headless-minecraft-testing'],
  [/整合包|modpack|(?:分发|安装)清单|(?:安装|补齐|加装|补装).{0,12}(?:模组|mods?\b)/i, 'minecraft-modpack-authoring'],
  [/网易|netease/i, 'minecraft-netease-development'],
  [/paper|spigot|folia|velocity|服务端插件/i, 'minecraft-server-plugin-development'],
  [/物品|方块|实体|玩法|注册|item|block/i, 'minecraft-mod-development']
]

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

export function planWorkbenchTurn(request: string, project: Pick<ProjectInfo, 'kind'>, available: readonly string[]) {
  const explicitSkill = available.find(name => request.includes('$' + name) || request.includes('`' + name + '`'))
  const informational = isWorkflowDiscussion(request)
  const small = !informational && /配方|recipe/i.test(request) && /产量|数量|count|个数|产出|输出.{0,5}\d/i.test(request) && request.length < 500 &&
    !/新建|新增|并且|同时|另外|多人|迁移|create|also/i.test(request)
  const concurrency = /跨玩家|多人.{0,12}(同步|共享|一致|竞争)|服务端并发|race condition|cross.player|multiplayer.{0,15}sync/i.test(request)
  if (informational && !explicitSkill) return { small: false, concurrency: false, skill: undefined, specialist: false }
  let skill = explicitSkill ?? rules.find(([pattern, name]) => pattern.test(request) && (available.includes(name) ||
    name === 'minecraft-version-migration' && project.kind === 'modpack' && available.includes('minecraft-modpack-migration')))?.[1]
  if (skill === 'minecraft-version-migration' && project.kind === 'modpack' && !explicitSkill) skill = 'minecraft-modpack-migration'
  if (!skill && specialistProduction.test(request) && !rules.some(([pattern]) => pattern.test(request))) {
    const defaults = project.kind === 'modpack' ? ['minecraft-modpack-authoring'] : project.kind === 'server-plugin' ? ['minecraft-server-plugin-development'] : ['minecraft-mod-development', 'minecraft-netease-development']
    skill = defaults.find(name => available.includes(name))
  }
  const modeling = 'modmind-blockbench-modeling'
  const specialist = available.includes(modeling) && /建模|造型|模型|精建|bbmodel|3d model|model(?:l?ing)?\b/i.test(request) && /精细|精建|复刻|照.{0,4}图|参考图|这张图|按图|reference|high.detail/i.test(request)
  return { small, concurrency, skill: skill && available.includes(skill) ? skill : undefined, specialist }
}

const specialistProduction = /制作|实现|开发|重构|修复|迁移|适配|设计|建模|绘制|生成|编写|新增|新建|创建|添加|加入|补全|做|改写|修改|调整|改成|移到|移至|抽取|拆分|封装|写一个|画一个|加(?:一个|一套|个)|\b(?:make|implement|build|create|refactor|fix|add|draw|generate|port|update|edit|extract|move)\b/i
const investigation = /排查|调查|诊断|定位.{0,12}(?:原因|故障|崩溃)|梳理.{0,12}(?:代码|调用链|依赖)|\b(?:investigate|diagnose|trace)\b/i
// These operations need the live project's plugin host, pack manager, or game runtime.
const liveProjectSkills = new Set(['modmind-plugin-development', 'minecraft-release', 'headless-minecraft-testing',
  'minecraft-server-pack-testing', 'minecraft-modpack-authoring', 'minecraft-modpack-migration'])

function requestsWholeModpack(clause: string): boolean {
  if (/怎么|如何|怎样|能否解释|\bhow (?:do|can|to)\b|(?:图标|封面|启动器|贴图)(?:用于|用在|适用于|给).{0,10}整合包/i.test(clause)) return false
  const chinese = /(?:制作|组建|创建|新建|设计|搭建|定制|开发|组装|做)[^，。；？！\n]{0,40}整合包(?!的|图标|封面|服务端包|安装器|启动器|模[版板]|列表|清单|介绍|说明|教程|配置|方案|计划)/
  const english = /\b(?:make|create|build|assemble|design)\s+(?:(?!(?:for|icon|logo|cover|installer|guide)\b)[\w'-]+\s+){0,10}mod\s?pack\b(?!\s+(?:icon|logo|cover|installer|launcher|guide|template|description|list|plan|proposal)\b)/i
  return chinese.test(clause) || english.test(clause)
}

/**
 * An obligation corresponds to a deliverable. Related steps in one domain share a worker.
 * `lightSkills` marks work that needs no domain judgement (a value change): it still runs in
 * a specialist, so the coordinator's context stays small, but skips the skill and its examples.
 */
export function workbenchDelegation(request: string, project: Pick<ProjectInfo, 'kind'>, available: readonly string[]): { coordinator: boolean; requiredSkills: string[]; lightSkills: string[]; prepareModpack?: true } {
  const direct = { coordinator: false, requiredSkills: [], lightSkills: [] }
  const declines = /(?:不要|别用|不用).{0,4}(?:专员|子代理)|do not delegate|don't delegate/i.test(request)
  const explicit = !declines && /(?:交给|委派|派出|使用|调用|分配给|让).{0,10}(?:专员|子代理)|delegate.{0,20}specialist/i.test(request)
  const attachedImage = request.endsWith('\n附参考图')
  const work = request.replace(/\n附参考图$/, '')
  const packAuthoring = project.kind === 'modpack' && available.includes('minecraft-modpack-authoring') &&
    !/(?:不要|先别|先不|暂不|不用|无需)(?:实际)?安装|(?:只要|只需|只做|仅需|仅做)(?:[^，。；\n]{0,8})(?:方案|计划|清单|选型)|\b(?:plan only|do not install|don't install)\b/i.test(work)
  const clauses = work.split(/同时|顺便|另外|并且|然后|再(?:帮我)?(?=[做改加画写])|[，,；;。\n]|(?:以及|并|和)(?=(?:制作|实现|生成|添加|绘制|给它|重构|修复|修改|开发|排查|迁移|做|画|写))|\band (?:also |then )?(?=add|make|create|implement|fix|draw|generate)/i)
  const skipClause = /^(?:不要|不用|无需|暂不|先别|不需要|skip\b|do not\b|don't\b)/i
  // A noun list can share its first verb (做一个物品和图标).
  const assignments = clauses.flatMap(raw => {
    const clause = raw.trim()
    if (!clause || skipClause.test(clause) || isWorkflowDiscussion(clause)) return []
    if (!specialistProduction.test(clause)) return [clause]
    return clause.replace(/(?:和|以及|、)(?=(?:图标|纹理|配方|战斗动画|战斗特效|音效)(?:、|和|以及|\s|$))/g, '\n制作').split('\n')
  })
  const required = new Set<string>()
  const minorEdits = new Set<string>()
  const light = new Set<string>()
  let directOperation = false
  let coordinationNeeded = false
  let prepareModpack = false
  for (const clause of assignments) {
    // Whole-pack authoring includes independent selection and compatibility work.
    // Applying an existing plan or running the game still goes to the live project.
    if (packAuthoring && requestsWholeModpack(clause)) {
      prepareModpack = true
      required.add('diagnosis')
    }
    const plan = planWorkbenchTurn(clause + (attachedImage ? '\n附参考图' : ''), project, available)
    if (project.kind === 'modpack' && available.includes('minecraft-modpack-authoring') &&
      /(?:编写|写|改|调|制作|新增|生成|配置|补全|创建|添加).{0,16}(?:任务脚本|任务章节|KubeJS.{0,8}脚本|FTB.{0,10}任务|整合包的?配置|配置文件)|(?:KubeJS|整合包).{0,8}(?:写脚本|改配置|调配置)|(?:KubeJS.{0,8}脚本|配置文件).{0,8}(?:改成|调整为)|\b(?:write|edit|add|create)\b.{0,24}\b(?:kubejs script|ftb quest)\b/i.test(clause)) {
      required.add('minecraft-modpack-authoring')
      if (!plan.skill || plan.skill === 'minecraft-modpack-authoring') continue
    }
    const compatibility = /兼容|适配|compatib/i.test(clause) && /专服|专用服|客户端.{0,6}服务端|dedicated server/i.test(clause)
    const investigate = compatibility || investigation.test(clause)
    if (investigate) required.add('diagnosis')
    if (plan.specialist) {
      required.add('modmind-blockbench-modeling')
      continue
    }
    if (plan.skill && liveProjectSkills.has(plan.skill)) { directOperation = true; continue }
    const scalar = clause.length < 100 && !/多个|批量|新增|新建|实现|开发|制作|建模|生成|重构|迁移|重新设计/.test(clause) &&
      (plan.small && /(?:改|设|调|set|change).{0,12}\d/i.test(clause) ||
      /(?:名称|文案|冷却|伤害|耐久|堆叠上限|显示名|产量).{0,12}(?:改[成为到]|调[成为到]|设[成为到])/.test(clause))
    // A value change needs no domain judgement, but it still runs in a specialist so
    // the coordinator keeps only the receipt instead of the whole editing trajectory.
    if (scalar && !explicit) {
      if (!plan.skill) { directOperation = true; continue }
      minorEdits.add(plan.skill); light.add(plan.skill); required.add(plan.skill); continue
    }
    if (!plan.skill) { if (specialistProduction.test(clause)) coordinationNeeded = true; continue }
    if ((explicit || clause.includes('$' + plan.skill) || specialistProduction.test(clause)) &&
        (!investigate || /修复|修改|实现|补全|\b(?:fix|implement)\b/i.test(clause))) required.add(plan.skill)
  }
  if (required.size) for (const skill of minorEdits) required.add(skill)
  if (declines && required.size) throw new Error('本轮任务启用了强制专员委派。要由主代理独立制作，请到 设置 → AI 与图像 关闭「智能工作流」后重新发送。')
  if (directOperation && !required.size && !coordinationNeeded) return direct
  const requiredSkills = [...required]
  return { coordinator: true, requiredSkills, lightSkills: requiredSkills.filter(skill => light.has(skill)), ...(prepareModpack ? { prepareModpack: true } : {}) }
}

export function managedWorkbenchSelection(catalog: QuotaModelCatalog, tier: WorkbenchTier, plan: ReturnType<typeof planWorkbenchTurn>, runningRoute?: AiModelSelection) {
  if (!catalog.connected || catalog.recoveryRequired || catalog.billing === 'custom' || runningRoute?.billing === 'free') return
  const target = tier === 'craft' || plan.concurrency ? 'gpt-6.2-astra' : tier === 'quick' && plan.small ? 'gpt-6.1-terra' : 'gpt-6.2-sol'
  const models = [target, 'gpt-6.2-sol', 'gpt-6.2-astra']
  const choices = catalog.models.filter(m => m.account && m.billing === 'quota' && m.available && m.modelEvidence === 'verified' && models.includes(m.id))
  const current = choices.filter(m => m.routeCurrent === true && (!runningRoute || (m.account === runningRoute.account && (m.group ?? undefined) === runningRoute.group)))
  const alternatives = runningRoute || catalog.stale || !catalog.canSwitch ? [] : choices.filter(m => m.routeCurrent === false && m.group)
    .sort((a, b) => Number(b.account === 'ls') - Number(a.account === 'ls'))
  const option = [current, alternatives].flatMap(routes => models.map(id => routes.find(model => model.id === id))).find(Boolean)
  if (!option?.account) return
  const selection: AiModelSelection = { model: option.id, account: option.account, billing: 'quota', reasoningLevel: 'auto', ...(option.group ? { group: option.group } : {}) }
  return { selection, group: option.group ?? null, current: option.routeCurrent === true }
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

export const WORKBENCH_COORDINATOR_GUIDANCE = '你负责澄清目标、分工、必要的整体验收和最终答复，不亲手制作。用 modmind_workflow_delegate 的 operation=batch 按交付物一次派工；代码、配方、任务脚本和配置工单写清输出路径，制作专员可立即改项目并回读；只要候选草稿时派 fileMode=draft。把原始文件路径或只读子目录交给专员，主会话按摘要和回执跟进。构建和游戏验证使用用户已启用的工作台服务，按任务影响选择最小检查。'

export const SMART_WORKFLOW_GUIDANCE = '你只负责澄清目标、分工、验收和最终答复；制作和排查都不自己动手。先判断需要哪些专项，再用 modmind_workflow_delegate 的 operation=batch 一次把全部工作派出去（每项写清 key、skill、request、acceptance、inputs、outputs；超过并行上限的宿主会自动排队，不会失败）。只改数值或文案的工作同样派工，带 light:true。等待期间不要用它省下的时间自己动手，收齐回执后再核对结果：文件存在、值正确、构建或运行证据按实际影响选择最小检查。同一专项的连续修改沿用已有工作键。参考图精建由建模专员执行。故障有两种有根据的解释且一次核查难以区分时，可用 diagnose-pair 把同一份证据和原问题交给两名独立只读专员，结论收齐后一起查看。调查回执仅供决策，缺材料就补给专员或转办。主代理可以做的是：回答问题、读取项目、调用项目内置的构建与运行服务、决定接下来做什么。交付前逐项核对用户要求，先完成必要操作，再运行相关验收。答复直接给结果和仍需处理的具体事项。先保存可编辑草稿再精修。验证通过即可交付，额外测试只在新增风险或用户明确要求时运行。'
