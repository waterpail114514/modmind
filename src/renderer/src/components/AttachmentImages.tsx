import { useEffect, useRef, useState } from 'react'
import { FileText, Folder, ImageOff, X } from 'lucide-react'
import type { AiAttachment } from '../../../shared/types'
import { ReplyImageDialog } from './ReplyImages'
import '../ai-attachments.css'

function AttachmentThumbnail({ image, projectPath, onRemove, disabled }: {
  image: AiAttachment; projectPath: string; onRemove?: (id: string) => void; disabled?: boolean
}): React.JSX.Element {
  const host = useRef<HTMLDivElement>(null)
  const [thumbnail, setThumbnail] = useState('')
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  useEffect(() => {
    let active = true
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return
      observer.disconnect()
      void window.modmind.project.readImageAsset(image.path, projectPath, 'thumbnail').then(src => {
        if (active) setThumbnail(src)
      }, () => { if (active) setError('图片暂时无法预览') })
    }, { rootMargin: '100px' })
    observer.observe(host.current!)
    return () => { active = false; observer.disconnect() }
  }, [image.path, projectPath])
  return <div className="attachment-thumbnail" ref={host}>
    <button className="attachment-image-open" type="button" aria-label={`查看图片：${image.name}`} title={error || image.name} disabled={!thumbnail}
      onClick={() => setOpen(true)}>
      {thumbnail ? <img alt={image.name} src={thumbnail} decoding="async" /> : <span>{error && <ImageOff size={16} />}{image.name}</span>}
    </button>
    {onRemove && <button className="attachment-image-remove" type="button" aria-label={`移除 ${image.name}`} disabled={disabled} onClick={() => onRemove(image.id)}><X size={12} /></button>}
    {open && <ReplyImageDialog image={{ caption: image.name, path: image.path, src: thumbnail, projectPath }} onClose={() => { setOpen(false) }} />}
  </div>
}

export default function AttachmentImages({ attachments, projectPath, onRemove, disabled }: {
  attachments?: AiAttachment[]; projectPath?: string; onRemove?: (id: string) => void; disabled?: boolean
}): React.JSX.Element | null {
  if (!attachments?.length || !projectPath) return null
  return <div className={"attachment-images " + (onRemove ? 'composing' : 'submitted')} aria-label="附件">
    {attachments.map(item => item.isImage && !item.isDirectory
      ? <AttachmentThumbnail key={item.id} image={item} projectPath={projectPath} disabled={disabled} onRemove={onRemove} />
      : <span className="ai-attachment-chip" key={item.id} title={item.path}>
        {item.isDirectory ? <Folder size={13} /> : <FileText size={13} />}<span>{item.name}</span>
        {onRemove && <button type="button" aria-label={'移除 ' + item.name} disabled={disabled} onClick={() => onRemove(item.id)}><X size={12} /></button>}
      </span>)}
  </div>
}
