// Checks a personal link. With a Google sign-in, it also ties the link to that account and gives back a pass for /api/run.
import { claim, makePass, notes, on, readCode, reply, say } from '../lib/invites.mjs'
const no = (state) => reply(403, { code: 'INVITE', state, message: say[state] })

export default async (req) => {
  if (!on()) return reply(200, { state: 'open', pass: 'open' })
  const origin = req.headers.get('origin')
  if (origin && origin !== new URL(req.url).origin) return reply(403, { code: 'ORIGIN', message: 'Not allowed.' })
  const { code } = (await req.json().catch(() => null)) || {}
  if (!code) return no('none')
  const n = await readCode(code)
  if (!n) return no('bad')
  if ((await notes())[n]?.off) return no('off')
  const token = /^Bearer ([\w.~+/=-]{20,})$/.exec(req.headers.get('authorization') || '')?.[1]
  if (!token) return reply(200, { state: 'ok' })
  // Google's number for this account. No name or email address is asked for.
  const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(permissionId)', { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) }).catch(() => null)
  if (res?.status === 401) return reply(401, { code: 'SIGN_IN', message: 'Your Google sign-in has expired.' })
  const account = res?.ok && (await res.json()).user?.permissionId
  if (!account) return reply(502, { code: 'BUSY', message: "Google didn't answer. Try again in a minute." })
  if ((await claim(n, account)) !== 'ok') return no('taken')
  return reply(200, { state: 'ok', pass: await makePass(n, token) })
}

export const config = { path: '/api/invite', method: 'POST', rateLimit: { windowLimit: 40, windowSize: 60, aggregateBy: ['ip', 'domain'] } }
