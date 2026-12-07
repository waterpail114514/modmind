import { useEffect, useMemo, useRef, useState } from 'react'
import { diffIndices } from '../vendor/node-diff3/diff3.mjs'
import { collaborationBytes } from '../../../src/shared/collaboration'
import type { ProjectInfo, UiMode } from '../../../src/shared/types'
import FeatureFilePreview from '../../sdk/FeatureFilePreview'

type Change = { path:string; before?:string; after?:string; beforeSize?:number; afterSize?:number; overlap:boolean }
type Page = { fileCount:number; matching:number; overlaps:number; offset:number; files:Change[] }
type Excerpt = { path:string; before?:string; after?:string; binary:boolean }
export type PeerHit = {id:string;ownerId:string;title:string;error?:string}
type PeerPage = {peers:PeerHit[];offset:number;total:number;checked:number}
type Query = (input:Record<string,unknown>) => Promise<Page & { excerpts:Excerpt[] }>
const label = (file:Change) => !file.before ? '新增' : !file.after ? '删除' : '修改'

function differences(before:string, after:string) {
  const lines = (s:string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? []
  const a=lines(before), b=lines(after)
  if (a.length*b.length>640000 || a.length+b.length>3200) return undefined
  const rows:Array<{left?:number;right?:number;kind:string;text:string}>=[]
  let i=0,j=0
  for (const {buffer1:[l,n],buffer2:[r,m]} of diffIndices(a,b)) {
    while (i<l && j<r) { rows.push({left:i+1,right:j+1,kind:'context',text:b[j]}); i++; j++ }
    for(let k=0;k<n;k++) rows.push({left:i+1,kind:'remove',text:a[i++]})
    for(let k=0;k<m;k++) rows.push({right:j+1,kind:'add',text:b[j++]})
  }
  while(i<a.length && j<b.length) { rows.push({left:i+1,right:j+1,kind:'context',text:b[j]}); i++; j++ }
  return rows
}

export function ChangeContent({excerpt,project,uiMode}:{excerpt:Excerpt;project:ProjectInfo|null;uiMode:UiMode}) {
  const rows=useMemo(()=>differences(excerpt.before??'',excerpt.after??''),[excerpt])
  if (excerpt.binary) return <p>此文件为二进制或超过 64 KiB，可核对大小与摘要。</p>
  return <>
    {rows ? <pre className="co-patch" aria-label="逐行差异" tabIndex={0}>{rows.map((r,i)=><span className={'co-patch-line '+r.kind} key={i}><i>{r.left}</i><i>{r.right}</i><b>{r.kind==='add'?'+':r.kind==='remove'?'−':' '}</b><code>{r.text.replace(/\r?\n$/,'')||' '}</code></span>)}</pre>
    : <><details><summary>查看原文</summary><pre>{excerpt.before}</pre></details><details><summary>查看提交内容</summary><pre>{excerpt.after}</pre></details></>}{project && excerpt.before !== undefined && <div aria-label="变更前的文件预览"><FeatureFilePreview file={{project,path:excerpt.path,origin:'review',content:excerpt.before}} uiMode={uiMode}/></div>}
    {project && excerpt.after !== undefined && <FeatureFilePreview file={{project,path:excerpt.path,origin:'review',content:excerpt.after}} uiMode={uiMode}/>}
</>
}

export function SubmissionChanges({query,related,openPeer,project,uiMode}:{query:Query;related:(path:string,offset:number)=>Promise<PeerPage>;openPeer:(peer:PeerHit)=>void;project:ProjectInfo|null;uiMode:UiMode}) {
  const [filter,setFilter]=useState({search:'',offset:0,conflictsOnly:false}),[page,setPage]=useState<Page>()
  const [peers,setPeers]=useState<{rows:PeerHit[];checked:number;total:number}>(),[finding,setFinding]=useState(false)
  const lookup=useRef(0)
  const [selected,select]=useState<Change>(),[excerpt,setExcerpt]=useState<Excerpt>(),[error,setError]=useState(''),[attempt,retry]=useState(0)
  useEffect(()=>{
    let live=true
    setError('');setPage(undefined);select(undefined)
    const timer=setTimeout(()=>{void query({...filter,filesOnly:true}).then(result=>{if(live)setPage(result)}).catch(e=>{if(live)setError(String(e.message??e))})},120)
    return ()=>{live=false;clearTimeout(timer)}
  },[query,filter,attempt])
  useEffect(()=>{
    let live=true;lookup.current++;setFinding(false);setPeers(undefined);setExcerpt(undefined)
    if(selected)void query({path:selected.path}).then(r=>{if(live)setExcerpt(r.excerpts[0])}).catch(e=>{if(live)setError(String(e.message??e))})
    return ()=>{live=false}
  },[query,selected,attempt])
  const findPeers=async()=>{
    if(!selected || finding)return
    const token=++lookup.current
    setFinding(true);setError('')
    try{
      const result=await related(selected.path,peers?.checked??0)
      if(token===lookup.current)setPeers({rows:[...(peers?.rows??[]),...result.peers],checked:result.offset+result.checked,total:result.total})
    }catch(e){if(token===lookup.current)setError(String((e as Error).message))}
    finally{if(token===lookup.current)setFinding(false)}
  }
  return <section className="co-changes" aria-label="提交的文件变更">
    <div className="co-change-tools"><input aria-label="搜索变更路径" placeholder="搜索文件或模组" value={filter.search} onChange={e=>setFilter({...filter,offset:0,search:e.target.value})}/>
    <label><input type="checkbox" checked={filter.conflictsOnly} onChange={e=>setFilter({...filter,offset:0,conflictsOnly:e.target.checked})}/>只看双方改动</label></div>
    {error && <p role="alert">{error} <button className="text-button" onClick={()=>retry(n=>n+1)}>重试</button></p>}
    {!page && !error && <p role="status">正在读取变更清单…</p>}
    {page && <><p role="status">{page.fileCount} 个文件变更{page.overlaps>0 && ' · '+page.overlaps+' 个也被其他人修改'}</p>
      {page.files.map(f=><div key={f.path}><button className="co-change-file" aria-expanded={selected?.path===f.path} onClick={()=>select(selected?.path===f.path?undefined:f)}>
        <strong>{label(f)}</strong><span>{f.path}</span><small>{f.overlap?'双方改动':/\.jar$/i.test(f.path)?'模组 JAR':collaborationBytes(f.afterSize??f.beforeSize)}</small></button>
        {selected?.path===f.path && <div className="co-change-content"><p>{collaborationBytes(f.beforeSize)} → {collaborationBytes(f.afterSize)}{excerpt?.binary && ' · SHA-256 '+(f.after??f.before)?.slice(0,12)}</p>
          {excerpt?.path===f.path?<ChangeContent excerpt={excerpt} project={project} uiMode={uiMode}/>:!error && <p>正在读取文件…</p>}
          {(!peers || peers.checked<peers.total) && <button className="text-button" disabled={finding} onClick={()=>void findPeers()}>{finding?'正在检查团队提交…':peers?'继续检查团队提交':'查找同改此文件的提交'}</button>}
          {peers && <div className="co-peer-hits"><small>已检查 {peers.checked} / {peers.total} 份待审提交</small>{peers.rows.length===0 && <span>本批没有其他人修改此文件</span>}{peers.rows.map(hit=><button className="text-button" key={hit.ownerId+hit.id} onClick={()=>openPeer(hit)}>{hit.title}{hit.error && ' · 读取失败'}</button>)}</div>}
        </div>}</div>)}
      {page.matching===0 && <p>没有匹配的文件</p>}
      {page.matching>100 && <div className="co-change-pages"><button disabled={!filter.offset} onClick={()=>setFilter({...filter,offset:filter.offset-100})}>上一页</button><span>{filter.offset+1}–{filter.offset+page.files.length} / {page.matching}</span><button disabled={filter.offset+page.files.length>=page.matching} onClick={()=>setFilter({...filter,offset:filter.offset+100})}>下一页</button></div>}</>}
  </section>
}
