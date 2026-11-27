/** A task must return its current tool result before waiting for its own execution to drain. */
export function deferOwnModelSwitch<T>(operation: () => Promise<T>, settled: (result: T | undefined, error?: unknown) => void): { status: 'pending'; message: string } {
  void operation().then(result => settled(result), error => settled(undefined, error))
  return { status: 'pending', message: '模型切换已排队；当前工具结果保存后自动继续。通过模型列表查询最终选择。' }
}
