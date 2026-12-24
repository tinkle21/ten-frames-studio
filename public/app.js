import * as colab from './colab.js'
import { MAX, readPrompts } from './prompts.js'

const $ = (id) => document.getElementById(id)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const DRAFT = 'ten-frames-draft'
const s = { step: 0, busy: false, spec: null, on: false, since: 0, status: null, polling: false, pictures: {}, off: false, job: null }

// ---------- drawing ----------
const frames = Array.from({ length: MAX }, () => { const li = document.createElement('li'); $('sheet').append(li); return li })
const drawn = Array(MAX).fill('')
function drawFrame(i, item) {
  const key = JSON.stringify([item?.prompt, item?.state, item?.error, item?.src])
  if (drawn[i] === key) return
  drawn[i] = key
  const li = frames[i]
  li.className = item?.state || ''
  li.replaceChildren()
  if (!item) return
  if (item.src) {
    const a = Object.assign(document.createElement('a'), { href: `https://drive.google.com/file/d/${encodeURIComponent(item.fileId)}/view`, target: '_blank', rel: 'noopener' })
    a.append(Object.assign(document.createElement('img'), { src: item.src, alt: item.prompt }))
    li.append(a)
  } else {
    const words = Object.assign(document.createElement('span'), { className: 'words' })
    words.textContent = item.state === 'failed' ? `Not made: ${item.error || item.prompt}` : item.prompt
    li.append(words)
  }
}
const jobItems = () => {
  const items = s.status?.items || []
  const last = s.job || items.at(-1)?.job   // after a reload, show the newest batch
  return items.filter((i) => i.job === last)
}
function drawSheet() {
  const items = s.step >= 3 && jobItems().length ? jobItems().map((i) => ({ ...i, src: s.pictures[i.fileId] })) : prompts().map((prompt) => ({ prompt }))
  frames.forEach((_, i) => drawFrame(i, items[i]))
}
const WORK = [
  ['gpu', 'Switch on the L4 GPU'], ['install', 'Install Unsloth'], ['model', 'Get the image model'],
  ['load', 'Load the model onto the GPU'], ['images', 'Make your images'], ['save', 'Keep the model in your Drive for next time'],
]
function drawWork() {
  const st = s.status
  const items = jobItems()
  const made = items.filter((i) => i.state === 'done' || i.state === 'failed').length
  const rows = {
    gpu: { state: s.on ? 'done' : 'working' }, ...st?.steps, save: st?.save,
    images: items.length ? { state: made === items.length ? 'done' : made || items.some((i) => i.state === 'working') ? 'working' : 'waiting', detail: made && made < items.length ? `Made ${made} of ${items.length} images` : '' } : {},
  }
  $('work').replaceChildren(...WORK.map(([k, label]) => {
    const li = document.createElement('li')
    li.className = rows[k]?.state || 'waiting'
    li.textContent = (rows[k]?.state !== 'done' && rows[k]?.detail) || label
    return li
  }))
}
function lamp() {
  $('lamp').hidden = !s.on
  if (s.on) {
    const min = Math.floor((Date.now() - s.since) / 60_000)
    $('lampText').textContent = s.since && min ? `Your GPU has been on for ${min} min` : 'Your GPU is on'
  }
}
setInterval(lamp, 10_000)

const finished = () => { const i = jobItems(); return i.length > 0 && i.every((x) => x.state === 'done' || x.state === 'failed') }
const saving = () => ['waiting', 'working'].includes(s.status?.save?.state) && s.on
function problem(text) { $('problem').hidden = !text; $('problem').textContent = text || '' }

function draw() {
  document.body.dataset.now = s.step
  document.querySelectorAll('section').forEach((el) => { el.hidden = Number(el.dataset.step) !== s.step })
  document.querySelectorAll('#steps li').forEach((li, i) => {
    li.classList.toggle('done', i < s.step)
    if (i === s.step) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current')
  })
  $('account').hidden = !colab.auth.token
  const next = $('next'); const back = $('back')
  back.hidden = s.step === 0 || (s.step === 3 && (s.on || s.busy)) || s.step === 4
  back.disabled = s.busy
  let label = 'Next'; let can = !s.busy
  if (s.step === 0) { label = s.busy ? 'Waiting for Google' : 'Sign in with Google'; can = can && colab.ready() }
  if (s.step === 1) { label = s.spec || s.busy ? 'Next' : 'Check again' }
  if (s.step === 2) can = can && prompts().length > 0
  if (s.step === 3) {
    if (!s.on && !s.busy) label = s.status ? 'Start again' : 'Start'
    else if (s.status?.stage === 'failed') { label = 'Next'; can = true }
    else { label = finished() ? 'Next' : 'Working'; can = finished() }
  }
  if (s.step === 4) { label = s.on ? (s.busy ? 'Turning off' : 'Turn off the GPU') : 'Make more images'; back.hidden = !s.on || s.busy; back.textContent = 'Make more images' } else back.textContent = 'Back'
  next.textContent = label; next.disabled = !can

  $('work').hidden = !(s.step === 3 && (s.on || s.busy))
  if (s.step === 3) {
    drawWork()
    const st = s.status
    if (s.on || s.busy) {
      const items = jobItems(); const failed = items.filter((i) => i.state === 'failed').length
      $('makeTitle').textContent = st?.stage === 'failed' ? 'Something went wrong' : finished() ? (failed ? `${items.length - failed} of ${items.length} images are ready` : 'Your images are ready') : items.some((i) => i.state !== 'waiting') ? 'Making your images' : 'Getting your GPU ready'
      $('makeText').textContent = finished() ? 'They are saved in your Google Drive. Choose one below to open it.' : 'Keep this tab open. Finished images appear below and go straight to your Google Drive.'
    } else { $('makeTitle').textContent = 'Ready to switch on your GPU'; $('makeText').textContent = 'This starts using the Colab compute units in your plan. The first time takes longest, because the model is about 18 GB. Keep this tab open while it works.' }
  }
  if (s.step === 4) {
    const any = (s.status?.items || []).some((i) => i.state === 'done')
    $('endTitle').textContent = s.on ? (any ? 'Finish by turning off the GPU' : 'Turn off the GPU') : 'All done. Your GPU is off'
    const save = s.status?.save?.state
    $('endText').textContent = s.on
      ? (saving() ? 'The model is still being saved to your Drive. Wait for that to finish and your next start will skip the download. You can turn the GPU off now if you prefer.' : 'It uses compute units for as long as it is on. If you forget, it turns itself off after 10 minutes without work.')
      : (save === 'done' ? 'The model is saved in your Drive, so next time starts from there.' : save === 'failed' ? `The model wasn't kept: ${s.status.save.detail}. It will be downloaded again next time.` : any ? 'Your images are in your Drive.' : '')
    const id = s.status?.folderId
    $('folder').hidden = !id
    if (id) $('folder').href = `https://drive.google.com/drive/folders/${encodeURIComponent(id)}`
  }
  $('renew').hidden = !(s.on && (s.status?.needsSignIn || Date.now() > colab.auth.until - 8 * 60_000))
  lamp(); drawSheet()
}
function go(step) { s.step = step; draw(); document.querySelector(`section[data-step="${step}"] h1`).focus({ preventScroll: true }); scrollTo(0, 0) }

// ---------- prompts ----------
function prompts() { return readPrompts($('prompts').value).prompts }
function promptsChanged(note = '') {
  const { prompts: p, extra } = readPrompts($('prompts').value)
  $('count').textContent = [note, extra ? `Only the first ${MAX} will be used. ${extra} more ${extra === 1 ? 'was' : 'were'} left out.` : p.length ? `${p.length} of ${MAX} prompts` : 'No prompts yet'].filter(Boolean).join(' ')
  try { sessionStorage.setItem(DRAFT, $('prompts').value) } catch { /* private mode */ }
  draw()
}
$('prompts').addEventListener('input', () => promptsChanged())
$('openFile').onclick = () => $('file').click()
$('file').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = ''
  if (!file) return
  if (file.size > 200_000) return void ($('count').textContent = 'That file is too big. Choose a text file with one prompt on each line.')
  const text = await file.text()
  if (text.includes('\u0000') || text.includes('\uFFFD')) return void ($('count').textContent = "That isn't a plain text file. Save it as .txt, then open it again.")
  $('prompts').value = readPrompts(text).prompts.join('\n')
  const { extra } = readPrompts(text)
  promptsChanged(`Opened ${file.name}.${extra ? ` It had ${extra} more than ${MAX}, so the rest were left out.` : ''}`)
}
$('example').onclick = async () => { $('prompts').value = (await (await fetch('/example-prompts.txt')).text()).trim(); promptsChanged() }

// ---------- steps ----------
async function busy(fn) { s.busy = true; draw(); try { await fn() } finally { s.busy = false; draw() } }
async function doSignIn() {
  const at = $('checkHelp')
  try { await colab.signIn() } catch (e) { signInNote(e.message); return false }
  signInNote(''); at.textContent = ''; return true
}
function signInNote(text) {
  let p = $('signNote')
  if (!p) { p = Object.assign(document.createElement('p'), { id: 'signNote' }); p.setAttribute('role', 'alert'); document.querySelector('section[data-step="0"]').append(p) }
  p.textContent = text
}
async function check() {
  $('check').textContent = 'Checking with Google.'; $('checkHelp').textContent = ''
  await busy(async () => {
    try {
      const { spec, tier } = await colab.checkGpu()
      s.spec = spec
      $('tier').textContent = { SUBSCRIPTION_TIER_PRO: 'Colab Pro', SUBSCRIPTION_TIER_PRO_PLUS: 'Colab Pro+', SUBSCRIPTION_TIER_FREE: 'Colab free' }[tier] || 'Signed in'
      if (spec) {
        $('check').textContent = 'Yes. Your account can use an L4 GPU.'
        $('checkHelp').textContent = "Google can't promise one is free at every moment, so you may sometimes have to try again."
        const running = await colab.findRuntime()
        if (running) await resume()
      } else {
        $('check').textContent = "Not at the moment. Google says this account can't use an L4 GPU."
        $('checkHelp').textContent = "Check that you signed in with the account that has Google AI Pro. Free trials don't include it, it isn't offered in every country, and it stops when the month's compute units run out."
      }
    } catch (e) {
      s.spec = null
      $('check').textContent = e.code === 'SIGN_IN' ? 'Your sign-in has expired. Go back and sign in again.' : "We couldn't check your account."
      $('checkHelp').textContent = e.code === 'SIGN_IN' ? '' : e.message
    }
  })
}
/** The GPU is already on, for example after the page was reloaded. */
async function resume() {
  s.on = true; s.since = 0
  try { s.status = await colab.readStatus() } catch (e) { if (e.code === 'SIGN_IN') throw e }
  if (s.status?.items?.length) { go(3); poll() } else $('checkHelp').textContent = 'Your GPU is already on, so this will start faster.'
}
const NO_GPU = 'Every L4 is in use right now, or your compute units have run out. Nothing was started. Try again in a few minutes.'
async function start() {
  problem(''); s.off = false; s.status = s.on ? s.status : null; s.pictures = s.on ? s.pictures : {}
  const list = prompts(); const size = document.querySelector('input[name=size]:checked').value
  s.job = `${Date.now()}`
  await busy(async () => {
    try {
      if (!s.on) { await colab.startRuntime(s.spec); s.on = true; s.since = Date.now(); draw() }
      for (let i = 0; ; i++) {
        try { await colab.sendJob({ id: s.job, prompts: list, size }); break } catch (e) { if (i >= 5 || !['BUSY', 'COLAB', 'GONE'].includes(e.code)) throw e; await wait(6000) }
      }
      poll()
    } catch (e) {
      problem(e.code === 'SIGN_IN' ? 'Your sign-in expired. Sign in again, then press Start.' : /FAILED_PRECONDITION|NO_GPU|CAPACITY|QUOTA|EXHAUSTED|UNAVAILABLE/.test(e.code) ? NO_GPU : e.message)
      if (e.code === 'SIGN_IN') $('renew').hidden = false
    }
  })
}
async function poll() {
  if (s.polling) return
  s.polling = true
  let misses = 0
  while (s.on) {
    try {
      const st = await colab.readStatus()
      if (!s.on) break
      misses = 0
      if (st.stage) s.status = st
      if (st.stage === 'failed') problem(`${st.error}. Turn the GPU off, then start again.`)
      else if (st.stage && st.stage !== 'off' && !st.alive) { s.status.stage = 'failed'; problem('The work stopped unexpectedly. Turn the GPU off, then start again.') }
      if (st.stage === 'off') { gpuWentOff(); break }
      for (const i of st.items || []) if (i.fileId && !s.pictures[i.fileId]) { try { s.pictures[i.fileId] = await colab.driveImage(i.fileId) } catch { /* tried again next time */ } }
    } catch (e) {
      if (e.code === 'SIGN_IN') { s.status = { ...s.status, needsSignIn: true } }
      else if (e.code === 'GONE' || ++misses > 5) { if (!(await colab.findRuntime().catch(() => true))) { gpuWentOff(); break } }
    }
    draw()
    await wait(finished() ? 15_000 : 8_000)
  }
  s.polling = false; draw()
}
/** Leaves the prompts that were not made in the box, ready for another start. */
function keepRest() {
  const items = jobItems()
  if (!items.length || finished()) return
  $('prompts').value = items.filter((i) => i.state !== 'done').map((i) => i.prompt).join('\n')
  promptsChanged()
}
function gpuWentOff() {
  s.on = false
  keepRest()
  if (s.step === 3 && !finished()) problem('Your GPU was switched off before the work was finished. Images already made are in your Drive. Start again to make the rest.')
  else if (s.step === 3) go(4)
  draw()
}
async function turnOff() {
  await busy(async () => {
    try { await colab.stopRuntime(); s.on = false; keepRest(); if (s.step === 3) go(4) } catch (e) {
      if (e.code === 'SIGN_IN') { if (await doSignIn()) { await colab.stopRuntime(); s.on = false; keepRest(); if (s.step === 3) go(4) } } else { problem(e.message); $('endText').textContent = `The GPU could not be turned off: ${e.message}` }
    }
  })
}
$('next').onclick = async () => {
  if (s.step === 0) { let ok; await busy(async () => { ok = await doSignIn() }); if (ok) { go(1); check() } }
  else if (s.step === 1) { if (s.spec) go(2); else check() }
  else if (s.step === 2) { go(3); if (s.on) start() }
  else if (s.step === 3) { if (!s.on) start(); else go(4) }
  else if (s.on) turnOff()
  else go(2)
}
$('back').onclick = () => go(s.step === 4 ? 2 : s.step - 1)
$('offNow').onclick = turnOff
$('renewBtn').onclick = async () => { try { await colab.signIn(); if (s.status) s.status.needsSignIn = false; problem(''); draw() } catch (e) { problem(e.message) } }
$('signOut').onclick = () => { if (s.on) { go(4); return } colab.signOut(); s.spec = null; go(0) }
addEventListener('beforeunload', (e) => { if (s.on) e.preventDefault() })

try { $('prompts').value = sessionStorage.getItem(DRAFT) || '' } catch { /* private mode */ }
if (!colab.ready()) signInNote("Sign-in isn't switched on yet. The owner still has to connect this app to Google.")
promptsChanged()
