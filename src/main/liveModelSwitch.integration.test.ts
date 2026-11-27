import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { normalizeAiModelSelection } from '../shared/aiSelection'

function fixture() {
  const source = ts.createSourceFile('index.ts', readFileSync('src/main/index.ts', 'utf8'), ts.ScriptTarget.Latest, true)
  let handler: ts.Node | undefined
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments[0] && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text === 'ai:updateModelSelection') handler = node.arguments[1]
    ts.forEachChild(node, visit)
  }
  visit(source)
  const matching = { senderId: 1, backend: 'codex', surface: 'workspace', conversationId: 'a', liveSelection: { update: vi.fn() } }
  const runs = [matching, ...[{ senderId: 2 }, { backend: 'quota' }, { surface: 'inspiration' }, { conversationId: 'b' }].map(change => ({ ...matching, ...change, liveSelection: { update: vi.fn() } }))]
  const call = vm.runInNewContext(ts.transpileModule(`(${handler!.getText(source)})`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText,
    { normalizeAiModelSelection, resolveAiProject: async (target: { projectPath: string }) => ({ path: target.projectPath }), runsForProject: (project: string) => project === '/current' ? runs : [] })
  return { call, runs }
}
const selection = { backend: 'codex', model: 'new-model', reasoningLevel: 'high' }
const target = { projectPath: '/current', surface: 'workspace', conversationId: 'a' }

it('updates only the requesting window, project, conversation, surface and engine', async () => {
  const { call, runs } = fixture()
  await expect(call({ sender: { id: 1 } }, selection, target)).resolves.toEqual({ updated: true })
  expect(runs[0].liveSelection.update).toHaveBeenCalledWith({ model: 'new-model', reasoningLevel: 'high' })
  for (const run of runs.slice(1)) expect(run.liveSelection.update).not.toHaveBeenCalled()
  await expect(call({ sender: { id: 1 } }, selection, { ...target, projectPath: '/other' })).resolves.toEqual({ updated: false })
  expect(runs[0].liveSelection.update).toHaveBeenCalledTimes(1)
})

it('rejects malformed choices before notifying running tasks', async () => {
  const { call, runs } = fixture()
  await expect(call({ sender: { id: 1 } }, { ...selection, model: '' }, target)).rejects.toThrow()
  await expect(call({ sender: { id: 1 } }, selection, { ...target, conversationId: '' })).rejects.toThrow()
  await expect(call({ sender: { id: 1 } }, { ...selection, backend: 'other' }, target)).rejects.toThrow()
  expect(runs[0].liveSelection.update).not.toHaveBeenCalled()
})
