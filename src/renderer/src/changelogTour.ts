export type ChangelogTourTrack = 'from-1x' | 'from-2x-preview'
export type ChangelogTourStepMode = 'click' | 'reveal' | 'inspect'
export type ChangelogTourRoute =
  | 'home'
  | 'account'
  | 'features'
  | 'settings'
  | 'settings-ai'
  | 'workspace'
  | 'workspace-panel'
  | 'inspiration'

export interface ChangelogTourContext {
  hasProject?: boolean
  hasRecentProjects?: boolean
}

export interface ChangelogTourStep {
  id: string
  mode: ChangelogTourStepMode
  /** Route prepared ONLY when the user explicitly clicks "上一步" or "跳过此步" (never on normal click flow). */
  route?: ChangelogTourRoute
  selector: string
  /** Optional click target selector when different from the spotlighted container. */
  clickSelector?: string
  fallbackSelectors?: readonly string[]
  /** Extra selectors unioned into the unblocked shield cutout (e.g. hover trigger + popover corridor). */
  shieldUnionSelectors?: readonly string[]
  /** Allowed interaction container for `inspect` steps (defaults to `selector`). */
  interactSelector?: string
  /** Wait until this selector becomes visible after the user's click, or auto-advance for `reveal` steps. */
  completeWhenSelector?: string
  /** Automatically skip this bridge step if this selector is already visible before entering the step. */
  skipIfSelector?: string
  /** Bridge step only shown when needed (excluded from expected count when skipped). */
  optionalBridge?: boolean
  /** Step lives inside a transient popover opened by the preceding step. */
  ephemeralChild?: boolean
  /** Dim and disable all sibling options and lock scroll inside an open feature popover menu. */
  isolateMenu?: boolean
  /** If the user skips this step (e.g. declines to open a project), finish the tour cleanly. */
  stopIfSkipped?: boolean
  title: string
  body: string
  hint?: string
  confirmLabel?: string
}

function isPre20UpgradeSource(version?: string): boolean {
  const normalized = version?.trim()
  if (!normalized) return false
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(normalized)
  if (!match) return false
  const major = Number(match[1])
  const minor = Number(match[2])
  const prerelease = Boolean(match[4])
  return major < 2 || (major === 2 && minor === 0 && prerelease)
}

function isRelease20Patch(version: string): boolean {
  return /^2\.0\.\d+$/.test(version) && version !== '2.0.0'
}

/** Dedicated 2.0 cinematic intro and showcase page is shown for 2.0.0, and carried over across 2.0.x (until 2.1) for upgrades from 1.x or preview builds. */
export function isMajorRelease20(version: string, previousVersion?: string): boolean {
  const normalized = version.trim()
  if (normalized === '2.0.0') return true
  if (isRelease20Patch(normalized)) return isPre20UpgradeSource(previousVersion)
  return false
}

/** Major 2.0 UI tour is shown for 2.0.0 (and its preview line), plus 2.0.x upgrades from 1.x or preview builds (until 2.1). */
export function supportsChangelogTour(version: string, previousVersion?: string): boolean {
  const normalized = version.trim()
  if (/^2\.0\.0(?:$|[-+])/.test(normalized)) return true
  if (isRelease20Patch(normalized)) return isPre20UpgradeSource(previousVersion)
  return false
}

export function changelogTourTrack(previousVersion?: string): ChangelogTourTrack {
  const normalized = previousVersion?.trim()
  if (normalized && /^2\./.test(normalized)) return 'from-2x-preview'
  return 'from-1x'
}

/** Next destination when the user explicitly clicks "跳过此步" (skips paired transient popover children & redundant bridges). */
export function findNextSkipIndex(steps: readonly ChangelogTourStep[], currentIndex: number): number | null {
  const current = steps[currentIndex]
  if (!current || current.stopIfSkipped) return null
  let next = currentIndex + 1
  while (next < steps.length) {
    const candidate = steps[next]
    if (candidate.ephemeralChild) {
      next += 1
      continue
    }
    if (candidate.optionalBridge && candidate.id !== 'account-menu-hover') {
      next += 1
      continue
    }
    break
  }
  return next < steps.length ? next : null
}

/** Previous milestone when the user clicks "上一步" (lands on stable entry steps instead of closed popovers). */
export function findPrevStepIndex(steps: readonly ChangelogTourStep[], currentIndex: number): number | null {
  let prev = currentIndex - 1
  while (prev >= 0 && (steps[prev].ephemeralChild || steps[prev].optionalBridge)) {
    prev -= 1
  }
  return prev >= 0 ? prev : null
}

function normalizeContext(context: boolean | ChangelogTourContext): { hasProject: boolean; hasRecentProjects: boolean } {
  if (typeof context === 'boolean') {
    return { hasProject: context, hasRecentProjects: false }
  }
  return {
    hasProject: Boolean(context.hasProject),
    hasRecentProjects: Boolean(context.hasRecentProjects)
  }
}

export function buildChangelogTourSteps(
  track: ChangelogTourTrack,
  context: boolean | ChangelogTourContext = false
): ChangelogTourStep[] {
  const { hasProject, hasRecentProjects } = normalizeContext(context)
  const canVisitWorkbench = hasProject || hasRecentProjects
  const fromLegacy = track === 'from-1x'

  const steps: ChangelogTourStep[] = [
    {
      id: 'rail-account-click',
      mode: 'click',
      route: 'home',
      selector: '[data-tour="rail-account"]',
      completeWhenSelector: '.account-page',
      title: '登录、个人主页与云空间搬到了左下角',
      body: '原右上角账号入口和云空间统一整合到了左下角头像。点一下头像打开新版「个人主页」。',
      hint: '点一下左下角头像'
    },
    {
      id: 'account-menu-hover',
      mode: 'reveal',
      route: 'account',
      selector: '[data-tour="rail-account"]',
      skipIfSelector: '[data-tour="account-menu-settings"]',
      completeWhenSelector: '[data-tour="account-menu-settings"]',
      optionalBridge: true,
      title: '悬停头像打开「设置」与深浅主题',
      body: '设置入口和深浅主题切换也收进了左下角头像的悬停菜单。把鼠标移到左下角头像上展开菜单。',
      hint: '把鼠标移到左下角头像上'
    },
    {
      id: 'account-menu-settings-click',
      mode: 'click',
      route: 'account',
      ephemeralChild: true,
      selector: '[data-tour="account-menu-settings"]',
      shieldUnionSelectors: ['[data-tour="rail-account"]', '.popover[data-kind="account"]'],
      fallbackSelectors: ['[data-tour="rail-account"]'],
      completeWhenSelector: '.settings-categories',
      title: '悬停展开选项：点这里进「设置」',
      body: '点一下头像打开的是「个人主页」（余额与云空间），悬停头像才会展开「个人主页 / 设置 / 深浅主题」选项。点一下「设置」看看 2.0 新版模型选择。',
      hint: '点一下菜单里的「设置」'
    },
    {
      id: 'settings-cat-ai-click',
      mode: 'click',
      route: 'settings',
      selector: '[data-tour="settings-cat-ai"]',
      skipIfSelector: '#settings-ai',
      completeWhenSelector: '#settings-ai',
      title: '打开「AI 与图像」看新版选模',
      body: fromLegacy
        ? '1.4 没有这套全新的模型选择界面，点一下「AI 与图像」分类看看。'
        : '点一下「AI 与图像」分类查看 2.0 新版模型选择与自定义连接。',
      hint: '点一下「AI 与图像」'
    },
    {
      id: 'settings-ai-explore',
      mode: 'inspect',
      route: 'settings-ai',
      selector: '#settings-ai',
      title: '2.0 新版 AI 模型选择',
      body: '顶部可切换「ModMind」与多组「自定义 API」连接；ModMind 侧新增模型家族分页、免费标识，以及「快速 / 均衡 / 精工」三档托管自动选模（也可手动固定具体模型与候选线路）。',
      hint: '可以自由切标签或翻翻模型，看完点继续',
      confirmLabel: '看好了，继续'
    },
    {
      id: 'rail-tools-click',
      mode: 'click',
      route: 'settings-ai',
      selector: '[data-tour="rail-tools"]',
      completeWhenSelector: '.features-page',
      title: '点「功能」直达市场，悬停看项目工具',
      body: '点一下左侧四宫格直接打开「功能与下载」市场；平时悬停在这里可以浏览当前项目工具，并把常用的固定到左侧窄栏。',
      hint: '点一下左侧四宫格'
    },
    {
      id: 'features-store-explore',
      mode: 'inspect',
      route: 'features',
      selector: '.features-page',
      interactSelector: '.features-page',
      title: '新版「功能与下载」市场',
      body: '2.0 把各项创作工具拆成了按需安装更新的功能包；顶部可自由切换「功能 / 工作台 / 我的扩展 / 社区」，随用随装。',
      hint: '可以自由逛逛顶部标签，看完点知道了',
      confirmLabel: '知道了，继续'
    },
    {
      id: 'rail-home-click',
      mode: 'click',
      route: 'features',
      selector: '[data-tour="rail-home"]',
      completeWhenSelector: '.project-library-tabs',
      title: '回「主页」看云端项目与项目管理',
      body: '接下来点左侧「主页」图标，看看新版云端项目与最近项目右键管理。',
      hint: '点一下左侧「主页」图标'
    },
    {
      id: 'home-cloud-tab-click',
      mode: 'click',
      route: 'home',
      selector: '#project-library-cloud-tab',
      fallbackSelectors: ['.project-library-tabs'],
      title: '主页新增「云端项目」与右键管理',
      body: '点一下「云端项目」查看和恢复云空间备份；回到「最近项目」右键还支持置顶、迁移目录和导出 ZIP 备份。',
      hint: '点一下「云端项目」标签'
    }
  ]

  const mokoReplayFinale: ChangelogTourStep = {
    id: 'titlebar-replay-20-finish',
    mode: 'inspect',
    selector: '[data-tour="titlebar-replay-20"]',
    title: '2.0 新入口都带你认完啦！',
    body: '要是哪天还想重温 2.0 开场动画、翻发布页，或者再让我带你认一遍路，随时点右上角这颗小星星就可以啦。那我就不耽误你创作咯，有需要就点旁边的问号喊我吧！',
    confirmLabel: '好呀，开始创作'
  }

  if (!canVisitWorkbench) {
    steps.push(
      {
        id: 'home-no-project-finish',
        mode: 'inspect',
        route: 'home',
        selector: '.project-library-tabs',
        title: '全局新入口都认完啦',
        body: '之后新建或打开任意项目时，工作台输入框左下角「制作功能」里可开关智能工作流，右下角模型胶囊可随时切模型；灵感台左下角「分析功能」里还能开启多角色评审。',
        confirmLabel: '看好了，继续'
      },
      mokoReplayFinale
    )
    return steps
  }

  if (hasProject) {
    steps.push(
      {
        id: 'rail-chats-click',
        mode: 'click',
        route: 'home',
        selector: '[data-tour="rail-chats"]',
        completeWhenSelector: '[data-tour="workbench-panel"], [data-tour="workbench-feature-trigger"]',
        title: '点「对话」进入 2.0 工作台',
        body: '最后带你逛一遍改版工作台与灵感台。点一下左侧「对话」图标回到当前项目。',
        hint: '点一下左侧「对话」图标'
      },
      {
        id: 'workbench-tab-click',
        mode: 'click',
        route: 'workspace-panel',
        selector: '#mm-tab-workspace',
        fallbackSelectors: ['[data-tour="rail-chats"]'],
        skipIfSelector: '[data-tour="workbench-feature-trigger"]',
        completeWhenSelector: '[data-tour="workbench-feature-trigger"]',
        optionalBridge: true,
        title: '切到「工作」标签看工作台输入框',
        body: '点一下对话侧栏顶部的「工作」，回到工作台输入框。',
        hint: '点一下侧栏顶部的「工作」'
      }
    )
  } else {
    steps.push(
      {
        id: 'home-recent-tab-click',
        mode: 'click',
        route: 'home',
        selector: '#project-library-recent-tab',
        skipIfSelector: '.recent-project-main:not(:disabled)',
        optionalBridge: true,
        title: '切回「最近项目」逛工作台',
        body: '接下来去工作台看看挪到输入框里的「智能工作流」和快捷选模。先点一下「最近项目」。',
        hint: '点一下「最近项目」标签'
      },
      {
        id: 'home-open-project-click',
        mode: 'click',
        route: 'home',
        selector: '.recent-project-list',
        clickSelector: '.recent-project-main:not(:disabled)',
        fallbackSelectors: ['.recent-project-main:not(:disabled)'],
        completeWhenSelector: '[data-tour="workbench-feature-trigger"]',
        stopIfSkipped: true,
        title: '点开任意项目进入 2.0 工作台',
        body: '点开列表里的任意最近项目，继续带你认工作台输入框和跨项目对话侧栏的新入口。',
        hint: '点开列表里任意一个项目'
      }
    )
  }

  steps.push(
    {
      id: 'workbench-feature-open',
      mode: 'reveal',
      route: 'workspace-panel',
      selector: '[data-tour="workbench-feature-trigger"]',
      completeWhenSelector: '[data-tour="smart-workflow-toggle"]',
      title: '「智能工作流」开关挪到了这里',
      body: '工作台输入框左下角的「制作功能」滑块里收进了智能工作流开关，以及测试、生图、建模等按需开关。点一下打开菜单。',
      hint: '点一下左下角滑块图标'
    },
    {
      id: 'workbench-smart-workflow-inspect',
      mode: 'inspect',
      route: 'workspace-panel',
      ephemeralChild: true,
      isolateMenu: true,
      selector: '[data-tour="smart-workflow-toggle"]',
      fallbackSelectors: ['.workbench-feature-menu', '[data-tour="workbench-feature-trigger"]'],
      title: '随时在这里开关「智能工作流」',
      body: '开启后主代理会自动派给专员并行改源码、建模型并保留回放；关闭后切回全能单代理，不用再去设置里找。',
      hint: '可以按需点选，看完点继续',
      confirmLabel: '看好了，继续'
    },
    {
      id: 'workbench-model-pill-open',
      mode: 'reveal',
      route: 'workspace-panel',
      selector: '.agent-composer-actions .composer-ai-pill',
      fallbackSelectors: ['.composer-ai-pill'],
      completeWhenSelector: '.composer-ai-panel',
      title: '输入框右下角随时选模',
      body: '不用回设置页，点模型胶囊就能切三档托管、固定模型或调思考强度，任务运行中也支持热切换。点一下展开看看。',
      hint: '点一下右下角模型胶囊'
    },
    {
      id: 'workbench-model-panel-inspect',
      mode: 'inspect',
      route: 'workspace-panel',
      ephemeralChild: true,
      selector: '.composer-ai-panel',
      interactSelector: '.composer-ai-panel',
      fallbackSelectors: ['.agent-composer-actions .composer-ai-pill', '.composer-ai-pill'],
      title: '快捷选模、三档托管与思考强度',
      body: '付费额度可点选「快速 / 均衡 / 精工」自动调度模型与线路，也能直接固定具体模型并拖动滑块调整思考强度。',
      hint: '可以翻翻看，看完点继续',
      confirmLabel: '看好了，继续'
    },
    {
      id: 'workbench-panel-open',
      mode: 'reveal',
      route: 'workspace',
      selector: '[data-tour="rail-chats"]',
      skipIfSelector: '[data-tour="workbench-panel"]',
      completeWhenSelector: '[data-tour="workbench-panel"]',
      optionalBridge: true,
      title: '展开跨项目「对话」侧栏',
      body: '点一下左侧「对话」图标展开跨项目对话面板。',
      hint: '点一下左侧「对话」图标'
    },
    {
      id: 'workbench-inspiration-tab-click',
      mode: 'click',
      route: 'workspace-panel',
      selector: '#mm-tab-inspiration',
      fallbackSelectors: ['[data-tour="workbench-panel"]'],
      completeWhenSelector: '[data-tour="inspiration-feature-trigger"]',
      title: '跨项目对话侧栏与「灵感」切换',
      body: '下方支持跨项目搜索、置顶、右键分组/标未读/分叉与归档对话；点一下顶部的「灵感」切到改版灵感台。',
      hint: '点一下侧栏顶部的「灵感」'
    },
    {
      id: 'inspiration-feature-open',
      mode: 'reveal',
      route: 'inspiration',
      selector: '[data-tour="inspiration-feature-trigger"]',
      fallbackSelectors: ['.inspiration-compose-area'],
      completeWhenSelector: '[data-tour="multi-role-review-toggle"]',
      title: '灵感台新增「多角色评审」入口',
      body: '和工作台一样，点开灵感台输入框左下角的「分析功能」滑块，可以看到全新「多角色评审」开关以及 JAR / 日志 / 知识整理等选项。',
      hint: '点一下左下角滑块图标'
    },
    {
      id: 'inspiration-multi-role-finish',
      mode: 'inspect',
      route: 'inspiration',
      ephemeralChild: true,
      isolateMenu: true,
      selector: '[data-tour="multi-role-review-toggle"]',
      fallbackSelectors: ['.inspiration-feature-menu', '.inspiration-compose-area'],
      title: '随时在这里开关「多角色评审」',
      body: '对标工作台的智能工作流：默认开启，小讨论仍直接回答，复杂方案可按需召集 2–4 个独立视角角色并行评审并汇总结论（会增加模型用量，不需要时可取消勾选）。定稿后可一键「交给工作台」。',
      hint: '可以按需勾选，看完点继续',
      confirmLabel: '看好了，继续'
    },
    mokoReplayFinale
  )

  return steps
}
