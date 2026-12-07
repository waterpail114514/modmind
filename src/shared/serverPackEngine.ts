export function selectServerPackEngine(engine: unknown, modCount: number, creatorAvailable: boolean): 'internal' | 'serverpackcreator' {
  if (!modCount || engine === 'internal') return 'internal'
  if (engine === 'serverpackcreator' && !creatorAvailable) throw new Error('请在「功能与下载」中安装或启用「服务端打包组件」，或改用内置引擎')
  return creatorAvailable ? 'serverpackcreator' : 'internal'
}
