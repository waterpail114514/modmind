import type { editor, IDisposable } from 'monaco-editor'
import { BudgetedCache } from './budgetedCache'

/** Release browsed documents; edited models keep their undo/redo history until the editor closes. */
export function manageEditorModels(instance: editor.IStandaloneCodeEditor): IDisposable {
  const positions = new BudgetedCache<string, editor.ICodeEditorViewState>(256 * 1024, 16, value => JSON.stringify(value).length * 2)
  const edited = new Set<editor.ITextModel>()
  const content = instance.onDidChangeModelContent(() => {
    const model = instance.getModel()
    if (model) edited.add(model)
  })
  let previous: editor.ITextModel | null = null
  const before = instance.onWillChangeModel(() => {
    previous = instance.getModel()
    const position = instance.saveViewState()
    if (previous && position) positions.set(previous.uri.toString(), position)
  })
  const after = instance.onDidChangeModel(() => {
    const model = instance.getModel()
    const position = model && positions.get(model.uri.toString())
    if (position) instance.restoreViewState(position)
    const retired = previous
    previous = null
    // A null model also occurs while Monaco is already disposing the current
    // document during unmount. Let that disposal finish without re-entering it.
    if (model && retired && retired !== model && !edited.has(retired) && !retired.isDisposed()) retired.dispose()
  })
  const dispose = (): void => {
    content.dispose(); before.dispose(); after.dispose(); positions.clear(); previous = null
    for (const model of edited) if (!model.isDisposed()) model.dispose()
    edited.clear()
  }
  const destroyed = instance.onDidDispose(dispose)
  return { dispose: () => { destroyed.dispose(); dispose() } }
}
