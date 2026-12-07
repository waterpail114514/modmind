import { createContext, useState, type ReactNode } from 'react'
import { MoreHorizontal, Package } from 'lucide-react'
import { formatBytes } from '../../../shared/attachmentPrompt'
import type { ProjectFileTarget } from '../../../shared/projectFileLinks'
import type { BuildArtifactLink } from '../../../shared/creationFeedback'
import './build-artifact-result.css'

export const ReplyBuildArtifact = createContext<BuildArtifactLink | undefined>(undefined)

export function BuildFileLink({ target, projectPath, children }: { target: ProjectFileTarget; projectPath: string; children: ReactNode }) {
  const [error, setError] = useState('')
  async function act(action: 'reveal' | 'menu') {
    setError('')
    try {
      if (await window.modmind.project.fileLinkAction(projectPath, target, action) === 'unavailable') setError('这份构建成品已移动或被替换')
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  return <><a className="build-file-link" href={'#file-' + encodeURIComponent(target.path)} title={'在文件资源管理器中打开 ' + target.path}
    onClick={event => { event.preventDefault(); void act('reveal') }}
    onContextMenu={event => { event.preventDefault(); void act('menu') }}>{children}</a>
    {error && <span role="status" className="build-artifact-feedback">{error}</span>}</>
}

export default function BuildArtifactResult({ artifact, projectPath, onUnavailable }: {
  artifact: BuildArtifactLink
  projectPath: string
  onUnavailable: (id: string) => void
}) {
  const [error, setError] = useState('')
  const separator = artifact.path.lastIndexOf('/')
  const name = artifact.path.slice(separator + 1)
  const directory = separator < 0 ? '项目根目录' : artifact.path.slice(0, separator)
  async function act(action: 'reveal' | 'menu') {
    setError('')
    try {
      const result = await window.modmind.project.fileLinkAction(projectPath, { path: artifact.path, artifactId: artifact.id }, action)
      if (result === 'unavailable') onUnavailable(artifact.id)
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)) }
  }
  return <section className="build-artifact-result" aria-label="构建成品"
    onContextMenu={event => { event.preventDefault(); void act('menu') }}>
    <div className="build-artifact-file">
      <button type="button" className="build-artifact-open" aria-label={'在文件夹中显示 ' + name}
        title={'在文件夹中显示 ' + artifact.path} onClick={() => void act('reveal')}>
        <span className="build-artifact-icon" aria-hidden="true"><Package size={20} /></span>
        <span className="build-artifact-caption">
          <strong>{name}</strong>
          <span className="build-artifact-meta">
            <span className="build-artifact-directory">{directory}</span>
            {artifact.size !== undefined && <span className="build-artifact-size">{formatBytes(artifact.size)}</span>}
          </span>
        </span>
      </button>
      <button type="button" className="build-artifact-menu" aria-label={'更多文件操作 ' + name} title="更多文件操作" aria-haspopup="menu" onClick={() => void act('menu')}><MoreHorizontal size={17} /></button>
    </div>
    {error && <div role="status" className="build-artifact-feedback">{error}</div>}
  </section>
}
