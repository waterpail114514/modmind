import { describe, expect, it } from 'vitest'
import { mokoAccountLine, mokoIntroLine } from './mokoDialogue'
import { mokoInspirationScript, mokoInspirationSystemPrompt } from '../../shared/mokoInspiration'
import { freshOnboarding, parseOnboarding, resumeOnboarding } from './onboarding'

describe('Moko account and tutorial boundaries', () => {
  it('does not greet an API connection as a signed-in person', () => {
    const line = mokoAccountLine({ status: 'connected', configured: true, provider: 'custom', username: 'should-not-be-a-person' })
    expect(line.text).not.toContain('should-not-be-a-person')
    expect(line.text).toContain('AI')
  })
  it('uses the real display name only for a connected account', () => {
    expect(mokoAccountLine({ status: 'connected', configured: true, username: '  旅行者  ' }).text).toBe('啊，旅行者！')
    expect(mokoAccountLine({ status: 'connected', configured: true }).text).toBe('登录好啦！')
    expect(mokoAccountLine({ status: 'error', configured: true, username: 'old-user' }).text).not.toContain('old-user')
    expect(mokoAccountLine({ status: 'authorizing', configured: true }).pose).toBe('think')
  })
  it('gives returning users a warm farewell and reflects custom API and balanced tier copy', () => {
    const account = { status: 'disconnected', configured: true } as const
    expect(mokoIntroLine('returning', account).text).toContain('问号')
    expect(mokoIntroLine('returning', account).pose).toBe('happy')
    expect(mokoIntroLine('customApi', account).text).toContain('API')
    expect(mokoIntroLine('modelReply', account, 'sol').text).toContain('均衡')
  })
  it('carries chosen goal and task context into inspiration greetings and system prompt', () => {
    const script = mokoInspirationScript('gpt-6.2-sol', { goalName: '制作 Mod', taskName: '准备制作第一个物品', aiReady: true })
    expect(script.at(-1)?.content).toContain('准备制作第一个物品')
    const prompt = mokoInspirationSystemPrompt('gpt-6.2-sol', { goalName: '制作 Mod', taskName: '准备制作第一个物品' })
    expect(prompt).toContain('制作 Mod')
    expect(prompt).toContain('准备制作第一个物品')
    const unconnected = mokoInspirationScript('', { aiReady: false })
    expect(unconnected.at(-1)?.onboarding?.speaker).toBe('moko')
    expect(unconnected.at(-1)?.content).toContain('自定义 API')
  })
  it('resumes the saved introduction after the account dialog or a restart', () => {
    const session = parseOnboarding(JSON.stringify({ ...freshOnboarding(), status: 'paused', introStep: 'account', experience: 'new' }))
    expect(resumeOnboarding(session)).toMatchObject({ phase: 'experience', introStep: 'account', experience: 'new', status: 'running' })
  })
  it('drops unrecognized dialogue state without losing a valid project route', () => {
    const session = parseOnboarding(JSON.stringify({ ...freshOnboarding(), phase: 'task', goal: 'mod', introStep: 'injected-step', experience: { invalid: true } }))
    expect(session).toMatchObject({ phase: 'task', goal: 'mod' })
    expect(session.introStep).toBeUndefined()
    expect(session.experience).toBeUndefined()
  })
})
