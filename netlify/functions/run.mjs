// Passes one short piece of code to the signed-in person's own Colab machine.
// Google's endpoint does not accept calls from browsers, so this forwards them.
// The Google sign-in token is only passed on; it is never stored or logged.
import { checkPass, on, say } from '../lib/invites.mjs'
const UPSTREAM = 'https://colaboratory.googleapis.com/mcp'
const SESSION = /^runtimes\/ten-frames(?:-studio)?\/sessions\/ten-frames$/
const MAX_BODY = 200_000

const reply = (status, body) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

export function readRpc(text, type) {
  if (!type.includes('text/event-stream')) return JSON.parse(text)
  const messages = text.split(/\r?\n\r?\n/).map((block) =>
    block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n'),
  ).filter(Boolean).map((data) => JSON.parse(data))
  return messages.findLast((m) => m.result || m.error)
}

export default async (req) => {
  const auth = req.headers.get('authorization') || ''
  if (!/^Bearer [\w.~+/=-]{20,}$/.test(auth)) return reply(401, { code: 'SIGN_IN', message: 'Sign in with Google first.' })
  const origin = req.headers.get('origin')
  if (origin && origin !== new URL(req.url).origin) return reply(403, { code: 'ORIGIN', message: 'Not allowed.' })
  if (on() && !(await checkPass(req.headers.get('x-pass'), auth.slice(7)))) return reply(403, { code: 'INVITE', message: say.none })
  const raw = await req.text()
  if (raw.length > MAX_BODY) return reply(413, { code: 'TOO_LARGE', message: 'The request is too large.' })
  let body
  try { body = JSON.parse(raw) } catch { return reply(400, { code: 'BAD_REQUEST', message: 'The request could not be read.' }) }
  if (!body || !SESSION.test(body.session) || typeof body.code !== 'string') return reply(400, { code: 'BAD_REQUEST', message: 'The request is incomplete.' })

  try {
    const res = await fetch(UPSTREAM, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'execute_code', arguments: { session: body.session, code: body.code, executionId: crypto.randomUUID() } },
      }),
      signal: AbortSignal.timeout(50_000),
    })
    const text = await res.text()
    if (res.status === 401) return reply(401, { code: 'SIGN_IN', message: 'Your Google sign-in has expired.' })
    let rpc
    try { rpc = readRpc(text, res.headers.get('content-type') || '') } catch { /* handled below */ }
    const said = rpc?.error?.message || (rpc?.result?.isError && rpc.result.content?.[0]?.text)
    if (!res.ok || !rpc || said) {
      const message = String(said || `Colab error ${res.status}`).slice(0, 500)
      const code = /NOT_FOUND|not found/i.test(message) ? 'GONE' : /RESOURCE_EXHAUSTED|quota|rate/i.test(message) || res.status === 429 ? 'BUSY' : 'COLAB'
      return reply(res.status === 429 ? 429 : 502, { code, message })
    }
    const out = rpc.result.structuredContent || {}
    if (out.executionError) return reply(502, { code: 'CODE', message: `${out.executionError.name}: ${out.executionError.value}`.slice(0, 500) })
    return reply(200, { stdout: out.stdout || '' })
  } catch (e) {
    return reply(504, { code: 'BUSY', message: 'Colab took too long to answer.' })
  }
}

export const config = { path: '/api/run', method: 'POST', rateLimit: { windowLimit: 120, windowSize: 60, aggregateBy: ['ip', 'domain'] } }
