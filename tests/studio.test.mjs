import test from 'node:test'
import assert from 'node:assert/strict'
import { MODELS, MACHINES, fit, readPlan, smallestFor } from '../public/studio/models.js'
const on = (id) => MACHINES.find((m) => m.id === id); const state = (m, id) => fit(MODELS.find((x) => x.id === m), on(id)).state
const spec = (accelerator, eligible = true, shape = 'SHAPE_STANDARD') => ({ eligible, key: { variant: accelerator === 'NONE' ? 'VARIANT_CPU' : 'VARIANT_GPU', accelerator, shape } })
test('what fits where', () => {
  assert.equal(state('qwen3.5-9b', 'T4'), 'good'); assert.equal(state('qwen3.8-27b', 'T4'), 'no'); assert.equal(state('qwen3.8-27b', 'L4'), 'good')
  assert.equal(state('gpt-oss-120b', 'L4'), 'no'); assert.equal(state('gpt-oss-120b', 'G4'), 'good'); assert.equal(state('qwen3.5-2b', 'NONE'), 'slow'); assert.equal(state('flux2-klein-4b', 'NONE'), 'no')
  assert.equal(state('qwen-image-2.1', 'L4'), 'good'); assert.equal(state('wan2.2-5b', 'T4'), 'no'); assert.equal(state('wan2.2-5b', 'L4'), 'slow'); assert.equal(state('minimax-h3', 'L4'), 'no')
  for (const m of MODELS) { assert.ok(smallestFor(m), m.id); for (const x of MACHINES) { const f = fit(m, x); if (f.state === 'good') assert.ok(f.uses <= x.vram) } }
})
test('reading a model page', async () => {
  const { readRepo, toModel, pickVersion, matches } = await import('../public/studio/hub.js')
  const f = (rfilename, gb) => ({ rfilename, size: gb * 1e9 })
  const r = readRepo({ id: 'unsloth/New-30B-A3B-GGUF', gguf: { chat_template: 'x', architecture: 'q' }, cardData: { license: 'mit' }, siblings: [f('New-Q8_0.gguf', 32), f('UD-Q4_K_XL/New-UD-Q4_K_XL-00001-of-00002.gguf', 10), f('UD-Q4_K_XL/New-UD-Q4_K_XL-00002-of-00002.gguf', 8), f('New-UD-IQ2_XXS.gguf', 9), f('New-Q8_0_Old.gguf', 1), f('mtp-New.gguf', 1), f('imatrix_unsloth.gguf', 1), f('mmproj-BF16.gguf', 1), f('mmproj-F16.gguf', 1.1), f('a-Q2_K.gguf', 5), f('b-Q2_K.gguf', 5)] })
  assert.deepEqual(r.versions.map((v) => [v.variant, v.size]), [['Q8_0', 32], ['UD-Q4_K_XL', 18], ['UD-IQ2_XXS', 9]]); assert.ok(r.moe)
  const at = (id) => pickVersion(r, (m) => fit(m, on(id)).state === 'good').variant
  assert.equal(at('L4'), 'UD-Q4_K_XL'); assert.equal(at('T4'), 'UD-IQ2_XXS')
  const m = toModel(r, r.versions[1]); assert.deepEqual(m.files['unsloth/New-30B-A3B-GGUF'].length, 3); assert.ok(m.files['unsloth/New-30B-A3B-GGUF'].includes('mmproj-F16.gguf')); assert.match(m.id, /^[a-z0-9.-]+$/)
  assert.equal(readRepo({ id: 'x/y', siblings: [f('a-Q4_K_M.gguf', 1)] }), null)
  assert.deepEqual(matches(['unsloth/Qwen3-Coder-30B', 'unsloth/gemma'], 'coder qwen3'), ['unsloth/Qwen3-Coder-30B'])
})
test('image pages', async () => {
  const { readRepo, toModel, pickVersion, imagePage, IMAGE_PAGES } = await import('../public/studio/hub.js')
  const f = (rfilename, gb) => ({ rfilename, size: gb * 1e9 })
  const read = (name, files) => readRepo({ id: `unsloth/${name}-GGUF`, siblings: files })
  const r = read('Z-Image', [f('z-image-Q8_0.gguf', 7.2), f('z-image-Q4_K_M.gguf', 3.85), f('z-image-Q2_K.gguf', 2.3)])
  const v = pickVersion(r, (m) => fit(m, on('T4')).state !== 'no'); const m = toModel(r, v)
  assert.equal(v.variant, 'Q4_K_M'); assert.equal(m.kind, 'image'); assert.deepEqual(m.parts, [3.85, 8.05, 0.18]); assert.equal(m.files, undefined)
  assert.deepEqual(m.load, { model_path: 'unsloth/Z-Image-GGUF', gguf_filename: 'z-image-Q4_K_M.gguf', model_kind: 'gguf' }); assert.ok(m.make && !m.edit)
  const known = read('FLUX.2-klein-4B', [f('flux-2-klein-4b-Q4_K_M.gguf', 2.6)]); assert.equal(toModel(known, known.versions[0]).id, 'flux2-klein-4b')
  assert.equal(imagePage('unsloth/ERNIE-Image-GGUF'), null)
  for (const [n, p] of Object.entries(IMAGE_PAGES)) assert.ok(p.extras.length === 2 && p.work >= 3 && (p.make || p.edit), n)
})
test('other publishers and older generations', async () => {
  const { readRepo, toModel, tidy } = await import('../public/studio/hub.js')
  const f = (rfilename) => ({ rfilename, size: 5e9 }); const id = 'OS-Software/Qwen4-35B-A3B-Heretic-v3-GGUF'
  const r = readRepo({ id, pipeline_tag: 'text-generation', siblings: [f('H-v3-UD-Q4_K_XL-00001-of-00002.gguf'), f('H-v3-UD-Q4_K_XL-00002-of-00002.gguf'), f('v1/H-UD-Q4_K_XL.gguf'), f('v2/H-v2-UD-Q4_K_XL.gguf'), f('lora/H-LoRA.gguf'), f('mmproj-Q-BF16.gguf')] })
  assert.deepEqual(r.versions.map((v) => v.files), [['H-v3-UD-Q4_K_XL-00001-of-00002.gguf', 'H-v3-UD-Q4_K_XL-00002-of-00002.gguf']])
  const m = toModel(r, r.versions[0]); assert.match(m.about, /^By OS-Software\. Can see/); assert.equal(m.id, 'x-os-software-qwen4-35b-a3b-heretic-v3-ud-q4-k-xl'); assert.ok(m.moe)
  assert.equal(tidy(' /Qwen4-35B-GGUF" '), 'Qwen4-35B-GGUF'); assert.equal(tidy('https://huggingface.co/a/b-GGUF/tree/main'), 'a/b-GGUF')
})
test('api samples', async () => {
  const { sample, LANGS } = await import('../public/studio/api.js')
  for (const [l] of LANGS) for (const k of ['chat', 'image']) { const t = sample(l, k, { url: 'https://a.b', key: 'KEY1', model: 'u/m' }); assert.ok(t.includes(`https://a.b/v1`) && t.includes('KEY1') && !t.includes('undefined'), l + k); assert.equal(t.includes('u/m'), k === 'chat') }
})
test('theme colours are easy to read', async () => {
  const { readFileSync } = await import('node:fs'); const read = (f) => readFileSync(new URL(`../public/studio/${f}`, import.meta.url), 'utf8')
  const vars = (s) => Object.fromEntries([...s.matchAll(/--([\w-]+): (#[0-9a-f]{3,6})/g)].map((m) => [m[1], m[2].length === 4 ? '#' + [...m[2].slice(1)].map((c) => c + c).join('') : m[2]]))
  const lum = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0)
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
  const base = vars(read('studio.css').split('font:')[0]); const css = read('themes.css')
  for (const t of ['classic', 'santa', 'forest', 'jester']) {
    const v = { ...base, white: '#ffffff', ...(t === 'classic' ? {} : vars(css.split(`[data-theme=${t}] {`)[1].split('}')[0])) }
    for (const [a, b] of [['ink', 'table'], ['ink', 'paper'], ['mute', 'table'], ['mute', 'paper'], ['on-blue', 'blue'], ['on-blue', 'hover'], ['white', 'deep'], ['dim', 'deep'], ['dark', 'lamp'], ['off-ink', 'off'], ['off-ink', 'card-off'], ['bad', 'table'], ['bad', 'paper'], ['on-bad', 'bad'], ['white', 'tile']]) assert.ok(ratio(v[a], v[b]) >= 4.5, `${t}: ${a} on ${b} is ${ratio(v[a], v[b]).toFixed(2)}`)
  }
})
test('plans', () => {
  const free = readPlan([spec('NONE'), spec('T4'), spec('L4', false)], 'SUBSCRIPTION_TIER_FREE', false); assert.ok(free.locked && !free.video && !free.chat)
  const trial = readPlan([spec('NONE'), spec('T4')], 'SUBSCRIPTION_TIER_FREE'); assert.ok(trial.free && trial.chat && trial.image && !trial.video)
  const payg = readPlan([spec('NONE'), spec('T4'), spec('L4')], 'SUBSCRIPTION_TIER_FREE'); assert.ok(!payg.locked && payg.video)
  const small = readPlan([spec('NONE'), spec('T4'), spec('T4', true, 'SHAPE_HIGHMEM')], 'SUBSCRIPTION_TIER_PRO'); assert.ok(!small.locked && small.image && !small.video); assert.equal(small.machines[1].ram, 54)
  assert.equal(readPlan([], undefined).chat, false); assert.ok(readPlan([spec('NONE'), spec('T4')], undefined, false).locked)
})
