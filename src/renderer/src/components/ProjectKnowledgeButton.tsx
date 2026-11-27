import { BookOpen } from 'lucide-react'
import './project-knowledge.css'

export default function ProjectKnowledgeButton({ onOpen, disabled }: { onOpen: () => void; disabled?: boolean }): React.JSX.Element {
  return <button type="button" className="project-knowledge-trigger" title="查看项目知识" onClick={onOpen} disabled={disabled}>
    <BookOpen size={15} aria-hidden="true" />
    <span>项目知识</span>
  </button>
}
