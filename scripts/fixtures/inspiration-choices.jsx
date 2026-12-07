import { createRoot } from 'react-dom/client'
import InspirationWorkflowReply from '../../src/renderer/src/components/InspirationWorkflowReply'
import { normalizeInspirationSubmission } from '../../src/shared/inspirationSubmission'
import { normalizeInspirationFeatures } from '../../src/shared/inspirationFeatures'
import '../../src/renderer/src/theme-tokens.css'
import '../../src/renderer/src/styles.css'
import '../../src/renderer/src/palette.css'

const root = createRoot(document.getElementById('root'))
const features = normalizeInspirationFeatures({ autoQuestions: true, suggestions: true })
window.modmind = { inspiration: { readWorkflow: async () => null } }
let turn = 0

window.showChoices = (input, props = {}) => {
  const workflow = normalizeInspirationSubmission(input, 'sample', '', features)
  const message = {
    role: 'assistant', status: 'completed', isFinal: true, turnId: String(++turn),
    content: '### 飞艇推进与峰值耗料\n先选推进规则，耗料调整可以一起提交。',
    inspirationArtifact: { workflow, finalized: true }
  }
  window.sent = []
  root.render(<main className="inspiration-page"><article className="agent-message agent-message-assistant" id="sample">
    <InspirationWorkflowReply message={message} features={features} conversationId="sample" generation={1} projectPath="sample"
      latest busy={false} onSend={async text => {
        if (window.failNextSend) { window.failNextSend = false; throw new Error('示例发送失败') }
        window.sent.push(text)
      }} {...props} />
  </article></main>)
}
