export const MAX = 10
/** One prompt per line. Blank lines and list markers such as "1." or "-" are dropped. */
export function readPrompts(text) {
  const all = text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
    .map((l) => l.trim().replace(/^(?:\d{1,2}[.)]|[-*•])\s+/, '').trim()).filter(Boolean)
  return { prompts: all.slice(0, MAX).map((p) => p.slice(0, 2000)), extra: Math.max(0, all.length - MAX) }
}
