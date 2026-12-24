"""Runs the studio worker against stand-ins for Google Drive, Colab and Unsloth. Linux only (uses links and /proc)."""
import base64, http.server, io, json, tarfile, os, re, shutil, subprocess, sys, threading, time, urllib.parse
W = "/tmp/sw"; HERE = os.path.dirname(os.path.abspath(__file__))
files, sessions, log, vid = {}, {}, [], {"n": 0, "polls": 0}
GOOD = {"tok-1"}; BIG = os.urandom(3_000_000)
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def out(self, code, body=b"", **h):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code); [self.send_header(k.replace("_", "-"), v) for k, v in h.items()]
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def studio(self, m, p, data):
        d = json.loads(data) if data else {}
        if p.endswith("/download-plan"): return self.out(200, {"entries": [{"repo_id": d["model_path"], "files": ["big"]}, {"repo_id": "u/enc", "files": ["big"]}], "total_bytes": len(BIG)})
        if p.endswith("load-progress"): return self.out(200, {"phase": "ready"})
        if p.endswith("/unload"): log.append(("unload", p)); return self.out(200, {})
        if p.endswith("/load"): log.append(("load", p, d)); return self.out(200, {"_deferred_error": {"status_code": 500, "detail": "late failure"}}) if "late" in d["model_path"] else self.out(500, {"detail": "no memory"}) if "broken" in d["model_path"] else self.out(200, {})
        if p == "/v1/chat/completions":
            log.append(("chat", d)); self.send_response(200); self.send_header("Connection", "close"); self.end_headers(); self.close_connection = True
            for c in [{"reasoning_content": "hmm"}] + [{"content": x} for x in ["Héllo ", "雪 ", "\"q\" \\ \n", "end"]] + [{"content": "."}] * (200 if "long" in json.dumps(d) else 0):
                try: self.wfile.write(b"data: " + json.dumps({"choices": [{"delta": c}]}).encode() + b"\n\n"); self.wfile.flush()
                except OSError: log.append(("hangup",)); return
                time.sleep(.03)
            self.wfile.write(b"data: [DONE]\n\n"); return
        if p.endswith("/images/generate"):
            log.append(("image", d)); time.sleep(1.5); return self.out(500, {"detail": "refused"}) if "BAD" in d["prompt"] else self.out(200, {"images": [{"url": "/api/inference/images/gallery/1/file"}]})
        if p.endswith("/video/generate"): log.append(("video", d)); vid.update(n=vid["n"] + 1, polls=0); return self.out(200, {"status": "started", "video_id": f"v{vid['n']}"})
        if p.endswith("/images/generate-progress"): return self.out(200, {"active": True, "phase": "denoise", "step": 2, "total_steps": 8, "eta_seconds": 3, "preview": "data:image/jpeg;base64,SU1H"})
        if p.endswith("/generate-progress"):
            vid["polls"] += 1
            if vid["polls"] == 1: return self.out(200, {"phase": "completed", "video_id": "v-old", "video": {"url": "/api/inference/video/gallery/old/file"}})
            return self.out(200, {"phase": "completed" if vid["polls"] > 3 else "denoise", "fraction": .5, "step": 4, "total_steps": 8, "eta_seconds": 12.4, "preview": "data:image/jpeg;base64,QUJD" if "preview=true" in self.path else None, "video_id": f"v{vid['n']}", "video": {"url": f"/api/inference/video/gallery/v{vid['n']}/file"} if vid["polls"] > 3 else None})
        if p.endswith("/file"): return self.out(200, b"FILE " + p.encode())
        self.out(404, {"detail": p})
    def go(self):
        data = self.rfile.read(int(self.headers.get("Content-Length") or 0)); u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path; m = self.command
        tok = (self.headers.get("Authorization") or "")[7:]
        if p.startswith(("/api/", "/v1/")): assert tok == "studio-key"; return self.studio(m, p, data)
        if tok not in GOOD: return self.out(401, {})
        if p.startswith("/v1beta/"): log.append(("off", m, p)); return self.out(200, {})
        if p == "/drive/v3/about": return self.out(200, {"storageQuota": {"limit": "2000000000" if "small" in GOOD else "999999999999", "usage": "5"}})
        def add(name, d=b"", **k): i = f"id{len(files)+len(log)}"; files[i] = {"name": name, "data": d, "props": {}, **k}; return i
        if p == "/drive/v3/files": name = re.search(r"name = '([^']+)'", q["q"]).group(1); return self.out(200, {"files": [{"id": i, "size": str(len(f["data"])), "appProperties": f["props"]} for i, f in files.items() if f["name"] == name]})
        if p == "/upload/drive/v3/files" and q["uploadType"] == "multipart":
            meta = json.loads(data.split(b"\r\n\r\n")[1].split(b"\r\n")[0]); return self.out(200, {"id": add(meta["name"], data.split(b"\r\n\r\n", 2)[2].rsplit(b"\r\n--", 1)[0], meta=meta)})
        if p == "/upload/drive/v3/files": k = str(len(sessions)); meta = json.loads(data); sessions[k] = [meta["name"], b"", meta]; return self.out(200, Location=f"{base}/session/{k}")
        if p.startswith("/session/"):
            a, b, t = map(int, re.match(r"bytes (\d+)-(\d+)/(\d+)", self.headers["Content-Range"]).groups()); s = sessions[p[9:]]; s[1] += data
            return self.out(200, {"id": add(s[0], s[1], meta=s[2])}) if len(s[1]) == t else self.out(308, Range=f"bytes=0-{b}")
        i = p.rsplit("/", 1)[1]
        if m == "PATCH": files[i]["props"] = json.loads(data)["appProperties"]; return self.out(200, {})
        if m == "DELETE": files.pop(i); return self.out(204)
        if q.get("alt") == "media":
            r = re.match(r"bytes=(\d+)-(\d+)", self.headers.get("Range") or "")
            return self.out(206, files[i]["data"][int(r[1]):int(r[2]) + 1]) if r else self.out(200, files[i]["data"], Content_Type="image/jpeg")
        return self.out(200, {"size": str(len(files[i]["data"]))})
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = go
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start(); base = f"http://127.0.0.1:{srv.server_port}"
files["photo"] = {"name": "p.jpg", "data": b"JPEG", "props": {}}
C = {"id": "c1", "kind": "chat", "repos": ["u/chat"], "files": {"u/chat": ["*"]}, "load": {"model_path": "u/chat", "gguf_variant": "Q4"}, "bytes": len(BIG), "keep": True}
I = {"id": "i1", "kind": "image", "repos": ["u/img"], "load": {"model_path": "u/img", "model_kind": "gguf"}, "edit": "reference", "keep": True}
V = {"id": "v1", "kind": "video", "repos": ["u/vid"], "load": {"model_path": "u/vid"}, "keep": False}
B = {"id": "b1", "kind": "image", "repos": ["u/broken"], "load": {"model_path": "u/broken"}, "keep": False}
def run(name, jobs, during=lambda r, s: None):
    root = f"{W}/{name}"; [os.makedirs(f"{root}/{d}") for d in ("jobs", "stub", "stop")]; open(root + "/installed", "w").close(); open(root + "/token", "w").write(sorted(GOOD or {"tok-0"})[-1])
    open(root + "/stub/huggingface_hub.py", "w").write(f'''
import os
def snapshot_download(repo, cache_dir, allow_patterns):
    d = f"{{cache_dir}}/models--{{repo.replace('/', '--')}}"
    if os.path.exists(d + "/snapshots/r/big"): return
    open("{root}/downloaded", "a").write(repo + "\\n"); os.makedirs(d + "/snapshots/r"); os.makedirs(cache_dir + "/blobs", exist_ok=True)
    k = repo[-3:]; open(cache_dir + "/blobs/" + k, "wb").write(open("{W}/big", "rb").read()); os.symlink("../../../blobs/" + k, d + "/snapshots/r/big")
''')
    for n, j in enumerate(jobs): json.dump(j, open(f"{root}/jobs/{n:02d}.json", "w"))
    env = {**os.environ, "TF_ROOT": root, "TF_GOOGLE": base, "TF_COLAB": base, "TF_STUDIO": base, "TF_STUDIO_KEY": "studio-key", "TF_HUB": root + "/hub", "TF_IDLE_OFF": os.environ.get("TF_TEST_LIMIT", "3"), "TF_CHUNK": "2000000", "TF_RETRY_WAIT": "0.1", "TF_RUNTIME": "runtimes/ten-frames-studio", "PYTHONPATH": root + "/stub"}
    pr = subprocess.Popen([sys.executable, HERE + "/worker.py"], env=env); end = time.time() + 45; snaps = []
    while pr.poll() is None and time.time() < end:
        try: s = json.load(open(root + "/status.json")); snaps.append(s); during(root, s)
        except (OSError, ValueError): pass
        time.sleep(.03)
    assert pr.poll() == 0, "did not finish"
    return json.load(open(root + "/status.json")), root, snaps
def reply(root, n): return [json.loads(l) for l in open(f"{root}/replies/{n:02d}.jsonl", encoding="utf-8")]
shutil.rmtree(W, ignore_errors=True); os.makedirs(W); open(W + "/big", "wb").write(BIG)
def stop_long(root, s):
    if len(s["jobs"]) == 6 and os.path.exists(root + "/replies/05.jsonl"): open(root + "/stop/05", "w").close()
s, root, snaps = run("one", [
    {"kind": "chat", "model": C, "system": "Be nice", "messages": [{"role": "user", "text": "hi", "images": ["photo"]}]},
    {"kind": "image", "model": I, "prompts": ["a fox é", "BAD one"], "size": "1024x1024", "folder": "FI"},
    {"kind": "image", "model": I, "prompts": ["make it red"], "size": "1024x768", "source": "photo", "folder": "FI"},
    {"kind": "video", "model": V, "prompt": "waves", "frames": 73, "fps": 24, "size": "1280x704", "source": "photo", "folder": "FV"},
    {"kind": "image", "model": B, "prompts": ["x"], "size": "1024x1024", "folder": "FI"},
    {"kind": "chat", "model": C, "messages": [{"role": "user", "text": "long"}]}], stop_long)
print([(j["kind"], j["state"], j["error"]) for j in s["jobs"]], s["save"])
assert [j["state"] for j in s["jobs"]] == ["done", "done", "done", "done", "failed", "stopped"]
r = reply(root, 0); assert "".join(e.get("say", "") for e in r) == "Héllo 雪 \"q\" \\ \nend" and "".join(e.get("think", "") for e in r) == "hmm"
c = next(l[1] for l in log if l[0] == "chat"); assert c["messages"][0] == {"role": "system", "content": "Be nice"} and c["messages"][1]["content"][0]["image_url"]["url"] == "data:image/jpeg;base64," + base64.b64encode(b"JPEG").decode()
assert ("hangup",) in log, "Stop must end the answer early"
im = [l[1] for l in log if l[0] == "image"]; assert "init_image" not in im[0] and im[-1]["workflow"] == "reference" and im[-1]["init_image"].startswith("data:image/jpeg") and (im[-1]["width"], im[-1]["height"]) == (1024, 768)
assert [i["state"] for i in s["jobs"][1]["items"]] == ["done", "failed"]
views = [j for q in snaps for j in q["jobs"]]; mv = next(j for j in views if j["kind"] == "video" and j.get("phase") == "denoise"); assert (mv["step"], mv["steps"], mv["left"], mv["preview"]) == (4, 8, 12, "data:image/jpeg;base64,QUJD") and mv["began"] <= mv["since"] <= mv["leftAt"], mv
assert any(j["kind"] == "image" and j.get("step") == 2 and j.get("preview") for j in views), "pictures show their steps too"; assert all(not j.get("preview") for j in s["jobs"]) and s["jobs"][3]["made"] > 0 and s["jobs"][3]["seconds"] == 3.0 and s["jobs"][3]["model"] == "v1"
v = next(l[1] for l in log if l[0] == "video"); assert v["num_frames"] == 73 and v["first_frame"].startswith("data:")
clip = files[s["jobs"][3]["fileId"]]; assert clip["data"].endswith(b"/v1/file") and clip["meta"]["parents"] == ["FV"], "must not pick up an older clip"
assert any(l[0] == "unload" and "/video/" not in l[1] and "/images/" not in l[1] for l in log) and any(l[0] == "unload" and "/images/" in l[1] for l in log)
assert s["save"]["state"] == "done"; saved = {f["name"]: f["data"] for f in files.values() if f["props"]}; assert set(saved) == {"ten-frames-model-c1.tar", "ten-frames-model-i1.tar"}
assert any("models--u--enc/snapshots" in n for n in tarfile.open(fileobj=io.BytesIO(saved["ten-frames-model-i1.tar"])).getnames()), "every part must be saved"
done = next(x["model"] for x in snaps if x["model"] and x["model"]["state"] == "done"); assert done["source"] == "web" and {"get", "load"} <= set(done["took"]), done
assert any(x["model"] and x["model"]["previous"] == "c1" and x["model"]["id"] == "i1" for x in snaps) and s["here"] == ["c1", "i1", "v1"]
assert s["install"]["took"] is not None and s["hw"]["ram"] > 0 and s["stage"] == "off" and ("off", "DELETE", "/v1beta/runtimes/ten-frames-studio") in log
def renew(root, s):
    if s.get("needsSignIn"): GOOD.add("tok-2"); open(root + "/token", "w").write("tok-2")
GOOD.clear()   # expired before the work begins
s, root, snaps = run("two", [{"kind": "load", "model": C}], renew)
assert s["jobs"][0]["state"] == "done" and s["save"] is None and not os.path.exists(root + "/downloaded"), "should come from Drive"
assert any(x["model"] and x["model"]["source"] == "drive" for x in snaps) and open(root + "/hub/models--u--chat/snapshots/r/big", "rb").read() == BIG
assert "tok-" not in open(root + "/status.json").read(); 
# Sign-in dies while idle: the machine must keep trying and turn off as soon as there is a new sign-in.
log.clear(); GOOD.clear(); GOOD.add("tok-3"); t = {}
def die(root, s):
    if s["jobs"] and s["jobs"][0]["state"] == "done" and not t: GOOD.clear(); t["dead"] = time.time()
    if s["stage"] == "off" and "off" not in t: t["off"] = time.time()
    if "off" in t and time.time() - t["off"] > 1 and not GOOD: assert not log or log[-1][0] != "off"; GOOD.add("tok-4"); open(root + "/token", "w").write("tok-4")
run("three", [{"kind": "load", "model": {**C, "keep": False}}], die); assert log[-1][0] == "off" and "off" in t
# Sign-in about to run out: turn off early, long before the 15 minute limit.
log.clear(); os.environ["TF_TEST_LIMIT"] = "600"; began = time.time()
def soon(root, s): open(root + "/expires", "w").write(str(time.time() + 30))
s = run("four", [{"kind": "load", "model": {**C, "id": "late", "load": {"model_path": "u/late"}, "keep": False}}], soon)[0]; assert s["jobs"][0]["error"] == "late failure"; assert log[-1][0] == "off" and time.time() - began < 20
# A nearly full Drive must not be filled up by a model.
os.environ.pop("TF_TEST_LIMIT"); GOOD.clear(); GOOD.add("small"); s = run("five", [{"kind": "load", "model": {**C, "id": "full"}}])[0]; assert s["save"]["state"] == "failed" and "GB free" in s["save"]["detail"] and s["jobs"][0]["state"] == "done"
# Work done through the person's own link keeps the machine on, and a model changed there is noticed.
GOOD.clear(); GOOD.add("tok-5"); log.clear(); t = {}
def outside(root, s):
    if s["jobs"] and s["jobs"][0]["state"] == "done" and "a" not in t: t["a"] = time.time(); json.dump({"state": "on", "url": "https://x", "user": "unsloth", "password": "p", "key": "k"}, open(root + "/link.json", "w"))
    if "a" in t and time.time() - t["a"] < 5: open(root + "/used", "w").close(); t["last"] = time.time()
    if "a" in t and time.time() - t["a"] > 4 and "c" not in t: t["c"] = 1; open(root + "/changed", "w").close(); json.dump({"kind": "load", "model": {**C, "keep": False}}, open(root + "/jobs/09.json", "w"))
s, root, snaps = run("six", [{"kind": "load", "model": {**C, "keep": False}}], outside)
assert time.time() - t["last"] >= 2.5 and any((x.get("link") or {}).get("url") == "https://x" for x in snaps); assert [j["state"] for j in s["jobs"]] == ["done", "done"] and any(l[0] == "unload" and "/video/" in l[1] for l in log), log
# The small program the website sends for every exchange.
prog = re.search(r"const PROGRAM = `\n(.*?)`\nlet", open(HERE + "/google.js", encoding="utf-8").read(), re.S).group(1).replace("\\\\", "\\"); R = W + "/prog"
def talk(**d):
    d = {"root": R, "runtime": "runtimes/x", **d}; out = subprocess.run([sys.executable, "-c", prog.replace("%DATA%", base64.b64encode(json.dumps(d).encode()).decode())], capture_output=True, text=True); assert out.returncode == 0, out.stderr; return json.loads(out.stdout)
os.makedirs(R + "/jobs"); open(R + "/jobs/old.json", "w").write("{}")
r = talk(worker="import time; time.sleep(25)", token="abc", left=100); assert r["status"]["alive"] and not os.listdir(R + "/jobs"), "old jobs must not run again"
assert oct(os.stat(R + "/token").st_mode)[-3:] == "600" and 90 < float(open(R + "/expires").read()) - time.time() <= 100
talk(put={"jobs/new.json": "é"}, worker="x"); assert os.listdir(R + "/jobs") == ["new.json"], "a running worker keeps its jobs"
open(R + "/replies/a.jsonl", "wb").write('{"say": "é"}\n{"sa'.encode()); r = talk(reply="a", offset=0); assert r["text"] == '{"say": "é"}\n' and r["offset"] == len(r["text"].encode()); assert talk(reply="a", offset=r["offset"])["text"] == ""
# What someone who comes in through the link can and can't do.
import asyncio
src = open(HERE + "/worker.py", encoding="utf-8").read(); src = src[src.index("WORK = re.compile"):src.index("app.middleware_stack = Outside")]; ns = {"re": re, "json": json, "root": W}; exec(src, ns)
def visit(method, path, body=b"", link=True, kind="http", ctype=b"application/json", split=False):
    got, seen = [], []; msgs = [{"type": "http.request", "body": body[:3], "more_body": True}, {"type": "http.request", "body": body[3:], "more_body": False}] if split else [{"type": "http.request", "body": body, "more_body": False}]
    async def receive(): return msgs.pop(0) if msgs else {"type": "http.disconnect"}
    async def send(m): got.append(m)
    async def inner(scope, receive, send):
        b = b""
        while kind == "http":
            m = await receive(); b += m.get("body", b"")
            if not m.get("more_body"): break
        seen.append(b); await send({"type": "http.response.start", "status": 200})
    asyncio.run(ns["Outside"](inner)({"type": kind, "method": method, "path": path, "headers": [(b"content-type", ctype)] + ([(b"cf-ray", b"1")] if link else [])}, receive, send))
    assert not seen or seen[0] == body, (path, seen); return bool(seen)
chat = b'{"messages": [{"role": "user", "content": "trust_remote_code"}]}'
for m, p, b in (("GET", "/", b""), ("GET", "/api/system", b""), ("POST", "/api/auth/login", b"{}"), ("POST", "/v1/chat/completions", chat), ("POST", "/v1/images/generations", b"{}"), ("POST", "/api/inference/load", b'{"model_path": "a", "trust_remote_code": false, "llama_extra_args": []}'), ("PUT", "/api/settings/client-preferences", b"{}"), ("POST", "/api/inference/video/generate", b"")): assert visit(m, p, b) and visit(m, p, b, split=True), p
assert visit("POST", "/v1/images/edits", b"\xff\x00", ctype=b"multipart/form-data; boundary=x")
for m, p in (("PUT", "/api/settings/llama-cpp-path"), ("PUT", "/api/settings/keyless-api-access"), ("PUT", "/api/settings/remote-access/allow"), ("POST", "/api/train/start"), ("POST", "/api/mcp/servers"), ("POST", "/mcp"), ("GET", "/mcp"), ("POST", "/api/skills/import"), ("POST", "/api/data-recipe/jobs"), ("POST", "/api/engines/install"), ("POST", "/api/export/run"), ("POST", "/api/chat/projects/1/git/pull"), ("POST", "/api/models/scan-folders"), ("POST", "/api/shutdown"), ("POST", "/v1/fine_tuning/jobs"), ("POST", "//api/train/start"), ("GET", "/api/browser/frame")): assert not visit(m, p, b"{}"), p; assert visit(m, p, b"{}", link=False), p
for b in (b'{"trust_remote_code": true}', b'{"\\u0074rust_remote_code": "yes"}', b'{"a": [{"approved_remote_code_fingerprint": "x"}]}', b'{"llama_extra_args": ["--log-file", "x"]}', b"{bad"): assert not visit("POST", "/api/inference/load", b), b; assert not visit("POST", "/api/inference/load", b, split=True)
assert not visit("GET", "/api/editor-preview/host/sessions/1/socket", kind="websocket")
assert "'me' in owners" in open(HERE + "/worker.py", encoding="utf-8").read()
print("STUDIO WORKER OK")
