import test from 'node:test'
import assert from 'node:assert/strict'
import run, { readRpc } from '../netlify/functions/run.mjs'
import { readPrompts } from '../public/prompts.js'
const TOKEN = 'Bearer ya29.aaaaaaaaaaaaaaaaaaaaaaaa'
const good = { session: 'runtimes/ten-frames/sessions/ten-frames', code: 'print(1)' }
const ask = (body, headers = {}) => run(new Request('https://x.test/api/run', { method: 'POST', headers: { authorization: TOKEN, ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }))
const upstream = (body, status = 200, type = 'application/json') => { const calls = []; globalThis.fetch = async (u, o) => { calls.push([u, o]); return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': type } }) }; return calls }
test('refuses missing sign-in, other sites, other machines and bad bodies', async () => {
  const calls = upstream({})
  assert.equal((await ask(good, { authorization: '' })).status, 401)
  assert.equal((await ask(good, { origin: 'https://evil.test' })).status, 403)
  assert.equal((await ask({ ...good, session: 'runtimes/other/sessions/x' })).status, 400)
  for (const bad of ['nope', 'null', '5', '[]']) assert.equal((await ask(bad)).status, 400)
  assert.equal((await ask({ ...good, code: 'x'.repeat(200001) })).status, 413)
  assert.equal(calls.length, 0)
})
test('forwards only execute_code, with the caller own token', async () => {
  const calls = upstream({ result: { structuredContent: { stdout: 'hi' } } })
  const r = await ask(good, { origin: 'https://x.test' })
  assert.deepEqual(await r.json(), { stdout: 'hi' })
  assert.equal(calls[0][0], 'https://colaboratory.googleapis.com/mcp')
  assert.equal(calls[0][1].headers.Authorization, TOKEN)
  assert.equal(JSON.parse(calls[0][1].body).params.name, 'execute_code')
})
test('reads streamed replies', () => {
  const s = 'event: message\ndata: {"method":"notifications/progress"}\n\nevent: message\ndata: {"id":1,"result":{"structuredContent":{"stdout":"ok"}}}\n\n'
  assert.equal(readRpc(s, 'text/event-stream').result.structuredContent.stdout, 'ok')
})
test('explains failures', async () => {
  upstream({ result: { isError: true, content: [{ text: 'NOT_FOUND: runtime' }] } }); assert.equal((await (await ask(good)).json()).code, 'GONE')
  upstream({}, 401); assert.equal((await ask(good)).status, 401)
  upstream('<html>', 500, 'text/html'); assert.equal((await (await ask(good)).json()).code, 'COLAB')
  upstream({ result: { structuredContent: { executionError: { name: 'E', value: 'v' } } } }); assert.equal((await (await ask(good)).json()).message, 'E: v')
  globalThis.fetch = async () => { throw new Error('t') }; assert.equal((await ask(good)).status, 504)
})
test('reads prompt files', () => {
  const r = readPrompts('\uFEFF1. one\r\n\r\n- two\n3 cats on a sofa\n' + Array(9).fill('more').join('\n'))
  assert.deepEqual(r.prompts.slice(0, 3), ['one', 'two', '3 cats on a sofa']); assert.equal(r.prompts.length, 10); assert.equal(r.extra, 2)
})
