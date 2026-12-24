// Sign-in, the person's Colab machine, and their Drive. The sign-in token lives only in this tab's memory.
import { GOOGLE_CLIENT_ID } from '../config.js'
import { pass } from '../invite.js'
const API = 'https://colaboratory.googleapis.com/v1beta'
const DRIVE = 'https://www.googleapis.com/drive/v3'
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files'
const SCOPES = ['https://www.googleapis.com/auth/colaboratory', 'https://www.googleapis.com/auth/drive.file']
export const RUNTIME = 'runtimes/ten-frames-studio'
const ROOT = '/content/tenframes-studio'
export const auth = { token: null, until: 0 }
export const wait = (ms) => new Promise((r) => setTimeout(r, ms))
export class Problem extends Error { constructor(code, message) { super(message); this.code = code } }

export function signIn(again = false) {
  return new Promise((resolve, reject) => {
    if (!GOOGLE_CLIENT_ID) return reject(new Problem('SETUP', "Sign-in isn't set up yet."))
    if (!window.google?.accounts?.oauth2) return reject(new Problem('GOOGLE', "Google sign-in hasn't loaded. Check your connection or ad blocker, then try again."))
    google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE_CLIENT_ID, scope: SCOPES.join(' '), ...(again && { prompt: '' }),
      callback: (r) => {
        if (r.error) return reject(new Problem('DENIED', 'The sign-in was not completed.'))
        if (!google.accounts.oauth2.hasGrantedAllScopes(r, ...SCOPES)) return reject(new Problem('SCOPES', 'Both boxes need to be ticked. Sign in again and tick Colab and Google Drive.'))
        auth.token = r.access_token; auth.until = Date.now() + Number(r.expires_in) * 1000
        resolve()
      },
      error_callback: (e) => reject(new Problem('POPUP', e.type === 'popup_failed_to_open' ? 'Your browser blocked the Google window. Allow pop-ups for this site, then try again.' : 'The Google window was closed before you finished. Try again.')),
    }).requestAccessToken()
  })
}

async function call(url, options = {}, tries = 4) {
  for (let i = 0; ; i++) {
    let res
    try { res = await fetch(url, { ...options, headers: { Authorization: `Bearer ${auth.token}`, ...(typeof options.body === 'string' && { 'Content-Type': 'application/json' }), ...options.headers } }) } catch {
      if (i < tries) { await wait(2000 * (i + 1)); continue }
      throw new Problem('OFFLINE', "Google can't be reached. Check your internet connection.")
    }
    if (res.ok) return res
    const e = (await res.json().catch(() => ({}))).error || {}
    if (res.status === 401) throw new Problem('SIGN_IN', 'Your Google sign-in has expired. Sign in again.')
    if ((res.status === 429 || res.status >= 500) && i < tries) { await wait(5000 * (i + 1)); continue }
    const reason = e.details?.find((d) => d.reason)?.reason || e.errors?.[0]?.reason || e.status || String(res.status)
    if (reason === 'storageQuotaExceeded') throw new Problem('FULL', 'Your Google Drive is full.')
    throw new Problem(res.status === 404 ? 'GONE' : reason, e.message || `Google error ${res.status}`)
  }
}
const json = async (...a) => (await call(...a)).json()

// ---------- Colab ----------
export async function plan() {
  const [{ runtimeSpecs = [] }, sub] = await Promise.all([json(`${API}/runtimespecs`), json(`${API}/subscription`).catch(() => ({}))])
  return { specs: runtimeSpecs, tier: sub.tier }
}
export async function findRuntime() {
  try { return await json(`${API}/${RUNTIME}`) } catch (e) { if (e.code === 'GONE') return null; throw e }
}
export async function startRuntime(key) {
  let op = await json(`${API}/runtimes?runtimeId=${RUNTIME.split('/')[1]}&requestId=${crypto.randomUUID()}`, { method: 'POST', body: JSON.stringify({ runtimeSpec: key }) })
  const end = Date.now() + 6 * 60_000
  while (!op.done && Date.now() < end) { await wait(3000); op = await json(`${API}/${op.name}`) }
  if (!op.done) throw new Problem('SLOW', 'Google is taking too long to start the machine. Try again in a few minutes.')
  if (op.error && op.error.code !== 6) throw new Problem(op.error.details?.find((d) => d.reason)?.reason || 'NO_GPU', op.error.message || 'The machine could not be started.')
}
export async function stopRuntime() { try { await call(`${API}/${RUNTIME}`, { method: 'DELETE' }) } catch (e) { if (e.code !== 'GONE') throw e } }

const b64 = (text) => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s) }
// One fixed program. Everything a person types travels as base64 JSON and is never read as code.
const PROGRAM = `
import base64,json,os,shutil,subprocess,sys,time
d=json.loads(base64.b64decode("%DATA%"));R=d["root"]
for x in ("jobs","stop","replies"): os.makedirs(R+"/"+x,exist_ok=True)
def put(name,text):
    fd=os.open(R+"/put.tmp",os.O_WRONLY|os.O_CREAT|os.O_TRUNC,0o600);os.write(fd,text.encode());os.close(fd);os.replace(R+"/put.tmp",R+"/"+name)
def alive():
    try: return b"worker.py" in open("/proc/"+open(R+"/pid").read()+"/cmdline","rb").read()
    except OSError: return False
if d.get("token"): put("token",d["token"]);put("expires",str(time.time()+d["left"]))
for name,text in d.get("put",{}).items(): put(name,text)
if d.get("worker") and not alive():
    for x in ("jobs","stop","replies"): shutil.rmtree(R+"/"+x,ignore_errors=True);os.makedirs(R+"/"+x)
    if os.path.exists(R+"/status.json"): os.remove(R+"/status.json")
    put("worker.py",d["worker"])
    p=subprocess.Popen([sys.executable,R+"/worker.py"],stdout=open(R+"/worker.log","ab"),stderr=subprocess.STDOUT,start_new_session=True,env={**os.environ,"TF_ROOT":R,"TF_RUNTIME":d["runtime"]})
    put("pid",str(p.pid))
def read():
    try: s=json.load(open(R+"/status.json"))
    except (OSError,ValueError): s={}
    text=b"";f=R+"/replies/"+d["reply"]+".jsonl" if d.get("reply") else None
    if f and os.path.exists(f):
        with open(f,"rb") as h: h.seek(d["offset"]);text=h.read(400000)
        text=text[:text.rfind(b"\\n")+1]
    return s,text
end=time.time()+d.get("wait",0)
while True:
    s,text=read()
    if text or s.get("rev",0)!=d.get("rev",0) or time.time()>=end: break
    time.sleep(0.15)
s["alive"]=alive()
print(json.dumps({"status":s,"text":text.decode(),"offset":d.get("offset",0)+len(text)}))`
let tokenSent = null
/** One exchange with the machine: drop off files, then collect status and any new reply text. */
export async function talk({ put = {}, start = false, reply = null, offset = 0, rev = -1, hold = 0 } = {}) {
  const token = auth.token; const fresh = token !== tokenSent || start
  const worker = start ? await (await fetch('/studio/worker.py', { cache: 'no-cache' })).text() : undefined
  const data = b64(JSON.stringify({ root: ROOT, runtime: RUNTIME, put, worker, reply, offset, rev, wait: hold, ...(fresh && { token, left: (auth.until - Date.now()) / 1000 }) }))
  const mine = await pass(token)
  let res
  try {
    res = await fetch('/api/run', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Pass': mine, 'Content-Type': 'application/json' }, body: JSON.stringify({ session: `${RUNTIME}/sessions/ten-frames`, code: PROGRAM.replace('%DATA%', () => data) }) })
  } catch { throw new Problem('BUSY', 'The connection dropped.') }
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Problem(res.status === 429 ? 'BUSY' : body.code || 'BUSY', body.message || 'Colab did not answer.')
  if (fresh) tokenSent = token
  return JSON.parse(body.stdout.trim().split('\n').pop())
}
export const forgetMachine = () => { tokenSent = null }

// ---------- Drive (only files this app made) ----------
const FOLDER = 'application/vnd.google-apps.folder'
const MINE = " and 'me' in owners"   // never use a look-alike file or folder that someone else shared
const quote = (s) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
const folders = {}
export const FOLDERS = { chats: 'Ten Frames chats', images: 'Ten Frames images', videos: 'Ten Frames videos', uploads: 'Ten Frames uploads' }
export function folder(kind) {
  folders[kind] ||= (async () => {
    const q = `name = '${quote(FOLDERS[kind])}' and mimeType = '${FOLDER}' and trashed = false${MINE}`
    const { files } = await json(`${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id)', pageSize: 1, orderBy: 'createdTime' })}`)
    return files[0]?.id || (await json(`${DRIVE}/files?fields=id`, { method: 'POST', body: JSON.stringify({ name: FOLDERS[kind], mimeType: FOLDER }) })).id
  })().catch((e) => { delete folders[kind]; throw e })
  return folders[kind]
}
export async function list(kind, size = 50) {
  const q = `'${await folder(kind)}' in parents and trashed = false${MINE}`
  return (await json(`${DRIVE}/files?${new URLSearchParams({ q, fields: 'files(id,name,mimeType,size,modifiedTime,description)', pageSize: size, orderBy: 'modifiedTime desc' })}`)).files
}
export async function savedModels() {
  const { files } = await json(`${DRIVE}/files?${new URLSearchParams({ q: `name contains 'ten-frames-model' and trashed = false${MINE}`, fields: 'files(id,name,size,appProperties)', pageSize: 50 })}`)
  return files.filter((f) => f.appProperties?.complete === f.size)
}
export async function storage() {
  const q = (await json(`${DRIVE}/about?fields=storageQuota`)).storageQuota
  return { used: Number(q.usage) / 1e9, total: q.limit ? Number(q.limit) / 1e9 : null }
}
export async function saveFile({ id, name, kind, type = 'application/json', body }) {
  const meta = JSON.stringify({ name, ...(id ? {} : { parents: [await folder(kind)] }) })
  const edge = crypto.randomUUID()
  const data = new Blob([`--${edge}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${edge}\r\nContent-Type: ${type}\r\n\r\n`, body, `\r\n--${edge}--`])
  return json(`${UPLOAD}${id ? `/${id}` : ''}?uploadType=multipart&fields=id`, { method: id ? 'PATCH' : 'POST', body: data, headers: { 'Content-Type': `multipart/related; boundary=${edge}` } })
}
export const readJson = (id) => json(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media`)
export const readBlob = async (id) => (await call(`${DRIVE}/files/${encodeURIComponent(id)}?alt=media`)).blob()
export const trash = (id) => call(`${DRIVE}/files/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ trashed: true }) })
