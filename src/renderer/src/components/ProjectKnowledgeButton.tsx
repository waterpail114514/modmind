import { BookOpen } from 'lucide-react'
import './project-knowledge.css'

export default function ProjectKnowledgeButton({ onOpen, disabled }: { onOpen: () => void; disabled?: boolean }): React.JSX.Element {
  return <button type="button" className="agent-icon-button" aria-label="项目知识" title="查看项目知识" onClick={onOpen} disabled={disabled}>
    <BookOpen size={15} aria-hidden="true" />
  </button>
}
