import { useEffect, useState } from 'react'
import type { ProjectInfo } from '../../../shared/types'

export default function ProjectStorageSettings({ project, recent, editorDirty, onRelocated }: {
  project: ProjectInfo | null
  recent: ProjectInfo[]
  editorDirty: boolean
  onRelocated: () => void
}): React.JSX.Element {
  const [directory, setDirectory] = useState('')
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState<'choose' | 'reset' | 'relocate' | ''>('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const api = window.modmind.project
  const candidate = recent.find(entry => entry.path === selected)
  const dirty = editorDirty && candidate?.path === project?.path

  useEffect(() => {
    let mounted = true
    void api.getDirectory().then(
      value => { if (mounted) setDirectory(value) },
      reason => { if (mounted) setError(reason instanceof Error ? reason.message : String(reason)) }
    )
    return () => { mounted = false }
  }, [api])

  const run = async (operation: 'choose' | 'reset' | 'relocate'): Promise<void> => {
    setBusy(operation)
    setError('')
    setMessage('')
    try {
      if (operation === 'choose') {
        const chosen = await api.chooseDirectory()
        if (chosen) setDirectory(chosen)
      } else if (operation === 'reset') {
        const restored = await api.resetDirectory()
        setDirectory(restored)
        setMessage('已恢复默认保存位置')
      } else if (candidate) {
        const relocated = await api.relocate(candidate.path)
        if (relocated) {
          setSelected('')
          setMessage(`已迁移到 ${relocated.path}`)
          onRelocated()
        }
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy('')
    }
  }

  return <>
    <div className="settings-heading"><h2>项目存储</h2></div>
    <div className="settings-actions">
      <span title={directory}>{directory || '默认保存位置'}</span>
      <div className="settings-button-group">
        <button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void run('choose')}>更改默认位置</button>
        <button className="secondary-button compact" type="button" disabled={Boolean(busy)} onClick={() => void run('reset')}>恢复默认位置</button>
      </div>
    </div>
    <div className="settings-form">
      <label className="field-label" style={{ gridColumn: '1 / -1', minWidth: 0 }}>迁移已有项目
        <select value={candidate?.path ?? ''} disabled={Boolean(busy) || !recent.length} onChange={event => { setSelected(event.target.value); setMessage(''); setError('') }}>
          <option value="">{recent.length ? '选择最近打开的项目' : '暂无最近项目'}</option>
          {recent.map(entry => <option key={entry.path} value={entry.path}>{entry.name} · {entry.path}</option>)}
        </select>
      </label>
    </div>
    <div className="settings-actions">
      <span role={error ? 'alert' : 'status'}>{error || (dirty ? '请先保存当前项目的修改。' : message)}</span>
      <button className="secondary-button compact" type="button" disabled={!directory || !candidate || Boolean(busy) || dirty} onClick={() => void run('relocate')}>{busy === 'relocate' ? '正在迁移…' : '迁移到默认位置'}</button>
    </div>
  </>
}
