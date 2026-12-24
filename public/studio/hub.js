// Unsloth's chat and image models on Hugging Face. The list is loaded once and searched here, so search words stay in the browser.
import { MODELS } from './models.js'
const HUB = 'https://huggingface.co/api/models'
const NOT_CHAT = /embed|rerank|tts|orpheus|csm-|whisper|experiments|ocr-only/i
const KINDS = ['text-generation', 'image-text-to-text', 'any-to-any']
const MOE = /moe|deepseek[24]|gpt-oss|kimi|minimax|mimo2|grok|llama4|dots1|qwen3next/i
// An image model also needs a text reader and a picture decoder from other pages. Their sizes in GB, drawing steps and
// abilities come from asking Unsloth v0.1.941-beta about each page. The machine asks again itself before it downloads.
const pic = (steps, extras, work, can, licence = 'Apache 2.0') => ({ steps, extras, work, ...can, licence })
const MAKE = { make: true }; const EDIT = { edit: 'edit' }; const BOTH = { make: true, edit: 'edit' }; const REFER = { make: true, edit: 'reference' }
const NC = 'Non-commercial use only'; const OWN = 'Check its licence first'
export const IMAGE_PAGES = {
  'Qwen-Image-2.1-Turbo': pic(8, [9.35, 0.69], 4, BOTH, NC), 'Qwen-Image-2.1': pic(25, [9.35, 1.37], 4, BOTH, NC),
  'Qwen-Image-2512': pic(50, [16.58, 0.26], 4, MAKE), 'Qwen-Image': pic(20, [16.58, 0.26], 4, MAKE),
  'Qwen-Image-Edit-2511': pic(40, [16.58, 0.28], 4, EDIT), 'Qwen-Image-Edit-2509': pic(20, [16.58, 0.28], 4, EDIT), 'Qwen-Image-Edit': pic(40, [16.58, 0.28], 4, EDIT),
  'Z-Image-Turbo': pic(8, [8.05, 0.18], 3, MAKE), 'Z-Image': pic(25, [8.05, 0.18], 3, MAKE),
  'flux-3-image-klein': pic(16, [8.89, 0.33], 3, BOTH, OWN), 'flux-3-image-klein-base': pic(50, [8.89, 0.33], 3, BOTH, OWN),
  'FLUX.2-klein-4B': pic(4, [8.05, 0.18], 3, REFER), 'FLUX.2-klein-base-4B': pic(20, [8.05, 0.18], 3, REFER),
  'FLUX.2-klein-9B': pic(4, [16.38, 0.19], 4, REFER, NC), 'FLUX.2-klein-base-9B': pic(20, [16.38, 0.19], 4, REFER, NC),
  'FLUX.2-dev': pic(20, [48.02, 0.36], 5, MAKE, NC),
  'FLUX.1-schnell': pic(4, [9.52, 0.42], 3, MAKE), 'FLUX.1-dev': pic(20, [9.52, 0.42], 3, MAKE, NC), 'FLUX.1-Kontext-dev': pic(20, [9.52, 0.42], 3, EDIT, NC),
  'MOSS-Image-SFT': pic(25, [9.53, 0.27], 3, MAKE), 'MOSS-Image-Base': pic(25, [9.53, 0.27], 3, MAKE), 'MiniMax-H3-Image': pic(6, [18.22, 2.34], 5, BOTH, OWN),
}
const page = (id) => id.split('/')[1].replace(/-GGUF$/, '')
const LICENCES = { 'apache-2.0': 'Apache 2.0', mit: 'MIT', gemma: 'Gemma licence' }
const get = async (url) => {
  const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => null)
  if (!r?.ok) throw new Error(r?.status === 429 ? 'Hugging Face is busy. Wait a minute, then search again.' : "Hugging Face can't be reached right now.")
  return r.json()
}

let all
export function catalogue() {
  all ||= get(`${HUB}?author=unsloth&filter=gguf&sort=downloads&limit=1000&expand[]=pipeline_tag&expand[]=downloads`)
    .then((l) => ({ chat: l.filter((m) => (!m.pipeline_tag || KINDS.includes(m.pipeline_tag)) && !NOT_CHAT.test(m.id)).map((m) => m.id),
      image: l.filter((m) => /image$/.test(m.pipeline_tag || '') && /-GGUF$/.test(m.id)).map((m) => m.id) }))
    .catch((e) => { all = null; throw e })
  return all
}
const plain = (s) => s.toLowerCase().replace(/[-_\s]+/g, ' ')
/** Chat models from every publisher. Here the words do go to Hugging Face, because its full list is far too long to load. */
export async function everywhere(query) {
  const words = query.replace(/[-_\s]+/g, ' ').trim(); const exact = query.match(/^[\w.-]+\/[\w.-]+$/)?.[0]
  const l = await get(`${HUB}?search=${encodeURIComponent(exact || words)}&filter=gguf&sort=downloads&limit=40&expand[]=pipeline_tag&expand[]=downloads&expand[]=gated`)
  return l.filter((m) => !m.gated && (!m.pipeline_tag || KINDS.includes(m.pipeline_tag)) && !NOT_CHAT.test(m.id)).map((m) => m.id)
}
/** What people paste: quotes, a leading slash or a whole Hugging Face address. */
export const tidy = (s) => s.trim().replace(/^https?:\/\/(www\.)?(huggingface\.co|hf\.co)\//i, '').replace(/^["'\u201c/\s]+|["'\u201d/\s]+$/g, '').replace(/^([\w.-]+\/[\w.-]+)\/.*$/, '$1')
export const matches = (ids, query) => { const words = plain(query).trim().split(' ').filter(Boolean); return words.length ? ids.filter((id) => { const n = plain(id.split('/')[1]); return words.every((w) => n.includes(w.replace(/^unsloth\//, ''))) }) : [] }

/** What an image page can do here, or null when this version of Unsloth can't run it. */
export const imagePage = (id) => IMAGE_PAGES[page(id)] || null

/** Reads a repo's file list into the versions that can be loaded. Same matching as Unsloth's own. */
const VERSION = /(?:^|[-_.])(?:UD-)?(?:IQ|TQ|Q)\d(?:_[A-Z\d]+)*$/i
export function readRepo(info) {
  const files = (info.siblings || []).filter((f) => /\.gguf$/i.test(f.rfilename) && f.size)
  const name = (f) => f.rfilename.split('/').pop()
  const eyes = files.filter((f) => /mmproj/i.test(name(f))).sort((a, b) => (a.rfilename < b.rfilename ? -1 : 1))
  const eye = eyes.find((f) => /-f16\.gguf$/i.test(f.rfilename)) || eyes[0]
  const groups = new Map()
  for (const f of files) {
    if (/mmproj|imatrix|^mtp-|dflash/i.test(name(f))) continue
    const stem = name(f).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '')
    const variant = stem.match(/(?:UD-)?(?:IQ|TQ|Q)\d(?:_(?:[KSMLX\d]|NL|XS|XXS|XL)+)*$/i)?.[0]
    if (!variant) continue
    // Like Unsloth, skip folders that hold another model, such as an older generation. A folder may be named after the version.
    if (f.rfilename.split('/').slice(0, -1).some((d) => !VERSION.test(d))) continue
    const g = groups.get(variant) || { variant, stems: new Set(), files: [], size: 0 }
    g.stems.add(stem); g.files.push(f.rfilename); g.size += f.size / 1e9; groups.set(variant, g)
  }
  // Two different models under one version name can't be told apart, so leave those out.
  const versions = [...groups.values()].filter((g) => g.stems.size === 1).sort((a, b) => b.size - a.size)
  const image = imagePage(info.id)
  if (image) return versions.length ? { repo: info.id, versions, image } : null
  if (!versions.length || !(info.gguf?.chat_template || KINDS.includes(info.pipeline_tag))) return null
  const licence = info.cardData?.license
  return { repo: info.id, versions, eye: eye && { file: eye.rfilename, size: eye.size / 1e9 },
    moe: MOE.test(info.gguf?.architecture || '') || /-A\d+(\.\d+)?B/i.test(info.id), licence: LICENCES[licence] || (/^llama/.test(licence) ? 'Llama licence' : 'Check its licence first') }
}
const repos = new Map()
export function openRepo(id) {
  if (!repos.has(id)) repos.set(id, get(`${HUB}/${id}?blobs=true`).then(readRepo).catch((e) => { repos.delete(id); throw e }))
  return repos.get(id)
}

function toImage(r, v) {
  const known = MODELS.find((m) => m.kind === 'image' && m.load.model_path === r.repo && m.load.gguf_filename === v.files[0])
  if (known) return known
  const { steps, extras, work, make, edit, licence } = r.image; const name = page(r.repo)
  return { id: `x-${name}-${v.variant}`.toLowerCase().replace(/[^a-z0-9.]+/g, '-'), kind: 'image', extra: true, name: name.replace(/-/g, ' '),
    about: `${make && edit ? 'Makes and edits' : edit ? 'Edits pictures' : 'Makes pictures'}, ${steps <= 8 ? 'fast' : steps <= 25 ? 'slower' : 'slowest'}. Version ${v.variant}`,
    licence: `Not tested here. ${licence}`, parts: [v.size, ...extras], work, repos: [r.repo], make, edit, load: { model_path: r.repo, gguf_filename: v.files[0], model_kind: 'gguf' } }
}
/** A version of a repo in the same shape as the picked models. */
export function toModel(r, v) {
  if (r.image) return toImage(r, v)
  const known = MODELS.find((m) => m.kind === 'chat' && m.load.model_path === r.repo && m.load.gguf_variant === v.variant)
  if (known) return known
  const [owner, page] = r.repo.split('/'); const name = page.replace(/-GGUF$/i, ''); const other = owner !== 'unsloth'
  return { id: `x-${other ? `${owner}-` : ''}${name}-${v.variant}`.toLowerCase().replace(/[^a-z0-9.]+/g, '-'), kind: 'chat', extra: true, name: name.replace(/-/g, ' '),
    about: `${other ? `By ${owner}. ` : ''}${r.eye ? 'Can see pictures' : 'Text only'}. Version ${v.variant}`, licence: `Not tested here. ${r.licence}`,
    weights: v.size, vision: r.eye?.size || 0, work: Math.min(3.5, 1 + v.size * 0.1), moe: r.moe, repos: [r.repo],
    files: { [r.repo]: [...v.files, ...(r.eye ? [r.eye.file] : [])] }, load: { model_path: r.repo, gguf_variant: v.variant } }
}
/** Start with the usual 4-bit version; if it doesn't fit, the biggest smaller one that does; else the smallest. */
export function pickVersion(r, usable) {
  const usual = (r.image ? ['Q4_K_M', 'UD-Q4_K_XL'] : ['UD-Q4_K_XL', 'Q4_K_M', 'UD-Q4_K_M']).map((n) => r.versions.find((v) => v.variant === n)).find(Boolean) || r.versions.find((v) => /Q4/.test(v.variant)) || r.versions.at(-1)
  return [usual, ...r.versions.filter((v) => v.size < usual.size)].find((v) => usable(toModel(r, v))) || r.versions.at(-1)
}
