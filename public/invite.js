// The personal link this person was given. Its code comes after a #, which browsers don't send to web servers or other sites.
const KEY = 'ten-frames-invite'; const LINK = /^#([1-9]\d{0,2}-[\w-]{16})$/
let code = null
try { code = localStorage.getItem(KEY) } catch { /* private window */ }
function take() {
  const found = LINK.exec(location.hash)?.[1]
  if (!found) return false
  code = found; history.replaceState(null, '', location.pathname)
  try { localStorage.setItem(KEY, code) } catch { /* it lasts until the page is closed */ }
  return true
}
take()
addEventListener('hashchange', () => { if (take()) location.reload() })
const ask = async (headers = {}) => {
  const res = await fetch('/api/invite', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ code }) })
  const body = await res.json().catch(() => ({}))
  return { ...body, ok: res.ok }
}
/** Before sign-in: null if this person may come in, else what to tell them. */
export const refusal = () => ask().then((r) => (r.code === 'INVITE' ? r.message : null), () => null)   // the server checks again later
let kept = { token: null, pass: null }
/** The pass that goes with this Google sign-in. */
export async function pass(token) {
  if (kept.token === token) return kept.pass
  const r = await ask({ Authorization: `Bearer ${token}` }).catch(() => ({ message: 'The connection dropped.' }))
  if (!r.ok) throw Object.assign(new Error(r.message || 'Your link could not be checked. Try again in a minute.'), { code: r.code || 'BUSY' })
  kept = { token, pass: r.pass }
  return r.pass
}
