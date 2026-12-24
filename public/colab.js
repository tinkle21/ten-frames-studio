// Everything that talks to Google. The sign-in token lives only in this tab's memory.
import { GOOGLE_CLIENT_ID } from './config.js'
import { pass } from './invite.js'
const API = 'https://colaboratory.googleapis.com/v1beta'
const DRIVE = 'https://www.googleapis.com/drive/v3'
const SCOPES = ['https://www.googleapis.com/auth/colaboratory', 'https://www.googleapis.com/auth/drive.file']
export const RUNTIME = 'runtimes/ten-frames'
const ROOT = '/content/tenframes'
export const auth = { token: null, until: 0 }
export const ready = () => Boolean(GOOGLE_CLIENT_ID)
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export class Problem extends Error { constructor(code, message) { super(message); this.code = code } }

export function signIn() {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) return reject(new Problem('GOOGLE', "Google sign-in hasn't loaded. Check your connection or ad blocker, then try again."))
    google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPES.join(' '),
      callback: (r) => {
        if (r.error) return reject(new Problem('DENIED', r.error === 'access_denied' ? "Google didn't allow the sign-in. While this is a prototype, the owner has to add your email address first." : 'The sign-in was not completed.'))
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES)) return reject(new Problem('SCOPES', 'Both boxes need to be ticked. Sign in again and tick Colab and Google Drive.'))
        auth.token = r.access_token
        auth.until = Date.now() + Number(r.expires_in) * 1000
        resolve()
      },
      error_callback: (e) => reject(new Problem('POPUP', e.type === 'popup_failed_to_open' ? 'Your browser blocked the Google window. Allow pop-ups for this site, then try again.' : 'The Google window was closed before you finished. Try again.')),
    }).requestAccessToken()
  })
}
export function signOut() { auth.token = null; auth.until = 0 }

async function call(url, options = {}, tries = 4) {
  for (let i = 0; ; i++) {
    let res
    try { res = await fetch(url, { ...options, headers: { Authorization: `Bearer ${auth.token}`, ...(options.body && { 'Content-Type': 'application/json' }) } }) } catch {
      if (i < tries) { await wait(2000 * (i + 1)); continue }
      throw new Problem('OFFLINE', "Google can't be reached. Check your internet connection.")
    }
    if (res.ok) return res
    const e = (await res.json().catch(() => ({}))).error || {}
    if (res.status === 401) throw new Problem('SIGN_IN', 'Your Google sign-in has expired.')
    if ((res.status === 429 || res.status >= 500) && i < tries) { await wait(8000 * (i + 1)); continue }
    const reason = e.details?.find((d) => d.reason)?.reason || e.status || String(res.status)
    throw new Problem(res.status === 404 ? 'GONE' : reason, e.message || `Google error ${res.status}`)
  }
}
const json = async (...a) => (await call(...a)).json()

export async function checkGpu() {
  const [{ runtimeSpecs = [] }, plan] = await Promise.all([json(`${API}/runtimespecs`), json(`${API}/subscription`).catch(() => ({}))])
  const l4 = runtimeSpecs.find((s) => s.key?.accelerator === 'L4' && s.eligible)
  return { spec: l4?.key || null, tier: plan.tier }
}
export async function findRuntime() {
  try { return await json(`${API}/${RUNTIME}`) } catch (e) { if (e.code === 'GONE') return null; throw e }
}
export async function startRuntime(spec) {
  const id = RUNTIME.split('/')[1]
  let op = await json(`${API}/runtimes?runtimeId=${id}&requestId=${crypto.randomUUID()}`, { method: 'POST', body: JSON.stringify({ runtimeSpec: spec }) })
  const end = Date.now() + 6 * 60_000
  while (!op.done && Date.now() < end) { await wait(3000); op = await json(`${API}/${op.name}`) }
  if (!op.done) throw new Problem('SLOW', 'Google is taking too long to start the GPU. Try again in a few minutes.')
  if (op.error && op.error.code !== 6) {   // 6: it already exists, so use it
    throw new Problem(op.error.details?.find((d) => d.reason)?.reason || 'NO_GPU', op.error.message || 'The GPU could not be started.')
  }
}
export async function stopRuntime() {
  try { await call(`${API}/${RUNTIME}`, { method: 'DELETE' }) } catch (e) { if (e.code !== 'GONE') throw e }
}

const b64 = (text) => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s) }
async function python(code) {
  const mine = await pass(auth.token)
  let res
  try {
    res = await fetch('/api/run', { method: 'POST', headers: { Authorization: `Bearer ${auth.token}`, 'X-Pass': mine, 'Content-Type': 'application/json' }, body: JSON.stringify({ session: `${RUNTIME}/sessions/ten-frames`, code }) })
  } catch { throw new Problem('BUSY', 'The connection dropped.') }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Problem(body.code || 'BUSY', body.message || 'Colab did not answer.')
  return body.stdout
}
// Values travel as base64 JSON, so nothing a person types is ever read as code.
const withData = (data, code) => `import base64,json,os\nd=json.loads(base64.b64decode("${b64(JSON.stringify(data))}"))\nR=d["root"]\n${code}`
const PUT_TOKEN = `
fd=os.open(R+"/token.tmp",os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600);os.write(fd,d["token"].encode());os.close(fd);os.replace(R+"/token.tmp",R+"/token")`
let tokenSent = null

export async function sendJob({ id, prompts, size }) {
  const worker = await (await fetch('/worker.py', { cache: 'no-cache' })).text()
  const token = auth.token
  await python(withData({ root: ROOT, token, worker, id, job: { prompts, size } }, `
import subprocess,sys
os.makedirs(R+"/jobs",exist_ok=True)${PUT_TOKEN}
json.dump(d["job"],open(R+"/job.tmp","w"));os.replace(R+"/job.tmp",R+"/jobs/"+d["id"]+".json")
def alive():
    try:
        p=open(R+"/pid").read(); return b"worker.py" in open("/proc/"+p+"/cmdline","rb").read()
    except OSError: return False
if not alive():
    if os.path.exists(R+"/status.json"): os.remove(R+"/status.json")
    open(R+"/worker.py","w").write(d["worker"])
    p=subprocess.Popen([sys.executable,R+"/worker.py"],stdout=open(R+"/worker.log","ab"),stderr=subprocess.STDOUT,start_new_session=True)
    open(R+"/pid","w").write(str(p.pid))
print("ok")`))
  tokenSent = token
}
export async function readStatus() {
  const token = auth.token
  const fresh = token !== tokenSent
  const out = await python(withData({ root: ROOT, ...(fresh && { token }) }, `${fresh ? `os.makedirs(R,exist_ok=True)${PUT_TOKEN}\n` : ''}
s=json.load(open(R+"/status.json")) if os.path.exists(R+"/status.json") else {}
try: s["alive"]=b"worker.py" in open("/proc/"+open(R+"/pid").read()+"/cmdline","rb").read()
except OSError: s["alive"]=False
print(json.dumps(s))`))
  if (fresh) tokenSent = token
  return JSON.parse(out.trim().split('\n').pop())
}
export async function driveImage(id) {
  return URL.createObjectURL(await (await call(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media`)).blob())
}
