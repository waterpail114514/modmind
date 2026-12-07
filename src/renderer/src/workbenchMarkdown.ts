import { marked, Marked, type Tokens, type Renderer } from 'marked'
import { markdownProjectFile } from '../../shared/projectFileLinks'
import { projectImageReference } from '../../shared/projectImages'
import { projectModelReference } from '../../shared/projectModels'

const renderer = new marked.Renderer()
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character)
renderer.html = ({ text }) => escapeHtml(text)
function renderLink(this: Renderer, { href, tokens, text }: Tokens.Link, projectPath?: string, sources = false): string {
  const label = this.parser.parseInline(tokens)
  if (/data-reply-(image|model)=/.test(label)) return label
  if (sources && href.startsWith('modmind-source:')) return `<button type="button" class="inspiration-source-link" data-source="${escapeHtml(href)}">${label}</button>`
  const model = projectModelReference(href)
  if (model) return `<span class="reply-model-slot" data-reply-model="${escapeHtml(model)}" data-image-caption="${escapeHtml(text)}"></span>`
  const file = markdownProjectFile(href, projectPath)
  if (file) return `<span data-project-file="${escapeHtml(file)}">${label}</span>`
  return /^https?:\/\//i.test(href)
    ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`
    : label
}
renderer.image = ({ href, text }) => {
  const model = projectModelReference(href)
  if (model) return `<span class="reply-model-slot" data-reply-model="${escapeHtml(model)}" data-image-caption="${escapeHtml(text)}"></span>`
  const reference = projectImageReference(href)
  return reference
    ? `<span class="reply-image-slot" data-reply-image="${escapeHtml(reference)}" data-image-caption="${escapeHtml(text)}"></span>`
    : `<span class="reply-image-unavailable">${escapeHtml(text || '图片')}（仅支持项目内图片）</span>`
}
const renderText = renderer.text
renderer.text = function (token) {
  if ('tokens' in token && token.tokens) return renderText.call(this, token)
  // Some model replies spell zero-width Unicode escapes literally in prose.
  // Hide them in text only; code spans, code blocks and stored source stay raw.
  return renderText.call(this, { ...token, text: token.text.replace(/\\u(?:200[bcd]|feff)/gi, '') })
}

const replyMarkdown = new Marked({
  tokenizer: {
    emStrong(src, maskedSrc, prevChar) {
      if (!src.startsWith('**') || src.startsWith('***')) return false
      const cjkPrefix = !!prevChar && /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(prevChar)
      // Markdown considers both `中文**重点**正文` and `**重点。**正文`
      // ambiguous word boundaries. Relax those boundaries for CJK prose while
      // preserving Marked's handling of code, escapes and link destinations.
      const cjkMasked = maskedSrc.replace(/(?![*_\\])\p{P}(?=\*\*(?!\*)[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])/gu, punctuation => 'a'.repeat(punctuation.length))
      if (!cjkPrefix && cjkMasked === maskedSrc) return false
      return marked.Tokenizer.prototype.emStrong.call(this, src, cjkMasked, cjkPrefix ? ' ' : prevChar)
    }
  }
})

export function renderWorkbenchMarkdown(content: string, sources = false, projectPath?: string): string {
  const scoped: Renderer = Object.create(renderer)
  scoped.link = function (token) { return renderLink.call(this, token, projectPath, sources) }
  return replyMarkdown.parse(content, { async: false, gfm: true, breaks: true, renderer: scoped })
}
