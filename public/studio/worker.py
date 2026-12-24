"""Ten Frames Studio. Runs on the signed-in person's own Colab machine; started by the website.

Installs Unsloth, loads the chosen chat, image or video model (from the person's Drive if saved,
else Hugging Face), does the queued work through Unsloth's local API and saves results to Drive.
Progress goes to status.json and chat replies to replies/<job>.jsonl, which the website reads.
"""

import base64
import glob
import io
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import urllib.parse

import requests

ROOT = os.environ.get("TF_ROOT", "/content/tenframes-studio")
GOOGLE = os.environ.get("TF_GOOGLE", "https://www.googleapis.com")
COLAB = os.environ.get("TF_COLAB", "https://colaboratory.googleapis.com")
STUDIO = os.environ.get("TF_STUDIO", "http://127.0.0.1:8898")
REPO = os.environ.get("TF_REPO", "/content/unsloth")
VERSION = "v0.1.941-beta"   # the Unsloth release this file was checked against
COMMIT = "f2b2c7175cfbdd5534af955c32bc4834ddd3d5df"
HUB = os.environ.get("TF_HUB", "/root/.cache/huggingface/hub")
RUNTIME = os.environ.get("TF_RUNTIME", "runtimes/ten-frames-studio")
IDLE_OFF = int(os.environ.get("TF_IDLE_OFF", "0"))   # 0: use the person's setting
CHUNK = int(os.environ.get("TF_CHUNK", str(64 * 1024 * 1024)))
RETRY_WAIT = float(os.environ.get("TF_RETRY_WAIT", "5"))

lock = threading.RLock()
status = {
    "rev": 0, "stage": "starting", "error": None, "install": {"state": "waiting", "detail": "", "since": 0, "took": None},
    "model": None, "save": None, "link": None, "here": [], "jobs": [], "hw": {}, "offAt": None, "updated": 0,
}


class NeedsSignIn(Exception):
    pass


class DriveFull(Exception):
    pass


class Stopped(Exception):
    pass


def write_status():
    with lock:
        status["updated"] = time.time()
        status["rev"] += 1
        tmp = f"{ROOT}/status.tmp"
        with open(tmp, "w") as f:
            json.dump(status, f)
        os.replace(tmp, f"{ROOT}/status.json")


def update(target, **values):
    """Change part of the status, writing the file only when something visible changed."""
    with lock:
        if any(target.get(k) != v for k, v in values.items()):
            target.update(values)
            write_status()


def model_step(detail, progress=None):
    update(status["model"], detail=detail, progress=None if progress is None else round(progress, 2))


def phase(name):
    """Marks which part of getting a model is under way, and how long the last part took."""
    m, now = status["model"], time.time()
    took = dict(m["took"])
    if m["phase"]:
        took[m["phase"]] = round(took.get(m["phase"], 0) + now - m["since"], 1)
    update(m, phase=name, since=now, took=took)


def show_live(view, p):
    """What the page shows while something is being made: the part, the step, the time left and a small preview."""
    now, part = time.time(), p.get("phase") or "denoise"
    part = {"queued": "encode", "enhance": "encode", "export": "decode", "completed": "decode"}.get(part, part)
    d = {"phase": part, "step": int(p.get("step") or 0), "steps": int(p.get("total_steps") or 0)}
    if part != view.get("phase"):
        d["since"] = now
    if (part, d["step"]) != (view.get("phase"), view.get("step")):
        d.update(left=round(p["eta_seconds"]) if p.get("eta_seconds") else None, leftAt=now)
    if 0 < len(p.get("preview") or "") < 80_000:
        d["preview"] = p["preview"]
    update(view, **d)


def save_step(state, detail="", progress=None):
    update(status["save"], state=state, detail=detail, progress=None if progress is None else round(progress, 2))


def token():
    with open(f"{ROOT}/token") as f:
        return f.read().strip()


def google(method, url, ok=(200,), **kw):
    """One Google request. Waits for a new sign-in if the current one has expired."""
    headers = kw.pop("headers", {})
    waited = 0
    failures = 0
    while True:
        used = token()
        try:
            r = requests.request(
                method, url, headers={**headers, "Authorization": f"Bearer {used}"},
                timeout=(20, 180), **kw)
        except requests.RequestException:
            failures += 1
            if failures > 5:
                raise RuntimeError("Google Drive could not be reached") from None
            time.sleep(RETRY_WAIT)
            continue
        if r.status_code in ok:
            if waited:
                with lock:
                    status["needsSignIn"] = False
                    write_status()
            return r
        if r.status_code == 401:
            r.close()
            with lock:
                status["needsSignIn"] = True
                write_status()
            while token() == used:
                if waited > 1800:
                    raise NeedsSignIn("Google sign-in expired")
                time.sleep(RETRY_WAIT)
                waited += RETRY_WAIT
            continue
        text = r.text[:600]
        if "storageQuotaExceeded" in text:
            raise DriveFull("Your Google Drive is full")
        failures += 1
        if (r.status_code >= 500 or r.status_code == 429 or "ateLimitExceeded" in text) and failures <= 5:
            time.sleep(RETRY_WAIT * failures)
            continue
        raise RuntimeError(f"Google Drive refused the request ({r.status_code})")


def find(name, extra=""):
    q = f"name = '{name}' and trashed = false and 'me' in owners{extra}"
    r = google("GET", f"{GOOGLE}/drive/v3/files",
               params={"q": q, "fields": "files(id,size,appProperties)", "pageSize": 10})
    return r.json().get("files", [])


def save_result(name, data, mime, folder, description):
    boundary = secrets.token_hex(12)
    meta = json.dumps({"name": name, "parents": [folder], "description": description[:1000]})
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n"
            f"--{boundary}\r\nContent-Type: {mime}\r\n\r\n").encode() + data + f"\r\n--{boundary}--".encode()
    r = google("POST", f"{GOOGLE}/upload/drive/v3/files?uploadType=multipart&fields=id", data=body,
               headers={"Content-Type": f"multipart/related; boundary={boundary}"})
    return r.json()["id"]


def send_file(meta, f, total, progress, mime="application/octet-stream"):
    """Uploads a big file in pieces, so a dropped connection doesn't lose what was already sent."""
    session = google("POST", f"{GOOGLE}/upload/drive/v3/files?uploadType=resumable&fields=id", json=meta,
                     headers={"X-Upload-Content-Length": str(total), "X-Upload-Content-Type": mime}).headers["Location"]
    done = 0
    while True:
        f.seek(done)
        data = f.read(CHUNK)
        r = google("PUT", session, ok=(200, 201, 308), data=data, headers={
            "Content-Range": f"bytes {done}-{done + len(data) - 1}/{total}"})
        if r.status_code != 308:
            return r.json()["id"]
        got = r.headers.get("Range")
        done = int(got.rsplit("-", 1)[1]) + 1 if got else 0
        progress(done / total)


pictures = {}


def data_url(file_id):
    """A picture the person added, as text Unsloth accepts."""
    if file_id not in pictures:
        r = google("GET", f"{GOOGLE}/drive/v3/files/{urllib.parse.quote(file_id, safe='')}?alt=media")
        mime = r.headers.get("Content-Type", "image/jpeg").split(";")[0]
        pictures[file_id] = f"data:{mime};base64,{base64.b64encode(r.content).decode()}"
    return pictures[file_id]


# ---------- machine ----------

def hardware():
    hw = {}
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=10).stdout.strip().splitlines()
        name, total, used = [x.strip() for x in out[0].split(",")]
        hw.update(gpu=name, vram=round(int(total) * 1.048576 / 1000, 1), vramUsed=round(int(used) * 1.048576 / 1000, 1))
    except (OSError, IndexError, ValueError, subprocess.SubprocessError):
        hw.update(gpu=None, vram=0, vramUsed=0)
    try:
        mem = {l.split(":")[0]: int(l.split()[1]) * 1024 / 1e9 for l in open("/proc/meminfo") if l.startswith("Mem")}
        hw.update(ram=round(mem["MemTotal"], 1), ramUsed=round(mem["MemTotal"] - mem["MemAvailable"], 1))
    except (OSError, KeyError):
        pass
    disk = shutil.disk_usage("/")
    hw.update(cpus=os.cpu_count(), disk=round(disk.total / 1e9), diskFree=round(disk.free / 1e9))
    return hw


def watch_hardware():
    while True:
        update(status, hw=hardware())
        time.sleep(8)


# ---------- install and model files ----------

def run_logged(cmd, log, **kw):
    with open(f"{ROOT}/{log}", "ab") as f:
        return subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT, **kw).returncode


def install():
    if not os.path.exists(f"{ROOT}/installed"):
        if not os.path.exists(f"{REPO}/studio/setup.sh"):
            shutil.rmtree(REPO, ignore_errors=True)
            if run_logged(["git", "clone", "--depth", "1", "--branch", VERSION,
                           "https://github.com/unslothai/unsloth.git", REPO], "install.log"):
                raise RuntimeError("Unsloth could not be downloaded")
            got = subprocess.run(["git", "-C", REPO, "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
            if got != COMMIT:   # a release tag can be moved, a commit can't
                shutil.rmtree(REPO, ignore_errors=True)
                raise RuntimeError("Unsloth is not the version this app was checked against")
        if run_logged(["bash", "./studio/setup.sh", "--local"], "install.log", cwd=REPO):
            raise RuntimeError("Unsloth could not be installed")
        open(f"{ROOT}/installed", "w").close()


def archive_name(spec):
    return spec.get("archive") or f"ten-frames-model-{spec['id']}.tar"


def saved_model(spec):
    for f in find(archive_name(spec)):
        if (f.get("appProperties") or {}).get("complete") == f.get("size"):
            return f
    return None


def restore_model(f):
    """Stream the archive from Drive straight into tar, continuing after a dropped connection."""
    size, done = int(f["size"]), 0
    tar = subprocess.Popen(["tar", "-xf", "-", "-C", HUB], stdin=subprocess.PIPE)
    try:
        while done < size:
            end = min(done + CHUNK * 8, size) - 1
            r = google("GET", f"{GOOGLE}/drive/v3/files/{f['id']}?alt=media", ok=(200, 206), stream=True,
                       headers={"Range": f"bytes={done}-{end}"})
            if r.status_code == 200 and (done or end + 1 < size):
                raise RuntimeError("Drive ignored the range request")
            try:
                for part in r.iter_content(4 * 1024 * 1024):
                    tar.stdin.write(part)
                    done += len(part)
            except requests.RequestException:
                time.sleep(RETRY_WAIT)
            model_step("Copying the model from your Drive", done / size)
    finally:
        tar.stdin.close()
        code = tar.wait()
    if code:
        raise RuntimeError("The saved model could not be unpacked")


def hub_bytes():
    total = 0
    for d, _, names in os.walk(HUB):
        for n in names:
            p = os.path.join(d, n)
            try:
                if not os.path.islink(p):
                    total += os.path.getsize(p)
            except OSError:
                pass
    return total


def download(wanted, expected=0):
    """wanted = {repo: [file patterns]}. Files that are already here are not downloaded again."""
    code = ("import sys,json\nfrom huggingface_hub import snapshot_download\n"
            "for r,p in json.loads(sys.argv[1]).items(): snapshot_download(r, cache_dir=sys.argv[2], allow_patterns=p)")
    os.makedirs(HUB, exist_ok=True)
    before = hub_bytes()
    for _ in range(3):
        with open(f"{ROOT}/model.log", "ab") as f:
            p = subprocess.Popen([sys.executable, "-c", code, json.dumps(wanted), HUB], stdout=f, stderr=subprocess.STDOUT)
            while p.poll() is None:
                got = hub_bytes() - before
                if got > 5e7:
                    model_step("Downloading the model, first time only", min(got / expected, 0.99) if expected else None)
                time.sleep(min(RETRY_WAIT, 2))
        if p.returncode == 0:
            return
        time.sleep(RETRY_WAIT)
    raise RuntimeError("The model could not be downloaded from Hugging Face")


def files_to_save(repos):
    """The model folders plus the big files they link to, which Hugging Face keeps in a shared folder."""
    hub, paths, seen, size = os.path.realpath(HUB), set(), set(), 0
    for repo in repos:
        folder = "models--" + repo.replace("/", "--")
        if not os.path.isdir(f"{hub}/{folder}"):
            continue
        paths.add(folder)
        for d, _, names in os.walk(f"{hub}/{folder}"):
            for n in names:
                real = os.path.realpath(os.path.join(d, n))
                if not os.path.exists(real) or real in seen:
                    continue
                seen.add(real)
                size += os.path.getsize(real)
                rel = os.path.relpath(real, hub)
                if not rel.startswith(folder + os.sep):
                    paths.add(rel)
    return sorted(paths), size


def save_model(spec):
    name = archive_name(spec)
    archive = f"{ROOT}/{name}"
    try:
        save_step("working", "Preparing the model for your Drive")
        paths, size = files_to_save(spec["repos"])
        quota = google("GET", f"{GOOGLE}/drive/v3/about", params={"fields": "storageQuota"}).json()["storageQuota"]
        if quota.get("limit") and int(quota["limit"]) - int(quota["usage"]) < size * 1.02 + 2e9:   # Gmail shares this space, so never fill it up
            raise DriveFull(f"it needs about {size / 1e9 + 2:.0f} GB free. The model still works; it will be downloaded again next time")
        if shutil.disk_usage(ROOT).free < size * 1.05:
            raise RuntimeError("The machine has no room to prepare the saved copy")
        subprocess.run(["tar", "-cf", archive, "-C", HUB] + paths, check=True)
        total = os.path.getsize(archive)
        if total < size:
            raise RuntimeError("The model archive is incomplete")
        old = [f["id"] for f in find(name)]
        with open(archive, "rb") as f:
            file_id = send_file({"name": name}, f, total, lambda x: save_step("working", "Saving the model to your Drive", x))
        check = google("GET", f"{GOOGLE}/drive/v3/files/{file_id}", params={"fields": "size"}).json()
        if int(check["size"]) != total:
            raise RuntimeError("The saved model is incomplete")
        google("PATCH", f"{GOOGLE}/drive/v3/files/{file_id}", json={"appProperties": {"complete": str(total)}})
        for stale in old:   # earlier unfinished copies this app made
            google("DELETE", f"{GOOGLE}/drive/v3/files/{stale}", ok=(200, 204, 404))
        save_step("done")
    except (DriveFull, NeedsSignIn, RuntimeError) as e:
        save_step("failed", str(e))
    except Exception:
        save_step("failed", "The model could not be saved to your Drive")
    finally:
        if os.path.exists(archive):
            os.remove(archive)


# ---------- Unsloth ----------

SERVER = r'''
import json, os, re, secrets, sys, threading, time
backend, port, key_file = sys.argv[1], int(sys.argv[2]), sys.argv[3]
root = os.path.dirname(key_file)
sys.path.insert(0, backend)
import _platform_compat
from pathlib import Path
from utils.stale_packaging import drop_stale_packaging
drop_stale_packaging()
from run import run_server
app = run_server(host="127.0.0.1", port=port, frontend_path=Path(backend).parent / "frontend" / "dist",
                 silent=True, cloudflare=False, enable_tools=False)   # no code tools: the link must not reach the Google sign-in kept here
bound = getattr(getattr(app, "state", None), "server_port", None) or port
from auth.storage import (DEFAULT_ADMIN_USERNAME, create_api_key, ensure_default_admin,
                          update_password)
ensure_default_admin()
password = "-".join(secrets.token_hex(3) for _ in range(3))
update_password(DEFAULT_ADMIN_USERNAME, password)
key, _ = create_api_key(DEFAULT_ADMIN_USERNAME, "ten-frames")
fd = os.open(key_file + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, f"{bound} {key}".encode()); os.close(fd)
os.replace(key_file + ".tmp", key_file)

WORK = re.compile(r"/(completions|messages|responses|generate|generations|edits|speech|transcri\w+|load|unload)/?$")
# Whoever has the link's password or key can use the models. They must not be able to run commands here, because this
# machine also holds the person's Google sign-in. So through the link, only these can be changed; the rest is look-only.
CHANGE = re.compile(r"^/(api/auth/(login|refresh|logout)|api/(inference|chat|chat-export|prompts|characters|library/(items|uploads|folders)|hub|picker)(/.*)?"
                    r"|api/settings/(generation-presets|chat-preferences|client-preferences|onboarding|personalization|pinned-models|last-local-model|chat-background)(/.*)?"
                    r"|v1/(?!fine_tuning).*)/?$")
NEVER = re.compile(r"/(git|worktrees?|research-runs|tool-tasks|mcp|browser|reveal|open)(/|$)")
def risky(d):
    """True if a request asks to run a model's own code or passes extra program options."""
    if isinstance(d, dict):
        return any((k in ("trust_remote_code", "approved_remote_code_fingerprint", "llama_extra_args") and v) or risky(v) for k, v in d.items())
    return isinstance(d, list) and any(map(risky, d))
async def refuse(scope, send):
    if scope["type"] == "websocket":
        return await send({"type": "websocket.close", "code": 1008})
    await send({"type": "http.response.start", "status": 403, "headers": [(b"content-type", b"application/json")]})
    await send({"type": "http.response.body", "body": b'{"detail": "This is turned off when Unsloth is opened through a link."}'})
busy = [0]
def touch(name):
    open(f"{root}/{name}", "w").close()
class Outside:   # notices work that comes in through the link, so the machine isn't turned off under it
    def __init__(self, inner):
        self.inner = inner
    async def __call__(self, scope, receive, send):
        if scope["type"] not in ("http", "websocket") or not any(k == b"cf-ray" for k, _ in scope["headers"]):
            return await self.inner(scope, receive, send)
        path = scope["path"]
        if scope["type"] == "websocket" or NEVER.search(path):
            return await refuse(scope, send)
        if scope["method"] not in ("GET", "HEAD", "OPTIONS"):
            if not CHANGE.match(path):
                return await refuse(scope, send)
            if not any(k == b"content-type" and v.lower().startswith(b"multipart/") for k, v in scope["headers"]):
                parts, more = [], True
                while more:
                    m = await receive()
                    if m["type"] != "http.request":
                        return
                    parts.append(m.get("body", b"")); more = m.get("more_body", False)
                body, later = b"".join(parts), receive
                try:
                    bad = bool(body) and risky(json.loads(body))
                except (ValueError, RecursionError):
                    bad = True
                if bad:
                    return await refuse(scope, send)
                unread = [{"type": "http.request", "body": body, "more_body": False}]
                async def receive():
                    return unread.pop() if unread else await later()
        if scope["method"] != "POST" or not WORK.search(path):
            return await self.inner(scope, receive, send)
        busy[0] += 1
        touch("used")
        try:
            return await self.inner(scope, receive, send)
        finally:
            busy[0] -= 1
            touch("used")
            if re.search(r"/(un)?load/?$", scope["path"]):
                touch("changed")
app.middleware_stack = Outside(app.middleware_stack or app.build_middleware_stack())

from cloudflare_tunnel import get_studio_tunnel_status, start_studio_tunnel, stop_studio_tunnel
def tell(**d):
    fd = os.open(f"{root}/link.tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.write(fd, json.dumps(d).encode()); os.close(fd)
    os.replace(f"{root}/link.tmp", f"{root}/link.json")
def links():
    done, link_key, live = "0", None, False
    while True:
        time.sleep(1)
        try:
            want = open(f"{root}/link.want").read().strip()
        except OSError:
            want = "0"
        if want != done:
            done, live = want, False
            try:
                stop_studio_tunnel()
                tell(state="off")
                if want != "0":
                    tell(state="opening")
                    url = start_studio_tunnel(int(bound), managed_by="colab", origin_host="127.0.0.1")
                    if url:
                        link_key = link_key or create_api_key(DEFAULT_ADMIN_USERNAME, "ten-frames-link")[0]
                        tell(state="on", url=url, user=DEFAULT_ADMIN_USERNAME, password=password, key=link_key)
                        live = True
                    else:
                        tell(state="failed", error="The link could not be made. Try again in a minute.")
            except Exception:
                tell(state="failed", error="The link could not be made. Try again in a minute.")
        elif live and get_studio_tunnel_status()["state"] == "error":
            live = False
            tell(state="failed", error="The link stopped working. Make a new one.")
threading.Thread(target=links, daemon=True).start()
while True:
    if busy[0]:
        touch("used")
    time.sleep(5)
'''


class Unsloth:
    def __init__(self):
        self.base, self.key = STUDIO, os.environ.get("TF_STUDIO_KEY")

    def start(self):
        if self.key:
            return
        key_file = f"{ROOT}/studio.key"
        if os.path.exists(key_file):
            os.remove(key_file)
        with open(f"{ROOT}/server.py", "w") as f:
            f.write(SERVER)
        log = open(f"{ROOT}/studio.log", "ab")
        port = STUDIO.rsplit(":", 1)[1]
        proc = subprocess.Popen([sys.executable, f"{ROOT}/server.py", f"{REPO}/studio/backend", port, key_file],
                                stdout=log, stderr=subprocess.STDOUT)
        for _ in range(300):
            if os.path.exists(key_file):
                bound, self.key = open(key_file).read().split()
                self.base = f"http://127.0.0.1:{bound}"
                return
            if proc.poll() is not None:
                break
            time.sleep(1)
        raise RuntimeError("Unsloth did not start")

    def call(self, method, path, timeout=60, **kw):
        r = requests.request(method, self.base + path, timeout=timeout,
                             headers={"Authorization": f"Bearer {self.key}"}, **kw)
        if not r.ok:
            try:
                body = r.json()
                e = body.get("error") or body.get("detail") or body
                msg = e.get("message") if isinstance(e, dict) else e
            except ValueError:
                msg = None
            raise RuntimeError(str(msg or f"Unsloth error {r.status_code}")[:300])
        body = r.json()
        late = body.get("_deferred_error") if isinstance(body, dict) else None   # a slow request that failed after "200 OK"
        if late:
            e = late.get("detail")
            raise RuntimeError(str((e.get("message") if isinstance(e, dict) else e) or "Unsloth could not do this")[:300])
        return body

    def forget(self):
        """Someone changed the model on Unsloth's own page, so free whatever is loaded."""
        try:
            name = self.call("GET", "/api/inference/status").get("active_model")
            if name:
                self.call("POST", "/api/inference/unload", timeout=120, json={"model_path": name, "force_cancel_active": True})
        except (RuntimeError, requests.RequestException):
            pass
        for what in ("images", "video"):
            try:
                self.call("POST", f"/api/inference/{what}/unload", timeout=120)
            except (RuntimeError, requests.RequestException):
                pass

    def model_name(self):
        """The name to use for the loaded chat model in API requests."""
        try:
            return next((m["id"] for m in self.call("GET", "/v1/models").get("data", []) if m.get("loaded")), None)
        except (RuntimeError, requests.RequestException):
            return None

    def load(self, spec):
        kind, tries = spec["kind"], [spec["load"]] + ([spec["fallback"]] if spec.get("fallback") else [])
        if kind != "chat" and not spec.get("files"):   # Unsloth decides which files suit this GPU
            route = "images" if kind == "image" else "video"
            plan = self.call("POST", f"/api/inference/{route}/download-plan", timeout=180, json=spec["load"])
            if plan.get("incompatible_reason"):
                raise RuntimeError(plan["incompatible_reason"])
            wanted = {}
            for e in plan.get("entries", []):
                wanted.setdefault(e["repo_id"], []).extend(e.get("files") or [])
            wanted = {r: f for r, f in wanted.items() if f}
            spec["repos"] = sorted({*spec["repos"], *wanted})   # so the Drive copy has every part
            if wanted and not plan.get("plan_failed"):
                phase("get")
                download(wanted, plan.get("total_bytes") or 0)
        phase("load")
        if self.current:
            model_step("Clearing the last model from the GPU")
        if kind == "chat":
            for other in ("images", "video"):
                self.release(other)
            model_step("Loading the model into memory")
            return self.call("POST", "/api/inference/load", timeout=2400, json={**spec["load"], "max_seq_length": 0})
        route, problem = "images" if kind == "image" else "video", None
        self.release("chat")
        self.release("video" if kind == "image" else "images")
        model_step("Loading the model into memory")
        for body in tries:
            try:
                self.call("POST", f"/api/inference/{route}/load", timeout=900, json=body)
                deadline = time.time() + 2400
                while time.time() < deadline:
                    p = self.call("GET", f"/api/inference/{route}/load-progress")
                    if p.get("phase") == "ready":
                        return
                    if p.get("phase") == "error":
                        raise RuntimeError(p.get("error") or "The model did not load")
                    time.sleep(min(RETRY_WAIT, 2))
                raise RuntimeError("The model took too long to load")
            except (RuntimeError, requests.RequestException) as e:
                problem = e
        raise RuntimeError(f"The model did not load: {problem}")

    def release(self, what):
        """Free the GPU before another kind of model needs it."""
        current = self.current
        if not current or {"chat": "chat", "image": "images", "video": "video"}[current["kind"]] != what:
            return
        try:
            if what == "chat":
                self.call("POST", "/api/inference/unload", timeout=120, json={"model_path": current["load"]["model_path"], "force_cancel_active": True})
            else:
                self.call("POST", f"/api/inference/{what}/unload", timeout=120)
        except (RuntimeError, requests.RequestException):
            pass   # Unsloth also makes room by itself when the next model loads
        self.current = None

    def chat(self, job, emit, stopped):
        messages = [{"role": "system", "content": job["system"]}] if job.get("system") else []
        for m in job["messages"]:
            if m.get("images"):
                parts = [{"type": "image_url", "image_url": {"url": data_url(i)}} for i in m["images"]]
                messages.append({"role": m["role"], "content": parts + [{"type": "text", "text": m["text"]}]})
            else:
                messages.append({"role": m["role"], "content": m["text"]})
        with requests.post(f"{self.base}/v1/chat/completions", stream=True, timeout=(20, 900),
                           headers={"Authorization": f"Bearer {self.key}"},
                           json={"model": self.current["load"]["model_path"], "messages": messages, "stream": True}) as r:
            if not r.ok:
                try:
                    e = r.json()
                    e = e.get("error") or e.get("detail") or e
                    e = e.get("message") if isinstance(e, dict) else e
                except ValueError:
                    e = None
                raise RuntimeError(str(e or f"Unsloth error {r.status_code}")[:300])
            for line in r.iter_lines():
                if stopped():
                    raise Stopped()
                if not line.startswith(b"data:"):
                    continue
                data = line[5:].strip()
                if data == b"[DONE]":
                    break
                event = json.loads(data)
                if event.get("error"):
                    e = event["error"]
                    raise RuntimeError(str(e.get("message") if isinstance(e, dict) else e)[:300])
                for choice in event.get("choices") or []:
                    delta = choice.get("delta") or {}
                    emit("think", delta.get("reasoning_content") or "")
                    emit("say", delta.get("content") or "")

    def picture(self, job, prompt, live):
        w, h = [int(x) for x in job["size"].split("x")]
        body = {"prompt": prompt, "width": w, "height": h}
        if job.get("source"):
            body.update(init_image=data_url(job["source"]), workflow=self.current["edit"])
        made = threading.Event()

        def look():
            while not made.wait(min(RETRY_WAIT, 1)):
                try:
                    p = self.call("GET", "/api/inference/images/generate-progress", timeout=20, params={"preview": "true"})
                except Exception:
                    continue   # only for show: the picture itself doesn't depend on it
                if p.get("active") and not made.is_set():
                    live(p)
        watcher = threading.Thread(target=look, daemon=True)
        watcher.start()
        try:
            out = self.call("POST", "/api/inference/images/generate", timeout=1800, json=body)
        finally:
            made.set()
            watcher.join(25)
        return self.fetch(out["images"][0]["url"])

    def fetch(self, url):
        r = requests.get(urllib.parse.urljoin(self.base, url), timeout=300, headers={"Authorization": f"Bearer {self.key}"})
        if not r.ok:
            raise RuntimeError(f"Unsloth error {r.status_code}")
        return r.content

    def video(self, job, progress, stopped):
        body = {"prompt": job["prompt"], "num_frames": job["frames"], "fps": job["fps"]}
        if job.get("size"):
            body["width"], body["height"] = [int(x) for x in job["size"].split("x")]
        if job.get("source"):
            body["first_frame"] = data_url(job["source"])
        video_id = self.call("POST", "/api/inference/video/generate", timeout=600, json=body).get("video_id")
        while True:
            if stopped():
                self.call("POST", "/api/inference/video/generate/cancel")
                raise Stopped()
            p = self.call("GET", "/api/inference/video/generate-progress", params={"preview": "true"})
            if not video_id or p.get("video_id") in (None, video_id):
                if p.get("phase") == "completed" and p.get("video"):
                    return self.fetch(p["video"]["url"])
                if p.get("phase") == "failed":
                    raise RuntimeError(p.get("error") or "The video could not be made")
                progress(p)
            time.sleep(min(RETRY_WAIT, 2))


# ---------- work ----------

def ensure_model(unsloth, spec, ready):
    if unsloth.current and unsloth.current["id"] == spec["id"]:
        return
    with lock:
        status["model"] = {"id": spec["id"], "kind": spec["kind"], "state": "working", "detail": "Looking for the model in your Drive", "progress": None,
                           "phase": None, "since": time.time(), "took": {}, "source": None,
                           "previous": unsloth.current["id"] if unsloth.current else None}
        write_status()
    try:
        saved = None
        phase("get")
        if spec["id"] not in unsloth.here:
            saved = saved_model(spec)
            update(status["model"], source="drive" if saved else "web")
            if saved:
                os.makedirs(HUB, exist_ok=True)
                try:
                    restore_model(saved)
                except (NeedsSignIn, DriveFull):
                    raise
                except Exception:
                    saved = None
                    update(status["model"], source="web")
            if spec.get("files"):   # known files can arrive while Unsloth is still installing
                download(spec["files"], 0 if saved else spec.get("bytes", 0))
        phase("wait")
        if not ready.is_set():
            model_step("Waiting for Unsloth to finish installing")
        ready.wait()
        if status["install"]["state"] == "failed":
            raise RuntimeError(status["install"]["detail"])
        if unsloth.strange:
            unsloth.forget()
            unsloth.strange = False
        unsloth.load(spec)
        unsloth.current = spec
        phase(None)
        first = spec["id"] not in unsloth.here
        unsloth.here.add(spec["id"])
        update(status, here=sorted(unsloth.here))
        update(status["model"], state="done", detail="", progress=None)
        if first and not saved and spec.get("keep", True):
            unsloth.to_save.append(spec)
    except Exception as e:
        unsloth.current = None
        update(status["model"], state="failed", detail=str(e)[:300], progress=None)
        raise


def saver(unsloth):
    while True:
        if unsloth.to_save:
            spec = unsloth.to_save[0]
            with lock:
                status["save"] = {"id": spec["id"], "state": "working", "detail": "", "progress": None}
            save_model(spec)
            unsloth.to_save.pop(0)
        time.sleep(1)


def do_chat(unsloth, job, view, stopped):
    buffer, last = [], [time.time()]
    with open(f"{ROOT}/replies/{job['id']}.jsonl", "a", encoding="utf-8") as f:
        def flush():
            if buffer:
                f.write("".join(json.dumps({k: t}) + "\n" for k, t in buffer))
                f.flush()
                buffer.clear()
            last[0] = time.time()

        def emit(kind, text):
            if not text:
                return
            if buffer and buffer[-1][0] == kind:
                buffer[-1] = (kind, buffer[-1][1] + text)
            else:
                buffer.append((kind, text))
            if time.time() - last[0] > 0.2:
                flush()
        try:
            unsloth.chat(job, emit, stopped)
        finally:
            flush()


def do_images(unsloth, job, view, stopped):
    for i, prompt in enumerate(job["prompts"]):
        item = view["items"][i]
        if stopped():
            update(item, state="failed", error="Stopped")
            continue
        update(item, state="working")
        try:
            update(view, phase="encode", began=time.time(), since=time.time(), step=0, steps=0, left=None, preview=None)
            data = unsloth.picture(job, prompt, lambda p: show_live(view, p))
            update(view, phase="save", since=time.time())
            slug = re.sub(r"[^\w]+", "-", prompt.lower()).strip("-")[:50] or "image"
            file_id = save_result(f"{time.strftime('%Y-%m-%d %H%M%S')} {i + 1:02d} {slug}.png", data, "image/png", job["folder"], prompt)
            update(item, state="done", fileId=file_id)
        except Exception as e:
            update(item, state="failed", error=str(e)[:300] or "This image could not be made")
    if all(i["state"] == "failed" for i in view["items"]):
        raise Stopped() if stopped() else RuntimeError(view["items"][0]["error"])


def do_video(unsloth, job, view, stopped):
    words = {"queued": "Waiting", "encode": "Reading your prompt", "denoise": "Drawing the frames", "decode": "Finishing the picture", "export": "Saving the clip"}

    def live(p):
        update(view, detail=words.get(p.get("phase"), "Starting"), progress=round(p.get("fraction") or 0, 2))
        show_live(view, p)
    data = unsloth.video(job, live, stopped)
    update(view, detail="Saving to your Drive", progress=None, phase="save", since=time.time())
    slug = re.sub(r"[^\w]+", "-", job["prompt"].lower()).strip("-")[:50] or "video"
    meta = {"name": f"{time.strftime('%Y-%m-%d %H%M%S')} {slug}.mp4", "mimeType": "video/mp4",
            "parents": [job["folder"]], "description": job["prompt"][:1000]}
    update(view, fileId=send_file(meta, io.BytesIO(data), len(data), lambda x: update(view, progress=round(x, 2)), "video/mp4"))


def next_job(seen):
    for path in sorted(glob.glob(f"{ROOT}/jobs/*.json")):
        job_id = os.path.basename(path)[:-5]
        if job_id in seen:
            continue
        seen.add(job_id)
        with open(path) as f:
            job = json.load(f)
        job["id"] = job_id
        return job
    return None


def watch_link(unsloth):
    """Shows the website the link that server.py made."""
    named = None
    while True:
        time.sleep(min(RETRY_WAIT, 1))
        try:
            with open(f"{ROOT}/link.json") as f:
                link = json.load(f)
        except (OSError, ValueError):
            continue
        if link["state"] == "on":
            now = unsloth.current["id"] if unsloth.current and unsloth.current["kind"] == "chat" else None
            if not named or named[0] != now:
                named = (now, unsloth.model_name() if now else None)
            link["model"] = named[1]
        update(status, link=None if link["state"] == "off" else link)


def used_outside():
    """When the link was last used for work."""
    try:
        return os.path.getmtime(f"{ROOT}/used")
    except OSError:
        return 0


def sign_in_left():
    """Seconds until the Google sign-in stops working. After that this machine can't be turned off from here."""
    try:
        with open(f"{ROOT}/expires") as f:
            return float(f.read()) - time.time()
    except (OSError, ValueError):
        return 3600


def turn_off():
    """Deletes this machine. Keeps trying, because a machine left on uses up compute units."""
    update(status, stage="off")
    while True:
        try:
            r = requests.delete(f"{COLAB}/v1beta/{RUNTIME}", headers={"Authorization": f"Bearer {token()}"}, timeout=60)
            if r.status_code in (200, 204, 404):
                return
        except (requests.RequestException, OSError):
            pass
        time.sleep(RETRY_WAIT)


def main():
    for d in ("jobs", "stop", "replies"):
        os.makedirs(f"{ROOT}/{d}", exist_ok=True)
    for name in ("link.want", "link.json", "used", "changed"):   # left by an earlier run
        if os.path.exists(f"{ROOT}/{name}"):
            os.remove(f"{ROOT}/{name}")
    unsloth, ready, seen = Unsloth(), threading.Event(), set()
    unsloth.current, unsloth.here, unsloth.to_save, unsloth.strange = None, set(), [], False
    status.update(hw=hardware(), stage="ready", install={"state": "working", "detail": "Installing Unsloth", "since": time.time(), "took": None})
    write_status()

    def prepare():
        try:
            install()
            update(status["install"], detail="Starting Unsloth")
            unsloth.start()
            update(status["install"], state="done", detail="", took=round(time.time() - status["install"]["since"], 1))
        except Exception as e:
            update(status["install"], state="failed", detail=str(e)[:300])
        ready.set()

    for target, args in ((prepare, ()), (watch_hardware, ()), (saver, (unsloth,)), (watch_link, (unsloth,))):
        threading.Thread(target=target, args=args, daemon=True).start()

    work, idle_since, idle_limit = {"chat": do_chat, "image": do_images, "video": do_video}, time.time(), IDLE_OFF or 900
    while True:
        if os.path.exists(f"{ROOT}/changed"):
            os.remove(f"{ROOT}/changed")
            unsloth.current, unsloth.strange = None, True
            update(status, model=None)
        job = next_job(seen)
        if job:
            idle_limit = IDLE_OFF or min(max(int(job.get("idle", 15)), 5), 60) * 60
            view = {"id": job["id"], "kind": job["kind"], "state": "working", "detail": "", "progress": None, "error": None, "fileId": None}
            if job["kind"] == "image":
                view["items"] = [{"prompt": p, "state": "waiting", "fileId": None, "error": None} for p in job["prompts"]]
            if job["kind"] == "video":
                view.update(prompt=job["prompt"], model=job["model"]["id"], seconds=round(job["frames"] / job["fps"], 1))
            with lock:
                status["jobs"] = status["jobs"][-7:] + [view]
                status["offAt"] = None
                write_status()
            stopped = lambda: os.path.exists(f"{ROOT}/stop/{job['id']}")
            try:
                if stopped():
                    raise Stopped()
                ensure_model(unsloth, job["model"], ready)
                if job["kind"] in work:
                    update(view, phase="encode", began=time.time(), since=time.time())
                    work[job["kind"]](unsloth, job, view, stopped)
                    view["made"] = round(time.time() - view["began"], 1)
                update(view, state="done", detail="", progress=None, preview=None)
            except Stopped:
                update(view, state="stopped", detail="", progress=None, preview=None)
            except Exception as e:
                update(view, state="failed", error=str(e)[:300] or "Something went wrong", progress=None, preview=None)
            idle_since = time.time()
            continue
        if not ready.is_set() or unsloth.to_save:
            idle_since = time.time()
        idle_since = max(idle_since, used_outside())
        update(status, offAt=round(idle_since + idle_limit))
        idle, left = time.time() - idle_since, sign_in_left()
        # Turn off before the sign-in runs out: afterwards Google would refuse the request.
        if idle > idle_limit or (idle > 1 and (left < 45 or (left < 180 and idle > 120))):
            return turn_off()
        time.sleep(0.2)


if __name__ == "__main__":
    main()
