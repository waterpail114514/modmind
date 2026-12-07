export async function boundedResponseText(response: Response, max: number): Promise<string> {
  if (!response.body) return ''
  const reader = response.body.getReader()
  const parts: Uint8Array[] = []
  let bytes = 0
  try {
    while (true) {
      const chunk = await reader.read()
      if (chunk.done) break
      bytes += chunk.value.byteLength
      if (bytes > max) throw new Error('size')
      parts.push(chunk.value)
    }
    return Buffer.concat(parts).toString('utf8')
  } finally { await reader.cancel().catch(() => undefined) }
}

export async function boundedJson(response: Response, max: number): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('network')
  return JSON.parse(await boundedResponseText(response, max))
}
