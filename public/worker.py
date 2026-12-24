"""Runs on the signed-in person's own Colab machine. Started by the website; needs no notebook.

Installs Unsloth, gets the model (their Drive if saved, else Hugging Face), makes each queued
image through Unsloth's local API, and saves the images and the model to their Google Drive.
Progress is written to status.json, which the website reads.
"""

import base64
import glob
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

ROOT = os.environ.get("TF_ROOT", "/content/tenframes")
GOOGLE = os.environ.get("TF_GOOGLE", "https://www.googleapis.com")
COLAB = os.environ.get("TF_COLAB", "https://colaboratory.googleapis.com")
STUDIO = os.environ.get("TF_STUDIO", "http://127.0.0.1:8899")
VERSION = "v0.1.941-beta"
COMMIT = "f2b2c7175cfbdd5534af955c32bc4834ddd3d5df"
REPO = os.environ.get("TF_REPO", "/content/unsloth")
HUB = os.environ.get("TF_HUB", "/root/.cache/huggingface/hub")
RUNTIME = os.environ.get("TF_RUNTIME", "runtimes/ten-frames")
IDLE_OFF = int(os.environ.get("TF_IDLE_OFF", "600"))
CHUNK = int(os.environ.get("TF_CHUNK", str(64 * 1024 * 1024)))
RETRY_WAIT = float(os.environ.get("TF_RETRY_WAIT", "5"))

IMAGE_FOLDER = "Ten Frames images"
MODEL_FILE = "ten-frames-model-qwen-image-2.1-fp8.tar"
REPOS = {
    "unsloth/Qwen-Image-2.1-FP8": [
        "Qwen-Image-2.1-INT8-ConvRot.safetensors",
        "Qwen-Image-2.1-text_encoder-INT8-ConvRot.safetensors",
    ],
    "unsloth/Qwen-Image-2.1": ["*.json", "*.txt", "*.jinja", "vae/*"],
}

lock = threading.RLock()
status = {
    "stage": "starting",
    "error": None,
    "steps": {k: {"state": "waiting", "detail": ""} for k in ("install", "model", "load")},
    "items": [],
    "folderId": None,
    "save": {"state": "waiting", "detail": ""},
    "updated": 0,
}


class NeedsSignIn(Exception):
    pass


class DriveFull(Exception):
    pass


def write_status():
    with lock:
        status["updated"] = time.time()
        tmp = f"{ROOT}/status.tmp"
        with open(tmp, "w") as f:
            json.dump(status, f)
        os.replace(tmp, f"{ROOT}/status.json")


def step(name, state, detail=""):
    with lock:
        target = status["save"] if name == "save" else status["steps"][name]
        target.update(state=state, detail=detail)
        write_status()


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


def folder_id():
    with lock:
        if not status["folderId"]:
            mime = "application/vnd.google-apps.folder"
            found = find(IMAGE_FOLDER, f" and mimeType = '{mime}'")
            status["folderId"] = found[0]["id"] if found else google(
                "POST", f"{GOOGLE}/drive/v3/files", json={"name": IMAGE_FOLDER, "mimeType": mime}).json()["id"]
        return status["folderId"]


def save_image(name, data):
    boundary = secrets.token_hex(12)
    meta = json.dumps({"name": name, "parents": [folder_id()]})
    body = (f"--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{meta}\r\n"
            f"--{boundary}\r\nContent-Type: image/png\r\n\r\n").encode() + data + f"\r\n--{boundary}--".encode()
    r = google("POST", f"{GOOGLE}/upload/drive/v3/files?uploadType=multipart&fields=id", data=body,
               headers={"Content-Type": f"multipart/related; boundary={boundary}"})
    return r.json()["id"]


# ---------- install and model ----------

def run_logged(cmd, log, **kw):
    with open(f"{ROOT}/{log}", "ab") as f:
        return subprocess.run(cmd, stdout=f, stderr=subprocess.STDOUT, **kw).returncode


def install():
    step("install", "working", "Installing Unsloth")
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
    step("install", "done")


def saved_model():
    for f in find(MODEL_FILE):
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
            step("model", "working", f"Copying the model from your Drive, {done * 100 // size}%")
    finally:
        tar.stdin.close()
        code = tar.wait()
    if code:
        raise RuntimeError("The saved model could not be unpacked")


def download_model():
    """Also completes a restored copy; files that are already here are not downloaded again."""
    code = ("import sys,json\nfrom huggingface_hub import snapshot_download\n"
            "for r,p in json.loads(sys.argv[1]).items(): snapshot_download(r, cache_dir=sys.argv[2], allow_patterns=p)")
    for attempt in range(3):
        if not run_logged([sys.executable, "-c", code, json.dumps(REPOS), HUB], "model.log"):
            return
        time.sleep(RETRY_WAIT)
    raise RuntimeError("The model could not be downloaded from Hugging Face")


def get_model():
    os.makedirs(HUB, exist_ok=True)
    step("model", "working", "Looking for the model in your Drive")
    saved = saved_model()
    if saved:
        try:
            restore_model(saved)
        except (NeedsSignIn, DriveFull):
            raise
        except Exception:
            saved = None
    if not saved:
        step("model", "working", "Downloading the model (about 18 GB, first time only)")
    download_model()
    with lock:
        status["save"].update(state="done" if saved else "waiting")
    step("model", "done")


def files_to_save():
    """The model folders plus the big files they link to, which Hugging Face keeps in a shared folder."""
    hub, paths, seen, size = os.path.realpath(HUB), set(), set(), 0
    for repo in REPOS:
        folder = "models--" + repo.replace("/", "--")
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


def save_model():
    archive = f"{ROOT}/model.tar"
    try:
        step("save", "working", "Preparing the model for your Drive")
        paths, size = files_to_save()
        quota = google("GET", f"{GOOGLE}/drive/v3/about", params={"fields": "storageQuota"}).json()["storageQuota"]
        if quota.get("limit") and int(quota["limit"]) - int(quota["usage"]) < size * 1.02:
            raise DriveFull(f"Your Drive needs {size / 1e9:.0f} GB free to keep the model")
        subprocess.run(["tar", "-cf", archive, "-C", HUB] + paths, check=True)
        total = os.path.getsize(archive)
        if total < size:
            raise RuntimeError("The model archive is incomplete")
        old = [f["id"] for f in find(MODEL_FILE)]
        session = google("POST", f"{GOOGLE}/upload/drive/v3/files?uploadType=resumable&fields=id",
                         json={"name": MODEL_FILE}, headers={"X-Upload-Content-Length": str(total)}).headers["Location"]
        done, file_id = 0, None
        with open(archive, "rb") as f:
            while file_id is None:
                f.seek(done)
                data = f.read(CHUNK)
                r = google("PUT", session, ok=(200, 201, 308), data=data, headers={
                    "Content-Range": f"bytes {done}-{done + len(data) - 1}/{total}"})
                if r.status_code == 308:
                    got = r.headers.get("Range")
                    done = int(got.rsplit("-", 1)[1]) + 1 if got else 0
                    step("save", "working", f"Saving the model to your Drive, {done * 100 // total}%")
                else:
                    file_id = r.json()["id"]
        check = google("GET", f"{GOOGLE}/drive/v3/files/{file_id}", params={"fields": "size"}).json()
        if int(check["size"]) != total:
            raise RuntimeError("The saved model is incomplete")
        google("PATCH", f"{GOOGLE}/drive/v3/files/{file_id}", json={"appProperties": {"complete": str(total)}})
        for stale in old:   # earlier unfinished copies this app made
            google("DELETE", f"{GOOGLE}/drive/v3/files/{stale}", ok=(200, 204, 404))
        step("save", "done")
    except (DriveFull, NeedsSignIn, RuntimeError) as e:
        step("save", "failed", str(e))
    except Exception:
        step("save", "failed", "The model could not be saved to your Drive")
    finally:
        if os.path.exists(archive):
            os.remove(archive)


# ---------- Unsloth ----------

SERVER = r'''
import os, sys, time
backend, port, key_file = sys.argv[1], int(sys.argv[2]), sys.argv[3]
sys.path.insert(0, backend)
import _platform_compat
from pathlib import Path
from utils.stale_packaging import drop_stale_packaging
drop_stale_packaging()
from run import run_server
app = run_server(host="127.0.0.1", port=port, frontend_path=Path(backend).parent / "frontend" / "dist",
                 silent=True, cloudflare=False, enable_tools=False)
bound = getattr(getattr(app, "state", None), "server_port", None) or port
from auth.storage import (DEFAULT_ADMIN_USERNAME, create_api_key, ensure_default_admin,
                          generate_bootstrap_password, get_bootstrap_password, requires_password_change, update_password)
ensure_default_admin()
if requires_password_change(DEFAULT_ADMIN_USERNAME):
    update_password(DEFAULT_ADMIN_USERNAME, get_bootstrap_password() or generate_bootstrap_password())
key, _ = create_api_key(DEFAULT_ADMIN_USERNAME, "ten-frames")
fd = os.open(key_file + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
os.write(fd, f"{bound} {key}".encode()); os.close(fd)
os.replace(key_file + ".tmp", key_file)
while True:
    time.sleep(60)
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
        return r.json()

    def load(self):
        choices = [
            {"model_path": "unsloth/Qwen-Image-2.1", "model_kind": "pipeline"},
            {"model_path": "unsloth/Qwen-Image-2.1-FP8", "model_kind": "single_file",
             "gguf_filename": "Qwen-Image-2.1-INT8-ConvRot.safetensors", "base_repo": "unsloth/Qwen-Image-2.1"},
        ]
        problem = None
        for body in choices:
            try:
                self.call("POST", "/api/inference/images/load", timeout=600, json=body)
                deadline = time.time() + 1200
                while time.time() < deadline:
                    p = self.call("GET", "/api/inference/images/load-progress")
                    if p.get("phase") == "ready":
                        return
                    if p.get("phase") == "error":
                        raise RuntimeError(p.get("error") or "The model did not load")
                    time.sleep(2)
                raise RuntimeError("The model took too long to load")
            except (RuntimeError, requests.RequestException) as e:
                problem = e
        raise RuntimeError(f"The model did not load: {problem}")

    def image(self, prompt, size):
        out = self.call("POST", "/v1/images/generations", timeout=900,
                        json={"prompt": prompt, "size": size, "response_format": "b64_json"})
        return base64.b64decode(out["data"][0]["b64_json"])


# ---------- main loop ----------

def new_jobs(seen):
    for path in sorted(glob.glob(f"{ROOT}/jobs/*.json")):
        job_id = os.path.basename(path)[:-5]
        if job_id in seen:
            continue
        seen.add(job_id)
        with open(path) as f:
            job = json.load(f)
        with lock:
            for i, prompt in enumerate(job["prompts"][:10]):
                status["items"].append({"job": job_id, "n": i + 1, "prompt": str(prompt)[:2000],
                                        "size": job["size"], "state": "waiting", "fileId": None, "error": None})
            write_status()


def make(unsloth, item):
    with lock:
        item["state"] = "working"
        write_status()
    started = time.time()
    try:
        try:
            data = unsloth.image(item["prompt"], item["size"])
        except (RuntimeError, requests.RequestException):
            time.sleep(RETRY_WAIT)
            data = unsloth.image(item["prompt"], item["size"])
        slug = re.sub(r"[^\w]+", "-", item["prompt"].lower()).strip("-")[:50] or "image"
        file_id = save_image(f"{time.strftime('%Y-%m-%d %H%M')} {item['n']:02d} {slug}.png", data)
        result = {"state": "done", "fileId": file_id, "seconds": round(time.time() - started)}
    except Exception as e:
        result = {"state": "failed", "error": str(e)[:300] or "This image could not be made"}
    with lock:
        item.update(result)
        write_status()


def turn_off():
    with lock:
        status["stage"] = "off"
        write_status()
    try:
        requests.delete(f"{COLAB}/v1beta/{RUNTIME}", headers={"Authorization": f"Bearer {token()}"}, timeout=60)
    except requests.RequestException:
        pass


def main():
    os.makedirs(f"{ROOT}/jobs", exist_ok=True)
    seen = set()
    new_jobs(seen)
    write_status()
    failures = []

    def guarded(name, fn):
        try:
            fn()
        except Exception as e:
            failures.append(str(e))
            step(name, "failed", str(e)[:300])

    status["stage"] = "preparing"
    threads = [threading.Thread(target=guarded, args=a) for a in (("install", install), ("model", get_model))]
    [t.start() for t in threads]
    [t.join() for t in threads]
    unsloth = Unsloth()
    if not failures:
        def start():
            step("load", "working", "Starting Unsloth and loading the model")
            unsloth.start()
            unsloth.load()
            step("load", "done")
        guarded("load", start)
    if failures:
        with lock:
            status.update(stage="failed", error=failures[0])
            write_status()
        time.sleep(IDLE_OFF)
        return turn_off()

    saver, idle_since = None, time.time()
    while True:
        new_jobs(seen)
        item = next((i for i in status["items"] if i["state"] == "waiting"), None)
        if item:
            status["stage"] = "making"
            make(unsloth, item)
            idle_since = time.time()
            if saver is None and status["save"]["state"] == "waiting":
                saver = threading.Thread(target=save_model, daemon=True)
                saver.start()
            continue
        if saver and saver.is_alive():
            idle_since = time.time()
        with lock:
            status.update(stage="ready", offAt=idle_since + IDLE_OFF)
            write_status()
        if time.time() - idle_since > IDLE_OFF:
            return turn_off()
        time.sleep(min(2, IDLE_OFF))


if __name__ == "__main__":
    main()
