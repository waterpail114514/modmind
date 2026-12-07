import { useEffect, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, MessageCircleQuestion, Pencil, X } from 'lucide-react'
import type { AgentQuestionAnswers, WorkbenchQuestionRequest } from '../../../shared/agentQuestion'
import type { InspirationSuggestion } from '../../../shared/inspirationWorkflow'
import './workbench-questions.css'

export default function AgentQuestionCard({ request, active, remaining = 1, mode = 'request', requiredIds = [], suggestions = [], onEdit, onAnswer, onDismiss }: {
  request: Pick<WorkbenchQuestionRequest, 'id' | 'questions' | 'replyBy' | 'surface'>
  active: boolean
  remaining?: number
  mode?: 'request' | 'followup'
  requiredIds?: string[]
  suggestions?: InspirationSuggestion[]
  onEdit?: () => void
  onAnswer: (answers: AgentQuestionAnswers, suggestions: InspirationSuggestion[]) => Promise<void> | void
  onDismiss?: () => Promise<void> | void
}): React.JSX.Element {
  const [questionIndex, setQuestionIndex] = useState(0)
  const [remainingSeconds, setRemainingSeconds] = useState(() => request.replyBy === undefined ? 0 : Math.max(0, Math.ceil((request.replyBy - Date.now()) / 1000)))
  const [choices, setChoices] = useState<Record<string, string | null>>({})
  const [drafts, setDrafts] = useState<AgentQuestionAnswers>({})
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const draftInput = useRef<HTMLTextAreaElement>(null)
  const question = request.questions[questionIndex]
  const draft = question ? drafts[question.id] ?? '' : ''
  const choice = question && choices[question.id]
  const inspiration = mode === 'followup' || request.surface === 'inspiration'
  const writeInOption = inspiration && question && question.options.length > 0
  const writing = choice === null
  const showDraft = !writeInOption || writing
  const selectedOption = writeInOption || !draft.trim() ? choice : undefined
  const writeInRadio = useRef<HTMLInputElement>(null)
  const secretInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (writing && writeInRadio.current === document.activeElement && !writeInRadio.current?.matches(':focus-visible')) {
      (draftInput.current ?? secretInput.current)?.focus()
    }
  }, [writing, question?.id])
  const answerLimit = mode === 'followup' ? 2_000 : 16_000
  useEffect(() => {
    const input = draftInput.current
    if (!input) return
    input.style.height = 'auto'
    input.style.height = `${Math.min(input.scrollHeight, 84)}px`
  }, [draft, question?.id, showDraft])
  useEffect(() => {
    const update = (): void => setRemainingSeconds(request.replyBy === undefined ? 0 : Math.max(0, Math.ceil((request.replyBy - Date.now()) / 1000)))
    update()
    if (request.replyBy === undefined) return
    const timer = window.setInterval(update, 250)
    return () => window.clearInterval(timer)
  }, [request.replyBy])
  const waiting = mode === 'request' && active && remainingSeconds > 0
  const answers = Object.fromEntries(request.questions.map(({ id }) => {
    const text = drafts[id]?.trim() ?? ''
    return [id, inspiration ? choices[id] ?? text : text || choices[id] || '']
  }))
  const answeredCount = Object.values(answers).filter(Boolean).length
  const selectedSuggestions = suggestions.filter(s => checkedIds.includes(s.id))
  const suggestionsOnly = answeredCount === 0 && selectedSuggestions.length > 0
  const missingRequiredIndex = request.questions.findIndex(q => requiredIds.includes(q.id) && !answers[q.id])
  const missingCurrent = question && requiredIds.includes(question.id) && !answers[question.id]
  let nextIndex: number | undefined
  let actionLabel = active ? '发送' : '放入输入框'
  if (mode === 'followup') {
    if (questionIndex < request.questions.length - 1) {
      nextIndex = questionIndex + 1
      actionLabel = answers[question.id] || requiredIds.includes(question.id) ? '下一题' : '跳过此题'
    } else if (!suggestionsOnly && !missingCurrent && missingRequiredIndex >= 0) {
      nextIndex = missingRequiredIndex
      actionLabel = `补答第 ${missingRequiredIndex + 1} 题`
    } else {
      actionLabel = suggestionsOnly && request.questions.length ? '仅提交建议' : '继续整理'
    }
  }
  const canProceed = suggestionsOnly || (nextIndex === undefined ? answeredCount > 0 && missingRequiredIndex === -1 : !missingCurrent)
  const submit = async (): Promise<void> => {
    if (submitting.current || !canProceed) return
    if (nextIndex !== undefined) {
      setQuestionIndex(nextIndex)
      return
    }
    submitting.current = true
    setBusy(true)
    setError('')
    try { await onAnswer(answers, selectedSuggestions) }
    catch (error) { setError(error instanceof Error ? error.message : '回答未发送，请重试') }
    finally { submitting.current = false; setBusy(false) }
  }
  const dismiss = (): void => { void Promise.resolve().then(onDismiss).catch(() => setError('未能关闭，请重试')) }
  const draftFields = question && <>
    {writeInOption ? <label className="workbench-question-write-in">
      <input ref={writeInRadio} type="radio" name={`${request.id}:${question.id}`} checked={writing} disabled={busy} onChange={() => setChoices(value => ({ ...value, [question.id]: null }))} />
      <span className="workbench-question-number" aria-hidden="true">{question.options.length + 1}</span>
      自己填写
    </label> : null}
    {showDraft ? <label className="workbench-question-draft">{!writeInOption && <Pencil size={15} aria-hidden="true" />}{question.isSecret
      ? <input key={question.id} ref={secretInput} type="password" autoComplete="off" aria-label={question.question} placeholder={writeInOption ? '填写回答' : '或自行撰写回复'} maxLength={answerLimit} disabled={busy} value={draft} onChange={event => setDrafts(value => ({ ...value, [question.id]: event.target.value }))} />
      : <textarea key={question.id} ref={draftInput} rows={1} aria-label={question.question} placeholder={writeInOption ? '例如：我都要' : '或自行撰写回复'} maxLength={answerLimit} disabled={busy} value={draft} onChange={event => setDrafts(value => ({ ...value, [question.id]: event.target.value }))} />}</label> : null}
  </>
  const title = question ? '问题' : suggestions.length === 1 ? '要采用这条建议吗？' : '想采用哪些建议？'
  return <section className={`workbench-questions${mode === 'followup' ? ' workbench-questions-followup' : ''}`} aria-label={mode === 'followup' ? '需求追问' : '等待你的回答'}>
    <div className="workbench-questions-heading">
      <span className="workbench-questions-title"><MessageCircleQuestion size={14} />{title}{remaining > 1 ? <span> · {remaining} 组</span> : null}</span>
      {request.questions.length > 1 ? <div className="workbench-question-navigation" aria-label="切换问题">
        <button type="button" aria-label="上一题" disabled={busy || questionIndex === 0} onClick={() => setQuestionIndex(index => index - 1)}><ChevronLeft size={14} /></button>
        <span aria-live="polite">{questionIndex + 1} / {request.questions.length}</span>
        <button type="button" aria-label="下一题" disabled={busy || questionIndex === request.questions.length - 1} onClick={() => setQuestionIndex(index => index + 1)}><ChevronRight size={14} /></button>
      </div> : null}
      <small className="workbench-question-status" aria-live="off">{mode === 'followup' ? '' : waiting ? `${remainingSeconds} 秒后自动继续` : active ? '任务继续中 · 可补答' : '任务已结束'}</small>
      {onDismiss ? <button type="button" className="workbench-question-close" title="关闭问题" aria-label="关闭问题" disabled={busy} onClick={dismiss}><X size={14} /></button> : null}
    </div>
    <form onChange={onEdit} onSubmit={event => { event.preventDefault(); void submit() }}>
      <div className="workbench-questions-body">
        {question && <fieldset key={question.id} disabled={busy}>
          <legend>{question.question}</legend>
          {question.options.length ? <div className="workbench-question-options">{question.options.map((option, index) => <label key={index} className={selectedOption === option.label ? 'selected' : undefined}>
            <input type="radio" name={`${request.id}:${question.id}`} checked={selectedOption === option.label} onChange={() => {
              setChoices(value => ({ ...value, [question.id]: option.label }))
              if (!writeInOption) setDrafts(value => ({ ...value, [question.id]: '' }))
            }} />
            <span className="workbench-question-number" aria-hidden="true">{index + 1}</span>
            <span className="workbench-question-option-text">{option.label}
              {mode === 'followup' && <Check className="workbench-question-check" size={14} aria-hidden="true" />}
              {option.description ? <small>{option.description}</small> : null}
            </span>
          </label>)}</div> : null}
        </fieldset>}
        {suggestions.length > 0 && question && <div className={`workbench-question-write-row${writeInOption ? ' with-write-in' : ''}`}>{draftFields}</div>}
        {suggestions.length > 0 && <fieldset className="workbench-question-suggestions" aria-label="可选建议" disabled={busy}>
          {question && suggestions.length > 1 && <legend>还想采用哪些建议？</legend>}
          {suggestions.map(suggestion => <label key={suggestion.id} title={suggestion.reason || undefined}>
            <input type="checkbox" checked={checkedIds.includes(suggestion.id)} onChange={event => {
              const { checked } = event.currentTarget
              setCheckedIds(current => checked ? [...current, suggestion.id] : current.filter(id => id !== suggestion.id))
            }} />
            <span>{suggestion.text}</span>
          </label>)}
        </fieldset>}
      </div>
      <div className={`workbench-questions-footer${writeInOption ? ' with-write-in' : ''}`}>
        {suggestions.length === 0 && draftFields}
        {onDismiss ? <button type="button" className="workbench-question-skip" disabled={busy} onClick={dismiss}>跳过</button> : null}
        <button type="submit" className="workbench-question-send" title={!canProceed && missingCurrent ? '请先回答这道关键问题' : undefined} disabled={busy || !canProceed}>{busy ? '发送中…' : actionLabel}</button>
      </div>
      {error ? <div className="workbench-question-error" role="alert">{error}</div> : null}
    </form>
  </section>
}

