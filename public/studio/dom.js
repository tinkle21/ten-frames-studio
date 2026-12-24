/** Small helpers. Text always goes in as text, never as HTML, so a model's answer can't run code here. */
export const $ = (id) => document.getElementById(id)
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue
    if (k === 'on') for (const [e, f] of Object.entries(v)) el.addEventListener(e, f)
    else if (k === 'data') Object.assign(el.dataset, v)
    else if (k in el && k !== 'list' && k !== 'role') el[k] = v
    else el.setAttribute(k, v === true ? '' : v)
  }
  el.append(...kids.flat().filter((x) => x != null && x !== false))
  return el
}
export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); const use = document.createElementNS('http://www.w3.org/2000/svg', 'use')
  svg.setAttribute('class', 'icon'); svg.setAttribute('aria-hidden', 'true'); use.setAttribute('href', `#i-${name}`); svg.append(use)
  return svg
}
/** A memory bar: filled parts, then what stays empty. */
export function bar(total, parts, label) {
  const el = h('div', { className: 'bar', role: 'img', 'aria-label': label })
  for (const [cls, size] of parts) { const p = h('i', { className: `part-${cls}` }); p.style.width = `${Math.max(0, Math.min(100, (size / total) * 100))}%`; el.append(p) }
  return el
}
const inline = (text) => text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((s) => (/^`.+`$/.test(s) ? h('code', {}, s.slice(1, -1)) : /^\*\*.+\*\*$/.test(s) ? h('strong', {}, s.slice(2, -2)) : s))
export function markdown(text) {
  const out = []
  text.split(/(```[\s\S]*?(?:```|$))/).forEach((block) => {
    if (block.startsWith('```')) {
      const code = block.replace(/^```[^\n]*\n?/, '').replace(/```$/, '')
      const copy = h('button', { type: 'button', className: 'copy', on: { click: async () => { await navigator.clipboard.writeText(code); copy.textContent = 'Copied' } } }, 'Copy code')
      return void out.push(h('div', { className: 'code' }, copy, h('pre', { tabIndex: 0 }, h('code', {}, code))))
    }
    let list = null; let para = []
    const flush = () => { if (para.length) out.push(h('p', {}, para.flatMap((l, i) => (i ? [h('br'), ...inline(l)] : inline(l))))); para = [] }
    for (const line of block.split('\n')) {
      const head = line.match(/^#{1,6}\s+(.*)/); const item = line.match(/^\s*(?:([-*•])|\d+[.)])\s+(.*)/)
      if (item) {
        flush(); const tag = item[1] ? 'UL' : 'OL'
        if (list?.tagName !== tag) { list = h(tag.toLowerCase()); out.push(list) }
        list.append(h('li', {}, inline(item[2])))
      } else {
        if (line.trim()) list = null
        if (head) { flush(); out.push(h('h3', {}, inline(head[1]))) } else if (line.trim()) para.push(line); else flush()
      }
    }
    flush()
  })
  return out
}
