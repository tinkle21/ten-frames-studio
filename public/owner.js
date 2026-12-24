// The owner's page. The key stays in this tab's memory.
const $ = (id) => document.getElementById(id)
let key = ''; let links = []
const note = (text) => { $('note').textContent = text }
const linkOf = (l) => `${location.origin}/studio/#${l.code}`
async function send(body = {}) {
  const res = await fetch('/api/owner', { method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const out = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(out.message || 'That did not work. Try again in a minute.')
  links = out.links; draw()
}
const copy = async (l) => { try { await navigator.clipboard.writeText(linkOf(l)); return `Copied link ${l.n}. Paste it into your message.` } catch { return `Copy this link: ${linkOf(l)}` } }
const status = (l) => (l.off ? 'Turned off' : l.used ? `In use since ${l.used}` : l.given ? `Given on ${l.given}, not opened yet` : 'Free')
const act = (text, run) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.onclick = () => once(run); return b }
async function once(run) {   // one change at a time
  document.querySelectorAll('button').forEach((b) => { b.disabled = true })
  try { note(await run() || '') } catch (e) { note(e.message) }
  document.querySelectorAll('button').forEach((b) => { b.disabled = false })
}
const isFree = (l) => !l.off && !l.used && !l.given
let sure = null
function draw() {
  $('count').textContent = `${links.filter(isFree).length} free, ${links.filter((l) => l.used && !l.off).length} in use, of ${links.length} links. Each link works for one Google account.`
  $('rows').replaceChildren(...links.map((l) => {
    const tr = document.createElement('tr'); if (l.off) tr.className = 'off'
    for (const text of [l.n, l.name || (isFree(l) ? '' : 'No name'), status(l)]) { const td = document.createElement('td'); td.textContent = text; tr.append(td) }
    const td = document.createElement('td')
    if (!l.off) td.append(act('Copy link', async () => { const said = await copy(l); await send({ n: l.n, given: true }); return said }))
    td.append(act(l.off ? 'Turn on' : 'Turn off', async () => { await send({ n: l.n, off: !l.off }); return l.off ? `Link ${l.n} works again.` : `Link ${l.n} is off. If they are using it now, it stops within about an hour.` }))
    if (l.used || l.given) td.append(act(sure === l.n ? 'Yes, free it' : 'Free up', async () => {
      if (sure !== l.n) { sure = l.n; draw(); return `Free link ${l.n}? Its name is cleared, and the next Google account to open it gets it.` }
      sure = null; await send({ n: l.n, free: true }); return `Link ${l.n} is free again.`
    }))
    tr.append(td); return tr
  }))
}
$('enter').onsubmit = (e) => { e.preventDefault(); key = $('key').value.trim(); once(async () => { await send(); $('enter').hidden = true; $('list').hidden = false; $('who').focus() }) }
$('give').onsubmit = (e) => {
  e.preventDefault(); const l = links.find(isFree)
  if (!l) return note('Every link has been given out. Free one up first.')
  once(async () => { const said = await copy(l); await send({ n: l.n, name: $('who').value, given: true }); $('who').value = ''; return said })
}
