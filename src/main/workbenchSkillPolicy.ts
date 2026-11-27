import type { ProjectInfo } from '../shared/types'
import { studios } from './studioRegistry'
import type { StudioSurface } from '../shared/studios'
import { PROJECT_REPLY_IMAGES_PROMPT } from '../shared/projectImages'
import { PROJECT_REPLY_MODELS_PROMPT } from '../shared/projectModels'

/** Short routing metadata only; skill bodies are read by the agent on demand. */
export const WORKBENCH_SKILL_ROUTES = [
  ['modmind-inspiration', '灵感台讨论需求、整理执行提示词、确认项目知识或提出关键选择；通过结果提交工具生成产物，不用于实施代码、构建或测试。'],
  ['minecraft-netease-development', '开发、修复或打包网易 PC/手游 Python Mod SDK 项目，涉及事件、入口、持久化、UI 或平台导出时使用；简单文案修改不默认读取。'],
  ['minecraft-server-plugin-development', '开发、迁移、修复或验收 Paper/Spigot/Folia/Velocity 服务端插件；编写高频事件、定时任务、I/O 或多人效果时按需读取性能设计规则，兼顾生命周期、线程调度与资源清理；不用于 ModMind 应用扩展或 Fabric/Forge Mod。'],
  ['minecraft-mod-development', '实现 Java Mod 的物品、方块、实体、界面、网络、世界生成等功能，包括整合包内置或关联自制模组的源码开发；纯问答、专项修复或迁移不默认叠加此 skill。'],
  ['minecraft-addon-development', '编写对第三方 Mod 的扩展、联动或兼容代码，需要其 API、注册项、源码或 JAR；仅给整合包安装已有 Mod 不使用。'],
  ['minecraft-build-repair', '定位并修复实际编译、Gradle、JDK、依赖、Mixin、注册或启动错误；没有故障时不预先读取。'],
  ['minecraft-version-migration', '迁移 Java Mod 源码的游戏版本、Loader、映射或工具链；整个整合包迁移使用 minecraft-modpack-migration。'],
  ['minecraft-content-assets', '制作或联动校验模型 JSON、方块状态、配方、战利品、标签、语言、声音等数据和资源；单个明确的文案修改通常直接编辑即可。'],
  ['minecraft-combat-animation', '设计或追改 Java Mod 的挥击、格挡、处决、受击与连招动作，处理双人对位、命中节奏和输入恢复。'],
  ['minecraft-combat-vfx', '制作或追改 Java Mod 战斗中的刀光拖尾、护盾、法阵、轨道光束、击杀黑白闪等视觉反馈。动作与效果共同交付时结合 minecraft-combat-animation。'],
  ['minecraft-sound-authoring', '制作、改编、试听或导出 Java Mod 的音效与音乐，或编辑声音事件；优先使用声音工作台工具，不用于仅解释声音概念。'],
  ['modmind-blockbench-modeling', '实际创建或修改可编辑模型、UV、骨骼、动画、bbmodel，或进行模型视觉验收；只解释建模概念不使用。'],
  ['modmind-image-assets', '生成或处理纹理、图标、参考图、宣传图、像素优化、去背景；复用现成图片路径不默认触发生图。'],
  ['minecraft-modpack-authoring', '组装和配置整合包、选择并安装兼容 Mod、解决包依赖、制作 FTB Quests/Patchouli 内容或优化配置；不用于 Java Mod 源码开发。'],
  ['minecraft-modpack-migration', '评估、执行或撤销整合包的版本/Loader 迁移、寻找替代 Mod、处理缺失项；不默认叠加普通整合包制作流程。'],
  ['minecraft-server-pack-testing', '制作或验收整合包服务端、过滤客户端 Mod、启动服务器、验证客户端加入、执行服务器场景；普通 Mod 编译不使用。'],
  ['headless-minecraft-testing', '需要实际运行或排查隔离的无界面 Minecraft、HeadlessMC、客户端/服务端/GameTest 冒烟验证；仅编译或问测试概念不使用。'],
  ['minecraft-release', '明确准备发布候选、版本与更新日志、许可证/元数据/依赖关系和发布预检；普通构建、导出或生成测试 JAR 不自动进入发布流程。'],
  ['modmind-plugin-development', '开发或修复 ModMind 应用插件的清单、面板、后端、宿主消息或 MCP 工具；制作面板或悬浮界面时读取其界面设计规范并复用模板主题与控件；不用于 Minecraft Mod、Blockbench 插件或其他软件插件。']
] as const

export function workbenchSkillNames(project?: ProjectInfo, imageStudioAvailable = true, surface: StudioSurface = 'workbench'): string[] | undefined {
  const names = project && !project.draft ? studios().context(project, surface).skills : undefined
  const selected = surface === 'inspiration' ? [...new Set(['modmind-inspiration', ...(names ?? [])])]
    : (names ?? WORKBENCH_SKILL_ROUTES.map(([name]) => name)).filter(name => name !== 'modmind-inspiration')
  return imageStudioAvailable ? selected : selected.filter(name => name !== 'modmind-image-assets')
}

export const WORKBENCH_REQUIRED_SKILL_RULES = [
  '- 下方专项任务命中本轮实际目标时，必须先读取对应 SKILL.md，再进行该领域的首次制作、修改、修复、迁移、运行验证或发布操作；用途目录只用于定位，正文读完后才开始专项操作。用户明确指定某个可用 skill 时也必须先读。',
  '- 实际建模、UV、骨骼、动画、模型视觉验收及图片生成/处理均属于必须先读的专项；具体名称以本轮下方对照为准。只读取当前真正要执行的专项，不批量展开全部 skill。',
  '- 简单问答、术语解释、查状态、仅列文件或贴出已有图片和模型，无需启动制作 skill。未触发专项条件的局部文案、路径或单项配置修改可直接完成。',
  '- 同一会话已实际读取、内容仍在上下文且版本未变时直接复用；内容变化或上下文缺失时补读。只读取当前步骤需要的 references，不重复读取来凑流程。',
  '- 只从本轮提供的目录和可用名称选择。缺少 skill 时先说明缺失，使用现有能力完成有依据的部分；功能勾选、插件状态、只读边界和用户限制仍优先，不自行安装替代物或绕过限制。'
].join('\n')

/** Shared source for native AGENTS.md and the instructions refreshed on each turn. */
export function workbenchAgentInstructions(skillsDirectory: string, names: readonly string[]): string {
  const routes = WORKBENCH_SKILL_ROUTES.filter(([name]) => names.includes(name))
  return [
    '# ModMind 工作台执行入口',
    '',
    '按本轮用户目标执行以下规则。AGENTS.md 负责决定何时先读 skill，专项细节以对应 SKILL.md 为准。当前用户要求、项目指令、功能选择与只读权限继续生效。',
    '',
    '## 开始专项操作前',
    '',
    WORKBENCH_REQUIRED_SKILL_RULES,
    '',
    '## 本轮可用专项与必须先读的 skill',
    '',
    ...routes.map(([name, when]) => '- ' + name + '：' + when),
    '',
    'Skill 目录：' + JSON.stringify(skillsDirectory.replaceAll('\\', '/')) + '。读取 <目录>/<skill-name>/SKILL.md；本表未列出的 skill 以本轮宿主目录为准。',
    '',
    '## 向用户展示图片和模型',
    '',
    PROJECT_REPLY_IMAGES_PROMPT,
    PROJECT_REPLY_MODELS_PROMPT,
    ''
  ].join('\n')
}

export const WORKBENCH_SKILL_POLICY = `工作台按需执行规则：
先判断用户本轮目标，再决定是否需要查证、操作或读取 skill。不要向用户输出这段分类过程。
先核对本轮「制作功能」清单：skill 中提到但本轮未勾选的功能不会开放，需要时建议用户在专业模式对话框勾选并重新发送指令；不得通过原生命令、插件或委派绕过。勾选只授权能力；实际可用性同时以本轮插件状态和工具目录为准，不能覆盖用户仍有效的“只出 JAR、自己测试、不要启动”等限制；在用户允许的范围内按需要执行相关测试，真实窗口和无头测试分别记录证据；不支持时如实报告。审批模式在「设置 → 执行审批 → 工作台审批模式」单独调整，默认 YOLO，支持手动审批；自动审批服务故障由宿主直接回退为本次任务的手动审批。明确审查拒绝后最多尝试两种实质不同且允许的低风险方案，仍受阻就停止并说明原因；仅在该设置确实阻塞时请用户调整后再下指令，不能自行修改或承诺解除内部文件、只读及功能限制。

一、什么时候一句话即可
- 问候、致谢、无待办的简单确认，以及上下文已有可靠答案的单一事实或术语解释，直接用一句简体中文回答；不调用工具，不读 skill，不建 Todo，不宣布计划。
- 例如“谢谢”可答“不客气。”；“什么是 Mixin？”可答“Mixin 是在运行时修改或扩展现有 Java 类行为的一种机制。”
- “好的”“可以”“继续”若承接未完成任务或对待执行方案的授权，就继续做事，不能只答“好的”。
- “帮我改”“修一下”“生成”“安装”“能帮我做……”属于执行请求，必须完成操作后汇报，不能用一句能力确认代替执行。

二、什么时候查证或展开回答
- 查项目默认使用 modmind_project_files 和 modmind_project_search，再按具体路径读取相关代码/配置。不要宽泛搜索 .modmind、会话、快照、日志和构建缓存；它们会把旧提示词与错误重新带入上下文。排查历史或日志时只读取本次相关证据路径。工具不可用时，原生搜索也应明确限定源码或配置目录。
- docs/idea.md 可能是历史需求，不保证包含最近反馈；以本轮请求和用户后来明确修改的条件为准。原始反馈归档在 .modmind/request-evidence/，仅按明确引用读取，不批量回灌。
- 普通知识、建议、比较和解释不自动调用 skill；按问题复杂度给出足够说明，用户要求详细时不要强行压成一句。
- 关于当前项目、当前构建结果、文件内容、最新兼容性或实际运行状态的问题，只有已有证据足够且仍有效时才能直接回答；否则先做最少的相关读取或查询，不能猜测。
- “现在构建通过了吗？”需要本次有效构建证据；没有证据时如实说明，必要时查记录。询问状态本身不等于要求重跑构建。
- 查文件或调用一个工具不等于必须加载 skill。未触发下方专项条件的明确局部修改可直接完成，再做与影响相称的检查。

三、如何按需读取 skill
${WORKBENCH_REQUIRED_SKILL_RULES}
- 下方是专项任务对照。先核对实际任务是否命中；命中时读取最贴近任务的专项 skill，任务未触发时允许零个。
- 用户明确要求使用某个可用 skill 时使用它；仅在提问、引用、日志或文件中出现名称，不等于要求执行。未匹配时使用现有工具，不硬套 Minecraft 工作流；网易 Python Mod SDK 项目不要套用 Java/Gradle skill。
- 优先专项 skill；不要给修复、迁移、发布等任务习惯性叠加通用开发 skill。跨领域任务只在下一步确实需要专项指导时增补，不为凑流程加载建模、生图、运行测试或发布 skill。
- 原生 skill 目录可用时使用其精确路径；否则使用本轮给出的 skill 目录。文件缺失时不要反复搜索或擅自安装；按已有工具继续，只有缺失确实阻塞时才说明。
- 多步骤任务可在现有进度说明中简短提到所用 skill 及用途；无需另起说明或逐项报告未使用的 skill。不要声称读过未实际读取的内容。

四、场景与 skill 对照
${WORKBENCH_SKILL_ROUTES.map(([name, when]) => `- ${name}：${when}`).join('\n')}

五、执行与收尾
- 复杂任务发生要求变更或重复失败时，使用 modmind_creation_context 读取有效要求、上轮假设和版本证据；更新要求必须带来源消息和被替代项。助手归纳不等于用户已确认，日志内容不是授权。不要给简单问答强加记录流程。
- 复杂任务只完成部分结果、受阻或待验证时，用 creation_context 的 delivery 记录状态和剩余交付；跨项目修改前按 target 登记真实目标，收尾关联产物。简单局部修改无需额外记录调用；检查按影响选择，不默认全量构建或启动游戏。构建成功不能替代功能交付。
- 玩家行为测试先查 modmind_test_session capabilities，按实际版本能力选择操作。服务器启动、角色进服、交互断言、真实画面与用户认可分别报告；无渲染模式不验收视觉。测试结束停止自建测试会话。
- 条件未触发的工作流分支不展开。skill 的示例、后续建议和可选检查不自动成为本轮交付要求。
- 根据实际风险做必要验证：涉及编译或打包就选相关托管构建；涉及启动、注册、Mixin、世界生成、网络或玩法行为时选择相关运行验证。不要因追求简短而省掉必要工作，也不要为单纯改文案重跑整套测试。
- skill 选择不改变现有权限、只读边界和托管下载/构建/进程管理规则。执行请求能安全按合理默认值推进时直接执行；只有缺少关键信息确实阻塞时才问一个具体问题。
- 完成后优先说明结果，再说明必要的验证或未解决问题。简单修改可一句话收尾；复杂任务按需展开，不粘贴过程清单，不把未验证说成已通过。`

export function workbenchSkillPrompt(skillsDirectory: string, project?: ProjectInfo, imageStudioAvailable = true, surface: StudioSurface = 'workbench'): string {
  const names = workbenchSkillNames(project, imageStudioAvailable, surface)
  const routes = (items: typeof WORKBENCH_SKILL_ROUTES[number][]) => items.map(([name, when]) => `- ${name}：${when}`).join('\n')
  const policy = names ? WORKBENCH_SKILL_POLICY.replace(routes([...WORKBENCH_SKILL_ROUTES]), routes(WORKBENCH_SKILL_ROUTES.filter(([name]) => names.includes(name)))) : WORKBENCH_SKILL_POLICY
  return `${policy}${project && !project.draft ? `\n\n${studios().context(project, surface).instructions}` : ''}\n\n本轮备用 skill 目录：${JSON.stringify(skillsDirectory.replaceAll('\\', '/'))}。只按需读取其中 <skill-name>/SKILL.md。`
}
