import { FileText, Folder, Image as ImageIcon, LoaderCircle, X } from 'lucide-react'
import type { AiAttachment } from '../../../shared/types'

import type { AiAttachmentController } from '../useAiAttachments'
import '../ai-attachments.css'

import { formatBytes } from '../../../shared/attachmentPrompt'
export { formatAiAttachmentContext } from '../../../shared/attachmentPrompt'

export default function AiAttachmentPicker({ attachments, onChange, disabled = false, controller }: {
  attachments: AiAttachment[]
  onChange: (attachments: AiAttachment[]) => void
  disabled?: boolean
  controller: AiAttachmentController
}): React.JSX.Element {
  const { picking, pick } = controller

  return <div className="ai-attachments">
    <span className="ai-attachment-actions">
      <button className="icon-button ai-attachment-add" type="button" title="上传文件或图片，也可粘贴或拖入" aria-label="上传文件或图片" disabled={disabled || picking !== null} onClick={() => void pick('files')}>
        {picking === 'files' ? <LoaderCircle className="spin" size={15} /> : <FileText size={15} />}
      </button>
      <button className="icon-button ai-attachment-add" type="button" title="上传文件夹" aria-label="上传文件夹" disabled={disabled || picking !== null} onClick={() => void pick('directory')}>
        {picking === 'directory' ? <LoaderCircle className="spin" size={15} /> : <Folder size={15} />}
      </button>
    </span>
    {controller.busy ? <span className="ai-attachment-status" role="status"><LoaderCircle className="spin" size={13} />正在添加附件…</span> : null}
    {attachments.map((attachment) => <span className="ai-attachment-chip" key={attachment.id} title={`${attachment.path} · ${formatBytes(attachment.size)}`}>
      {attachment.isDirectory ? <Folder size={13} /> : attachment.isImage ? <ImageIcon size={13} /> : <FileText size={13} />}<span>{attachment.name}</span>
      <button type="button" title={`移除 ${attachment.name}`} aria-label={`移除 ${attachment.name}`} disabled={disabled || controller.busy} onClick={() => onChange(attachments.filter((item) => item.id !== attachment.id))}><X size={12} /></button>
    </span>)}
    {controller.error ? <span className="ai-attachment-error" role="alert">无法添加附件：{controller.error}</span> : null}
  </div>
}
