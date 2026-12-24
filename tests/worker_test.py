"""Runs the real worker against stand-ins for Google Drive, Colab and Unsloth. Linux only (uses links)."""
import base64, http.server, json, os, re, shutil, subprocess, sys, threading, time, urllib.parse
W = "/tmp/w"; HERE = os.path.dirname(os.path.abspath(__file__))
files, sessions, log = {}, {}, []
flags = {"expire": False, "fail_put": True}
GOOD = {"tok-1"}
class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def out(self, code, body=b"", **h):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code); [self.send_header(k.replace("_", "-"), v) for k, v in h.items()]
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def go(self):
        n = int(self.headers.get("Content-Length") or 0); data = self.rfile.read(n)
        u = urllib.parse.urlparse(self.path); q = dict(urllib.parse.parse_qsl(u.query)); p = u.path; m = self.command
        tok = (self.headers.get("Authorization") or "")[7:]
        if p.startswith("/api/inference") or p.startswith("/v1/"):
            assert tok == "studio-key"
            if p.endswith("/load"): log.append(("load", json.loads(data)["model_path"])); return self.out(200, {})
            if p.endswith("/load-progress"): return self.out(200, {"phase": "ready"})
            pr = json.loads(data)["prompt"]; log.append(("gen", pr))
            if "BAD" in pr: return self.out(500, {"error": {"message": "refused prompt"}})
            if "EXPIRE" in pr: GOOD.clear()
            return self.out(200, {"data": [{"b64_json": base64.b64encode(b"PNG " + pr.encode()).decode()}]})
        if tok not in GOOD: return self.out(401, {"error": "expired"})
        if p.startswith("/v1beta/"): log.append(("off", m, p)); return self.out(200, {})
        if p == "/drive/v3/about": return self.out(200, {"storageQuota": {"limit": "999999999999", "usage": "5"}})
        if p == "/drive/v3/files" and m == "GET":
            name = re.search(r"name = '([^']+)'", q["q"]).group(1)
            return self.out(200, {"files": [{"id": i, "size": str(len(f["data"])), "appProperties": f["props"]} for i, f in files.items() if f["name"] == name]})
        def add(name, d=b""):
            i = f"id{len(files)+len(log)}"; files[i] = {"name": name, "data": d, "props": {}}; return i
        if p == "/drive/v3/files": return self.out(200, {"id": add(json.loads(data)["name"])})
        if p == "/upload/drive/v3/files" and q["uploadType"] == "multipart":
            name = json.loads(data.split(b"\r\n\r\n")[1].split(b"\r\n")[0])["name"]; return self.out(200, {"id": add(name, data.split(b"image/png\r\n\r\n")[1].rsplit(b"\r\n--", 1)[0])})
        if p == "/upload/drive/v3/files":
            sessions["s"] = [json.loads(data)["name"], b""]; return self.out(200, Location=f"http://127.0.0.1:{self.server.server_port}/session")
        if p == "/session":
            if flags["fail_put"]: flags["fail_put"] = False; return self.out(503, b"try again")
            a, b, t = map(int, re.match(r"bytes (\d+)-(\d+)/(\d+)", self.headers["Content-Range"]).groups()); s = sessions["s"]
            assert a == len(s[1]) and b - a + 1 == len(data); s[1] += data
            return self.out(200, {"id": add(*s)}) if len(s[1]) == t else self.out(308, Range=f"bytes=0-{b}")
        i = p.rsplit("/", 1)[1]
        if m == "PATCH": files[i]["props"] = json.loads(data)["appProperties"]; return self.out(200, {})
        if m == "DELETE": files.pop(i); return self.out(204)
        if q.get("alt") == "media":
            a, b = map(int, re.match(r"bytes=(\d+)-(\d+)", self.headers["Range"]).groups()); return self.out(206, files[i]["data"][a:b + 1])
        return self.out(200, {"size": str(len(files[i]["data"]))})
    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = go
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
base = f"http://127.0.0.1:{srv.server_port}"
BIG = os.urandom(9_000_000)
def run(name, prompts, limit=40):
    root = f"{W}/{name}"; os.makedirs(root + "/jobs"); os.makedirs(root + "/stub"); open(root + "/installed", "w").close()
    open(root + "/token", "w").write(next(iter(GOOD)))
    # stand-in for the Hugging Face download, using its shared-folder layout
    open(root + "/stub/huggingface_hub.py", "w").write(f'''
import os
def snapshot_download(repo, cache_dir, allow_patterns):
    d = f"{{cache_dir}}/models--{{repo.replace('/', '--')}}"
    if os.path.exists(d + "/snapshots/r/big"): return
    open("{root}/downloaded", "a").write(repo + "\\n")
    os.makedirs(d + "/snapshots/r", exist_ok=True); os.makedirs(cache_dir + "/blobs", exist_ok=True)
    key = repo[-3:]; open(cache_dir + "/blobs/" + key, "wb").write(open("{W}/big", "rb").read()); os.symlink("../../../blobs/" + key, d + "/snapshots/r/big")
''')
    json.dump({"prompts": prompts, "size": "1024x1024"}, open(root + "/jobs/a.json", "w"))
    env = {**os.environ, "TF_ROOT": root, "TF_GOOGLE": base, "TF_COLAB": base, "TF_STUDIO": base, "TF_STUDIO_KEY": "studio-key", "TF_HUB": root + "/hub",
           "TF_IDLE_OFF": "3", "TF_CHUNK": "4000000", "TF_RETRY_WAIT": "0.1", "PYTHONPATH": root + "/stub"}
    pr = subprocess.Popen([sys.executable, HERE + "/worker.py"], env=env); renewed = False; end = time.time() + limit
    while pr.poll() is None and time.time() < end:
        try: s = json.load(open(root + "/status.json"))
        except Exception: s = {}
        if s.get("needsSignIn") and not renewed: renewed = True; GOOD.add("tok-2"); open(root + "/token", "w").write("tok-2")
        time.sleep(.05)
    assert pr.poll() == 0, "worker did not finish"
    return json.load(open(root + "/status.json")), root, renewed
shutil.rmtree(W, ignore_errors=True); os.makedirs(W); open(W + "/big", "wb").write(BIG)
s, root, _ = run("first", ["a red \"fox\" 'quoted'\u00e9", "BAD one", "third"])
print("first run :", s["stage"], [(i["state"], i["error"]) for i in s["items"]], s["save"])
assert [i["state"] for i in s["items"]] == ["done", "failed", "done"] and s["save"]["state"] == "done" and s["stage"] == "off"
assert any(l[0] == "off" and l[1] == "DELETE" and l[2].endswith("runtimes/ten-frames") for l in log)
assert os.path.exists(root + "/downloaded") and not os.path.exists(root + "/model.tar")
s, root, renewed = run("second", ["EXPIRE me", "after"])
print("second run:", s["stage"], [i["state"] for i in s["items"]], "renewed sign-in:", renewed)
assert [i["state"] for i in s["items"]] == ["done", "done"] and renewed and not s.get("needsSignIn")
assert not os.path.exists(root + "/downloaded"), "downloaded again instead of using Drive"
assert open(root + "/hub/models--unsloth--Qwen-Image-2.1/snapshots/r/big", "rb").read() == BIG
assert "tok-" not in open(root + "/status.json").read()
print(sorted(f["name"] for f in files.values())); print("WORKER OK")
