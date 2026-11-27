import { describe, expect, it } from 'vitest'
import { normalizeAiTurnReplay, replayUserText } from './aiReplay'
import type { AiAttachment } from './types'

describe('AI attachment replay', () => {
  it('preserves every attachment across history serialization and retry', () => {
    const attachments: AiAttachment[] = Array.from({ length: 24 }, (_, index) => ({
      id: `attachment-${index}`, name: `reference-${index}.txt`,
      path: `.modmind/attachments/reference-${index}.txt`, size: index, isImage: false
    }))
    attachments[9] = { ...attachments[9], name: 'textures', isDirectory: true }
    attachments[12] = { ...attachments[12], name: 'reference.png', isImage: true }
    const replay = normalizeAiTurnReplay(JSON.parse(JSON.stringify({ prompt: '分析所有附件', attachments })))
    expect(replay).toEqual({ prompt: '分析所有附件', attachments })
    const retry = replayUserText('历史消息', replay)
    expect(retry).toContain('分析所有附件')
    for (const attachment of attachments) expect(retry).toContain(attachment.path)
    expect(retry).toContain(`${attachments[9].path} (目录)`)
    expect(retry).toContain(`${attachments[12].path} (图片)`)
  })

  it('filters invalid entries beyond the eighth attachment without dropping valid ones', () => {
    const attachment = { id: 'valid', name: 'reference.txt', path: '.modmind/attachments/reference.txt', size: 1, isImage: false }
    const valid = Array.from({ length: 12 }, (_, index) => ({ ...attachment, id: `valid-${index}` }))
    expect(normalizeAiTurnReplay({
      prompt: '分析附件', attachments: [...valid.slice(0, 9), null, { ...attachment, path: 'bad\npath' }, { ...attachment, size: -1 }, ...valid.slice(9)]
    })?.attachments).toEqual(valid)
  })
})
