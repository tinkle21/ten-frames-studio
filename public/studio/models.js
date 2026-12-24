// What each Colab machine offers, which models exist, and what fits where. All sizes are GB (10^9 bytes).

// Google publishes no spec table for Colab. These are estimates used only until the machine is on;
// after that the real numbers are read from it. `rate` is compute units per hour as measured by users.
export const MACHINES = [
  { id: 'NONE', name: 'CPU only', vram: 0, ram: 13, ramHigh: 54, rate: 'about 0.1' },
  { id: 'T4', name: 'T4 GPU', vram: 16, ram: 13, ramHigh: 54, rate: 'about 1.2' },
  { id: 'L4', name: 'L4 GPU', vram: 24, ram: 56, rate: 'about 1.5 to 2.3' },
  { id: 'A100', name: 'A100 GPU', vram: 42, ram: 89, rate: 'about 5 to 7.5' },
  { id: 'H100', name: 'H100 GPU', vram: 85, ram: 180, rate: 'about 18' },
  { id: 'G4', name: 'G4 GPU', vram: 102, ram: 188, rate: 'about 9 to 10' },
]
const BIG = ['L4', 'A100', 'H100', 'G4']
export const VIDEO_VRAM = 22

// Colab's rules don't allow free machines to be used mainly through another web page instead of the
// notebook, and Google may stop them. The owner turned this on for a small group of friends, and the
// sign-in page tells them. Set it to false to stop free accounts starting machines here.
export const FREE_PLAN_ALLOWED = true

export const machineOf = (key, highmem) => {
  const m = MACHINES.find((x) => x.id === (key || 'NONE'))
  return m ? { ...m, ram: highmem && m.ramHigh ? m.ramHigh : m.ram } : null
}

/** Turns Google's answer into the machines this person can choose. Eligibility always comes from Google. */
export function readPlan(specs, tier, freeAllowed = FREE_PLAN_ALLOWED) {
  const ok = specs.filter((s) => s.eligible && s.key?.variant !== 'VARIANT_TPU').map((s) => s.key)
  const accel = (k) => (k.variant === 'VARIANT_CPU' ? 'NONE' : k.accelerator || 'NONE')
  const free = !['SUBSCRIPTION_TIER_PRO', 'SUBSCRIPTION_TIER_PRO_PLUS'].includes(tier) && !ok.some((k) => BIG.includes(accel(k)))
  const machines = MACHINES.map((m) => {
    const keys = ok.filter((k) => accel(k) === m.id)
    const std = keys.find((k) => k.shape !== 'SHAPE_HIGHMEM'); const high = keys.find((k) => k.shape === 'SHAPE_HIGHMEM')
    const key = m.ramHigh ? high || std : std || high
    return { ...m, key: key || null, eligible: Boolean(key), ram: key?.shape === 'SHAPE_HIGHMEM' && m.ramHigh ? m.ramHigh : m.ram }
  })
  const locked = free && !freeAllowed
  const vram = Math.max(0, ...machines.filter((m) => m.eligible).map((m) => m.vram))
  return { free, locked, machines, video: !locked && vram >= VIDEO_VRAM, image: !locked && vram >= 15, chat: !locked && machines.some((m) => m.eligible) }
}

const U = 'unsloth/'
const chat = (id, name, about, repo, variant, weights, vision, work, extra = {}) => ({
  id, kind: 'chat', name, about, licence: 'Apache 2.0', weights, vision, work, repos: [U + repo],
  files: { [U + repo]: [extra.pattern || `*${variant}.gguf`, ...(vision ? [extra.mmproj || 'mmproj-F16.gguf'] : [])] },
  load: { model_path: U + repo, gguf_variant: variant }, moe: Boolean(extra.moe),
})
const media = (kind, id, name, about, licence, parts, work, load, repos, extra = {}) => ({
  id, kind, name, about, licence, parts, work, load, repos, ...extra,
})
const gguf = (repo, file) => ({ model_path: U + repo, gguf_filename: file, model_kind: 'gguf' })

export const MODELS = [
  chat('qwen3.5-2b', 'Qwen3.5 2B', 'Small and quick', 'Qwen3.5-2B-GGUF', 'UD-Q4_K_XL', 1.34, 0.67, 1),
  chat('qwen3.5-4b', 'Qwen3.5 4B', 'Light everyday chat', 'Qwen3.5-4B-GGUF', 'UD-Q4_K_XL', 2.91, 0.67, 1.2),
  chat('gemma-4-e4b', 'Gemma 4 E4B', 'Light everyday chat', 'gemma-4-E4B-it-GGUF', 'UD-Q4_K_XL', 5.13, 0.99, 1.5),
  chat('qwen3.5-9b', 'Qwen3.5 9B', 'Good all-rounder', 'Qwen3.5-9B-GGUF', 'UD-Q4_K_XL', 5.97, 0.92, 1.8),
  chat('gemma-4-12b', 'Gemma 4 12B', 'Good all-rounder', 'gemma-4-12b-it-GGUF', 'UD-Q4_K_XL', 7.37, 0.18, 2),
  chat('gpt-oss-20b', 'gpt-oss 20B', 'Reasoning, text only', 'gpt-oss-20b-GGUF', 'UD-Q4_K_XL', 11.87, 0, 2, { moe: true }),
  chat('qwen3.8-27b', 'Qwen3.8 27B', 'Strong answers', 'Qwen3.8-27B-GGUF', 'UD-Q4_K_XL', 17.66, 0.93, 2.5),
  chat('gemma-4-31b', 'Gemma 4 31B', 'Strong answers', 'gemma-4-31B-it-GGUF', 'UD-Q4_K_XL', 18.82, 1.2, 2.8),
  chat('qwen4-35b', 'Qwen4 35B', 'Newest Qwen', 'Qwen4-35B-A3B-GGUF', 'UD-Q4_K_XL', 36.24, 0.93, 2.5, { moe: true, pattern: 'UD-Q4_K_XL/*' }),
  chat('gpt-oss-120b', 'gpt-oss 120B', 'Deep reasoning, text only', 'gpt-oss-120b-GGUF', 'UD-Q4_K_XL', 63.02, 0, 3, { moe: true, pattern: 'UD-Q4_K_XL/*' }),

  media('image', 'flux2-klein-4b', 'FLUX.2 klein 4B', 'Fast. Makes and edits', 'Apache 2.0', [2.6, 8.05, 0.17], 3,
    gguf('FLUX.2-klein-4B-GGUF', 'flux-2-klein-4b-Q4_K_M.gguf'), [U + 'FLUX.2-klein-4B-GGUF', U + 'FLUX.2-klein-4B'], { make: true, edit: 'reference' }),
  media('image', 'z-image-turbo', 'Z-Image Turbo', 'Fast, realistic photos', 'Apache 2.0', [3.85, 8.04, 0.17], 3,
    gguf('Z-Image-Turbo-GGUF', 'z-image-turbo-Q4_K_M.gguf'), [U + 'Z-Image-Turbo-GGUF', U + 'Z-Image-Turbo'], { make: true }),
  media('image', 'flux1-schnell', 'FLUX.1 schnell', 'Fast, many styles', 'Apache 2.0', [7.44, 9.52, 0.42], 3,
    gguf('FLUX.1-schnell-GGUF', 'flux1-schnell-Q4_K_M.gguf'), [U + 'FLUX.1-schnell-GGUF', U + 'FLUX.1-schnell'], { make: true }),
  media('image', 'qwen-image-2.1', 'Qwen-Image 2.1', 'Best detail and text', 'Non-commercial use only', [7.26, 9.35, 0.68], 4,
    { model_path: U + 'Qwen-Image-2.1', model_kind: 'pipeline' }, [U + 'Qwen-Image-2.1-FP8', U + 'Qwen-Image-2.1'],
    { make: true, archive: 'ten-frames-model-qwen-image-2.1-fp8.tar',
      files: { [U + 'Qwen-Image-2.1-FP8']: ['Qwen-Image-2.1-INT8-ConvRot.safetensors', 'Qwen-Image-2.1-text_encoder-INT8-ConvRot.safetensors'], [U + 'Qwen-Image-2.1']: ['*.json', '*.txt', '*.jinja', 'vae/*'] },
      fallback: { model_path: U + 'Qwen-Image-2.1-FP8', model_kind: 'single_file', gguf_filename: 'Qwen-Image-2.1-INT8-ConvRot.safetensors', base_repo: U + 'Qwen-Image-2.1' } }),
  media('image', 'qwen-image-edit', 'Qwen-Image Edit', 'Careful photo edits', 'Apache 2.0', [12.84, 16.6, 0.25], 4,
    gguf('Qwen-Image-Edit-2511-GGUF', 'qwen-image-edit-2511-Q4_K_M.gguf'), [U + 'Qwen-Image-Edit-2511-GGUF', U + 'Qwen-Image-Edit-2511'], { edit: 'edit' }),

  media('video', 'wan2.2-5b', 'Wan 2.2 5B', 'Text or photo to video, no sound', 'Apache 2.0', [5.4, 11.36, 2.82], 7,
    gguf('Wan2.2-TI2V-5B-GGUF', 'Wan2.2-TI2V-5B-Q8_0.gguf'), [U + 'Wan2.2-TI2V-5B-GGUF', U + 'Wan2.2-TI2V-5B-FP8'],
    { fps: 24, seconds: [2, 3, 5], wide: [1280, 704], tall: [704, 1280] }),
  media('video', 'ltx-2.5', 'LTX 2.5', 'Text or photo to video, with sound', 'LTX community licence', [13.58, 13.03, 9.2], 6,
    gguf('LTX-2.5-GGUF', 'distilled/ltx-2.5-22b-distilled-Q4_K_M.gguf'), [U + 'LTX-2.5-GGUF', U + 'LTX-2.5-FP8'],
    { fps: 24, seconds: [2, 3, 5], wide: [768, 512], tall: [512, 768] }),
  media('video', 'minimax-h3', 'MiniMax H3', 'Best quality, with sound', 'MiniMax community licence', [21.44, 18.22, 5.81], 10,
    gguf('MiniMax-H3-GGUF', 'minimax_h3_fl2va_pruned-Q8_0.gguf'), [U + 'MiniMax-H3-GGUF'], { fps: 24, seconds: [5], minFrames: 124 }),
]
export const modelById = (id) => MODELS.find((m) => m.id === id)
const sum = (a) => a.reduce((x, y) => x + y, 0)
/** GB to download the first time, and to keep in Drive. */
export const downloadSize = (m) => (m.kind === 'chat' ? m.weights + m.vision : sum(m.parts))

/**
 * Does a model fit a machine? hw = { vram, ram }.
 * good: everything stays on the GPU. slow: parts are swapped with normal memory (or it runs on the CPU).
 */
export function fit(m, hw) {
  const size = downloadSize(m)
  if (!hw) return { state: 'unknown', uses: size + m.work, model: size, work: m.work }
  const room = hw.vram * 0.95
  if (hw.vram < 4) {
    const uses = size + m.work
    const ok = m.kind === 'chat' && m.weights <= 6 && uses <= hw.ram * 0.75
    return { state: ok ? 'slow' : 'no', cpu: true, uses, model: size, work: m.work }
  }
  const all = { uses: size + m.work, model: size, work: m.work }
  if (m.kind === 'video' && hw.vram < VIDEO_VRAM) return { state: 'no', ...all }
  if (all.uses <= room) return { state: 'good', ...all }
  if (m.kind === 'chat') {
    if (m.moe && all.uses <= room + hw.ram * 0.6) return { state: 'slow', uses: room, model: room - m.work, work: m.work, spill: all.uses - room }
    return { state: 'no', ...all }
  }
  const biggest = Math.max(...m.parts)
  if (biggest + m.work <= room && size <= hw.ram * 0.85) return { state: 'slow', uses: biggest + m.work, model: biggest, work: m.work, spill: size - biggest }
  return { state: 'no', ...all }
}
export const smallestFor = (m) => MACHINES.filter((x) => x.vram).find((x) => fit(m, x).state !== 'no')
export const gb = (n) => `${n < 10 ? (Math.round(n * 10) / 10) : Math.round(n)} GB`
