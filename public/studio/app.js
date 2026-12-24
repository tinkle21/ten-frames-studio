import { pass, refusal } from '../invite.js'
import * as g from './google.js'
import { $, h, icon, bar, markdown } from './dom.js'
import { MODELS, MACHINES, readPlan, fit, modelById, downloadSize, smallestFor, gb, machineOf } from './models.js'
import { readPrompts } from '../prompts.js'
import { LANGS, sample } from './api.js'
import { STEPS, scene, backdrop, theme, hasScenes } from './themes.js'
import { catalogue, everywhere, tidy, imagePage as imageInfo, matches, openRepo, pickVersion, toModel } from './hub.js'

const DEFAULTS = { machine: null, models: { chat: 'qwen3.5-9b', image: 'flux2-klein-4b', video: 'wan2.2-5b' }, idle: 15, keep: true, system: '', size: '1024x1024', times: {}, lastKind: null, extra: [], theme: null }
const S = {
  page: 'chat', plan: null, on: false, booting: false, bootAt: 0, stopping: false, key: null, st: {}, polling: false, settings: structuredClone(DEFAULTS), settingsId: null,
  chats: [], chat: null, follow: null, drive: null, saved: [], error: '', media: { image: [], video: [] }, pins: [], source: { image: null, video: null }, drafts: { chat: '', image: '', video: '' }, seconds: 3, shape: 'wide', edit: false,
}
const KIND = { chat: 'chat', image: 'image', video: 'video' }
const urls = new Map()
const say = (text) => { S.error = text || ''; drawNotice() }
const minutes = (s) => (s < 50 ? 'under a minute' : s < 90 ? 'about 1 min' : `about ${Math.round(s / 60)} min`)

// ---------- remembered setup, kept in the person's Drive ----------
const SETTINGS = 'ten-frames-settings.json'
let saveTimer; let lastSave = Promise.resolve()   // one save at a time, or a slow first save would make a second file
function remember(change) {
  Object.assign(S.settings, change)
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    lastSave = lastSave.then(async () => { S.settingsId = (await g.saveFile({ id: S.settingsId, name: SETTINGS, kind: 'chats', body: JSON.stringify(S.settings) })).id }).catch(trouble)
  }, 1200)
}
async function loadDrive() {
  const files = await g.list('chats', 100)
  const setup = files.find((f) => f.name === SETTINGS)   // the newest, if there are two
  if (setup) { S.settingsId = setup.id; const s = await g.readJson(setup.id); S.settings = { ...DEFAULTS, ...s, models: { ...DEFAULTS.models, ...s.models }, times: { ...s.times } }; MODELS.push(...(S.settings.extra || []).filter((m) => m.extra && !modelById(m.id))) }
  S.chats = files.filter((f) => f.name !== SETTINGS).map((f) => ({ file: f.id, title: f.name.replace(/\.json$/, '') }))
  await refreshStorage()
  keepTheme()
}
/** A theme picked in this browser goes to the Drive. Otherwise the one in the Drive is used. */
function keepTheme() {
  if (theme.fresh()) { remember({ theme: theme.now() }); theme.kept() } else if (S.settings.theme) theme.set(S.settings.theme)
}
async function refreshStorage() { [S.drive, S.saved] = await Promise.all([g.storage(), g.savedModels()]) }

// ---------- what this machine can do ----------
const chosen = (kind) => modelById(S.settings.models[kind]) || MODELS.find((m) => m.kind === kind)
/** The machine in this plan to use for a model: the usual one if it fits, else the smallest that does. */
function bestFor(m) {
  const mine = S.plan.machines.filter((x) => x.eligible); const ok = (x, s) => x && fit(m, x).state === s
  const last = mine.find((x) => x.id === S.settings.machine)
  return (ok(last, 'good') && last) || mine.find((x) => ok(x, 'good')) || (ok(last, 'slow') && last) || mine.find((x) => ok(x, 'slow')) || mine.at(-1) || null
}
/** The machine that is on, else the one that will be started for this model. */
function machine(m = chosen(KIND[S.page] || S.settings.lastKind || 'chat')) {
  if (S.on && S.key) return S.plan.machines.find((x) => x.id === (S.key.accelerator || 'NONE')) || machineOf(S.key.accelerator)
  return bestFor(m)
}
function hw(m) {
  const real = S.st.hw
  if (S.on && real?.ram) return { vram: real.vram, ram: real.ram, real: true }
  const x = machine(m); return x && { vram: x.vram, ram: x.ram }
}
const archive = (m) => m.archive || `ten-frames-model-${m.id}.tar`
const isSaved = (m) => S.saved.some((f) => f.name === archive(m))
const canUse = (m) => !S.plan.locked && ['good', 'slow', 'unknown'].includes(fit(m, hw(m)).state)
const loaded = () => (S.on && S.st.model?.state === 'done' ? S.st.model.id : null)
const jobs = () => S.st.jobs || []
const working = () => S.on && (jobs().some((j) => j.state === 'working') || S.st.install?.state === 'working' || S.st.model?.state === 'working' || S.st.save?.state === 'working' || waitingJobs().length > 0)
const sent = []
/** From pressing start until the model can be used. */
const preparing = () => S.booting || (S.on && (S.st.install?.state === 'working' || S.st.model?.state === 'working' || (!S.st.model && waitingJobs().length > 0)))
const waitingJobs = () => sent.filter((id) => !jobs().some((j) => j.id === id))

// ---------- turning the machine on and off ----------
const NONE_FREE = "Google has none of these machines free right now, or this month's compute units have run out. Nothing was started. Try again in a few minutes, or choose another machine under Computer."
async function powerOn() {
  if (S.on) return true
  if (S.booting) return false
  const m = machine()
  if (!m?.key) { say('Your plan has no machine available right now.'); return false }
  S.booting = true; S.bootAt = Date.now(); S.st = {}; sent.length = 0; say(''); draw()
  try {
    await g.startRuntime(m.key); g.forgetMachine(); S.key = m.key
    for (let i = 0; ; i++) {
      try { S.st = (await g.talk({ start: true })).status || {}; break } catch (e) { if (i >= 6 || !['BUSY', 'COLAB', 'GONE'].includes(e.code)) throw e; await g.wait(5000) }
    }
    S.on = true
    remember({ machine: m.id, times: { ...S.settings.times, power: (Date.now() - S.bootAt) / 1000 } })
    return true
  } catch (e) {
    if (/FAILED_PRECONDITION|NO_GPU|CAPACITY|QUOTA|EXHAUSTED|UNAVAILABLE/.test(e.code)) say(NONE_FREE)
    else trouble(e)
    // A machine that started but couldn't be used would still cost compute units.
    if (S.key) { try { await g.stopRuntime() } catch { S.on = true } }
    if (!S.on) S.key = null
    return false
  } finally { S.booting = false; draw(); if (S.on) poll() }
}
async function powerOff() {
  S.stopping = true; draw()
  try { await g.stopRuntime(); wentOff() } catch (e) { trouble(e) } finally { S.stopping = false; draw() }
}
function wentOff(note = '') {
  S.on = false; S.key = null; S.st = {}; sent.length = 0
  if (S.follow) finishReply('The machine was turned off before this answer was finished.')
  S.media.image.forEach((x) => { if (['waiting', 'working'].includes(x.state)) Object.assign(x, { state: 'failed', error: 'The machine was turned off' }) })
  S.media.video.forEach((x) => { if (['waiting', 'working'].includes(x.state)) Object.assign(x, { state: 'failed', error: 'The machine was turned off' }) })
  if (note) say(note)
  draw()
}
function trouble(e) {
  if (e.code === 'SIGN_IN') { g.auth.until = 0; drawNotice() } else say(e.message)
}

// ---------- jobs ----------
function modelSpec(m) {
  const { id, kind, load, files, fallback, repos, archive: a, edit } = m
  return { id, kind, load, files, fallback, repos, archive: a, edit, keep: S.settings.keep, bytes: Math.round(downloadSize(m) * 1e9) }
}
/** Drops files off at the machine. It answers slowly while installing, so try again quietly; the same job is never run twice. */
async function deliver(put) {
  for (let i = 0; ; i++) {
    try { return await g.talk({ put }) } catch (e) { if (i >= 6 || !S.on || !['BUSY', 'COLAB'].includes(e.code)) throw e; await g.wait(4000) }
  }
}
const fromHere = new Set()   // these get their tile from makeImages or makeVideo
async function send(kind, body) {
  const m = chosen(kind === 'load' ? body.kind : kind)
  remember({ lastKind: m.kind })
  if (!(await powerOn())) { if (!S.on) return null }
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
  sent.push(id); fromHere.add(id)
  try {
    await deliver({ [`jobs/${id}.json`]: JSON.stringify({ ...body, kind, model: modelSpec(m), idle: S.settings.idle }) })
  } catch (e) { sent.splice(sent.indexOf(id), 1); trouble(e); return null }
  poll(); nudge(); draw()
  return id
}
const stopJob = (id) => deliver({ [`stop/${id}`]: '1' }).catch(trouble)

async function poll() {
  if (S.polling) return
  S.polling = true
  let misses = 0
  while (S.on) {
    const began = Date.now(); const f = S.follow
    try {
      const r = await g.talk({ reply: f?.job, offset: f?.offset || 0, rev: S.st.rev ?? -1, hold: f ? 2.5 : 0 })
      if (!S.on) break
      misses = 0
      if (r.status?.rev) { S.st = r.status; S.skew = Math.min(S.skew ?? Infinity, Date.now() / 1000 - r.status.updated) }
      if (S.st.stage === 'off') { await g.stopRuntime(); wentOff(`Your machine turned itself off after ${S.settings.idle} minutes without use. Everything is saved. It will start again when you send something.`); break }
      if (S.st.stage && !S.st.alive) { say('The work on your machine stopped unexpectedly. Turn it off, then start again.'); break }
      if (f && S.follow === f) readReply(r)
      sent.splice(0, sent.length, ...waitingJobs())
      takeResults(); learnTimes()
    } catch (e) {
      if (e.code === 'SIGN_IN') { g.auth.until = 0 } else if (e.code === 'GONE' || ++misses > 4) {
        const there = await g.findRuntime().catch(() => true)
        if (!there) { wentOff(S.plan.free ? 'Google stopped your free machine. This can happen when a free machine is used outside Colab. Your saved work is safe in your Drive.' : 'Google turned your machine off. It will start again when you send something.'); break }
      }
      await g.wait(3000 * Math.min(misses + 1, 5))
    }
    drawLive()
    const gap = S.follow ? 1500 : working() ? 4000 : 15_000
    await Promise.race([g.wait(Math.max(200, gap - (Date.now() - began))), new Promise((r) => { S.nudge = r })])
  }
  S.polling = false; draw()
}
const nudge = () => S.nudge?.()

/** Remember how long each step really took, to give this person better estimates next time. */
function learnTimes() {
  const t = { ...S.settings.times }; const m = modelById(S.st.model?.id)
  if (S.st.install?.took) t.install = S.st.install.took
  if (m && S.st.model.state === 'done' && S.st.model.source) {
    const size = downloadSize(m); const took = S.st.model.took || {}
    if (took.get > 5) t[S.st.model.source] = took.get / size
    if (took.load) t.load = took.load / size
  }
  for (const j of jobs()) {
    if (j.kind !== 'video') continue
    if (j.state === 'working' && S.st.model?.state === 'done' && S.st.model.id === (j.model || S.st.model.id)) { const { w } = watched(j); w.key ||= timeKey(j.model || S.st.model.id); continue }
    const w = firstSeen.get(j.id); if (j.state !== 'done' || !w?.key || w.learned) continue
    w.learned = true; const secs = j.seconds || 5; const now = there()
    if (j.made || !w.drawn0) t[`made.${w.key}`] = Math.round((j.made || now - w.from) / secs * 10) / 10
    if (w.end) t[`tail.${w.key}`] = Math.round((now - w.end) / secs * 10) / 10
  }
  if (JSON.stringify(t) !== JSON.stringify(S.settings.times)) remember({ times: t })
  if (S.st.save?.state === 'done' && S.savedSeen !== S.st.save.id) { S.savedSeen = S.st.save.id; refreshStorage().then(drawModels).catch(() => {}) }
}

// ---------- chat ----------
function newChat() { S.chat = { file: null, title: '', messages: [], pending: null }; S.follow = null; S.pins = []; go('chat') }
async function openChat(entry) {
  try {
    const c = await g.readJson(entry.file)
    S.chat = { ...c, file: entry.file, title: entry.title }; S.follow = null
    if (c.pending) {
      const known = S.on && jobs().some((j) => j.id === c.pending)
      if (known) { const m = S.chat.messages.at(-1); Object.assign(m, { text: '', think: '' }); S.follow = { job: c.pending, offset: 0, chat: S.chat }; nudge(); poll() } else { S.chat.pending = null; const m = S.chat.messages.at(-1); if (m?.role === 'assistant' && !m.text) m.error = 'This answer was not finished.' }
    }
    go('chat')
  } catch (e) { trouble(e) }
}
const chatSaves = new Map()
/** Saves run one after another per chat, so an older copy can't replace a newer one. */
function saveChat(chat) {
  const run = async () => {
    const isNew = !chat.file
    const { id } = await g.saveFile({ id: chat.file, name: `${chat.title}.json`, kind: 'chats', body: JSON.stringify({ messages: chat.messages, pending: chat.pending }) })
    if (isNew) { chat.file = id; S.chats.unshift({ file: id, title: chat.title }); drawChats() }
  }
  const next = (chatSaves.get(chat) || Promise.resolve()).then(run).catch(trouble)
  chatSaves.set(chat, next)
  return next
}
/** The newest messages that fit in one request. */
function recent(messages) {
  const out = []; let left = 80_000
  for (const m of messages.filter((x) => x.text || x.images?.length).toReversed()) {
    left -= new TextEncoder().encode(m.text).length + 60
    if (left < 0 && out.length) break
    out.unshift({ role: m.role, text: m.text, images: m.images?.map((i) => i.id) })
  }
  while (out[0]?.role === 'assistant') out.shift()
  return out
}
async function ask(text) {
  if (!S.chat) S.chat = { file: null, title: '', messages: [], pending: null }
  const chat = S.chat; const m = chosen('chat')
  chat.title ||= (text || 'Picture').replace(/[\r\n/\\]+/g, ' ').slice(0, 60)
  chat.messages.push({ role: 'user', text, images: S.pins.length ? S.pins : undefined })
  const answer = { role: 'assistant', text: '', think: '', model: m.name }
  chat.messages.push(answer)
  S.pins = []; S.drafts.chat = ''; S.asking = chat; draw()
  const job = await send('chat', { messages: recent(chat.messages.slice(0, -1)), system: S.settings.system || undefined })
  S.asking = null
  if (!job) { answer.error = S.error || 'This was not sent.'; draw(); return }
  chat.pending = job; S.follow = { job, offset: 0, chat }
  nudge(); saveChat(chat); draw()
}
function readReply({ text, offset }) {
  const f = S.follow; const m = f.chat.messages.at(-1)
  for (const line of text.split('\n').filter(Boolean)) { const e = JSON.parse(line); if (e.say) m.text += e.say; if (e.think) m.think = (m.think || '') + e.think }
  f.offset = offset
  const job = jobs().find((j) => j.id === f.job)
  if (job && job.state !== 'working') finishReply(job.state === 'failed' ? job.error : job.state === 'stopped' && !m.text ? 'Stopped.' : '')
}
function finishReply(error) {
  const { chat } = S.follow
  if (error) chat.messages.at(-1).error = error
  chat.pending = null; S.follow = null; saveChat(chat); draw()
}

// ---------- pictures ----------
/** Shrinks a photo before it goes to Drive, which also removes its location data. */
async function addPicture(file, max = 1536) {
  if (!file.type.startsWith('image/')) throw new g.Problem('FILE', "That isn't a picture. Choose a JPG, PNG or WebP file.")
  const img = await createImageBitmap(file).catch(() => { throw new g.Problem('FILE', 'That picture could not be opened. Try a JPG or PNG file.') })
  const k = Math.min(1, max / Math.max(img.width, img.height))
  const c = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) })
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); ctx.drawImage(img, 0, 0, c.width, c.height)
  const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92))
  const { id } = await g.saveFile({ name: file.name.replace(/\.\w+$/, '') + '.jpg', kind: 'uploads', type: 'image/jpeg', body: blob })
  urls.set(id, Promise.resolve(URL.createObjectURL(blob)))
  return { id, w: c.width, h: c.height }
}
function fileUrl(id) { if (!urls.has(id)) urls.set(id, g.readBlob(id).then((b) => URL.createObjectURL(b)).catch((e) => { urls.delete(id); throw e })); return urls.get(id) }
function picture(id, alt) { const img = h('img', { alt }); fileUrl(id).then((u) => { img.src = u }).catch(() => { img.alt = 'This picture could not be loaded' }); return img }
const picker = (then) => {
  const input = h('input', { type: 'file', accept: 'image/*', hidden: true, on: { change: async () => { const f = input.files[0]; if (!f) return; S.uploading = true; draw(); try { then(await addPicture(f)); say('') } catch (e) { trouble(e) } S.uploading = false; draw() } } })
  return input
}
const seen = { image: false, video: false }
async function loadGallery(kind) {
  if (seen[kind]) return
  seen[kind] = true
  try {
    const files = await g.list(kind === 'image' ? 'images' : 'videos', 24)
    const have = new Set(S.media[kind].map((x) => x.fileId))
    S.media[kind].push(...files.filter((f) => !have.has(f.id) && f.mimeType.startsWith(kind)).map((f) => ({ fileId: f.id, prompt: f.description || f.name, state: 'done' })))
    if (S.page === kind) drawResults()
  } catch (e) { seen[kind] = false; trouble(e) }
}
function takeResults() {
  for (const j of jobs()) {
    if (j.state === 'working' && j.kind === 'video' && j.prompt && !fromHere.has(j.id) && !S.media.video.some((x) => x.job === j.id)) S.media.video.unshift({ job: j.id, prompt: j.prompt, state: 'working' })
    if (j.state === 'working' && j.kind === 'image' && !fromHere.has(j.id) && !S.media.image.some((x) => x.job === j.id)) S.media.image.unshift(...j.items.filter((x) => !x.fileId).map((x) => ({ job: j.id, n: j.items.indexOf(x), prompt: x.prompt, state: x.state })))
    if (j.kind === 'image') S.media.image.filter((x) => x.job === j.id).forEach((x) => { const it = j.items[x.n]; Object.assign(x, { state: j.state !== 'working' && ['waiting', 'working'].includes(it.state) ? 'failed' : it.state, fileId: it.fileId, error: it.error || j.error || 'Stopped', job: j.id }) })
    if (j.kind === 'video') S.media.video.filter((x) => x.job === j.id).forEach((x) => Object.assign(x, { state: j.state === 'stopped' ? 'failed' : j.state, fileId: j.fileId, error: j.error || 'Stopped' }))
  }
}
/** Keeps the shape of the original picture, at about one megapixel. */
function sizeLike({ w, h: tall }) { const k = Math.sqrt(1_048_576 / (w * tall)); const s = (n) => Math.max(256, Math.round((n * k) / 16) * 16); return `${s(w)}x${s(tall)}` }
async function makeImages(prompts) {
  const src = S.edit ? S.source.image : null
  S.asking = 'image'; draw()
  try {
    const job = await send('image', { prompts, size: src ? sizeLike(src) : S.settings.size, source: src?.id, folder: await g.folder('images') })
    if (job) { S.media.image.unshift(...prompts.map((prompt, n) => ({ job, n, prompt, state: 'waiting' }))); S.drafts.image = '' }
  } catch (e) { trouble(e) } finally { S.asking = null; draw(); showTile() }
}
const showTile = () => $('results')?.firstChild?.scrollIntoView({ block: 'nearest' })
async function makeVideo(prompt) {
  const m = chosen('video'); const src = S.source.video
  S.asking = 'video'; draw()
  try {
    const seconds = m.seconds.includes(S.seconds) ? S.seconds : m.seconds.at(-1)
    const job = await send('video', { prompt, frames: m.minFrames || seconds * m.fps + 1, fps: m.fps, size: m[S.shape]?.join('x'), source: src?.id, folder: await g.folder('videos') })
    if (job) { S.media.video.unshift({ job, prompt, state: 'waiting' }); S.drafts.video = '' }
  } catch (e) { trouble(e) } finally { S.asking = null; draw(); showTile() }
}

// ---------- drawing ----------
const PAGES = [['chat', 'Chat', 'chat'], ['image', 'Images', 'image'], ['video', 'Video', 'video'], ['machine', 'Computer', 'chip']]
function go(page) { S.page = page; draw(); $('page').scrollTop = page === 'chat' ? 1e9 : 0; if (page === 'image' || page === 'video') loadGallery(page) }
function drawNav() {
  $('nav').replaceChildren(...PAGES.map(([id, name, ic]) => {
    const off = id === 'video' && (!S.plan.video || (S.on && !MODELS.some((m) => m.kind === 'video' && canUse(m))))
    return h('button', { type: 'button', disabled: off, 'aria-current': S.page === id ? 'page' : null, on: { click: () => go(id) } }, icon(ic), h('span', {}, name, off && h('small', {}, 'Needs an L4 GPU or bigger')))
  }))
  $('low').replaceChildren(h('button', { type: 'button', 'aria-current': S.page === 'settings' ? 'page' : null, on: { click: () => go('settings') } }, icon('gear'), h('span', {}, 'Settings')))
}
function drawChats() {
  $('chats').replaceChildren(...S.chats.map((c) => h('li', {}, h('button', { type: 'button', title: c.title, 'aria-current': S.chat?.file === c.file ? 'true' : null, on: { click: () => openChat(c) } }, c.title))))
}
function drawTop() {
  const m = machine(); const left = S.st.offAt && !working() ? Math.max(1, Math.round((S.st.offAt * 1000 - Date.now()) / 60_000)) : null
  $('top').replaceChildren(...[
    S.on && preparing() ? h('span', { className: 'lamp off' }, S.st.model?.previous ? 'Switching model' : `Getting your ${m?.name || 'machine'} ready`, h('button', { type: 'button', className: 'plain', disabled: S.stopping, on: { click: powerOff } }, S.stopping ? 'Cancelling' : 'Cancel'))
      : S.on ? h('span', { className: 'lamp' }, `${m?.name || 'Machine'} is on${left ? `, off in ${left} min if unused` : ''}`, h('button', { type: 'button', className: 'plain', disabled: S.stopping, on: { click: powerOff } }, S.stopping ? 'Turning off' : 'Turn off'))
      : h('span', { className: 'lamp off' }, S.booting ? 'Starting your machine' : 'Machine is off'),
    !S.on && !S.booting && m && !S.plan.locked && KIND[S.page] && canUse(chosen(S.page)) && h('button', { type: 'button', on: { click: () => { const kind = S.page; send('load', { kind }).then(draw) } } }, `${S.settings.machine === m.id ? 'Continue with' : 'Start'} ${m.name} and ${chosen(S.page).name}`),
    S.on && !preparing() && h('span', { className: 'inuse' }, icon('chip'), loaded() ? h('span', {}, 'Model loaded: ', h('b', {}, modelById(loaded())?.name || loaded())) : 'No model loaded'),
    S.on && saving(),
    h('span', { className: 'grow small' }, planName()),
  ].filter(Boolean))
}
function saving() {
  const s = S.st.save; const name = s && modelById(s.id)?.name
  if (s?.state === 'working') return h('span', { className: 'small' }, `Saving ${name} to your Drive${s.progress ? `, ${Math.round(s.progress * 100)}%` : ''}. Keep the machine on until this is done.`)
  return s?.state === 'failed' && h('span', { className: 'small bad' }, `${name} was not saved to your Drive: ${s.detail}`)
}
const planName = () => ({ SUBSCRIPTION_TIER_PRO: 'Paid Colab plan', SUBSCRIPTION_TIER_PRO_PLUS: 'Colab Pro+ level plan', SUBSCRIPTION_TIER_FREE: S.plan.free ? 'Free plan' : 'Pay as you go' }[S.tier] || 'Signed in')
function drawNotice() {
  const box = $('notice'); const expired = g.auth.token && Date.now() > g.auth.until - 5 * 60_000
  const kids = expired ? ['Google needs you to sign in again to keep going.', h('button', { type: 'button', on: { click: async () => { try { await g.signIn(true); say(''); nudge(); if (S.on) poll() } catch (e) { say(e.message) } draw() } } }, 'Sign in again')]
    : S.error ? [S.error, h('button', { type: 'button', on: { click: () => say('') } }, 'Close')]
      : S.plan?.locked ? ['Your free Colab machines work inside Colab itself. To use them here, Google asks for ', h('a', { href: 'https://research.google.com/colaboratory/faq.html', target: '_blank', rel: 'noopener' }, 'a paid plan or compute units'), '. You can still look around and open your saved work.'] : []
  box.hidden = !kids.length; box.className = !expired && !S.error ? 'calm' : ''; box.replaceChildren(...kids)
}

// The "getting ready" line. Default times are rough until this person's own times are known.
const GUESS = { power: 60, install: 300, drive: 9, web: 9, load: 4 }
function readySteps() {
  const t = { ...GUESS, ...S.settings.times }; const st = S.st; const mo = st.model; const now = st.updated || 0
  const kind = mo?.kind || S.settings.lastKind || 'chat'; const m = modelById(mo?.id) || chosen(kind); const size = downloadSize(m)
  const src = mo?.source || (isSaved(m) ? 'drive' : 'web')
  const step = (state, total, spent) => ({ state, total, left: state === 'done' ? 0 : Math.max(total - (spent || 0), state === 'working' ? total * 0.05 : 0) })
  const failed = mo?.state === 'failed'
  const got = mo && (['wait', 'load'].includes(mo.phase) || mo.state === 'done')
  const power = step(S.on ? 'done' : 'working', t.power, (Date.now() - S.bootAt) / 1000)
  const install = step(st.install?.state === 'failed' ? 'failed' : st.install?.state === 'done' ? 'done' : S.on ? 'working' : 'waiting', t.install, now - (st.install?.since || now))
  const get = step(failed && mo.phase === 'get' ? 'failed' : got ? 'done' : mo ? 'working' : 'waiting', t[src] * size, 0)
  if (get.state === 'working') get.left = mo.progress ? get.total * (1 - mo.progress) : Math.max(get.total - (now - mo.since), get.total * 0.05)
  const load = step(failed && mo.phase !== 'get' ? 'failed' : mo?.state === 'done' ? 'done' : mo?.phase === 'load' ? 'working' : 'waiting', t.load * size, now - (mo?.since || now))
  const line = [power, install, get, load]; const at = line.findIndex((s) => s.state !== 'done')   // the line never runs past a step that isn't finished
  const share = at < 0 ? 1 : (at + (line[at].state === 'working' ? Math.min(0.9, 1 - line[at].left / line[at].total) : 0)) / 4; const left = power.left + Math.max(install.left, get.left) + load.left
  return { m, left, share, at: at < 0 ? 4 : at, steps: [
    ['power', 'Start the machine', power, 'Google is preparing it'],
    ['tools', 'Set up the tools', install, 'Installing Unsloth'],
    ['get', src === 'drive' ? 'Copy the model' : 'Download the model', get, mo?.progress ? `${Math.round(mo.progress * 100)}% of ${gb(size)}` : `${gb(size)} ${src === 'drive' ? 'from your Drive' : 'first time only'}`],
    ['chip', 'Load into memory', load, mo?.detail?.startsWith('Clearing') ? 'Clearing the last model' : 'Moving it to the GPU'],
    ['ready', 'Ready', { state: load.state === 'done' && install.state === 'done' ? 'done' : 'waiting', left: 0 }, ''],
  ] }
}
/** The little show above the line. It is only rebuilt when the step or theme changes, so the movement runs smoothly. */
function drawStage(el, step, share, failed) {
  const look = theme.now(); let stage = $('stage')
  if (!hasScenes(look)) return stage?.remove()
  if (stage?.dataset.theme !== look) { stage?.remove(); stage = h('div', { id: 'stage', data: { theme: look } }, backdrop(look), h('div', { className: 'actor' })); el.querySelector('.head').after(stage) }
  const actor = stage.lastChild
  if (actor.dataset.step !== step) { actor.dataset.step = step; actor.replaceChildren(scene(look, step)) }
  actor.style.left = `clamp(5.5rem, ${10 + share * 80}%, 100% - 5.5rem)`; stage.classList.toggle('stuck', Boolean(failed))
}
// ---------- making a picture or video ----------
const OLD_WORDS = { 'Drawing the frames': 'denoise', 'Finishing the picture': 'decode', 'Saving the clip': 'decode', 'Saving to your Drive': 'save' }
const firstSeen = new Map()
const there = () => Date.now() / 1000 - (S.skew || 0)   // the time on the machine's own clock
const clock = (s) => { const t = Math.max(0, Math.floor(s)); return t < 60 ? `${t} sec` : `${Math.floor(t / 60)} min ${String(t % 60).padStart(2, '0')} sec` }
const makingJob = () => (S.on && !preparing() && S.st.model?.state === 'done' ? jobs().find((j) => j.state === 'working' && j.kind !== 'chat' && j.kind !== 'load') : null)
/** What this page has seen of a job: when it began, how fast it moves, and when drawing ended. */
function watched(j) {
  const now = there(); const drawn = j.steps ? j.step / j.steps : j.progress || 0; const part = j.phase || OLD_WORDS[j.detail] || 'encode'
  let w = firstSeen.get(j.id)
  if (!w) firstSeen.set(j.id, w = { from: now, drawn0: part === 'denoise' ? drawn : 0, drawn: 0, at: now })
  if (part === 'denoise' && drawn > w.drawn) { w.drawn = drawn; w.at = now }
  if (['decode', 'save'].includes(part)) w.end ||= now
  return { w, now, drawn, part }
}
const timeKey = (model) => `${model}@${S.st.hw?.gpu || S.settings.machine}`   // a faster machine has its own times
/** Where a picture or video is now. The time left comes only from real progress or this person's earlier videos. */
function progressOf(j) {
  const { w, now, drawn, part } = watched(j); const began = j.began || w.from; const spent = now - began
  const video = j.kind === 'video'; const key = timeKey(j.model || S.st.model?.id); const secs = j.seconds || 5; const t = S.settings.times
  const usual = video ? (t[`made.${key}`] || 0) * secs : 0; const tail = video ? (t[`tail.${key}`] || 0) * secs : 0
  let left = null
  if (part === 'denoise' && j.left) left = j.left - (now - j.leftAt) + tail
  else if (part === 'denoise' && !j.steps && w.drawn > w.drawn0) left = ((1 - w.drawn) / (w.drawn - w.drawn0)) * (w.at - w.from) - (now - w.at) + tail
  else if (w.end && tail) left = tail - (now - w.end)
  else if (!w.end && usual) left = usual - spent
  const wait = left == null ? (w.end ? 'Almost done' : 'Working out the time left') : left < 0 ? 'Taking a little longer than expected' : `${minutes(left).replace(/^./, (c) => c.toUpperCase())} left`
  return { part, spent, drawn, wait, known: part === 'denoise' && drawn > 0, step: j.steps ? `step ${Math.min(j.step + 1, j.steps)} of ${j.steps}` : drawn ? `${Math.round(drawn * 100)}%` : '' }
}
const SAYS = { encode: 'Reading your prompt', denoise: 'Drawing', decode: 'Putting it together', save: 'Saving to your Drive' }
function gettingSteps() {
  const { m, left, share, at, steps } = readySteps(); const failed = steps.some((s) => s[2].state === 'failed'); const old = S.st.model?.previous
  return { failed, share, scene: STEPS[at], title: failed ? `${m.name} could not be prepared` : `${old ? 'Switching to' : 'Getting'} ${m.name}${old ? '' : ' ready'}`, right: failed ? '' : `${minutes(left)} left`,
    steps: steps.map(([ic, name, s, note]) => ({ ic, name, state: s.state, lines: ic === 'ready' ? [] : s.state === 'working' ? [note, `${minutes(s.left)} left`] : s.state === 'done' ? ['Done'] : s.state === 'waiting' ? [`takes ${minutes(s.total)}`] : [] })) }
}
/** Changes only what is different, so the movement isn't restarted every second. */
function drawSteps(ol, steps) {
  steps.forEach((s, i) => {
    const li = ol.children[i + 1] || ol.appendChild(h('li', {}, h('span'), h('b'))); const key = `${s.ic} ${s.state}`
    if (li.dataset.key !== key) { li.dataset.key = key; li.className = s.state; li.firstChild.replaceChildren(icon(s.state === 'done' ? 'ready' : s.ic)) }
    const label = `${s.name}: ${s.state === 'waiting' ? 'to do' : s.state}`; if (li.getAttribute('aria-label') !== label) li.setAttribute('aria-label', label)
    if (li.children[1].textContent !== s.name) li.children[1].textContent = s.name
    if (li.dataset.lines !== s.lines.join('|')) { li.dataset.lines = s.lines.join('|'); while (li.children.length > 2) li.lastChild.remove(); li.append(...s.lines.map((x) => h('span', {}, x))) }
  })
}
let shown = null; let ending = null
/** Only for starting the machine and loading a model. Pictures and videos show their progress in their own tile. */
function drawTrack() {
  const el = $('track'); const mo = S.st.model
  const getting = S.booting || (S.on && (S.st.install?.state === 'failed' || mo?.state === 'failed' || mo?.state === 'working' || (S.st.install?.state === 'working')))
  let t = getting ? gettingSteps() : null
  if (t) { shown = t; ending = null }
  else if (shown) {   // the last scene stays for a moment
    const was = shown; shown = null
    if (S.on && mo?.state === 'done' && hasScenes(theme.now())) { ending = { until: Date.now() + 4000, t: { ...was, title: `${modelById(mo.id)?.name || 'Your model'} is ready`, right: '', share: 1, scene: 'ready', steps: was.steps.map((s) => ({ ...s, state: 'done', lines: s.ic === 'ready' ? [] : ['Done'] })) } }; setTimeout(drawTrack, 4050) }
  }
  if (!t && S.on && ending && Date.now() < ending.until) t = ending.t
  el.hidden = !t
  if (!t) return
  if (!el.firstChild) el.append(h('p', { className: 'head' }, h('span'), h('span')), h('ol', {}, h('i', { className: 'fill', role: 'presentation' })))
  const head = el.querySelector('.head'); const ol = el.querySelector('ol')
  if (head.firstChild.textContent !== t.title) head.firstChild.textContent = t.title
  if (head.lastChild.textContent !== t.right) head.lastChild.textContent = t.right
  drawStage(el, t.scene, t.share, t.failed); drawSteps(ol, t.steps)
  ol.firstChild.style.width = `${t.share * 80}%`
  el.querySelector('.why')?.remove()
  if (t.failed) el.append(h('p', { className: 'why' }, `${mo?.detail || S.st.install?.detail}. Choose another model, or turn the machine off and try again.`))
}
setInterval(() => { if (S.plan && makingJob()) { document.querySelectorAll('#results li').forEach((li) => li.live?.()) } }, 1000)

// ---------- searching all of Unsloth's chat and image models ----------
const find = { kind: 'chat', query: '', ids: [], shown: 6, found: new Map(), version: {}, note: '', run: 0, all: false }
const findBox = h('input', { type: 'search', id: 'find', autocomplete: 'off', on: { input: () => { find.query = findBox.value; find.shown = 6; clearTimeout(find.timer); find.timer = setTimeout(search, 350) } } })
async function search() {
  const run = ++find.run
  if (!find.query.trim()) { find.ids = []; find.note = ''; return drawModels() }
  find.note = 'Searching'; drawModels()
  try {
    const kind = find.kind; const words = tidy(find.query); const wide = kind === 'chat' && find.all
    const all = wide ? await everywhere(words) : matches((await catalogue())[kind], words)
    if (run !== find.run) return
    const ids = kind === 'image' ? all.filter((id) => { const p = imageInfo(id); return !p || (S.edit ? p.edit : p.make) }) : all
    find.ids = ids; find.note = ids.length ? `${ids.length} found` : wide ? 'No chat model with that name can be used here. Only GGUF models work.' : kind === 'chat' ? 'No Unsloth model has that name. Tick the box to search every publisher.' : all.length ? `That model can't ${S.edit ? 'edit' : 'make new'} pictures. Choose ${S.edit ? 'Make new' : 'Edit a picture'} to see it.` : 'No Unsloth image model has that name.'
    await Promise.all(ids.slice(0, find.shown).map(async (id) => { const r = kind === 'image' && !imageInfo(id) ? null : await openRepo(id).catch((e) => { if (wide) return null; throw e }); find.found.set(id, r); if (run === find.run) drawModels() }))
  } catch (e) { if (run === find.run) find.note = e.message }
  if (run === find.run) drawModels()
}
/** Models found by searching join the list and are remembered once chosen. */
function choose(m) {
  const change = { models: { ...S.settings.models, [m.kind]: m.id } }
  if (m.extra && !modelById(m.id)) { MODELS.push(m); change.extra = [...S.settings.extra, m] }
  remember(change); draw()
}
function forget(m) {
  MODELS.splice(MODELS.indexOf(m), 1)
  const models = S.settings.models[m.kind] === m.id ? { ...S.settings.models, [m.kind]: m.kind === 'image' && S.edit && !modelById(DEFAULTS.models.image).edit ? 'qwen-image-edit' : DEFAULTS.models[m.kind] } : S.settings.models
  remember({ models, extra: S.settings.extra.filter((x) => x.id !== m.id) }); draw()
}
function foundCard(id) {
  const r = find.found.get(id)
  if (r === undefined) return h('p', { className: 'small' }, `Checking ${id.split('/')[1]}`)
  if (!r) return h('p', { className: 'small' }, `${id.split('/')[1]} can't be used here yet.`)
  const v = r.versions.find((x) => x.variant === find.version[id]) || pickVersion(r, canUse); const m = modelById(toModel(r, v).id) || toModel(r, v)
  return h('div', { className: 'found' }, modelCard(m), r.versions.length > 1 && h('label', { className: 'small' }, 'Version ', h('select', { 'aria-label': `Version of ${m.name}`, on: { change: (e) => { find.version[id] = e.target.value; drawModels() } } },
    r.versions.map((x) => h('option', { value: x.variant, selected: x === v }, `${x.variant}, ${gb(x.size)}${canUse(toModel(r, x)) ? '' : ', too big'}`)))))
}
function searchPanel(kind) {
  const mode = kind + (kind === 'image' && S.edit)
  if (find.mode !== mode) {   // another page starts empty; Make new and Edit keep the words but show other models
    if (find.kind !== kind) { find.query = findBox.value = '' }
    Object.assign(find, { kind, mode, ids: [], shown: 6, note: '' }); find.run++; clearTimeout(find.timer)
    findBox.placeholder = kind === 'chat' ? 'For example: coder, gemma, 8b' : 'For example: flux, qwen, turbo'
    if (find.query) find.timer = setTimeout(search, 0)
  }
  return [h('div', { className: 'finder' }, h('label', { htmlFor: 'find' }, kind === 'chat' && find.all ? 'Search all of Hugging Face' : `Search all Unsloth ${kind} models`), findBox,
    kind === 'chat' && h('label', { className: 'choice small' }, h('input', { type: 'checkbox', id: 'wide', checked: find.all, on: { change: (e) => { find.all = e.target.checked; find.shown = 6; search() } } }), 'Include other publishers. Anyone can publish there, so check who made it.'), h('p', { className: 'small', role: 'status' }, find.note)),
    ...(find.ids.length ? [...find.ids.slice(0, find.shown).map(foundCard), h('p', { className: 'small' }, `Smaller versions fit smaller machines but give weaker ${kind === 'chat' ? 'answers' : 'pictures'}.`),
      find.ids.length > find.shown && h('button', { type: 'button', className: 'second', on: { click: () => { find.shown += 6; search() } } }, 'Show more'), h('h2', {}, 'Picked models')].filter(Boolean) : [])]
}

function modelCard(m) {
  const now = hw(m); const on = machine(m); const other = S.on && bestFor(m); const f = fit(m, now); const ok = canUse(m); const total = now?.vram >= 4 ? now.vram : now?.ram || f.uses
  const free = Math.max(0, total - f.uses); const need = smallestFor(m)
  const where = `${now?.vram >= 4 ? 'GPU memory' : 'memory'} on ${S.on ? 'your' : 'the'} ${on?.name || 'machine'}`
  const note = S.plan.locked ? 'Needs a paid plan' : f.state === 'no' ? (other && fit(m, other).state !== 'no' ? `Too big for this machine. Turn it off, and this will use your ${other.name}` : need ? `Too big for this machine. Needs ${/^[AHL]|^NVIDIA/.test(need.name) ? 'an' : 'a'} ${need.name} or bigger` : 'Too big for any Colab machine')
    : f.cpu ? 'Runs on the CPU, slowly' : f.state === 'slow' ? 'Works, but slower. Parts wait in normal memory' : `Fits. About ${gb(free)} stays empty`
  const over = f.state === 'no' && f.uses > total
  return h('button', { type: 'button', className: 'model', disabled: !ok, 'aria-pressed': String(chosen(m.kind).id === m.id), on: { click: () => choose(m) } },
    h('span', { className: 't' }, h('span', {}, m.name), h('span', {}, gb(downloadSize(m)))),
    h('span', {}, m.about),
    bar(total, over ? [['over', total]] : [['model', f.model], ['work', f.work]], `Uses about ${gb(f.uses)} of ${gb(total)} ${where}`),
    h('span', { className: 'small' }, `Uses about ${gb(f.uses)} of ${gb(total)} ${where}`),
    h('span', {}, note),
    h('span', { className: 'small' }, [loaded() === m.id ? 'Loaded now' : S.on && S.st.here?.includes(m.id) ? 'On your machine' : isSaved(m) ? 'Saved in your Drive' : 'Downloads the first time', m.licence].join('. ')))
}
function drawModels() {
  const box = $('models'); box.hidden = !KIND[S.page]
  if (box.hidden) return
  const top = box.scrollTop; const kind = KIND[S.page]; const m = machine(); const hot = document.activeElement?.closest?.('.model') && [...box.querySelectorAll('.model')].indexOf(document.activeElement)
  const list = MODELS.filter((x) => x.kind === kind && (kind !== 'image' || (S.edit ? x.edit : x.make)))
  const typing = document.activeElement === findBox && [findBox.selectionStart, findBox.selectionEnd]
  const mine = list.filter((x) => x.extra).toReversed(); const picked = list.filter((x) => !x.extra)
  box.replaceChildren(h('h2', {}, 'Models'), h('p', { className: 'small' }, !m ? 'No machine available' : S.on ? `Checked against your ${m.name}.` : 'Checked against the machines in your plan. Sizes are estimates until one is on.'),
    h('p', { className: 'key' }, h('span', { className: 'm' }, 'Model'), h('span', { className: 'w' }, 'Working space'), h('span', {}, 'Empty')), ...(kind === 'video' ? [] : searchPanel(kind)),
    ...mine.map((x) => h('div', { className: 'found' }, modelCard(x), h('button', { type: 'button', className: 'plain small', disabled: loaded() === x.id, on: { click: () => forget(x) } }, `Remove ${x.name} from this list`))), ...picked.map(modelCard))
  if (typing) { findBox.focus({ preventScroll: true }); findBox.setSelectionRange(...typing) }
  box.scrollTop = top
  if (typeof hot === 'number' && hot >= 0) box.querySelectorAll('.model')[hot]?.focus({ preventScroll: true })
}

/** True when the machine is on and this work needs a different model from the one that is loaded. */
const switching = (kind) => S.on && !preparing() && canUse(chosen(kind)) && loaded() !== chosen(kind).id
const sendLabel = (word, kind) => (!S.on ? `Start machine and ${word.toLowerCase()}` : switching(kind) ? `Switch model and ${word.toLowerCase()}` : word)
/** The main button. With nothing written yet it can still switch the model, so that loads while the person writes. */
function action(kind, word, run, missing) {
  const hint = h('span', { className: 'small', role: 'status' }); const m = chosen(kind)
  const btn = h('button', { type: 'button', on: { click: () => (missing() ? preload(kind) : run()) } })
  const upd = () => {
    const need = missing(); const pre = Boolean(need) && switching(kind)
    btn.textContent = pre ? `Switch to ${m.name}` : sendLabel(word, kind)
    btn.disabled = Boolean(S.booting || S.asking || S.uploading || !canUse(m) || (need && !pre))
    hint.textContent = need && !pre && !S.plan.locked && canUse(m) ? need : ''
  }
  return { btn, hint, upd }
}
async function preload(kind) { S.asking = 'load'; draw(); await send('load', { kind }); S.asking = null; draw() }
function switchNote(kind) {
  if (!switching(kind)) return null
  const m = chosen(kind); const old = modelById(loaded()); const size = downloadSize(m); const t = { ...GUESS, ...S.settings.times }
  const here = S.st.here?.includes(m.id); const src = isSaved(m) ? 'drive' : 'web'
  const time = minutes((here ? 0 : t[src] * size) + t.load * size)
  const get = here ? 'is still on your machine, so it only needs loading' : src === 'drive' ? `will be copied from your Drive (${gb(size)})` : `needs to be downloaded (${gb(size)})`
  return h('div', { className: 'switch' }, icon('get'), h('p', {}, h('strong', {}, `This needs a different model: ${m.name}. `), `It ${get}. This takes ${time}. `,
    old && `${old.name} will be cleared from GPU memory to make room. Its files stay on the machine until you turn it off, so switching back is quicker.`))
}
function message(m, last) {
  if (m.role === 'user') return h('div', { className: 'msg user' }, m.images?.map((i) => picture(i.id, 'Picture you added')), m.text)
  const live = last && (S.follow || S.asking === S.chat)
  return h('div', { className: 'msg' }, m.think && h('details', { className: 'think', open: live && !m.text }, h('summary', {}, live && !m.text ? 'Thinking' : 'Show thinking'), h('div', {}, m.think)), ...markdown(m.text || ''),
    m.error && h('p', { className: 'bad' }, m.error), live && !m.text && !m.think && h('p', { className: 'small' }, loaded() === chosen('chat').id ? 'Reading your message' : 'Your message will be answered as soon as the model is ready.'))
}
function chatPage() {
  const chat = S.chat; const m = chosen('chat')
  const file = picker((p) => S.pins.push(p))
  const box = h('textarea', { id: 'say', rows: 3, value: S.drafts.chat, 'aria-label': 'Message', placeholder: 'Write a message', on: {
    input: () => { S.drafts.chat = box.value; upd() }, keydown: (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!S.follow && !go2.disabled && !missing()) ask(box.value.trim()) } } } })
  const missing = () => (box.value.trim() || S.pins.length ? '' : 'Write a message first')
  const { btn: go2, hint, upd } = action('chat', 'Send', () => ask(box.value.trim()), missing); upd()
  return [
    h('div', { className: 'talk', id: 'talk' }, chat?.messages.length ? chat.messages.map((x, i) => message(x, i === chat.messages.length - 1)) : [h('h1', {}, 'What would you like to talk about?'), h('p', {}, m.vision ? `${m.name} can read text and look at pictures you add.` : `${m.name} reads text only. Choose another model to add pictures.`)]),
    h('div', { className: 'composer' },
      S.pins.length > 0 && h('div', { className: 'pins' }, S.pins.map((p, i) => h('figure', {}, picture(p.id, 'Picture to send'), h('button', { type: 'button', on: { click: () => { S.pins.splice(i, 1); draw() } } }, 'Remove')))),
      switchNote('chat'), box, h('div', { className: 'row' }, file, h('button', { type: 'button', className: 'second', disabled: !m.vision || S.uploading || S.plan.locked, on: { click: () => file.click() } }, S.uploading ? 'Adding picture' : 'Add picture'),
        !canUse(m) && !S.plan.locked && h('span', { className: 'small' }, `${m.name} doesn't fit this machine. Choose another model.`),
        S.follow ? h('button', { type: 'button', className: 'end', on: { click: () => stopJob(S.follow.job) } }, 'Stop') : h('span', { className: 'end row' }, hint, go2))),
  ]
}
const radio = (name, value, label, now, set) => h('label', { className: 'choice' }, h('input', { type: 'radio', name, value, checked: now === value, on: { change: () => { set(value); draw() } } }), label)
function sourcePicker(kind, label) {
  const file = picker((p) => { S.source[kind] = p }); const src = S.source[kind]
  return h('div', { className: 'row' }, file, src && h('div', { className: 'pins' }, h('figure', {}, picture(src.id, 'Chosen picture'), h('button', { type: 'button', on: { click: () => { S.source[kind] = null; draw() } } }, 'Remove'))),
    h('button', { type: 'button', className: 'second', disabled: S.uploading || S.plan.locked, on: { click: () => file.click() } }, S.uploading ? 'Adding picture' : src ? 'Change picture' : label))
}
function imagePage() {
  const m = chosen('image'); const right = S.edit ? m.edit : m.make
  const box = h('textarea', { id: 'say', rows: S.edit ? 3 : 5, value: S.drafts.image, on: { input: () => { S.drafts.image = box.value; upd() } } })
  const count = h('p', { className: 'small', role: 'status' })
  const { btn, hint, upd: updBtn } = action('image', S.edit ? 'Edit' : 'Make images', () => makeImages(readPrompts(box.value).prompts),
    () => (S.edit && !S.source.image ? 'Choose a picture first' : readPrompts(box.value).prompts.length ? '' : S.edit ? 'Say what should change first' : 'Write a prompt first'))
  const upd = () => { const { prompts, extra } = readPrompts(box.value); count.textContent = extra ? `Only the first 10 will be used. ${extra} left out.` : S.edit ? '' : `${prompts.length} of 10 prompts`; updBtn(); if (!right) btn.disabled = true }
  const txt = h('input', { type: 'file', accept: '.txt,text/plain', hidden: true, on: { change: async () => { const f = txt.files[0]; if (!f) return; const t = await f.text(); if (f.size > 200_000 || /[\u0000\uFFFD]/.test(t)) return say('Choose a plain text file with one prompt on each line.'); S.drafts.image = t.trim(); draw() } } })
  upd()
  const setEdit = (v) => { S.edit = v; const fits = chosen('image'); if (!(v ? fits.edit : fits.make)) { const other = MODELS.find((x) => x.kind === 'image' && (v ? x.edit : x.make) && canUse(x)); if (other) remember({ models: { ...S.settings.models, image: other.id } }) } }
  return [h('div', { className: 'form' }, h('h1', {}, S.edit ? 'Edit a picture' : 'Make images'),
    h('div', { className: 'row', role: 'radiogroup', 'aria-label': 'Make or edit' }, radio('mode', false, 'Make new', S.edit, setEdit), radio('mode', true, 'Edit a picture', S.edit, setEdit)),
    S.edit && sourcePicker('image', 'Choose a picture'),
    h('label', { htmlFor: 'say' }, S.edit ? 'What should change?' : 'Prompts, one on each line'), box, count,
    !S.edit && h('div', { className: 'row', role: 'radiogroup', 'aria-label': 'Shape' }, [['1024x1024', 'Square'], ['832x1248', 'Tall'], ['1248x832', 'Wide']].map(([v, l]) => radio('size', v, l, S.settings.size, (x) => remember({ size: x })))),
    switchNote('image'),
    h('div', { className: 'row' }, btn, !S.edit && h('button', { type: 'button', className: 'second', on: { click: () => txt.click() } }, 'Open a .txt file'), txt, stopButton('image'), hint)),
  h('ul', { className: 'sheet', id: 'results', 'aria-label': 'Your images' })]
}
const stopButton = (kind) => { const j = jobs().find((x) => x.kind === kind && x.state === 'working'); return j && h('button', { type: 'button', className: 'second', on: { click: () => stopJob(j.id) } }, 'Stop') }
function videoPage() {
  const m = chosen('video')
  const box = h('textarea', { id: 'say', rows: 3, value: S.drafts.video, on: { input: () => { S.drafts.video = box.value; upd() } } })
  const { btn, hint, upd } = action('video', 'Make video', () => makeVideo(box.value.trim()), () => (box.value.trim() ? '' : 'Say what happens in the video first'))
  upd()
  return [h('div', { className: 'form' }, h('h1', {}, 'Make a video'), h('label', { htmlFor: 'say' }, 'What happens in the video?'), box,
    sourcePicker('video', 'Start from a picture (optional)'),
    h('div', { className: 'row', role: 'radiogroup', 'aria-label': 'Length' }, m.seconds.map((s) => radio('sec', s, `${s} seconds`, m.seconds.includes(S.seconds) ? S.seconds : m.seconds.at(-1), (x) => { S.seconds = x }))),
    m.wide && h('div', { className: 'row', role: 'radiogroup', 'aria-label': 'Shape' }, radio('shape', 'wide', 'Wide', S.shape, (x) => { S.shape = x }), radio('shape', 'tall', 'Tall', S.shape, (x) => { S.shape = x })),
    h('p', { className: 'small' }, 'Video takes much longer than images, often many minutes for a few seconds. The time left is shown while it is made.'),
    switchNote('video'),
    h('div', { className: 'row' }, btn, stopButton('video'), hint)),
  h('ul', { className: 'sheet', id: 'results', 'aria-label': 'Your videos' })]
}
/** A tile that fills in while it is being made: the picture so far, what is happening, and a bar that keeps moving. */
function workingTile(x, cls) {
  const img = h('img', { alt: '', hidden: true, className: 'sofar' }); const says = h('b'); const time = h('span'); const wait = h('b', { className: 'wait' }); const fill = h('i'); const line = h('div', { className: 'line', role: 'progressbar', 'aria-label': 'Progress' }, fill)
  const li = h('li', { className: cls }, img, h('div', { className: 'over' }, h('p', {}, x.prompt), h('p', { className: 'now' }, says, time, wait), line))
  li.live = () => {
    const j = makingJob(); const mine = j?.id === x.job ? j : null; const p = mine && progressOf(mine)
    const words = p ? `${SAYS[p.part]}${p.part === 'denoise' && p.step ? `, ${p.step}` : ''}` : 'Getting the model ready first'
    if (says.textContent !== words) says.textContent = words
    time.textContent = p ? `${clock(p.spent)} so far` : ''; if (wait.textContent !== (p?.wait || '')) wait.textContent = p?.wait || ''
    line.classList.toggle('busy', !p?.known); fill.style.width = p?.known ? `${p.drawn * 100}%` : ''
    if (p?.known) line.setAttribute('aria-valuenow', Math.round(p.drawn * 100)); else line.removeAttribute('aria-valuenow')
    const pic = /^data:image\/(jpeg|png);base64,/.test(mine?.preview || '') ? mine.preview : ''
    if (pic && img.src !== pic) img.src = pic
    img.hidden = !pic
  }
  li.live()
  return li
}
function tile(x, kind) {
  const wide = kind === 'video'; const cls = `${x.state}${wide ? ' wide' : ''}`
  if (x.state === 'done' && x.fileId) {
    if (!wide) return h('li', { className: cls }, h('a', { href: `https://drive.google.com/file/d/${encodeURIComponent(x.fileId)}/view`, target: '_blank', rel: 'noopener' }, picture(x.fileId, x.prompt)),
      h('button', { type: 'button', className: 'use', on: { click: async () => { const img = await createImageBitmap(await g.readBlob(x.fileId)); S.source.image = { id: x.fileId, w: img.width, h: img.height }; S.edit = true; if (!chosen('image').edit) remember({ models: { ...S.settings.models, image: 'flux2-klein-4b' } }); go('image') } } }, 'Edit'))
    const li = h('li', { className: cls }, h('button', { type: 'button', className: 'tile', on: { click: async () => { try { li.replaceChildren(h('video', { src: await fileUrl(x.fileId), controls: true, autoplay: true, loop: true })) } catch (e) { trouble(e) } } } }, `Play: ${x.prompt}`))
    return li
  }
  if (x.state === 'working') return workingTile(x, cls)
  return h('li', { className: cls }, h('p', {}, x.state === 'failed' ? `Not made: ${x.error}` : x.prompt), x.state === 'waiting' && h('p', {}, 'Waiting for its turn'))
}
const tiles = new WeakMap()
function drawResults() {
  const ul = $('results'); if (!ul) return
  const items = S.media[S.page]
  ul.hidden = !items.length
  const list = items.map((x) => { const key = [x.state, x.fileId, x.error, x.prompt].join('|'); let t = tiles.get(x); if (t?.key !== key) { t = { key, el: tile(x, S.page) }; tiles.set(x, t) } t.el.live?.(); return t.el })
  if (list.length !== ul.children.length || list.some((el, n) => ul.children[n] !== el)) ul.replaceChildren(...list)   // moving a video in the page would pause it
}
const meter = (name, used, total) => h('div', { className: 'meter' }, h('p', {}, h('span', {}, name), h('span', {}, `${gb(used)} of ${gb(total)} used, ${gb(Math.max(0, total - used))} empty`)), bar(total, [['model', used]], `${name}: ${gb(used)} of ${gb(total)} used`))
function machinePage() {
  const now = S.st.hw; const cur = machine()
  const set = (k, v) => { remember({ [k]: v }); draw() }
  return [h('h1', {}, 'Your computer at Google'),
    S.on && now?.ram && h('section', { className: 'block' }, h('h2', {}, `${now.gpu || 'CPU only'}, ${now.cpus} processor cores`), now.vram > 0 && meter('GPU memory', now.vramUsed, now.vram), meter('Memory', now.ramUsed, now.ram), meter('Disk', now.disk - now.diskFree, now.disk)),
    h('section', { className: 'block' }, h('h2', {}, S.on ? 'Machines in your plan' : 'Choose a machine'), h('p', { className: 'small' }, S.on ? 'Turn the machine off to change it.' : 'Google decides which ones your plan can use, and one may not be free every time. Sizes and unit costs are estimates.'),
      h('div', { className: 'machines' }, S.plan.machines.map((m) => h('button', { type: 'button', className: 'model', disabled: !m.eligible || S.plan.locked || S.on || S.booting, 'aria-pressed': String(cur?.id === m.id), on: { click: () => set('machine', m.id) } },
        h('span', { className: 't' }, m.name), h('span', {}, m.vram ? `${m.vram} GB GPU memory` : 'No GPU. Small chat models only'), bar(102, [['model', m.vram]], `${m.vram} GB of GPU memory`), h('span', { className: 'small' }, `About ${m.ram} GB memory. Uses ${m.rate} compute units an hour`), h('span', {}, !m.eligible ? 'Not in your plan' : S.plan.locked ? 'Free inside Colab' : 'In your plan'))))),
    S.drive && h('section', { className: 'block' }, h('h2', {}, 'Your Google Drive'), S.drive.total ? meter('Storage', S.drive.used, S.drive.total) : h('p', {}, `${gb(S.drive.used)} used`),
      h('label', { className: 'choice' }, h('input', { type: 'checkbox', checked: S.settings.keep, on: { change: (e) => set('keep', e.target.checked) } }), 'Keep models in my Drive so the next start is faster'),
      S.saved.length ? h('ul', { className: 'saved' }, S.saved.map((f) => { const m = MODELS.find((x) => archive(x) === f.name); return h('li', {}, h('span', {}, `${m?.name || f.name}, ${gb(f.size / 1e9)}`), h('button', { type: 'button', className: 'plain', on: { click: async (e) => { if (e.target.dataset.sure) { try { await g.trash(f.id); await refreshStorage() } catch (x) { trouble(x) } draw() } else { e.target.dataset.sure = '1'; e.target.textContent = 'Move to Drive trash?' } } } }, 'Remove')) })) : h('p', { className: 'small' }, 'No models saved yet.')),
    h('section', { className: 'block' }, h('h2', {}, 'Chat and auto-off'),
      h('label', { className: 'choice' }, 'Turn the machine off after ', h('select', { on: { change: (e) => set('idle', Number(e.target.value)) } }, [5, 10, 15, 30, 60].map((n) => h('option', { value: n, selected: S.settings.idle === n }, `${n} minutes`))), ' without use'),
      h('label', { htmlFor: 'system' }, 'Instructions for every chat (optional)'), h('textarea', { id: 'system', rows: 3, value: S.settings.system, on: { change: (e) => remember({ system: e.target.value.slice(0, 8000) }) } }),
      h('p', {}, h('button', { type: 'button', className: 'second', disabled: S.on || S.booting, on: { click: () => location.reload() } }, 'Sign out'), S.on && h('span', { className: 'small' }, ' Turn the machine off first.')))]
}
const show = { key: false, pass: false, lang: 'python' }
const copyButton = (text, label = 'Copy') => { const b = h('button', { type: 'button', className: 'second', on: { click: async () => { try { await navigator.clipboard.writeText(text); b.textContent = 'Copied' } catch { b.textContent = 'Select it and copy' } } } }, label); return b }
const HIDDEN = '\u2022'.repeat(12)
const low = (s) => (s.startsWith('API') ? s : s.toLowerCase())
function field(label, text, secret) {
  const seen = !secret || show[secret]
  return h('div', { className: 'field' }, h('span', {}, label), h('code', {}, seen ? text : HIDDEN), h('span', { className: 'row' },
    secret && h('button', { type: 'button', className: 'plain', 'aria-label': `${seen ? 'Hide' : 'Show'} ${low(label)}`, on: { click: () => { show[secret] = !seen; drawPage() } } }, seen ? 'Hide' : 'Show'), copyButton(text, `Copy ${low(label)}`)))
}
let linkAsked = 0
async function setLink(on) {
  linkAsked = Date.now(); show.key = show.pass = false; drawPage()
  try { await g.talk({ put: { 'link.want': on ? String(Date.now()) : '0' } }); nudge() } catch (e) { linkAsked = 0; trouble(e) }
  setTimeout(() => { linkAsked = 0; if (S.page === 'settings') drawPage() }, 4000)
}
function settingsPage() {
  const ready = S.on && !preparing() && S.st.install?.state === 'done'; const link = ready ? S.st.link : null; const on = link?.state === 'on'
  const busy = link?.state === 'opening' || (linkAsked && !on)
  const m = modelById(loaded()); const kind = m?.kind === 'image' ? 'image' : 'chat'
  const real = { url: on ? link.url : 'https://YOUR-LINK', key: on ? link.key : 'YOUR-API-KEY', model: (on && link.model) || m?.load.model_path || 'MODEL-NAME' }
  const code = (key) => sample(show.lang, kind, { ...real, key })
  return [h('h1', {}, 'Settings'),
    h('section', { className: 'block' }, h('h2', {}, 'Open Unsloth directly'),
      h('p', {}, "Use Unsloth's own page on your Google machine. Its tools that run code are turned off, to protect your Google sign-in."),
      !ready ? h('p', { className: 'small' }, S.on || S.booting ? 'Your machine is getting ready. You can make the link after that.' : 'Start your machine first. The link only works while the machine is on.')
        : on ? h('div', { className: 'fields' }, h('p', { className: 'row' }, h('a', { className: 'button', href: link.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open Unsloth'), h('button', { type: 'button', className: 'second', on: { click: () => setLink(false) } }, 'Close link')), field('Link', link.url), field('Username', link.user), field('Password', link.password, 'pass'))
          : h('p', { className: 'row' }, h('button', { type: 'button', disabled: Boolean(busy), on: { click: () => setLink(true) } }, busy ? 'Making your link' : 'Make my link'), h('span', { className: 'small', role: 'status' }, busy ? 'This can take a minute.' : link?.state === 'failed' ? link.error : '')),
      h('p', { className: 'small' }, "The link is new each time and stops when the machine turns off. Keep this page open while you use it. Don't share the link, password or key. Your machine holds your temporary Google sign-in, and Google doesn't allow other people to use your machine.")),
    h('section', { className: 'block' }, h('h2', {}, 'Use it from your own code (API)'),
      h('p', {}, on ? `These work with any app that accepts an OpenAI-style address. ${m ? `${m.name} is loaded now.` : 'Load a model first.'}` : 'Make the link above, and your real address and key will appear here.'),
      on && h('div', { className: 'fields' }, field('API address', `${link.url}/v1`), field('API key', link.key, 'key'), kind === 'chat' && field('Model name', real.model)),
      h('div', { className: 'row', role: 'radiogroup', 'aria-label': 'Language' }, LANGS.map(([v, l]) => radio('lang', v, l, show.lang, (x) => { show.lang = x }))),
      h('div', { className: 'code' }, h('pre', { tabIndex: 0 }, h('code', {}, code(on && !show.key ? HIDDEN : real.key)))),
      on && h('p', { className: 'row' }, copyButton(code(real.key), 'Copy sample with my key')))]
}
function drawPage() {
  const page = $('page'); const near = page.scrollHeight - page.scrollTop - page.clientHeight < 120; const top = page.scrollTop
  const a = document.activeElement; const typing = a?.id && page.contains(a) ? { id: a.id, s: a.selectionStart, e: a.selectionEnd } : null
  page.replaceChildren(...{ chat: chatPage, image: imagePage, video: videoPage, machine: machinePage, settings: settingsPage }[S.page]().flat().filter(Boolean))
  if (S.page === 'image' || S.page === 'video') drawResults()
  page.scrollTop = S.page === 'chat' && near ? 1e9 : top
  const el = typing && $(typing.id); if (el) { el.focus({ preventScroll: true }); if (typing.s != null) el.setSelectionRange(typing.s, typing.e) }
}
let shape = ''
/** After each poll: only the parts that move, so typing and scrolling aren't disturbed. */
function drawLive() {
  drawTop(); drawTrack(); drawNotice()
  const now = JSON.stringify([S.st.install?.state, S.st.model?.id, S.st.model?.state, S.st.hw?.vram, jobs().map((j) => j.state), S.saved.length, Boolean(S.follow), preparing(), S.page === 'settings' && S.st.link])
  if (now !== shape) { shape = now; drawModels(); drawPage(); return }
  if (S.page === 'chat' && S.follow && S.follow.chat === S.chat && $('talk')) {
    const page = $('page'); const near = page.scrollHeight - page.scrollTop - page.clientHeight < 160
    $('talk').lastChild.replaceWith(message(S.chat.messages.at(-1), true)); if (near) page.scrollTop = 1e9
  }
  if (S.page === 'image' || S.page === 'video') drawResults()
  if (S.page === 'machine' && !['SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement?.tagName)) drawPage()
}
document.addEventListener('themechange', () => { if (S.plan) { keepTheme(); drawTrack() } })
function draw() { if (!S.plan) return; drawNav(); drawChats(); drawTop(); drawNotice(); drawTrack(); drawModels(); drawPage() }
setInterval(() => { if (S.plan) { drawTop(); drawNotice(); if (S.booting) drawTrack() } }, 5000)

// ---------- sign in ----------
refusal().then((why) => { if (why) { $('signIn').hidden = true; $('signNote').textContent = why } })
$('signIn').onclick = async () => {
  const note = $('signNote'); const btn = $('signIn'); note.textContent = ''; btn.disabled = true
  try {
    await g.signIn(); await pass(g.auth.token); note.textContent = 'Checking your plan and opening your saved work.'
    const [{ specs, tier }] = await Promise.all([g.plan(), loadDrive()])
    S.tier = tier; S.plan = readPlan(specs, tier); S.chat = { file: null, title: '', messages: [], pending: null }
    if (S.settings.machine && !S.plan.machines.find((m) => m.id === S.settings.machine)?.eligible) S.settings.machine = null
    if (S.settings.lastKind && (S.settings.lastKind !== 'video' || S.plan.video)) S.page = S.settings.lastKind
    const running = await g.findRuntime()
    if (running) { S.on = true; S.key = running.runtimeSpec || {}; S.st = (await g.talk().catch(() => ({ status: {} }))).status; if (!S.st.stage) { say('Your machine was on but not set up. Turn it off, then start again.') } }
    $('welcome').hidden = true; $('app').hidden = false; go(S.page)
    if (S.on && S.st.stage) poll()
  } catch (e) { note.textContent = e.message }
  btn.disabled = false
}
$('newChat').onclick = newChat
addEventListener('beforeunload', (e) => { if (S.on && working()) e.preventDefault() })
