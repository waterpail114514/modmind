import { Fragment } from 'react'
import { type accountQuotaBalance, groupQuotaCredits } from '../../../shared/quotaCredits'
import { forkThread, threadSnapshot } from '../chatMenuActions'
import { ThreadContextMenu, type ThreadAction } from './ThreadContextMenu'
import { useThreadOrganization } from './useThreadOrganization'
import { usePromptDialog } from './InteractionDialogs'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  Boxes,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleStop,
  Clock3,
  Code2,
  Download,
  Ellipsis,
  Folder,
  FolderOpen,
  Gamepad2,
  History,
  LayoutGrid,
  LoaderCircle,
  MessageSquareText,
  Moon,
  Pin,
  Search,
  Settings,
  SquarePen,
  Sun,
  Sword,
  UserRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import type {
  AiProjectRun,
  AiSurface,
  ConversationSummary,
  ProjectInfo,
  RecentProjectEntry,
} from '../../../shared/types'
import type { NavigationEntry } from '../navigationDefinitions'
import { useFeatureNotice } from '../useFeatureStore'
import { FeatureStatusBadge, featureStatusLabels } from './FeatureStatusBadge'
import { useSidebarProjects } from './useSidebarProjects'
import { describeClientFailure } from '../../../shared/clientFailure'
import './conversationRail.css'

type Action = { thread?: Entry; label: string; run: () => void | Promise<unknown>; danger?: boolean }
type Panel = 'home' | 'chats' | 'settings'
type Entry = { project: ProjectInfo; row: ConversationSummary }
type Menu = {
  kind: 'context' | 'tools' | 'account'
  anchor: HTMLElement
  x: number
  y: number
  actions?: Action[]
  focus: boolean
}
interface Props {
  notice?: {view:string;label:string}
  tools: NavigationEntry[]
  pinIds: string[]
  onPin: (id: string) => void
  onOrder: (source: string, target: string, after: boolean) => void
  onTool: (item: NavigationEntry) => void
  onStore: (showNotices?: boolean) => void
  onCreateProject: () => void
  onRenameProject: (project: ProjectInfo) => void
  onAccount: () => void
  onTheme: () => void
  dark: boolean
  connected: boolean
  username?: string
  renderAvatar: (placement: 'rail' | 'menu') => React.ReactNode
  quota?: ReturnType<typeof accountQuotaBalance>
  update?: { label: string; onClick: () => void }
  onDelete: (project: ProjectInfo, row: ConversationSummary) => Promise<boolean>
  projects: ProjectInfo[]
  expandedProjects: ReadonlySet<string> | null
  onToggleProject: (path: string) => void
  project: ProjectInfo | null
  view: string
  surface: AiSurface
  showChats: boolean
  selected?: string
  onNavigate: (panel: Panel) => void
  onTab: (tab: AiSurface) => void
  onOpen: (
    project: ProjectInfo,
    surface: AiSurface,
    row?: ConversationSummary,
    create?: boolean,
    discussion?: boolean,
  ) => Promise<void>
  onChange: (project: ProjectInfo, row: ConversationSummary) => void
}
export const isPinnableRailTool = (id: string): boolean => id !== 'features'
const builtinIcons: Partial<Record<string, LucideIcon>> = {
  code: Code2,
  'item-editor': Sword,
  'modpack-mod-list': Boxes,
  minecraft: Gamepad2,
}
const surfaceName = (s: AiSurface) => (s === 'workspace' ? '工作' : '灵感')
const themeName = (dark: boolean) => (dark ? '切换浅色模式' : '切换深色模式')
function age(date: string) {
  const m = Math.max(0, Math.floor((Date.now() - Date.parse(date)) / 60000))
  return m < 1
    ? '刚刚'
    : m < 60
      ? m + ' 分钟前'
      : m < 1440
        ? Math.floor(m / 60) + ' 小时前'
        : Math.floor(m / 1440) + ' 天前'
}
function taskMark(run?: AiProjectRun) {
  if (!run) return
  if (run.status === 'approval') return { Icon: CircleAlert, css: 'pending', label: '待确认' }
  if (run.status === 'queued') return { Icon: Clock3, css: 'queued', label: '排队中' }
  if (run.status === 'stopping') return { Icon: CircleStop, css: 'stopped', label: '停止中' }
  return { Icon: LoaderCircle, css: 'running', label: '运行中' }
}
export function ConversationRail(props: Props) {
  const { project, surface, tools, pinIds, showChats } = props
  const { newCount, updateIds } = useFeatureNotice()
  const featureNotice = [newCount && `${newCount} 个新功能`, updateIds.size && `${updateIds.size} 个可更新`].filter(Boolean).join('，')
  const openStore = () => props.onStore(Boolean(featureNotice))
  const [archive, setArchive] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [search, setSearchText] = useState('')
  const [foldedSearchProjects, setFoldedSearchProjects] = useState(new Set<string>())
  const organization = useThreadOrganization()
  const { prompt, dialog: promptDialog } = usePromptDialog()
  const [showAll, setShowAll] = useState(new Set<string>())
  const [library, setLibrary] = useState<RecentProjectEntry[]>([])
  const [error, setError] = useState('')
  const [version, bump] = useState(0)
  const [menu, setMenu] = useState<Menu>()
  const [editing, setEditing] = useState<Entry>()
  const [name, setName] = useState('')
  const [tip, setTip] = useState<{ x: number; y: number; label: string; entry?: Entry; status?: string }>()
  const menuEl = useRef<HTMLDivElement>(null)
  const tipEl = useRef<HTMLDivElement>(null)
  const searchEl = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const hoverClose = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const hoverOnly = useRef(false)
  const dragging = useRef('')
  const [drop, setDrop] = useState<{ id: string; after: boolean }>()
  const toolsButton = useRef<HTMLButtonElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const projectOrder = useRef<string[]>([])
  const [activePath, setActivePath] = useState('')
  const actionId = useRef(0)
  const [renderedChats, setRenderedChats] = useState(showChats)
  const [closingChats, setClosingChats] = useState(false)
  const [animatePanelOpen, setAnimatePanelOpen] = useState(false)
  const prevShowChats = useRef(showChats)
  useEffect(() => {
    const wasOpen = prevShowChats.current
    prevShowChats.current = showChats
    if (showChats) {
      if (!wasOpen) setAnimatePanelOpen(true)
      setClosingChats(false)
      setRenderedChats(true)
      return
    }
    if (!renderedChats) return
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      setClosingChats(false)
      setRenderedChats(false)
      return
    }
    setClosingChats(true)
    const closeTimer = window.setTimeout(() => {
      setClosingChats(false)
      setRenderedChats(false)
    }, 230)
    return () => window.clearTimeout(closeTimer)
  }, [showChats, renderedChats])
  useEffect(() => {
    let disposed = false
    if (showChats)
      void window.modmind.project
        .listLibrary()
        .then((list) => {
          if (!disposed) setLibrary(list)
        })
        .catch(() => undefined)
    return () => {
      disposed = true
    }
  }, [props.projects, showChats, version])
  const byPath = new Map(props.projects.map((p) => [p.path, p]))
  if (project) byPath.set(project.path, project)
  for (const item of library) if (item.project && !byPath.has(item.path)) byPath.set(item.path, item.project)
  const pinned = new Set(library.filter((item) => item.pinned).map((item) => item.path))
  const order = [...new Set([...projectOrder.current.filter((p) => byPath.has(p)), ...byPath.keys()])]
  useEffect(() => {
    projectOrder.current = order
  }, [JSON.stringify(order)])
  const paths = [...order].sort((a, b) => Number(pinned.has(b)) - Number(pinned.has(a)))
  const scopeKey = (path: string) => JSON.stringify([surface, path])
  const query = search.trim().toLocaleLowerCase()
  const projectExpanded = (path: string) => props.expandedProjects?.has(path) ?? (path === project?.path)
  function setSearch(value: string) {
    setSearchText(value)
    setFoldedSearchProjects(new Set())
  }
  const { groups, refresh } = useSidebarProjects(
    query || archive ? paths : paths.filter(projectExpanded),
    showChats,
    version,
  )
  function clearTip() {
    clearTimeout(timer.current)
    clearTimeout(leaveTimer.current)
    setTip(undefined)
  }
  function dismiss(focus = false) {
    clearTip()
    clearTimeout(hoverClose.current)
    hoverOnly.current = false
    if (focus && menu?.anchor.isConnected) menu.anchor.focus({ preventScroll: true })
    setMenu(undefined)
  }
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      clearTimeout(leaveTimer.current)
      clearTimeout(hoverClose.current)
    },
    [],
  )
  useEffect(() => {
    clearTip()
    setMenu(undefined)
    setError('')
  }, [showChats, surface])
  useEffect(() => {
    if (searchOpen) searchEl.current?.focus()
  }, [searchOpen])
  useEffect(() => {
    if (editing) {
      dialog.current?.showModal()
      dialog.current?.querySelector('input')?.select()
    }
  }, [editing])
  useLayoutEffect(() => {
    const element = menuEl.current
    if (!menu || !element) return
    const place = () => {
      const rect = menu.anchor.getBoundingClientRect()
      const x = menu.kind === 'context' ? menu.x : rect.right + 9
      const y =
        menu.kind === 'context' ? menu.y : menu.kind === 'account' ? rect.bottom - element.offsetHeight : rect.top
      element.style.left = Math.max(6, Math.min(x, innerWidth - element.offsetWidth - 6)) + 'px'
      element.style.top = Math.max(6, Math.min(y, innerHeight - element.offsetHeight - 6)) + 'px'
    }
    place()
    if (menu.focus) element.querySelector('button')?.focus({ preventScroll: true })
    const outside = (e: PointerEvent) => {
      if (!element.contains(e.target as Node) && !menu.anchor.contains(e.target as Node)) dismiss()
    }
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return
      const focusInMenu = element.contains(document.activeElement) || menu.anchor.contains(document.activeElement)
      if (e.key === 'Escape' || (e.key === 'Tab' && menu.kind === 'context')) {
        if (e.key === 'Escape') e.preventDefault()
        dismiss(focusInMenu)
        return
      }
      if (!focusInMenu) return
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
      e.preventDefault()
      const items = [...element.querySelectorAll('button:not(:disabled)')] as HTMLButtonElement[]
      const index = items.indexOf(document.activeElement as HTMLButtonElement)
      items[
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? items.length - 1
            : (index + items.length + (e.key === 'ArrowUp' ? -1 : 1)) % items.length
      ]?.focus()
    }
    window.addEventListener('resize', place)
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('keydown', key)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('keydown', key)
    }
  }, [menu])
  useLayoutEffect(() => {
    if (tip?.entry && tipEl.current) {
      const el = tipEl.current
      el.style.left = Math.max(6, Math.min(tip.x, innerWidth - el.offsetWidth - 6)) + 'px'
      el.style.top = Math.max(6, Math.min(tip.y, innerHeight - el.offsetHeight - 6)) + 'px'
    }
  }, [tip])
  function act(action: () => void | Promise<unknown>) {
    dismiss()
    setError('')
    void Promise.resolve()
      .then(action)
      .catch((e) => setError(describeClientFailure(e)))
  }
  function context(anchor: HTMLElement, actions: Action[], x?: number, y?: number) {
    clearTip()
    clearTimeout(hoverClose.current)
    hoverOnly.current = false
    const r = anchor.getBoundingClientRect()
    setMenu({ kind: 'context', anchor, x: x ?? r.right, y: y ?? r.top, actions, focus: true })
  }
  function contextEvents(actions: Action[]) {
    return {
      onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
        e.preventDefault()
        e.stopPropagation()
        context(e.currentTarget, actions, e.clientX, e.clientY)
      },
      onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => {
        if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          e.stopPropagation()
          context(e.currentTarget, actions)
        }
      },
    }
  }
  function openOnHover(kind: 'tools' | 'account', anchor: HTMLElement) {
    if (dragging.current || menu?.kind === 'context') return
    clearTimeout(hoverClose.current)
    if (menu?.anchor === anchor) return
    clearTip()
    hoverOnly.current = true
    setMenu({ kind, anchor, x: 0, y: 0, focus: false })
  }
  function leavePopup(next: EventTarget | null) {
    if (!hoverOnly.current || (next instanceof Node && (menuEl.current?.contains(next) || menu?.anchor.contains(next))))
      return
    clearTimeout(hoverClose.current)
    hoverClose.current = setTimeout(() => {
      if (hoverOnly.current) {
        setMenu(undefined)
        hoverOnly.current = false
      }
    }, 190)
  }
  function popup(kind: 'tools' | 'account', anchor: HTMLElement, focus: boolean) {
    clearTip()
    clearTimeout(hoverClose.current)
    if (menu?.anchor === anchor && hoverOnly.current) {
      hoverOnly.current = false
      if (focus) menuEl.current?.querySelector('button')?.focus()
      return
    }
    hoverOnly.current = false
    setMenu(menu?.anchor === anchor ? undefined : { kind, anchor, x: 0, y: 0, focus })
  }
  async function open(
    owner: ProjectInfo,
    target: AiSurface,
    row?: ConversationSummary,
    create = false,
    discussion = false,
  ) {
    const ticket = ++actionId.current
    clearTip()
    setError('')
    setActivePath(owner.path)
    try {
      await props.onOpen(owner, target, row, create, discussion)
      if (row && organization.flags({project:owner,row}).unread) organization.update({project:owner,row},{unread:false})
      if (ticket === actionId.current) {
        setArchive(false)
        bump((n) => n + 1)
      }
    } finally {
      if (ticket === actionId.current) setActivePath('')
    }
  }
  function swapArchive() {
    setArchive((value) => !value)
    setSearch('')
    if (!showChats) props.onNavigate('chats')
  }
  function create(target: AiSurface, p = project, discussion = false) {
    if (p) return open(p, target, undefined, true, discussion)
    props.onCreateProject()
  }
  const chatActions: Action[] = [
    { label: '新建工作对话', run: () => create('workspace') },
    { label: '新建灵感对话', run: () => create('inspiration') },
    { label: archive ? '显示当前对话' : '查看已归档', run: swapArchive },
    { label: '新建只读讨论', run: () => create('workspace', project, true) },
  ]
  // The avatar itself opens the page; the menu keeps the same entry plus theme, so both paths agree.
  const accountActions: Action[] = [
    { label: '个人主页', run: props.onAccount },
    { label: '设置', run: () => props.onNavigate('settings') },
    { label: themeName(props.dark), run: props.onTheme },
  ]
  function projectActions(p: ProjectInfo): Action[] {
    return [
      { label: '打开项目', run: () => open(p, surface) },
      { label: '新建工作对话', run: () => create('workspace', p) },
      { label: '新建灵感对话', run: () => create('inspiration', p) },
      {
        label: pinned.has(p.path) ? '取消置顶项目' : '置顶项目',
        run: async () => {
          await window.modmind.project.pinRecent(p.path, !pinned.has(p.path))
          bump((n) => n + 1)
        },
      },
      { label: '重命名项目…', run: () => props.onRenameProject(p) },
    ]
  }
  async function change(e: Entry, type: 'pin' | 'rename' | 'archive') {
    const api = window.modmind.conversations,
      { row, project: p } = e
    const updated =
      type === 'pin'
        ? await api.pin(p.path, row.id, !row.pinned)
        : type === 'rename'
          ? await api.rename(p.path, row.id, name.trim())
          : await api.archive(p.path, row.id, !row.archived)
    props.onChange(p, updated)
    setEditing(undefined)
    bump((n) => n + 1)
  }
  function rowActions(e: Entry): Action[] {
    return [{ label: e.row.title, thread: e, run: () => open(e.project, e.row.surface, e.row) }]
  }
  async function threadAction(e: Entry, action: ThreadAction, value?: string) {
    const {project: owner, row} = e
    const flags = organization.flags(e)
    switch (action) {
      case 'rename': setName(row.title); setEditing(e); return
      case 'pin': case 'archive': return change(e, action)
      case 'unread': return organization.update(e, {unread: !flags.unread})
      case 'section': return organization.update(e, {section: value})
      case 'newSection': {
        const section = await prompt({title:'新建分区',inputLabel:'分区名称',confirmLabel:'移入分区'})
        if (section?.trim()) organization.update(e, {section:section.trim()})
        return
      }
      case 'fork': case 'namedFork': {
        const title = action === 'namedFork' ? await prompt({title:'创建聊天分支',inputLabel:'分支名称',value:row.title+'（分支）',confirmLabel:'创建'}) : undefined
        if (title === null) return
        const branch = await forkThread(e, title)
        props.onChange(owner, branch); bump(n => n + 1)
        return open(owner,branch.surface,branch)
      }
      case 'project': return open(owner,row.surface,row)
      case 'move': {
        const target = value && byPath.get(value)
        if (!target) return
        const moved = await window.modmind.conversations.move(owner.path, target.path, row.id)
        organization.update({project:target,row:moved}, flags)
        organization.update(e, { section: '', unread: false })
        props.onChange(owner, { ...row, archived: true })
        props.onChange(target, moved)
        bump(n => n + 1)
        if (!moved.archived) return open(target, moved.surface, moved)
        return
      }
      case 'copyTitle': return navigator.clipboard.writeText(row.title)
      case 'copyId': return navigator.clipboard.writeText(row.id)
      case 'copyText': return navigator.clipboard.writeText((await threadSnapshot(e)).markdown)
      case 'delete': {
        if (await props.onDelete(owner, row)) {
          props.onChange(owner, { ...row, archived: true })
          organization.update(e, { section: '', unread: false })
          bump(n => n + 1)
        }
        return
      }
    }
  }
  function railTip(el: HTMLElement, label: string) {
    if (menu || el.getAttribute('aria-expanded') === 'true') return
    clearTip()
    const r = el.getBoundingClientRect()
    setTip({ label, x: r.right + 5, y: r.top + r.height / 2 })
  }
  function sessionTip(el: HTMLElement, e: Entry, status?: string) {
    if (menu) return
    clearTimeout(timer.current)
    clearTimeout(leaveTimer.current)
    const show = () => {
      if (!el.isConnected) return
      const r = el.getBoundingClientRect()
      setTip({ entry: e, label: e.row.title, status, x: r.right + 8, y: r.top })
    }
    if (tip?.entry) show()
    else timer.current = setTimeout(show, 480)
  }
  function toolActions(t: NavigationEntry): Action[] {
    const label = t.id === 'features' ? '功能与下载' : t.label
    return [
      { label: '打开' + label, run: t.id === 'features' ? openStore : () => props.onTool(t) },
      ...(isPinnableRailTool(t.id)
        ? [{ label: pinIds.includes(t.id) ? '取消固定' : '固定到侧栏', run: () => props.onPin(t.id) }]
        : []),
    ]
  }
  function railButton(
    id: string,
    label: string,
    child: React.ReactNode,
    actions: Action[],
    click: (el: HTMLButtonElement, focus: boolean) => void,
    more?: 'tools' | 'account',
  ) {
    const reorderable = !more && isPinnableRailTool(id) && pinIds.includes(id) && id !== 'home' && id !== 'chats'
    const current = props.view === id || (id === 'tools' && props.view === 'features')
    return (
      <button
        key={id}
        draggable={reorderable || undefined}
        data-drop={drop?.id === id ? (drop.after ? 'after' : 'before') : undefined}
        onDragStart={(e) => {
          if (!reorderable) return
          dragging.current = id
          clearTip()
          setMenu(undefined)
          e.dataTransfer.effectAllowed = 'move'
          e.dataTransfer.setData('application/x-modmind-rail', id)
        }}
        onDragOver={(e) => {
          if (!reorderable || !dragging.current || dragging.current === id) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          const rect = e.currentTarget.getBoundingClientRect()
          setDrop({ id, after: e.clientY >= rect.top + rect.height / 2 })
        }}
        onDrop={(e) => {
          if (!dragging.current || !reorderable) return
          e.preventDefault()
          const r = e.currentTarget.getBoundingClientRect()
          props.onOrder(dragging.current, id, e.clientY >= r.top + r.height / 2)
          dragging.current = ''
          setDrop(undefined)
        }}
        onDragEnd={() => {
          dragging.current = ''
          setDrop(undefined)
        }}
        type="button"
        className="icon-button rail-button"
        ref={more === 'tools' ? toolsButton : undefined}
        data-onboarding-nav={id === 'chats' ? 'workspace' : id}
        data-tour={id === 'home' ? 'rail-home' : id === 'tools' ? 'rail-tools' : id === 'account' ? 'rail-account' : id === 'chats' ? 'rail-chats' : undefined}
        aria-label={label}
        aria-description={id === props.notice?.view ? props.notice.label : id === 'tools' && featureNotice ? featureNotice : undefined}
        aria-current={current ? 'page' : undefined}
        aria-expanded={more ? menu?.kind === more : undefined}
        aria-haspopup={more ? 'dialog' : undefined}
        onPointerEnter={(e) => {
          if (e.pointerType === 'touch' || dragging.current) return
          if (more) openOnHover(more, e.currentTarget)
          else railTip(e.currentTarget, label)
        }}
        onPointerLeave={(e) => {
          clearTip()
          if (more) leavePopup(e.relatedTarget)
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) railTip(e.currentTarget, id === 'tools' && featureNotice ? label + ' · ' + featureNotice : label)
        }}
        onBlur={clearTip}
        {...contextEvents(actions)}
        onClick={(e) => {
          clearTip()
          click(e.currentTarget, e.detail === 0)
        }}
        onKeyDown={(e) => {
          contextEvents(actions).onKeyDown(e)
          if (reorderable && e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
            e.preventDefault()
            const shown = pinIds.filter((k) => isPinnableRailTool(k) && directory.some((item) => item.id === k))
            const down = e.key === 'ArrowDown'
            const target = shown[shown.indexOf(id) + (down ? 1 : -1)]
            if (target) props.onOrder(id, target, down)
            return
          }
          if (more && e.key === 'ArrowDown') {
            e.preventDefault()
            popup(more, e.currentTarget, true)
          }
        }}
      >
        {child}
      </button>
    )
  }
  const directory = tools.filter((t) => !['workspace', 'inspiration', 'settings'].includes(t.id))
  const projectTools = directory.filter(tool => tool.id !== 'features')
  function toolRow(t: NavigationEntry) {
    const Icon = builtinIcons[t.id] ?? t.icon,
      pinnable = isPinnableRailTool(t.id),
      pinnedTool = pinnable && pinIds.includes(t.id),
      label = t.id === 'features' ? '功能与下载' : t.label
    const badge = t.id === 'features' && newCount > 0 ? 'new' : t.featureId && updateIds.has(t.featureId) ? 'update' : undefined
    return (
      <div key={t.id} className="popover-row" {...contextEvents(toolActions(t))}>
        <button className="popover-option" data-tool-id={t.id} aria-label={label} aria-description={badge && featureStatusLabels[badge]} onClick={() => act(t.id === 'features' ? openStore : () => props.onTool(t))}>
          <Icon />
          <span className="popover-tool-name"><span className="truncate">{label}</span>{badge && <FeatureStatusBadge kind={badge} />}{props.notice?.view===t.id && props.notice.label && <span className="thread-unread-dot" aria-label={props.notice.label}/>}</span>
        </button>
        {pinnable && (
          <button
            className="icon-button popover-pin"
            aria-label={(pinnedTool ? '取消固定' : '固定') + label}
            aria-pressed={pinnedTool}
            onClick={() => props.onPin(t.id)}
          >
            <Pin />
          </button>
        )}
      </div>
    )
  }
  const needleGroups = paths
    .map((path) => {
      const p = byPath.get(path)!,
        group = groups[path],
        key = scopeKey(path),
        expanded = query ? !foldedSearchProjects.has(path) : projectExpanded(path)
      const sectionOf = (row: ConversationSummary) => organization.flags({project:p,row}).section ?? ''
      const rows = (group?.rows ?? [])
        .filter(
          (r) =>
            r.surface === surface &&
            Boolean(r.archived) === archive &&
            (!query || r.title.toLocaleLowerCase().includes(query) || p.name.toLocaleLowerCase().includes(query)),
        )
        .sort((a, b) => sectionOf(a).localeCompare(sectionOf(b)) || Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt))
      if ((query || archive) && group && !group.error && !rows.length) return null
      const limitRows = !searchOpen && !query && !archive && rows.length > 5
      const showMore = showAll.has(key)
      const visibleRows = limitRows && !showMore
        ? rows.filter((row, index) => index < 5 || (path === project?.path && row.id === props.selected))
        : rows
      const pActions = projectActions(p)
      return (
        <section key={path} className="project-group" data-project-path={path}>
          <div className="group-line" {...contextEvents(pActions)}>
            <button
              type="button"
              className="group-head"
              aria-current={path === project?.path ? 'location' : undefined}
              aria-expanded={expanded}
              onClick={() => {
                if (!query) return props.onToggleProject(path)
                setFoldedSearchProjects((old) => {
                  const next = new Set(old)
                  if (next.has(path)) next.delete(path)
                  else next.add(path)
                  return next
                })
              }}
            >
              <ChevronRight className={expanded ? 'group-chevron expanded' : 'group-chevron'} />
              {expanded ? <FolderOpen /> : <Folder />}
              <span className="truncate">{p.name}</span>
            </button>
            <span className="row-actions">
              <button className="icon-button" aria-label="项目操作" onClick={(e) => context(e.currentTarget, pActions)}>
                <Ellipsis />
              </button>
            </span>
          </div>
          {expanded && (
            <div className="project-group-threads">
              {visibleRows.map((row, index) => {
                const entry = { project: p, row },
                  mark = taskMark(group?.runs.find((r) => r.conversationId === row.id)),
                  actions = rowActions(entry)
                return (
                  <Fragment key={row.id}>
                  {sectionOf(row) && (index === 0 || sectionOf(row) !== sectionOf(visibleRows[index-1])) && <div className="thread-section-title">{sectionOf(row)}</div>}
                  <div
                    className="session-line rail-thread"
                    {...contextEvents(actions)}
                    onPointerEnter={(e) => {
                      if (e.pointerType !== 'touch') sessionTip(e.currentTarget, entry, mark?.label)
                    }}
                    onPointerLeave={() => {
                      clearTimeout(timer.current)
                      leaveTimer.current = setTimeout(clearTip, 140)
                    }}
                    onFocus={(e) => {
                      if (e.target.matches(':focus-visible')) sessionTip(e.currentTarget, entry, mark?.label)
                    }}
                    onBlur={clearTip}
                  >
                    <button
                      type="button"
                      className="thread-row"
                      data-thread={row.id}
                      data-unread={organization.flags(entry).unread || undefined}
                      aria-current={path === project?.path && props.selected === row.id ? 'true' : undefined}
                      onClick={(e) =>
                        row.archived ? context(e.currentTarget, actions) : act(() => open(p, surface, row))
                      }
                    >
                      <span className="truncate">{row.title}</span>
                      <span className="row-marks">
                        {organization.flags(entry).unread && <i className="thread-unread-dot" aria-label="未读" />}
                        {row.pinned && <Pin />}
                        {mark && (
                          <span className={mark.css} title={mark.label} aria-label={mark.label}>
                            <mark.Icon />
                          </span>
                        )}
                      </span>
                    </button>
                    <span className="row-actions">
                      {!row.archived && (
                        <button
                          className="icon-button"
                          aria-label={(row.pinned ? '取消置顶' : '置顶') + row.title}
                          onClick={() => act(() => change(entry, 'pin'))}
                        >
                          <Pin />
                        </button>
                      )}
                      <button
                        className="icon-button"
                        aria-label={(row.archived ? '恢复' : '归档') + row.title}
                        onClick={() => act(() => change(entry, 'archive'))}
                      >
                        {row.archived ? <History /> : <Archive />}
                      </button>
                      <button
                        className="icon-button"
                        aria-haspopup="menu"
                        aria-label={row.title + '的操作'}
                        onClick={(e) => context(e.currentTarget, actions)}
                      >
                        <Ellipsis />
                      </button>
                    </span>
                  </div></Fragment>
                )
              })}
              {limitRows && (showMore || visibleRows.length < rows.length) && (
                <button
                  type="button"
                  className="more-threads"
                  aria-expanded={showMore}
                  onClick={() => setShowAll(old => {
                    const next = new Set(old)
                    if (next.has(key)) next.delete(key)
                    else next.add(key)
                    return next
                  })}
                >
                  {showMore ? '收起对话' : `还有 ${rows.length - visibleRows.length} 条对话`}
                  <ChevronDown aria-hidden="true" />
                </button>
              )}
              {group?.error ? (
                <div className="thread-empty" role="alert">
                  {group.error} <button onClick={refresh}>重试</button>
                </div>
              ) : (
                !rows.length && <div className="thread-empty">{group ? '暂无对话' : '读取中…'}</div>
              )}
            </div>
          )}
        </section>
      )
    })
    .filter(Boolean)
  return (
    <div className="mm-navigation">
      <aside className="tool-rail conversation-rail" aria-label="主侧栏">
        <nav className="tool-rail-nav" aria-label="常驻入口" data-tour="rail-primary">
          {railButton(
            'home',
            '主页',
            <FolderOpen />,
            [
              { label: '打开主页', run: () => props.onNavigate('home') },
              { label: '新建项目', run: props.onCreateProject },
            ],
            () => props.onNavigate('home'),
          )}
          {railButton(
            'chats',
            '对话',
            <>
              <MessageSquareText />
              {props.view !== 'chats' &&
                Object.values(groups).some((g) => g.runs.some((run) => run.status === 'approval')) && (
                  <span className="rail-alert" />
                )}
            </>,
            chatActions,
            () => props.onNavigate('chats'),
          )}
        </nav>
        {railButton(
          'tools',
          '功能',
          <><LayoutGrid />{featureNotice && <span className="rail-feature-dot" aria-hidden="true" />}</>,
          [
            {
              label: '浏览功能',
              run: () => {
                if (toolsButton.current) popup('tools', toolsButton.current, true)
              },
            },
            { label: '功能与下载', run: openStore },
          ],
          // The grid button opens the feature store directly; hover/keyboard/context keep the project tools popover.
          () => act(openStore),
          'tools',
        )}
        <div className="rail-separator" />
        <nav id="pinned-rail-nav" className="tool-rail-nav" aria-label="已固定工具">
          {(props.notice?.label && !pinIds.includes(props.notice.view) ? [...pinIds,props.notice.view] : pinIds).map((id) => {
            if (!isPinnableRailTool(id)) return null
            const t = directory.find((tool) => tool.id === id)
            if (!t) return null
            const Icon = builtinIcons[t.id] ?? t.icon
            return railButton(t.id, t.label, <><Icon />{props.notice?.view === t.id && props.notice.label && <span className="rail-feature-dot" aria-label={props.notice.label}/>}</>, toolActions(t), () => props.onTool(t))
          })}
        </nav>
        <div className="rail-footer">
          {props.update && (
            <button type="button" className="icon-button rail-update" aria-label={props.update.label}
              aria-haspopup="dialog" onClick={props.update.onClick}>
              <span className="rail-update-disc"><Download aria-hidden="true" /></span>
            </button>
          )}
          {railButton(
            'account',
            '账户',
            <>
              {props.renderAvatar('rail')}
              {!props.connected && <span className="rail-alert" />}
            </>,
            accountActions,
            // The avatar opens the account page; the menu stays on hover for theme and settings.
            () => props.onAccount(),
            'account',
          )}
        </div>
      </aside>
      {renderedChats && (
        <aside
          className="workbench-panel"
          id={showChats ? 'workbench-panel' : undefined}
          data-tour={showChats ? 'workbench-panel' : undefined}
          data-state={closingChats ? 'closing' : animatePanelOpen ? 'opening' : 'open'}
          aria-hidden={closingChats || undefined}
          aria-label="工作台侧栏"
        >
          <div className="workbench-panel-inner">
          <header className="panel-head">
            <h1>对话</h1>
            <button
              className="icon-button"
              aria-label="搜索对话"
              title="搜索对话"
              aria-expanded={searchOpen}
              onClick={() => {
                if (searchOpen) setSearch('')
                setSearchOpen(!searchOpen)
              }}
            >
              <Search />
            </button>
            <button
              className="icon-button"
              aria-label={'新建' + surfaceName(surface) + '对话'}
              onClick={() => act(() => create(surface))}
            >
              <SquarePen />
            </button>
          </header>
          <div className="panel-tabs" data-active={surface} role="tablist" aria-label="工作台视图">
            {(['workspace', 'inspiration'] as const).map((tab) => (
              <button
                key={tab}
                id={'mm-tab-' + tab}
                role="tab"
                aria-selected={tab === surface}
                tabIndex={tab === surface ? 0 : -1}
                aria-controls="mm-thread-list"
                onClick={() => {
                  setSearch('')
                  props.onTab(tab)
                }}
                onKeyDown={(e) => {
                  if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) {
                    e.preventDefault()
                    const next =
                      e.key === 'Home'
                        ? 'workspace'
                        : e.key === 'End'
                          ? 'inspiration'
                          : surface === 'workspace'
                            ? 'inspiration'
                            : 'workspace'
                    setSearch('')
                    props.onTab(next)
                    document.getElementById('mm-tab-' + next)?.focus()
                  }
                }}
              >
                {surfaceName(tab)}
              </button>
            ))}
          </div>
          {searchOpen && (
            <div className="thread-search">
              <input
                ref={searchEl}
                type="search"
                placeholder={'搜索' + surfaceName(surface) + '对话…'}
                aria-label={'搜索' + surfaceName(surface) + '对话'}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          )}
          <div
            className="thread-scroll"
            id="mm-thread-list"
            role="tabpanel"
            aria-labelledby={'mm-tab-' + surface}
            aria-busy={Boolean(activePath)}
            {...contextEvents(chatActions)}
            onScroll={clearTip}
          >
            {needleGroups.length ? (
              needleGroups
            ) : (
              <div className="thread-empty">
                {archive && !query ? '暂无已归档对话' : query ? '没有匹配的对话' : '暂无项目'}
              </div>
            )}
          </div>
          <button className="archive-switch" aria-pressed={archive} onClick={swapArchive}>
            {archive ? '返回当前对话列表' : '已归档'}
          </button>
          </div>
        </aside>
      )}
      {menu && (
        <div
          ref={menuEl}
          onPointerEnter={() => clearTimeout(hoverClose.current)}
          onPointerLeave={(e) => {
            if (menu.kind !== 'context') leavePopup(e.relatedTarget)
          }}
          className={menu.kind === 'context' ? (menu.actions?.[0]?.thread ? 'context-list thread-context-shell' : 'context-list') : 'popover'}
          data-kind={menu.kind}
          role={menu.kind === 'context' ? 'menu' : 'dialog'}
          aria-label={menu.kind === 'tools' ? '更多工具' : menu.kind === 'account' ? '账户菜单' : '侧栏操作'}
        >
          {menu.kind === 'context' ? (
            menu.actions?.[0]?.thread ? <ThreadContextMenu entry={menu.actions[0].thread} projects={[...byPath.values()]} {...organization.flags(menu.actions[0].thread)} unread={!!organization.flags(menu.actions[0].thread).unread} sections={organization.sections} run={(action, value) => act(() => threadAction(menu.actions![0].thread!, action, value))} /> : menu.actions?.map((a) => (
              <button
                key={a.label}
                type="button"
                role="menuitem"
                className={a.danger ? 'danger' : undefined}
                onClick={() => act(a.run)}
              >
                {a.label}
              </button>
            ))
          ) : menu.kind === 'tools' ? (
            <>
              {projectTools.length > 0 && <div className="popover-tool-list">
                <span className="popover-caption">项目工具</span>
                {projectTools.map(toolRow)}
              </div>}
              <div className="popover-tool-footer">
                {directory.filter((t) => t.id === 'features').map(toolRow)}
              </div>
            </>
          ) : (
            <>
              <div className="account-person">
                {props.renderAvatar('menu')}
                <div>
                  <strong>{props.username || 'ModMind'}</strong>
                  {!props.connected ? <small className="disconnected">设备未连接</small>
                    : props.quota?.status === 'custom-provider' ? <small>自定义 API</small>
                    : <small className="account-quota" title="ModMind 额度">
                      {props.quota?.credits ? `◈ ${groupQuotaCredits(props.quota.credits)}` : '—'}
                    </small>}
                </div>
              </div>
              <div className="popover-divider" />
              {accountActions.map((a, i) => {
                const Icon = [UserRound, Settings, props.dark ? Sun : Moon][i]
                const tourId = i === 0 ? 'account-menu-profile' : i === 1 ? 'account-menu-settings' : 'account-menu-theme'
                return (
                  <div key={a.label} className="popover-row">
                    <button className="popover-option" data-tour={tourId} onClick={() => act(a.run)}>
                      <Icon />
                      {a.label}
                    </button>
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}
      {tip &&
        !menu &&
        (tip.entry ? (
          <div
            id="mm-session-tip"
            role="tooltip"
            ref={tipEl}
            className="session-tip"
            style={{ left: tip.x, top: tip.y }}
            onPointerEnter={() => clearTimeout(leaveTimer.current)}
            onPointerLeave={clearTip}
          >
            <div className="session-tip-head">
              <strong>{tip.label}</strong>
              <time>{age(tip.entry.row.updatedAt)}</time>
            </div>
            <div className="session-tip-meta">
              <span>
                <FolderOpen />
                {tip.entry.project.name}
              </span>
              <span>
                {surfaceName(tip.entry.row.surface)}
                {tip.entry.row.archived ? ' · 已归档' : tip.status ? ' · ' + tip.status : ''}
              </span>
            </div>
          </div>
        ) : (
          <div className="rail-tip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
            {tip.label}
          </div>
        ))}
      {editing && (
        <dialog ref={dialog} className="modal" onCancel={() => setEditing(undefined)}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              act(() => change(editing, 'rename'))
            }}
          >
            <h2>重命名对话</h2>
            <label>
              对话名称
              <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
            </label>
            <div className="modal-actions">
              <button type="button" onClick={() => setEditing(undefined)}>
                取消
              </button>
              <button disabled={!name.trim()}>保存</button>
            </div>
          </form>
        </dialog>
      )}
      {promptDialog}
      {error && (
        <div className="navigation-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{error}</span>
          <button type="button" className="icon-button" aria-label="关闭提示" onClick={() => setError('')}><X aria-hidden="true" /></button>
        </div>
      )}
    </div>
  )
}
