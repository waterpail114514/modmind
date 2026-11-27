/** Skip inactive routes before cloning, so a capture never duplicates their heavy DOM trees. */
export function cloneDiagnosticDom(source: HTMLElement): HTMLElement {
  const root = source.cloneNode(false) as HTMLElement
  const pending: Array<{ source: Node; clone: Node }> = [{ source, clone: root }]
  while (pending.length) {
    const current = pending.pop()!
    for (const child of current.source.childNodes) {
      if (child instanceof Element && (child.tagName === 'SCRIPT' || child.matches('.keep-alive-route[hidden]'))) continue
      const clone = child.cloneNode(false)
      current.clone.appendChild(clone)
      if (child.hasChildNodes()) pending.push({ source: child, clone })
    }
  }
  return root
}
