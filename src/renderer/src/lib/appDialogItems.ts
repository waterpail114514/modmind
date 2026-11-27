// `1.` counts only when no digit follows, so a decimal title stays untouched.
const leadingIndex = (index: number): RegExp => new RegExp(`^\\s*0*${index + 1}\\s*(?:[|｜、):：-]|\\.(?!\\d))\\s*`)

/**
 * Normalize a submission list for display. Only a leading marker that repeats
 * this row's own position ("01 | …", "2、…") is removed, so titles that merely
 * begin with a number, such as "1.5 倍速", stay intact.
 */
export function appDialogItems(items: readonly string[] | undefined, limit = 40): { rows: string[]; more: number } {
  if (!Array.isArray(items) || !items.length) return { rows: [], more: 0 }
  const rows = items.slice(0, limit).map((raw, index) => {
    const text = String(raw)
    const marker = leadingIndex(index).exec(text)
    return (marker ? text.slice(marker[0].length) : text).trim()
  }).filter(Boolean)
  return { rows: rows.length ? rows : items.slice(0, limit).map(item => String(item)), more: Math.max(0, items.length - limit) }
}
