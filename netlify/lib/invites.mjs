// Personal links. Each of the 100 links has its own code and belongs to the first Google account that uses it.
// Switched on by setting INVITE_OWNER_HASH (the SHA-256 of the owner's key). Without it, the site is open to anyone.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
export const PLACES = 100
export const on = () => Boolean(process.env.INVITE_OWNER_HASH)
export const reply = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
export const say = {
  none: 'This site is by invitation. Open the personal link you were sent. If you need one, message the person who told you about it.',
  bad: 'This link is not right. Check that you copied all of it, or ask for a new one.',
  off: 'This link has been turned off. Ask for a new one.',
  taken: 'This link already belongs to another Google account. Sign in with the account you used first, or ask for your own link.',
}
const sha = (x) => createHash('sha256').update(x).digest()
const same = (a, b) => timingSafeEqual(sha(a), sha(b))
export const isOwner = (key) => on() && same(sha(key).toString('hex'), process.env.INVITE_OWNER_HASH.trim().toLowerCase())

export const test = { store: null }   // tests put a stand-in here
export async function store() {
  if (test.store) return test.store
  const { getStore } = await import('@netlify/blobs')
  return getStore({ name: 'invites', consistency: 'strong' })
}
let secret
/** Made once on the server and never shown. All codes and passes are signed with it. */
async function key() {
  if (secret && !test.store) return secret
  const s = await store()
  if (!(await s.get('secret'))) await s.set('secret', randomBytes(32).toString('hex'), { onlyIfNew: true })
  return (secret = await s.get('secret'))
}
const sign = async (text) => createHmac('sha256', await key()).update(text).digest('base64url')
export const codeFor = async (n) => `${n}-${(await sign(`code ${n}`)).slice(0, 16)}`
/** The number of a real code, or null. */
export async function readCode(code) {
  const n = Number(/^([1-9]\d{0,2})-[\w-]{16}$/.exec(typeof code === 'string' ? code : '')?.[1])
  return n && n <= PLACES && same(code, await codeFor(n)) ? n : null
}
export const notes = async () => (await (await store()).get('notes', { type: 'json' })) || {}
/** 'ok' once the link belongs to this Google account. The account is kept only as a scrambled code. */
export async function claim(n, account) {
  const s = await store(); const who = await sign(`account ${account}`)
  await s.setJSON(`claim/${n}`, { who, at: new Date().toISOString().slice(0, 10) }, { onlyIfNew: true })
  return (await s.get(`claim/${n}`, { type: 'json' }))?.who === who ? 'ok' : 'taken'
}
/** A pass works only with the sign-in it was made for, for at most 65 minutes, so most requests need no lookup. */
export async function makePass(n, token, now = Date.now()) {
  const text = `${n}.${now + 65 * 60_000}`
  return `${text}.${await sign(`pass ${text} ${token}`)}`
}
export async function checkPass(pass, token, now = Date.now()) {
  const [, text, until, mark] = /^(\d+\.(\d+))\.([\w-]+)$/.exec(pass || '') || []
  return Boolean(text) && Number(until) > now && same(mark, await sign(`pass ${text} ${token}`))
}
