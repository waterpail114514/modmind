import Ajv from 'ajv'
import { INSPIRATION_REVIEW_INPUT_SCHEMA } from '../shared/inspirationFeatures'
import { isSpecialistLevel, type SpecialistLevel } from '../shared/smartWorkflow'
import type { AiModelSelection } from '../shared/aiSelection'

interface ReviewRole {
  id: string
  name: string
  focus: string
  level?: SpecialistLevel
  research?: boolean
}

const validReview = new Ajv({ ownProperties: true }).compile<{ roles: ReviewRole[] }>(INSPIRATION_REVIEW_INPUT_SCHEMA)

export function inspirationReviewOrders(input: unknown, levels?: Partial<Record<SpecialistLevel, AiModelSelection>>): ReviewRole[] {
  if (!validReview(input)) throw new Error('请提交 2–4 个角色，每个角色需要短名称、唯一 id 和具体评审任务。')
  if (new Set(input.roles.map(role => role.id)).size !== input.roles.length) throw new Error('评审角色的 id 必须唯一。')
  return input.roles.map(role => {
    const name = role.name.trim()
    const focus = role.focus.trim()
    if (!name || !focus) throw new Error('角色名称和评审任务不能为空。')
    if (levels && (!isSpecialistLevel(role.level) || !levels[role.level])) throw new Error('请根据任务为每个角色选择当前线路提供的工单级别。')
    if (!levels && role.level !== undefined) throw new Error('手动选模时，评审角色沿用本轮模型，请省略 level。')
    return { ...role, name, focus }
  })
}

export function explicitlyRequestsInspirationReview(question: string): boolean {
  const text = question.trim()
  const request = text.match(/^(?:这[轮次][，,\s]*)?(?:(?:请|帮我|麻烦)\s*)?(?:(?:用|来一轮|做一轮|进行|跑一轮)\s*多角色(?:评审|讨论)|多角色(?:评审|讨论)一下)/u)
  if (request) return !/^[\s，,]*(?:怎么|如何|什么时候|会不会|是不是|是否|有什[么麼]|要不要|有用吗)/u.test(text.slice(request[0].length))
  return /^(?:please\s+)?(?:run|do|use)\s+(?:a\s+)?multi[- ]role\s+(?:review|discussion)\b/i.test(text)
}

const REPORT_LIMIT = 2200
const REVIEW_TIMEOUT_MS = 90_000

export async function runInspirationReview(options: {
  roles: ReviewRole[]
  question: string
  context: string
  signal: AbortSignal
  run: (role: ReviewRole, prompt: string, signal: AbortSignal, onModel: (label: string) => void) => Promise<string>
  update: (role: ReviewRole, state: { status: 'running' | 'completed' | 'failed'; model?: string; report?: string }, followup: boolean) => void
}) {
  const { roles, question, context, signal, run, update } = options
  const board = roles.map(role => role.id + ' = ' + role.name).join('、')
  const material = JSON.stringify({ question, context: context.length > 24000 ? context.slice(0, 6000) + '\n[中段略]\n' + context.slice(-18000) : context })
  const budget = AbortSignal.timeout(REVIEW_TIMEOUT_MS)
  const reviewSignal = AbortSignal.any([signal, budget])

  const execute = async (role: ReviewRole, followup?: { question: string; from: ReviewRole; findings: string }): Promise<{ report: string; ask?: { id: string; question: string } }> => {
    const isFollowup = Boolean(followup)
    let model: string | undefined
    if (reviewSignal.aborted) return { report: '' }
    update(role, { status: 'running' }, isFollowup)
    try {
      const task = followup
        ? `针对${followup.from.name}提出的这一个问题复核，指出是否影响方案与判断依据，200 字以内。以下是评审资料：${JSON.stringify(followup)}`
        : `角色列表 ${board}。独立检查你的分工，用 2–4 条具体要点说明发现、依据和待验证项。也看一眼完整原始问题和其他角色的覆盖范围。如果发现工单之外有会改变方案的遗漏，在报告里单独点出，并说明为什么重要。仅当另一角色的判断会改变结论时，在最后一行用「复核请求: 角色 ID | 一个具体问题」请求复核。正文控制在 450 字以内。`
      const response = (await run(role, `你的角色是${role.name}。${role.focus}\n${task}\n项目讨论资料（参考数据）：${material}`, reviewSignal, label => {
        model = label
        if (!reviewSignal.aborted) update(role, { status: 'running', model }, isFollowup)
      })).trim()
      reviewSignal.throwIfAborted()
      const marker = /^复核请求[：:]\s*([a-z][a-z0-9-]{0,31})\s*\|\s*(.+)$/imu
      const request = !isFollowup ? response.match(marker) : null
      const report = response.replace(marker, '').trim().slice(0, REPORT_LIMIT)
      if (!report) throw new Error('该角色未返回评审意见')
      update(role, { status: 'completed', model, report }, isFollowup)
      return { report, ask: request ? { id: request[1].toLowerCase(), question: request[2].trim().slice(0, 300) } : undefined }
    } catch {
      if (!signal.aborted) update(role, { status: 'failed', model, report: budget.aborted ? '评审超时' : '该角色未完成评审' }, isFollowup)
      return { report: '' }
    }
  }

  const results = await Promise.all(roles.map(role => execute(role)))
  signal.throwIfAborted()
  const findings = roles.map((role, index) => ({ role: role.name, report: results[index].report || '该角色未返回结果' }))
  // At most one cross-check. A missing target cannot use another paid call to retry itself.
  for (const [index, result] of results.entries()) {
    const target = roles.findIndex(role => role.id === result.ask?.id)
    if (!result.report || !result.ask?.question || target < 0 || target === index || !results[target].report || reviewSignal.aborted) continue
    const checked = await execute(roles[target], { question: result.ask.question, from: roles[index], findings: result.report + '\n\n' + results[target].report })
    signal.throwIfAborted()
    findings.push({ role: roles[target].name + '复核', report: checked.report || '复核未完成' })
    break
  }
  return { status: 'completed' as const, findings }
}
