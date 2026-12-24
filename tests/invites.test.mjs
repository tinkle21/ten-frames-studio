import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as lib from '../netlify/lib/invites.mjs'
import invite from '../netlify/functions/invite.mjs'
import owner from '../netlify/functions/owner.mjs'
import run from '../netlify/functions/run.mjs'
const KEY = 'owner-key-owner-key-owner-key'; const T = (x) => `Bearer ya29.${x.repeat(30)}`
function begin() {
  const m = new Map(); process.env.INVITE_OWNER_HASH = createHash('sha256').update(KEY).digest('hex')
  const put = async (k, v, o) => { if (o?.onlyIfNew && m.has(k)) return { modified: false }; m.set(k, v); return { modified: true } }
  lib.test.store = { get: async (k, o) => (m.has(k) ? (o?.type === 'json' ? JSON.parse(m.get(k)) : m.get(k)) : null), set: put, setJSON: (k, v, o) => put(k, JSON.stringify(v), o), delete: async (k) => m.delete(k), list: async ({ prefix }) => ({ blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }) }
  globalThis.fetch = async (u, o) => (String(u).includes('/drive/v3/about') ? Response.json({ user: { permissionId: o.headers.Authorization } }) : Response.json({ result: { structuredContent: { stdout: 'hi' } } }))
  return m
}
const post = (fn, body, headers = {}) => fn(new Request('https://x.test/api', { method: 'POST', headers, body: JSON.stringify(body) }))
const own = async (body = {}) => (await (await post(owner, body, { authorization: `Bearer ${KEY}` })).json()).links
const goRun = (token, pass) => post(run, { session: 'runtimes/ten-frames/sessions/ten-frames', code: '1' }, { authorization: token, ...(pass && { 'x-pass': pass }) })

test('100 different links; made-up ones are refused', async () => {
  begin(); const links = await own(); assert.equal(links.length, 100); assert.equal(new Set(links.map((l) => l.code)).size, 100)
  for (const code of [null, 5, {}, '', '1-aaaaaaaaaaaaaaaa', `2${links[0].code.slice(1)}`, `101${links[0].code.slice(1)}`]) assert.equal((await post(invite, { code })).status, 403)
  assert.equal((await post(invite, { code: links[0].code })).status, 200)
})
test('a link belongs to the first Google account, and gives a pass for that sign-in only', async () => {
  const m = begin(); const [a, b] = await own()
  const first = await (await post(invite, { code: a.code }, { authorization: T('a') })).json()
  assert.equal((await goRun(T('a'), first.pass)).status, 200)
  for (const [t, p] of [[T('a')], [T('a'), 'open'], [T('b'), first.pass], [T('a'), `${first.pass}x`], [T('a'), first.pass.replace(/\d{13}/, '9999999999999')]]) assert.equal((await goRun(t, p)).status, 403)
  const other = await post(invite, { code: a.code }, { authorization: T('b') }); assert.equal(other.status, 403); assert.equal((await other.json()).state, 'taken')
  assert.equal((await post(invite, { code: a.code }, { authorization: T('a') })).status, 200); assert.equal((await post(invite, { code: b.code }, { authorization: T('b') })).status, 200)
  assert.ok(![...m.values()].join().includes('ya29'), 'the account is only kept scrambled')
  assert.equal(await lib.checkPass(first.pass, T('a').slice(7), Date.now() + 66 * 60_000), false)
})
test('the owner can name, turn off and free a link; nobody else can', async () => {
  begin(); const [a] = await own()
  for (const h of [{}, { authorization: 'Bearer wrong-key-wrong-key-wrong' }, { authorization: `Bearer ${process.env.INVITE_OWNER_HASH}` }, { authorization: `Bearer ${KEY}`, origin: 'https://evil.test' }]) assert.ok((await post(owner, {}, h)).status >= 401)
  await post(invite, { code: a.code }, { authorization: T('a') }); let l = (await own({ n: 1, name: 'Priya', given: true }))[0]; assert.ok(l.name === 'Priya' && l.used && l.given)
  await own({ n: 1, off: true }); assert.equal((await post(invite, { code: a.code }, { authorization: T('a') })).status, 403)
  await own({ n: 1, off: false }); l = (await own({ n: 1, free: true }))[0]; assert.ok(!l.name && !l.used && !l.given); assert.equal((await post(invite, { code: a.code }, { authorization: T('b') })).status, 200)
  assert.equal((await post(owner, { n: 101 }, { authorization: `Bearer ${KEY}` })).status, 400)
})
test('without an owner key the site is open', async () => {
  begin(); delete process.env.INVITE_OWNER_HASH
  assert.equal((await (await post(invite, {})).json()).pass, 'open'); assert.equal((await goRun(T('a'), 'open')).status, 200); assert.equal((await post(owner, {}, { authorization: `Bearer ${KEY}` })).status, 401)
})
