import type { ProjectInfo } from '../shared/types'
import { studios } from './studioRegistry'
import type { StudioSurface } from '../shared/studios'

const mcpTroubleshootingSkill = 'modmind-mcp-troubleshooting'

/** Short routing metadata only; skill bodies are read by the agent on demand. */
export const WORKBENCH_SKILL_ROUTES = [
  [mcpTroubleshootingSkill, '工作台疑似掉工具、报告项目工具未接入或未挂载，或需分析相关诊断包时使用。'],
  ['mc-building-design', '从文字或参考图搭方块建筑，大型建筑先定概念图并同机位回看；也用于局部改建、室内检查与蓝图导出。'],
  ['modmind-inspiration', '灵感台讨论需求、整理执行提示词、确认项目知识或提出关键选择；通过结果提交工具生成产物，不用于实施代码、构建或测试。'],
  ['minecraft-netease-development', '开发、修复或打包网易 PC/手游 Python Mod SDK 项目，涉及事件、入口、持久化、UI 或平台导出时使用；简单文案修改不默认读取。'],
  ['minecraft-server-plugin-development', '开发、迁移、修复或验收 Paper/Spigot/Folia/Velocity 服务端插件；编写高频事件、定时任务、I/O 或多人效果时按需读取性能设计规则，兼顾生命周期、线程调度与资源清理；不用于 ModMind 应用扩展或 Fabric/Forge Mod。'],
  ['minecraft-mod-development', '实现 Java Mod 的物品、方块、实体、界面、网络、世界生成等功能，包括整合包内置或关联自制模组的源码开发；纯问答、专项修复或迁移不默认叠加此 skill。'],
  ['minecraft-addon-development', '编写对第三方 Mod 的扩展、联动或兼容代码，需要其 API、注册项、源码或 JAR；仅给整合包安装已有 Mod 不使用。'],
  ['minecraft-build-repair', '定位并修复实际编译、Gradle、JDK、依赖、Mixin、注册或启动错误；没有故障时不预先读取。'],
  ['minecraft-version-migration', '迁移 Java Mod 源码的游戏版本、Loader、映射或工具链；整个整合包迁移使用 minecraft-modpack-migration。'],
  ['minecraft-content-assets', '制作或联动校验模型 JSON、方块状态、配方、战利品、标签、语言、声音等数据和资源；单个明确的文案修改通常直接编辑即可。'],
  ['minecraft-combat-animation', '设计或追改 Java Mod 的挥击、格挡、处决、受击与连招动作，处理双人对位、命中节奏和输入恢复。'],
  ['minecraft-combat-vfx', '制作或追改 Java Mod 特效，包括 Photon 刀光、像素附焰、冰晶法阵、场景光柱、故障材质和命中反馈。动作与效果共同交付时结合 minecraft-combat-animation。'],
  ['minecraft-sound-authoring', '制作、改编、试听或导出 Java Mod 的音效与音乐，或编辑声音事件；优先使用声音工作台工具，不用于仅解释声音概念。'],
  ['modmind-blockbench-modeling', '创建、修改或验收可编辑模型、UV、骨骼、动画、bbmodel。MC 风格人物按 YSM 原版造型规范制作。按用户措辞选风格与精度，多图也可做 MC 方块或粗模；补图用于核对结构。'],
  ['procedural-3d-pipeline', '用 sculta、Python 与无头 Blender 的代码优先流程生成或改进 3D 模型，完成 PBR 纹理、lookdev、动画穿模验证和游戏/打印导出；按本机已装工具分级降级，不替代 Blockbench 的 bbmodel 交互编辑。'],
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
    : (names ?? WORKBENCH_SKILL_ROUTES.map(([name]) => name).filter(name => name !== 'mc-building-design')).filter(name => name !== 'modmind-inspiration')
  const available = imageStudioAvailable ? selected : selected.filter(name => name !== 'modmind-image-assets')
  return [...new Set([mcpTroubleshootingSkill, ...available])]
}

export const WORKBENCH_REQUIRED_SKILL_RULES = [
  '用户点名技能或任务匹配下列用途时，先读对应 SKILL.md，再执行该项操作。简单问答、查状态和局部文案修改可直接处理。',
  '只读当前步骤需要的技能和 references。同一会话中已读且版本未变、内容仍可用时直接复用。遵守当前用户要求、项目权限和功能选择。',
  '查项目优先检索相关源码与配置；历史记录和日志按具体线索读取。按任务影响验证结果，记录复杂任务的剩余交付。'
].join('\n')

export function workbenchAgentInstructions(skillsDirectory: string, names: readonly string[]): string {
  return [
    '# ModMind 技能入口',
    WORKBENCH_REQUIRED_SKILL_RULES,
    '技能目录 ' + JSON.stringify(skillsDirectory.replaceAll('\\', '/')) + '。本地按 <目录>/<名称>/SKILL.md 读取；工作台工具 modmind_read_project_file 使用 skill:<名称>/SKILL.md，引用文件使用相同前缀。',
    ...names.map(name => {
      const route = WORKBENCH_SKILL_ROUTES.find(([id]) => id === name)
      return route ? '- ' + name + '：' + route[1] : '- ' + name
    })
  ].join('\n')
}
