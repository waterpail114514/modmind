import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Archive, Bookmark, Check, ChevronRight, Copy, Eye, FolderInput, FolderOpen, GitBranch, List, Pencil, Pin, Plus, Share, SquareArrowOutUpRight, Trash2, Undo2, type LucideIcon } from 'lucide-react'
import type { ProjectInfo } from '../../../shared/types'
import type { ChatEntry } from '../chatMenuActions'
export type ThreadAction = 'rename'|'pin'|'unread'|'project'|'move'|'section'|'newSection'|'fork'|'namedFork'|'copyTitle'|'copyText'|'copyId'|'archive'|'delete'
interface Item { label: string; icon: LucideIcon; action?: ThreadAction; value?: string; sub?: Item[]; key?: string; separator?: boolean; danger?: boolean }
export function ThreadContextMenu({ entry, unread, section, sections, projects, run }: {
  entry: ChatEntry; unread: boolean; section?: string; sections: string[]; projects: ProjectInfo[]; run: (action: ThreadAction, value?: string) => void
}) {
  const { row, project } = entry
  const targets = projects.filter(candidate => candidate.path !== project.path)
  const [sub, setSub] = useState<{ label: string; x: number; y: number }>()
  const root = useRef<HTMLDivElement>(null), child = useRef<HTMLDivElement>(null), anchor = useRef<HTMLButtonElement>()
  const items: Item[] = [
    {label:'重命名',icon:Pencil,key:'R',action:'rename'},
    {label:row.pinned?'取消置顶':'置顶',icon:Pin,key:'P',action:'pin'},
    {label:unread?'标记为已读':'标记为未读',icon:Eye,key:'U',action:'unread'},
    {label:'打开所属项目',icon:FolderOpen,action:'project'},
    ...(targets.length ? [{label:'移动到其他项目',icon:FolderInput,sub:targets.map(p => ({
      label: targets.some(other => other !== p && other.name === p.name) ? p.name + ' · ' + p.path : p.name,
      icon:FolderOpen, action:'move' as const, value:p.path
    }))}] : []),
    {label:'分区',icon:List,sub:[{label:'无分区',icon:section?List:Check,action:'section',value:''},...sections.map(s=>({label:s,icon:section===s?Check:Bookmark,action:'section' as const,value:s})),{label:'新建分区…',icon:Plus,action:'newSection'}]},
    {label:'创建聊天分支',icon:GitBranch,separator:true,sub:[{label:'从当前记录创建',icon:GitBranch,action:'fork'},{label:'命名并创建…',icon:Pencil,action:'namedFork'}]},
    {label:'复制',icon:Copy,sub:[{label:'复制对话内容',icon:Copy,action:'copyText'},{label:'复制标题',icon:Copy,action:'copyTitle'},{label:'复制对话 ID',icon:Copy,action:'copyId'}]},
    {label:row.archived?'取消归档':'归档',icon:row.archived?Undo2:Archive,separator:true,key:'A',action:'archive'},
    {label:'永久删除',icon:Trash2,danger:true,action:'delete'}
  ]
  function reveal(item: Item, el: HTMLButtonElement) {
    if (!item.sub) { setSub(undefined); return }
    const rect=el.getBoundingClientRect(), width=Math.min(224,innerWidth-16)
    anchor.current=el
    setSub({label:item.label,x:rect.right+width+8<innerWidth?rect.right:Math.max(6,rect.left-width),y:Math.max(6,Math.min(rect.top,innerHeight-Math.min(innerHeight-12,item.sub.length*31+10)-6))})
  }
  const focusChild=useRef(false)
  useLayoutEffect(() => {
    const panel = child.current
    if (!sub || !panel) return
    // A top-layer submenu is positioned against the viewport even when the
    // parent menu's backdrop filter establishes a fixed-position container.
    panel.popover = 'manual'
    if (!panel.matches(':popover-open')) panel.showPopover()
    if (focusChild.current) {
      panel.querySelector('button')?.focus({ preventScroll: true })
      focusChild.current = false
    }
  }, [sub])
  function keydown(e: KeyboardEvent<HTMLDivElement>) {
    if(e.altKey||e.ctrlKey||e.metaKey)return
    const target=e.target as HTMLElement, inChild=!!child.current?.contains(target)
    if(inChild && ['ArrowLeft','Escape'].includes(e.key)){e.preventDefault();e.stopPropagation();setSub(undefined);anchor.current?.focus();return}
    if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
      const buttons=Array.from((inChild?child:root).current!.querySelectorAll<HTMLButtonElement>(':scope > button'))
      const i=buttons.indexOf(target as HTMLButtonElement)
      e.preventDefault();e.stopPropagation()
      buttons[e.key==='Home'?0:e.key==='End'?buttons.length-1:(i+buttons.length+(e.key==='ArrowUp'?-1:1))%buttons.length]?.focus();return
    }
    const item=items.find(i=>i.key?.toLowerCase()===e.key.toLowerCase())
    if(!inChild && item?.action){e.preventDefault();e.stopPropagation();run(item.action)}
    if(!inChild && e.key==='ArrowRight'){const i=items.find(v=>v.label===target.closest('button')?.getAttribute('aria-label'));if(i?.sub){e.preventDefault();focusChild.current=true;reveal(i,target.closest('button')!)}}
  }
  function button(item: Item, nested=false) {
    const Icon=item.icon
    return <button key={item.label+String(item.value??'')} type="button" role="menuitem" aria-label={item.label} aria-haspopup={item.sub?'menu':undefined} aria-expanded={item.sub?sub?.label===item.label:undefined}
      className={item.danger?'danger':undefined} data-divider={item.separator||undefined}
      onPointerEnter={e=>{if(!nested)reveal(item,e.currentTarget)}} onClick={e=>{if(item.sub){focusChild.current=e.detail===0;reveal(item,e.currentTarget)}else if(item.action)run(item.action,item.value)}}>
      <Icon size={15}/><span>{item.label}</span>{item.sub?<ChevronRight size={13}/>:item.key?<kbd>{item.key}</kbd>:null}</button>
  }
  return <div ref={root} className="thread-context-menu" onKeyDown={keydown}>{items.map(item=>button(item))}
    {sub && <div ref={child} className="thread-context-sub" role="menu" aria-label={sub.label} style={{left:sub.x,top:sub.y}}>{items.find(i=>i.label===sub.label)?.sub?.map(i=>button(i,true))}</div>}
  </div>
}
