import { preparationLabel } from '../preparationSteps'
import { useEffect, useRef, useState } from 'react'
import { Box, Brain, Check, ChevronDown, ChevronRight, CircleAlert, Clock3, FilePlus2, FlaskConical, GitFork, Hammer, Images, Layers, LoaderCircle, Pencil, ScanLine, Search, Shapes, ShieldCheck, SquareTerminal, Sun, Wrench } from 'lucide-react'
import { ReplyModelCard, ReplyModelDialog, type ReplyModelSelection } from './ReplyModels'
import { PROVIDER_RETRY_WARNING_KEY } from '../../../shared/aiNotice'
import { INSPIRATION_REVIEW_ACTIVITY } from '../../../shared/inspirationFeatures'
import type { WorkbenchTimelineItem } from '../workbenchTimeline'
import ActivityElapsed from './ActivityElapsed'
import { AiNoticeDetails } from './AiNoticeDetails'
import { ReplyMarkdown } from './ReplyImages'
import { splitSpecialistDetail } from '../workbenchNotices'
import './agent-activity.css'

const toolFamilies = [
  { prefix: 'modmind_modpack_', icon: Layers, title: '处理整合包' },
  { prefix: 'modmind_asset_', icon: Shapes, title: '处理模型素材' },
  { prefix: 'modmind_blockbench_', icon: Box, title: '操作模型' },
  { prefix: 'modmind_test_', icon: FlaskConical, title: '运行游戏测试' },
  { prefix: 'modmind_image_', icon: Images, title: '处理图像' },
  { prefix: 'modmind_shader_', icon: Sun, title: '处理光影' }
] as const

function toolFamily(tool?: string) {
  const name = tool?.replace(/^mcp__modmind__/, '')
  return name ? toolFamilies.find(family => name.startsWith(family.prefix)) : undefined
}

// Old journals have titles but no structured activity. Classify only the action
// prefix, never arbitrary command output, and leave their recorded state intact.
function legacyActivityIcon(item: WorkbenchTimelineItem, title: string) {
  const action = title.trim().replace(/^(?:AI|Agent|Codex|智能开发引擎)\s*/iu, '')
  if (/^(?:(?:正在|已)?(?:运行|执行)命令|命令(?:已完成|执行失败|运行失败|失败)|运行了.*命令|running command|command (?:completed|failed))/iu.test(action)) return SquareTerminal
  if (/^(?:(?:正在|已)?(?:执行)?构建|Gradle\s*构建|正在运行\s*Gradle|running Gradle|build(?:ing)?\b)/iu.test(action)) return Hammer
  if (/^(?:已|正在)?创建(?:了)?(?:文件|代码)/u.test(action)) return FilePlus2
  if (/^(?:已应用代码修改|applied changes|(?:正在|已)?(?:编辑|修改|写入)(?:了|项目|代码|文件))/iu.test(action)) return Pencil
  if (/^(?:正在|已)?(?:搜索|检索)/u.test(action)) return Search
  if (/^(?:正在|已)?(?:检查操作权限|检查权限|权限检查|自动审批)/u.test(action)) return ShieldCheck
  if (/^(?:已查看\s*\d+\s*张(?:图像|图片)|(?:正在|已)?(?:查看|生成)(?:图像|图片))/u.test(action)) return Images
  if (/^(?:上下文已自动压缩|(?:正在|已)?压缩上下文)/u.test(action)) return ScanLine
  return item.kind === 'thinking' ? Brain : item.kind === 'tool' ? Wrench : Clock3
}

export function activityIcon(item: WorkbenchTimelineItem, title = item.content.split('\n')[0]) {
  const activity = item.activity
  if (!activity) return legacyActivityIcon(item, title)
  if (activity.kind === 'command') return SquareTerminal
  if (activity.kind === 'file') return activity.files?.length && activity.files.every(file => file.operation === 'create') ? FilePlus2 : Pencil
  if (activity.kind === 'build') return Hammer
  if (activity.kind === 'test') return FlaskConical
  if (activity.kind === 'search') return Search
  if (activity.kind === 'approval') return ShieldCheck
  return /(?:图像|图片)/u.test(activity.title) ? Images : Wrench
}

export function activityTitle(item: WorkbenchTimelineItem, legacyTitle: string, Icon = activityIcon(item, legacyTitle), family = toolFamily(item.activity?.tool)): string {
  const running = item.status === 'running'
  if (family && item.activity) return /^调用 (?:mcp__modmind__)?modmind_\w+$/u.test(item.activity.title) ? family.title : item.activity.title
  if (Icon === SquareTerminal) return running ? '正在运行' : '运行命令'
  if (Icon === Pencil || Icon === FilePlus2) return running ? '正在编辑文件' : Icon === FilePlus2 ? '创建文件' : '编辑文件'
  if (item.activity) return item.activity.title
  if (!running && Icon === Hammer) return '构建项目'
  if (item.status === 'error' || item.status === 'warning' || /^工具已返回/u.test(legacyTitle)) return '调用工具'
  return legacyTitle
}

function activityPercent(progress: NonNullable<WorkbenchTimelineItem['activity']>['progress']): number | null {
  if (!progress || !Number.isFinite(progress.total) || progress.total <= 0 || !Number.isFinite(progress.current)) return null
  return Math.max(0, Math.min(100, Math.round(progress.current / progress.total * 100)))
}

export function ActivityRow({ item, normalize, onOpenFile }: { item: WorkbenchTimelineItem; normalize: (value: string) => string; onOpenFile?: (path: string) => void }) {
  const activity = item.activity
  const [expanded, setExpanded] = useState(false)
  const running = item.status === 'running'
  const percent = activityPercent(activity?.progress)
  const content = normalize(item.content)
  const [legacyTitle, ...legacyDetail] = content.split('\n')
  const actionIcon = activityIcon(item, legacyTitle)
  const family = toolFamily(activity?.tool)
  const Icon = family ? family.icon : running ? LoaderCircle : actionIcon
  const title = activityTitle(item, legacyTitle, actionIcon, family)
  const outcome = activity?.status === 'cancelled' ? '已取消'
    : activity?.status === 'interrupted' ? '结果未确认'
      : activity?.status === 'failed' || item.status === 'error' ? '执行失败' : undefined
  const result = [outcome, activity?.exitCode === undefined ? undefined : `退出码 ${activity.exitCode}`].filter(Boolean).join(' · ')
  const output = activity?.output || (title !== legacyTitle && !activity ? content : legacyDetail.join('\n'))
  const details = [activity?.detail && !output.includes(activity.detail) ? activity.detail : undefined, output].filter(Boolean).join('\n')
  const hasDetails = Boolean(result || details || activity?.command || item.notice)
  const legacyCommand = !activity && actionIcon === SquareTerminal ? legacyTitle.match(/^[^：:]*[：:]\s*(.+)$/u)?.[1] : undefined
  const label = activity?.command || legacyCommand || (running ? activity?.detail : undefined)
  return <div className={`agent-activity-item${running ? ' is-running' : ''}`}>
    {activity?.kind !== 'file' || !activity.files?.length ? <button type="button" className="agent-activity-line" aria-expanded={hasDetails ? expanded : undefined} aria-label={`${title}${label ? ` ${label}` : ''}`} onClick={() => hasDetails && setExpanded(value => !value)} disabled={!hasDetails}>
      <Icon size={13} className={Icon === LoaderCircle ? 'spin' : undefined} aria-hidden="true" />
      <span className="agent-activity-label">{title}</span>
      {label ? <span className="agent-activity-context" title={label}>{label}</span> : null}
      {percent !== null ? <span className="agent-activity-meta">{percent}%</span> : null}
      {running ? <ActivityElapsed timing={item.timing} /> : null}
      {hasDetails ? <ChevronRight size={12} className={`agent-activity-chevron${expanded ? ' expanded' : ''}`} aria-hidden="true" /> : null}
    </button> : null}
    {activity?.files?.map((file, index) => <div className="agent-activity-file" key={`${file.path}:${index}`}>
      {file.operation === 'create' ? <FilePlus2 size={13} /> : <Pencil size={13} />}
      <span>{running ? '正在编辑' : file.operation === 'create' ? '创建' : file.operation === 'delete' ? '删除' : '编辑'}</span>
      <button type="button" className="agent-activity-path" title={file.path} disabled={!onOpenFile || file.operation === 'delete' || /^(?:[\\/]|[a-z]:[\\/]|\.\.(?:[\\/]|$))/i.test(file.path)} onClick={() => onOpenFile?.(file.path)}>{file.path.replaceAll('\\', '/').split('/').at(-1)}</button>
      {file.added !== undefined ? <span className="agent-activity-added">+{file.added}</span> : null}
      {file.removed !== undefined ? <span className="agent-activity-removed">−{file.removed}</span> : null}
      {running ? <span className="agent-activity-pending" aria-label="修改中" /> : null}
      {hasDetails ? <button type="button" className="agent-activity-file-disclosure" aria-label={`查看 ${file.path.replaceAll('\\', '/').split('/').at(-1)} 的修改详情`} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}><ChevronRight size={12} className={expanded ? 'expanded' : ''} /></button> : null}
    </div>)}
    {expanded && hasDetails ? <div className="agent-activity-detail">{activity?.command ? <code>{activity.command}</code> : null}{result ? <div>{result}</div> : null}{details ? <pre>{details}</pre> : null}<AiNoticeDetails notice={item.notice} /></div> : null}
  </div>
}

export function summarizeActivity(items: WorkbenchTimelineItem[]): { title: string; Icon: typeof Pencil } {
  const icons = new Set(items.map(item => activityIcon(item)))
  const ranCommands = icons.has(SquareTerminal)
  if (icons.has(Pencil) || icons.has(FilePlus2)) return {
    title: ranCommands ? '编辑了文件并运行了命令' : '编辑了文件',
    Icon: ranCommands || icons.has(Pencil) ? Pencil : FilePlus2
  }
  if (ranCommands) return { title: '运行了命令', Icon: SquareTerminal }
  return { title: '调用工具', Icon: Wrench }
}

type ActivityListProps = { projectPath?: string; items: WorkbenchTimelineItem[]; preparation?: boolean; humanizeActivity?: (value: string) => string; onOpenFile?: (path: string) => void; onOpenSpecialist?: (taskId: string, request: string) => void }

// The route sentence ("智能工作流 · 主代理协调，按需分派") only restated the
// header, so it is not rendered. The row is still filtered out of the step list.
export function SpecialistProgress({ items, onOpenFile, onOpenSpecialist, label = '专项协作' }: ActivityListProps & { label?: string }) {
  const tasks = items.map(item => {
    const activity = item.activity!
    const receipt = activity.specialist
    const phase = activity.status === 'interrupted' || activity.status === 'cancelled' ? activity.status
      : receipt?.phase === 'interrupted' ? 'interrupted' : activity.status === 'failed' ? 'failed' : receipt?.phase ?? activity.status
    const labels = { queued: '排队中', running: '进行中', ready: '待交付', draft: '待验收', completed: '已完成', interrupted: '已中断', cancelled: '已取消', failed: '未完成' }
    const title = receipt?.request || activity.title
    return { item, activity, phase, title, label: labels[phase] }
  })
  return <details className="chat-process-step specialist-process" aria-label={label}>
    <summary><GitFork size={14} aria-hidden="true" /><span>{label}</span><small>{tasks.length === 1 ? tasks[0].label : tasks.filter(task => task.phase === 'completed').length + ' / ' + tasks.length}</small><ChevronRight size={12} /></summary>
    <div className="chat-step-details">
      {tasks.map(({ item, activity, phase, title, label }) => {
        const detail = activity.tool === INSPIRATION_REVIEW_ACTIVITY
          ? { meta: activity.detail, report: activity.output }
          : splitSpecialistDetail(activity.detail ?? '')
        const taskId = activity.specialist?.taskId
        // Records written before trajectories existed keep their inline disclosure.
        if (!onOpenSpecialist || !taskId) return <details className="specialist-step" key={item.id} data-phase={phase}>
          <summary><span className="specialist-state">{phase === 'running' ? <LoaderCircle size={13} className="spin" /> : phase === 'completed' ? <Check size={13}/> : <CircleAlert size={13}/>}</span><span className="specialist-title" title={title}>{title}</span><small>{activity.specialist?.peer ? '专员 ' + activity.specialist.peer + ' · ' : ''}{label}</small><ChevronRight size={13}/></summary>
          <div className="specialist-detail">
            {detail.meta ? <p className="specialist-meta">{detail.meta}</p> : null}
            {detail.report ? <div className="specialist-report"><ReplyMarkdown content={detail.report} className="agent-markdown" /></div> : null}
            {activity.files?.filter(file => !/\.bbmodel$/i.test(file.path)).map(file => <button key={file.path} type="button" className="agent-activity-path" disabled={!onOpenFile || file.operation === 'delete' || /^(?:[\\/]|[a-z]:[\\/]|\.\.(?:[\\/]|$))/i.test(file.path)} onClick={() => onOpenFile?.(file.path)}>{file.path}</button>)}
          </div>
        </details>
        // A receipt-backed row opens its own trajectory page; nothing expands in place.
        return <div className="specialist-step" key={item.id} data-phase={phase}>
          <button type="button" className="specialist-step-row" aria-label={`${title} · ${label}，查看工作记录`} onClick={() => onOpenSpecialist(taskId, title)}>
            <span className="specialist-state">{phase === 'running' ? <LoaderCircle size={13} className="spin" /> : phase === 'completed' ? <Check size={13}/> : <CircleAlert size={13}/>}</span>
            <span className="specialist-title" title={title}>{title}</span>
            <small>{activity.specialist?.peer ? '专员 ' + activity.specialist.peer + ' · ' : ''}{label}</small>
            <ChevronRight size={13}/>
          </button>
          {detail.meta ? <p className="specialist-meta">{detail.meta}</p> : null}
        </div>
      })}
    </div>
  </details>
}

export default function AgentActivityList({ items, preparation, humanizeActivity = value => value, onOpenFile, projectPath, onOpenSpecialist }: ActivityListProps) {
  const [open, setOpen] = useState<string>()
  const [expanded, setExpanded] = useState<ReplyModelSelection>()
  const models = [...new Set(items.flatMap(item => item.activity?.tool === 'workbench_specialist' ? (item.activity.files ?? []).map(file => file.path).filter(file => /\.bbmodel$/i.test(file)) : []))]
  const warnings = items.filter(item => item.notice?.key === PROVIDER_RETRY_WARNING_KEY)
  const specialistItems = items.filter(item => item.activity?.tool === 'workbench_specialist')
  const reviewItems = items.filter(item => item.activity?.tool === INSPIRATION_REVIEW_ACTIVITY)
  const steps = items.filter(item => item.notice?.key !== PROVIDER_RETRY_WARNING_KEY && item.activity?.tool !== 'workbench_specialist' && item.activity?.tool !== INSPIRATION_REVIEW_ACTIVITY &&
    (item.activity?.tool !== 'workbench_workflow' || item.notice || item.activity.status === 'failed' || item.kind === 'warning' || item.kind === 'error'))
  return <>
    <ActivitySteps items={steps} preparation={preparation} humanizeActivity={humanizeActivity} onOpenFile={onOpenFile} />
    {reviewItems.length > 0 && <SpecialistProgress items={reviewItems} label="多角色评审" />}
    {specialistItems.length > 0 && <SpecialistProgress items={specialistItems} onOpenFile={onOpenFile} onOpenSpecialist={onOpenSpecialist} />}
    {projectPath && models.map(file => <div key={file} className="workflow-model-output">
      <button type="button" className="agent-text-button" aria-expanded={open === file} onClick={() => setOpen(open === file ? undefined : file)}>
        {file.includes('/drafts/') ? '查看建模草稿' : '查看模型'} · {file.split('/').at(-1)}
      </button>
      {open === file && <ReplyModelCard projectPath={projectPath} path={file} caption={file.split('/').at(-1) ?? file} onExpand={setExpanded} />}
    </div>)}
    {expanded && <ReplyModelDialog selection={expanded} onClose={() => setExpanded(undefined)} />}
    {warnings.map(item => <div key={item.id} className="agent-notice warning" role="status">
      <CircleAlert size={14} aria-hidden="true" />
      <div><span>{humanizeActivity(item.content)}</span><AiNoticeDetails notice={item.notice} /></div>
    </div>)}
  </>
}

/** Quiet, bounded process history. Live rows update in place without expanding output. */
function ActivitySteps({ items, preparation, humanizeActivity, onOpenFile }: ActivityListProps & { humanizeActivity: (value: string) => string }) {
  const [expanded, setExpanded] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const current = (preparation ? items.slice(-1) : [...items].reverse()).find(item => item.status === 'running')
  const running = Boolean(current)
  useEffect(() => {
    const element = scroll.current
    if (element && follow.current && running) element.scrollTop = element.scrollHeight
  }, [items, expanded, running])
  if (!items.length) return null
  const preparationFailed = preparation && items.at(-1)?.status === 'error'
  const family = toolFamily(current?.activity?.tool)
  const { title, Icon } = preparation
    ? { title: preparationFailed ? '项目工具连接失败' : preparationLabel(items, running), Icon: preparationFailed ? CircleAlert : running ? LoaderCircle : Wrench }
    : current ? { title: activityTitle(current, current.content.split('\n')[0]), Icon: family ? family.icon : LoaderCircle } : summarizeActivity(items)
  const currentDetail = current?.activity?.detail || current?.activity?.command || current?.content.split('\n')[1] || '正在执行'
  const percent = activityPercent(current?.activity?.progress)
  return <section className={`agent-activity-list${preparation ? ' is-preparation' : ''}`} aria-label={preparation ? '任务准备' : '执行过程'}>
    <div className="agent-activity-header-row">
      <button type="button" className="agent-activity-heading" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <Icon className={Icon === LoaderCircle ? 'spin' : undefined} size={13} aria-hidden="true" />
        <span>{humanizeActivity(title)}</span>{expanded ? <ChevronDown className="agent-activity-chevron" size={12} aria-hidden="true" /> : <ChevronRight className="agent-activity-chevron" size={12} aria-hidden="true" />}
      </button>
      {current && !expanded ? <>
        {percent !== null ? <span className="agent-activity-meta">{percent}%</span> : null}
        <ActivityElapsed key={current.id} timing={current.timing} />
      </> : null}
    </div>
    {expanded ? <div className="agent-activity-scroll" ref={scroll} onScroll={() => { const e = scroll.current; if (e) follow.current = e.scrollHeight - e.scrollTop - e.clientHeight < 28 }}>
      {items.map(item => <ActivityRow key={item.id} item={item} normalize={humanizeActivity} onOpenFile={onOpenFile} />)}
    </div> : running && !preparation ? <div className="agent-activity-collapsed" role="status">{currentDetail}</div> : null}
  </section>
}
