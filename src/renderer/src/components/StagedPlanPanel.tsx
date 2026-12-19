import { useCallback, useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Play, Plus, RefreshCw, RotateCcw, SkipForward, Trash2, X } from 'lucide-react'
import { currentStageIndex, type StagedPlan, type StagedPlanStage } from '../../../shared/stagedPlan'
import type { StagedPlanCreateInput } from '../../../shared/stagedPlanApi'
import './staged-plan.css'

const message = (error: unknown): string => error instanceof Error ? error.message : String(error)
const STATUS_TEXT: Record<string, string> = {
  pending: '待开始', running: '执行中', reviewing: '待审核', repairing: '修复中', done: '已完成', held: '已暂停', skipped: '已跳过'
}

interface StageDraft { title: string; prompt: string; acceptance: string; confirmBeforeStart: boolean; carrySummary: boolean }
const draftOf = (stage: StagedPlanStage): StageDraft => ({
  title: stage.title, prompt: stage.prompt, acceptance: stage.acceptance ?? '',
  confirmBeforeStart: stage.confirmBeforeStart === true, carrySummary: stage.carrySummary === true
})
const emptyDraft = (): StageDraft => ({ title: '', prompt: '', acceptance: '', confirmBeforeStart: false, carrySummary: false })

export default function StagedPlanPanel({ projectPath, onClose }: { projectPath: string; onClose: () => void }): React.JSX.Element {
  const api = window.modmind.stagedPlans
  const [plans, setPlans] = useState<StagedPlan[]>([])
  const [selectedId, setSelectedId] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [creating, setCreating] = useState(false)
  const [newTitle, setNewTitle] = useState('')
  const [newStage, setNewStage] = useState<StageDraft>(emptyDraft())
  const [editingId, setEditingId] = useState<string | undefined>()
  const [editDraft, setEditDraft] = useState<StageDraft>(emptyDraft())

  const load = useCallback(async () => {
    const list = await api.list(projectPath)
    setPlans(list)
    setSelectedId(current => current && list.some(plan => plan.id === current) ? current : list[0]?.id)
  }, [api, projectPath])

  useEffect(() => {
    void load().catch(reason => setError(message(reason)))
    const timer = window.setInterval(() => { void load().catch(() => undefined) }, 3000)
    return () => window.clearInterval(timer)
  }, [load])

  const plan = plans.find(item => item.id === selectedId)
  const activeIndex = plan ? currentStageIndex(plan) : -1

  const run = async (action: () => Promise<void>): Promise<void> => {
    setBusy(true); setError(''); setNotice('')
    try { await action(); await load() } catch (reason) { setError(message(reason)) } finally { setBusy(false) }
  }

  const createPlan = (): void => void run(async () => {
    const input: StagedPlanCreateInput = {
      title: newTitle.trim() || '待办工程',
      autoAdvance: true,
      stages: [{ title: newStage.title.trim() || '阶段 1', prompt: newStage.prompt.trim() || '（请填写本阶段提示词）', ...(newStage.acceptance.trim() ? { acceptance: newStage.acceptance.trim() } : {}) }]
    }
    const created = await api.create(projectPath, input)
    setSelectedId(created.id); setCreating(false); setNewTitle(''); setNewStage(emptyDraft())
    setNotice('已创建待办工程，请编辑提示词后点「开始阶段」')
  })

  const saveEdit = (planId: string, stageId: string): void => void run(async () => {
    await api.updateStage(projectPath, planId, stageId, {
      title: editDraft.title, prompt: editDraft.prompt,
      acceptance: editDraft.acceptance, confirmBeforeStart: editDraft.confirmBeforeStart, carrySummary: editDraft.carrySummary
    })
    setEditingId(undefined)
  })

  const startStage = (planId: string): void => void run(async () => {
    const result = await api.startStage(projectPath, planId)
    setNotice('已在「阶段会话」中开始：' + result.conversationId)
  })

  const badge = (stage: StagedPlanStage): string => STATUS_TEXT[stage.status] ?? stage.status

  return (
    <aside className="staged-plan-panel" aria-label="待办工程">
      <header className="staged-plan-header">
        <strong>待办工程</strong>
        <span className="staged-plan-header-actions">
          <button type="button" title="刷新" aria-label="刷新" onClick={() => void load().catch(reason => setError(message(reason)))}><RefreshCw size={14} /></button>
          <button type="button" title="关闭" aria-label="关闭" onClick={onClose}><X size={15} /></button>
        </span>
      </header>

      {error ? <p className="staged-plan-error" role="alert">{error}</p> : null}
      {notice ? <p className="staged-plan-notice" role="status">{notice}</p> : null}

      {!plans.length && !creating ? (
        <div className="staged-plan-empty">
          <p>还没有待办工程。把后续几个阶段的提示词先写下来，当前阶段验收通过后会按顺序开新会话继续。</p>
          <button type="button" className="staged-plan-primary" onClick={() => setCreating(true)}><Plus size={14} />新建待办工程</button>
        </div>
      ) : null}

      {creating ? (
        <section className="staged-plan-create">
          <label>工程名称<input value={newTitle} placeholder="例如：配方系统迭代" onChange={event => setNewTitle(event.target.value)} /></label>
          <label>第一阶段标题<input value={newStage.title} placeholder="例如：实现基础配方" onChange={event => setNewStage({ ...newStage, title: event.target.value })} /></label>
          <label>第一阶段提示词<textarea rows={4} value={newStage.prompt} placeholder="描述本阶段要做什么、产出什么" onChange={event => setNewStage({ ...newStage, prompt: event.target.value })} /></label>
          <div className="staged-plan-row">
            <button type="button" className="staged-plan-primary" disabled={busy} onClick={createPlan}>创建</button>
            <button type="button" disabled={busy} onClick={() => setCreating(false)}>取消</button>
          </div>
        </section>
      ) : null}

      {plans.length ? (
        <div className="staged-plan-list">
          {plans.map(item => (
            <button key={item.id} type="button" className={item.id === selectedId ? 'active' : ''} onClick={() => { setSelectedId(item.id); setEditingId(undefined) }}>
              {item.title}
            </button>
          ))}
          <button type="button" className="staged-plan-add" onClick={() => setCreating(true)}><Plus size={13} />新建</button>
        </div>
      ) : null}

      {plan ? (
        <section className="staged-plan-body">
          <div className="staged-plan-meta">
            <strong>{plan.title}</strong>
            <label className="staged-plan-toggle">
              <input type="checkbox" checked={plan.autoAdvance} disabled={busy} onChange={event => void run(async () => { await api.setAutoAdvance(projectPath, plan.id, event.target.checked) })} />
              自动推进
            </label>
            <button type="button" title="删除待办工程" aria-label="删除待办工程" disabled={busy} onClick={() => void run(async () => { await api.remove(projectPath, plan.id); setSelectedId(undefined) })}><Trash2 size={13} /></button>
          </div>

          <ol className="staged-plan-stages">
            {plan.stages.map((stage, index) => (
              <li key={stage.id} className={`staged-plan-stage status-${stage.status}`}>
                <div className="staged-plan-stage-head">
                  <span className="staged-plan-index">{index + 1}</span>
                  <span className="staged-plan-title">{stage.title}</span>
                  <span className="staged-plan-badge">{badge(stage)}</span>
                </div>
                <p className="staged-plan-prompt">{stage.prompt}</p>
                {stage.acceptance ? <p className="staged-plan-acceptance">验收点：{stage.acceptance}</p> : null}
                {stage.pausedReason && stage.status === 'held' ? <p className="staged-plan-paused">暂停原因：{stage.pausedReason}</p> : null}
                {stage.summary ? <details className="staged-plan-summary"><summary>上一阶段摘要</summary><pre>{stage.summary}</pre></details> : null}

                {editingId === stage.id ? (
                  <div className="staged-plan-edit">
                    <label>标题<input value={editDraft.title} onChange={event => setEditDraft({ ...editDraft, title: event.target.value })} /></label>
                    <label>提示词<textarea rows={4} value={editDraft.prompt} onChange={event => setEditDraft({ ...editDraft, prompt: event.target.value })} /></label>
                    <label>验收点（可选）<input value={editDraft.acceptance} onChange={event => setEditDraft({ ...editDraft, acceptance: event.target.value })} /></label>
                    <label className="staged-plan-toggle"><input type="checkbox" checked={editDraft.confirmBeforeStart} onChange={event => setEditDraft({ ...editDraft, confirmBeforeStart: event.target.checked })} />审核通过后需我确认才开始</label>
                    <label className="staged-plan-toggle"><input type="checkbox" checked={editDraft.carrySummary} onChange={event => setEditDraft({ ...editDraft, carrySummary: event.target.checked })} />新会话附带上一阶段摘要</label>
                    <div className="staged-plan-row">
                      <button type="button" className="staged-plan-primary" disabled={busy} onClick={() => saveEdit(plan.id, stage.id)}>保存</button>
                      <button type="button" disabled={busy} onClick={() => setEditingId(undefined)}>取消</button>
                    </div>
                  </div>
                ) : (
                  <div className="staged-plan-actions">
                    {stage.status === 'pending' && index === activeIndex ? (
                      <button type="button" className="staged-plan-primary" disabled={busy} onClick={() => startStage(plan.id)}><Play size={13} />开始阶段</button>
                    ) : null}
                    {stage.status === 'held' ? (
                      <button type="button" className="staged-plan-primary" disabled={busy} onClick={() => void run(async () => { await api.retryStage(projectPath, plan.id) })}><RotateCcw size={13} />重试</button>
                    ) : null}
                    {stage.status === 'pending' && editingId !== stage.id ? (
                      <button type="button" disabled={busy} onClick={() => { setEditingId(stage.id); setEditDraft(draftOf(stage)) }}><Pencil size={13} />编辑</button>
                    ) : null}
                    {stage.status === 'pending' && index > 0 ? (
                      <button type="button" disabled={busy} aria-label="上移" title="上移" onClick={() => void run(async () => { await api.moveStage(projectPath, plan.id, stage.id, index - 1) })}><ArrowUp size={13} /></button>
                    ) : null}
                    {stage.status === 'pending' && index < plan.stages.length - 1 ? (
                      <button type="button" disabled={busy} aria-label="下移" title="下移" onClick={() => void run(async () => { await api.moveStage(projectPath, plan.id, stage.id, index + 1) })}><ArrowDown size={13} /></button>
                    ) : null}
                    {stage.status === 'pending' && plan.stages.length > 1 ? (
                      <button type="button" disabled={busy} aria-label="删除阶段" title="删除阶段" onClick={() => void run(async () => { await api.removeStage(projectPath, plan.id, stage.id) })}><Trash2 size={13} /></button>
                    ) : null}
                    {stage.status === 'pending' || stage.status === 'held' ? (
                      <button type="button" disabled={busy} onClick={() => void run(async () => { await api.skipStage(projectPath, plan.id) })}><SkipForward size={13} />跳过</button>
                    ) : null}
                  </div>
                )}

                {stage.reviews?.length ? (
                  <details className="staged-plan-reviews">
                    <summary>审核记录（{stage.reviews.length}）</summary>
                    <ul>
                      {stage.reviews.map(review => <li key={review.attempt}>{review.attempt}. {review.verdict === 'pass' ? '通过' : '未通过'}：{review.reason}</li>)}
                    </ul>
                  </details>
                ) : null}
              </li>
            ))}
          </ol>

          <button type="button" className="staged-plan-add-stage" disabled={busy} onClick={() => void run(async () => {
            await api.addStage(projectPath, plan.id, { title: `阶段 ${plan.stages.length + 1}`, prompt: '（请填写本阶段提示词）' })
            const latest = (await api.list(projectPath)).find(item => item.id === plan.id)
            const added = latest?.stages.at(-1)
            if (added) { setEditingId(added.id); setEditDraft(draftOf(added)) }
          })}><Plus size={13} />添加阶段</button>
        </section>
      ) : null}
    </aside>
  )
}
