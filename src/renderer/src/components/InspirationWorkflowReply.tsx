import AgentQuestionCard from './AgentQuestionCard'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, Copy, Pencil, RotateCcw, X } from 'lucide-react'
import type { InspirationChatMessage } from '../../../shared/types'
import { inspirationQuestionContext } from '../../../shared/agentQuestion'
import type { InspirationFeatures } from '../../../shared/inspirationFeatures'
import type { InspirationWorkflowRecord } from '../../../shared/inspirationKnowledge'
import { inspirationPromptHandoff, parseInspirationWorkflow } from '../../../shared/inspirationWorkflow'
import { ReplyMarkdown } from './ReplyImages'
import './inspiration-workflow.css'
import { splitInspirationFollowups } from '../inspirationFollowups'

export default function InspirationWorkflowReply({ message, features, projectPath, conversationId, generation, latest, busy,
  getAttachmentPaths, promptDraft, onPromptDraftChange, onSend, onHandoff, onEdit, onSource, onCollect, showHandoffTip = false, onDismissHandoffTip }: {
  message: InspirationChatMessage; features: InspirationFeatures; projectPath: string; conversationId: string; generation: number
  latest: boolean; busy: boolean; getAttachmentPaths: () => string[]
  promptDraft?: string; onPromptDraftChange: (text: string | undefined) => void
  onSend: (text: string) => Promise<void> | void; onHandoff: (text: string) => Promise<void>; onEdit: (text: string | undefined) => void; onSource: (href: string) => void
  onCollect: (text: string) => void; showHandoffTip?: boolean; onDismissHandoffTip?: () => void
}): React.JSX.Element {
  const displayText = message.content
  const selection = message.inspirationFeatures ?? features
  const [record, setRecord] = useState<InspirationWorkflowRecord | null>(null)
  const identity = useMemo(() => ({ conversationId, turnId: message.turnId ?? '', generation: message.generation ?? generation }), [conversationId, message.turnId, message.generation, generation])
  const confirmed = record?.conversationId === conversationId && record.turnId === identity.turnId && record.generation === identity.generation && record.status !== 'staged'
  const artifact = message.inspirationArtifact && confirmed && record.workflow ? { workflow: record.workflow, finalized: true } : message.inspirationArtifact
  const preview = useMemo(() => artifact ? {
    protocol: true, complete: artifact.finalized, reply: displayText,
    promptText: artifact.workflow.prompt?.text ?? '', candidates: artifact.workflow.knowledgeCandidates,
    value: artifact.workflow, error: undefined
  } : parseInspirationWorkflow(displayText, selection), [displayText, selection, artifact])

  const complete = preview.complete && message.isFinal && message.status === 'completed'
  const editing = promptDraft !== undefined
  const [error, setError] = useState('')
  const [handingOff, setHandingOff] = useState(false)
  const [knowledgeOpen, setKnowledgeOpen] = useState(false)
  const [knowledgeBusy, setKnowledgeBusy] = useState(false)
  const lookup = message.isFinal && message.status === 'completed' && (Boolean(message.inspirationArtifact) || preview.complete)
  const loadToken = useRef(0)
  useEffect(() => {
    const token = ++loadToken.current
    if (!lookup || !identity.turnId || !window.modmind.inspiration.readWorkflow) return
    void window.modmind.inspiration.readWorkflow(projectPath, identity).then(value => {
      if (loadToken.current === token) {
        setRecord(value)
        if (!value && preview.candidates.length) setError('知识预览记录不可用，请重新整理；提示词仍可使用')
      }
    }).catch(e => { if (loadToken.current === token) setError(e instanceof Error ? e.message : String(e)) })
    return () => { loadToken.current++ }
  }, [lookup, identity, projectPath, message.inspirationArtifact?.finalized])
  const promptText = message.promptEdit ?? preview.promptText
  const reason = !latest ? '仅最新提示词可交给工作台' : !complete
    ? preview.error ?? (message.status === 'streaming' ? '提示词仍在生成' : '回答未完整生成，请重试')
    : preview.value?.prompt?.state !== 'ready' ? '请先补齐关键要求' : ''
  const handoff = async (): Promise<void> => {
    setHandingOff(true)
    setError('')
    try {
      await onHandoff(inspirationPromptHandoff(promptText, getAttachmentPaths()))
      onDismissHandoffTip?.()
    } catch (e) {
      setError(`交接失败：${e instanceof Error ? e.message : String(e)}`)
    } finally { setHandingOff(false) }
  }
  const saveKnowledge = async (edits: Array<{ index: number; title: string; content: string }>, undo = false): Promise<void> => {
    setKnowledgeBusy(true); setError('')
    try { setRecord(await window.modmind.inspiration.commitWorkflow(projectPath, identity, edits, undo)) }
    catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      // A partial failure may have durably recorded the selected edits, but not saved the notes.
      const refreshed = await window.modmind.inspiration.readWorkflow(projectPath, identity).catch(() => null)
      if (refreshed) setRecord(refreshed)
    } finally { setKnowledgeBusy(false) }
  }
  if (!preview.protocol) return <><ReplyMarkdown className="agent-markdown" content={splitInspirationFollowups(displayText).content} onSource={onSource} />{message.isFinal && message.status === 'completed' && !busy ? <button className="message-action" type="button" onClick={() => onCollect(splitInspirationFollowups(displayText).content)}>收藏方案</button> : null}</>
  return <>
    {preview.reply ? <ReplyMarkdown className="agent-markdown" content={preview.reply} onSource={onSource} /> : null}
    {preview.promptText || message.promptEdit !== undefined ? <section className="inspiration-prompt-artifact" aria-label="提示词">
      <header><strong>提示词</strong></header>
      {editing ? <textarea aria-label="编辑提示词" maxLength={20000} value={promptDraft} onChange={event => onPromptDraftChange(event.target.value)} />
        : <div className="inspiration-prompt-body"><ReplyMarkdown className="agent-markdown" content={promptText} onSource={onSource} /></div>}
      <footer><div className="inspiration-prompt-tools">
        <button type="button" title="复制提示词" onClick={() => void navigator.clipboard.writeText(promptDraft ?? promptText).catch(() => setError('复制失败，请选择正文复制'))}><Copy size={14} />复制</button>
        {complete && !busy ? editing ? <><button type="button" disabled={!promptDraft.trim()} onClick={() => { onEdit(promptDraft); onPromptDraftChange(undefined) }}>保存编辑</button><button type="button" onClick={() => onPromptDraftChange(undefined)}>取消</button></>
          : <button type="button" onClick={() => onPromptDraftChange(promptText)}><Pencil size={14} />编辑</button> : null}
        {message.promptEdit !== undefined && !editing ? <button type="button" title="恢复 AI 版本" onClick={() => onEdit(undefined)}><RotateCcw size={14} /></button> : null}
      </div><button type="button" className="primary-button" title={reason || '新建工作台对话并填入提示词'} disabled={Boolean(reason) || busy || handingOff || editing || !promptText.trim()} onClick={() => void handoff()}>{handingOff ? '正在交接…' : '交给工作台'}</button></footer>
      {showHandoffTip && complete && latest && !busy && !editing && !reason && promptText.trim() ? <div className="inspiration-handoff-tip" role="note">
        <span>点「交给工作台」会新建对话并填入方案，确认后即可发送。</span>
        <button type="button" onClick={() => onDismissHandoffTip?.()}>知道了</button>
      </div> : null}
      {latest && reason && message.status !== 'streaming' ? <p className="inspiration-workflow-error" role="status">{reason}</p> : null}
    </section> : null}
    {complete && latest && !busy && preview.value && (preview.value.questions.length > 0 || preview.value.suggestions.length > 0) ? <AgentQuestionCard
      key={`${identity.conversationId}:${identity.turnId}:${identity.generation}`}
      request={{ id: `${identity.turnId}:followup`, questions: preview.value.questions.map(q => ({ id: q.id, header: '', question: q.text, isSecret: false,
        options: q.options.map(option => ({ label: option.label, description: option.reason ?? '' })) })) }}
      active mode="followup" requiredIds={preview.value.questions.filter(q => q.blocking).map(q => q.id)}
      suggestions={preview.value.suggestions}
      onAnswer={(answers, suggestions) => {
        const lines = preview.value!.questions.filter(q => answers[q.id]?.trim()).map(q => {
          const answer = answers[q.id]
          return `${inspirationQuestionContext(q.text, q.options, answer)}\n我的选择：${answer}`
        })
        lines.push(...suggestions.map(suggestion => `采用建议：${suggestion.text}`))
        if (lines.length) return onSend(lines.join('\n\n'))
      }}
    /> : null}
    {preview.candidates.length || record?.changes.length || record?.error ? <div className="inspiration-workflow-knowledge-action">
      <button type="button" onClick={() => setKnowledgeOpen(true)}><BookOpen size={15} />知识更新</button>
      {record?.status === 'saved' ? <><span>已保存</span><button type="button" disabled={knowledgeBusy} onClick={() => void saveKnowledge([], true)}>撤销</button></> : record?.status === 'undone' ? <span>已撤销</span> : null}
    </div> : null}
    {preview.error || error ? <p className="inspiration-workflow-error" role="alert">{error || preview.error}{preview.error && latest ? <button type="button" disabled={busy} onClick={() => onSend('保留已确定的需求，通过灵感台结果工具重新提交上一轮产物，不增加功能。')}>重新整理</button> : null}</p> : null}
    {knowledgeOpen ? <KnowledgePreview preview={preview.candidates} record={record} complete={Boolean(complete)} busy={knowledgeBusy} error={error}
      onClose={() => setKnowledgeOpen(false)} onSave={edits => void saveKnowledge(edits)} onUndo={() => void saveKnowledge([], true)} /> : null}
  </>
}

function KnowledgePreview({ preview, record, complete, busy, error, onClose, onSave, onUndo }: {
  preview: Array<{ title?: string; content?: string }>; record: InspirationWorkflowRecord | null; complete: boolean; busy: boolean; error: string
  onClose: () => void; onSave: (edits: Array<{ index: number; title: string; content: string }>) => void; onUndo: () => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selected, setSelected] = useState<Record<number, boolean>>({})
  const [edits, setEdits] = useState<Record<number, { title: string; content: string }>>({})
  const [editing, setEditing] = useState(false)
  const items = record?.changes.length ? record.changes : preview
  const saved = record?.status === 'saved' || record?.status === 'undone'
  useEffect(() => { setEdits({}); setSelected({}); setEditing(false) }, [record])
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialog.current?.showModal()
    return () => { dialog.current?.close(); if (previous?.isConnected) previous.focus({ preventScroll: true }) }
  }, [])
  const chosen = items.map((item, index) => ({ index, title: edits[index]?.title ?? item.title ?? '', content: edits[index]?.content ?? item.content ?? '' })).filter(item => selected[item.index] !== false)
  return createPortal(<dialog ref={dialog} className="inspiration-workflow-knowledge-dialog" aria-label="项目知识更新" onCancel={event => { event.preventDefault(); if (!busy) onClose() }}>
    <header><strong>项目知识更新</strong><button type="button" aria-label="关闭知识更新" title="关闭" disabled={busy} onClick={onClose}><X size={18} /></button></header>
    <div className="inspiration-workflow-knowledge-body">{items.map((item, index) => <section key={index}>
      <div className="inspiration-knowledge-item-heading">{complete && !saved ? <input type="checkbox" aria-label={`保存${item.title}`} checked={selected[index] !== false} onChange={event => setSelected(current => ({ ...current, [index]: event.target.checked }))} /> : null}
        {editing ? <input aria-label={`知识标题 ${index + 1}`} maxLength={120} value={edits[index]?.title ?? item.title ?? ''} onChange={event => setEdits(current => ({ ...current, [index]: { title: event.target.value, content: current[index]?.content ?? item.content ?? '' } }))} /> : <strong>{item.title}</strong>}
      </div>{record?.changes[index]?.before ? <details><summary>查看原有内容</summary><ReplyMarkdown className="agent-markdown" content={record.changes[index].before!.content} /></details> : null}
      {editing ? <textarea aria-label={`知识内容 ${index + 1}`} maxLength={20000} value={edits[index]?.content ?? item.content ?? ''} onChange={event => setEdits(current => ({ ...current, [index]: { title: current[index]?.title ?? item.title ?? '', content: event.target.value } }))} /> : <ReplyMarkdown className="agent-markdown" content={edits[index]?.content ?? item.content ?? ''} />}
    </section>)}{error || record?.error ? <p className="inspiration-workflow-error" role="alert">{error || record?.error}</p> : null}</div>
    <footer><button type="button" disabled={!complete || busy || saved} onClick={() => setEditing(current => !current)}>{editing ? '结束编辑' : '编辑内容'}</button><div>
      <button type="button" disabled={busy} onClick={onClose}>{saved ? '关闭' : '暂不保存'}</button>
      {record?.status === 'saved' ? <button type="button" disabled={busy} onClick={onUndo}>撤销保存</button> : record?.status === 'undone' ? null : <button type="button" className="primary-button" disabled={!complete || busy || !record?.changes.length || !chosen.length || chosen.some(c => !c.title.trim() || !c.content.trim())} onClick={() => onSave(chosen)}>{busy ? '保存中…' : !complete ? '正在整理…' : `确认保存 · ${chosen.length} 项`}</button>}
    </div></footer>
  </dialog>, document.body)
}
