export type ProjectFileTarget = { path: string; artifactId?: string }
export const projectFileLinkGuidance = '在回复中指向已确认的项目源码、资源、配置或成品时，直接使用普通 Markdown 链接 [文件名](项目相对路径)，例如 [build.gradle](build.gradle)。用户说“标识路径”“列出相关文件”或问“文件在哪”时，逐项链接到实际文件。保留完整子目录，使用正斜杠，空格可写 %20；标签可以是简短文件名。链接写在正文中，不套反引号。不推测文件路径。'

export function validProjectFile(file: string): string | undefined {
  if (!file || file.length > 1024 || /[\\:?#<>"|*\u0000-\u001f]/.test(file)) return
  if (file.split('/').some(part => !part || part === '.' || part === '..' || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) return
  return file
}

/** Map a Markdown destination to the same project-relative path the file IPC validates. */
export function markdownProjectFile(href: string, projectPath?: string): string | undefined {
  let file: string
  try { file = decodeURIComponent(href.replace(/#L\d+(?:-L?\d+)?$/i, '')) } catch { return }
  file = file.replaceAll('\\', '/')
  if (file.startsWith('//')) return
  // Some editors use /D:/project/file for Windows Markdown destinations.
  if (/^\/[A-Za-z]:\//.test(file)) file = file.slice(1)
  const windows = /^[A-Za-z]:\//.test(file)
  if (windows || file.startsWith('/')) {
    if (!projectPath) return
    const root = projectPath.replaceAll('\\', '/').replace(/\/+$/, '') + '/'
    if (!(windows ? file.toLowerCase().startsWith(root.toLowerCase()) : file.startsWith(root))) return
    file = file.slice(root.length)
  }
  return validProjectFile(file.replace(/^\.\//, ''))
}
