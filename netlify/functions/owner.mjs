// The owner's list of personal links. Every request needs the owner's key.
import { PLACES, codeFor, isOwner, notes, reply, store } from '../lib/invites.mjs'

export default async (req) => {
  const origin = req.headers.get('origin')
  if (origin && origin !== new URL(req.url).origin) return reply(403, { message: 'Not allowed.' })
  if (!isOwner(/^Bearer (\S{20,200})$/.exec(req.headers.get('authorization') || '')?.[1] || '')) return reply(401, { message: 'That key is not right.' })
  const { n, name, given, off, free } = (await req.json().catch(() => null)) || {}
  const s = await store(); const all = await notes()
  if (n !== undefined) {
    if (!Number.isInteger(n) || n < 1 || n > PLACES) return reply(400, { message: 'There is no such link.' })
    const row = { ...all[n] }
    if (typeof name === 'string') row.name = name.trim().slice(0, 60)
    if (given === true) row.given ||= new Date().toISOString().slice(0, 10)
    if (typeof off === 'boolean') row.off = off
    if (free === true) { await s.delete(`claim/${n}`); all[n] = { off: row.off } } else all[n] = row
    await s.setJSON('notes', all)
  }
  const { blobs } = await s.list({ prefix: 'claim/' })
  const used = Object.fromEntries(await Promise.all(blobs.map(async ({ key }) => [key.slice(6), (await s.get(key, { type: 'json' }))?.at])))
  const links = await Promise.all(Array.from({ length: PLACES }, async (_, i) => ({ n: i + 1, code: await codeFor(i + 1), name: '', given: null, off: false, ...all[i + 1], used: used[i + 1] || null })))
  return reply(200, { links })
}

export const config = { path: '/api/owner', method: 'POST', rateLimit: { windowLimit: 60, windowSize: 60, aggregateBy: ['ip', 'domain'] } }
