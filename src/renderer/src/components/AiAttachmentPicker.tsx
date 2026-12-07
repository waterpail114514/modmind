import { FileText, Folder, LoaderCircle, X } from 'lucide-react'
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
    {controller.error ? <span className="ai-attachment-error" role="alert">无法添加附件：{controller.error}</span> : null}
  </div>
}
