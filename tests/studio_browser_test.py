"""Clicks through the studio in Chromium. Google, Drive and Colab are simulated."""
import base64, functools, http.server, json, os, re, sys, threading, time, tomllib, urllib.parse
from playwright.sync_api import sync_playwright, expect
HERE = os.path.dirname(os.path.abspath(__file__)); PUB = os.path.join(HERE, "..", "public"); SHOTS = sys.argv[1]; ONLY = sys.argv[2:]
csp = tomllib.load(open(os.path.join(HERE, "..", "netlify.toml"), "rb"))["headers"][0]["values"]
class S(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self): [self.send_header(k, v) for k, v in csp.items()]; super().end_headers()
    def do_POST(self): self.rfile.read(int(self.headers["Content-Length"])); self.send_response(200); self.end_headers(); self.wfile.write(b'{"state": "open", "pass": "open"}')   # /api/invite when links are not in use
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(S, directory=PUB)); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://localhost:{srv.server_port}/studio/"; PIC = open(os.path.join(HERE, "..", "..", "generated_images", "image_20261223_103415.png"), "rb").read()
GSI = "window.google={accounts:{oauth2:{initTokenClient:o=>({requestAccessToken(){setTimeout(()=>o.callback({access_token:'ya29.'+'a'.repeat(30),expires_in:3600}),20)}}),hasGrantedAllScopes:()=>true}}}"
CO = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"}
class Fake:
    def __init__(s, gpus=("T4", "L4"), tier="PRO", capacity=True, slow=0): s.gpus, s.tier, s.capacity, s.on, s.files, s.jobs, s.starts, s.stops, s.n, s.slow, s.off, s.flaky = gpus, tier, capacity, False, {}, [], [], 0, 0, slow, False, 0
    def google(s, route):
        r = route.request; u = urllib.parse.urlparse(r.url); p = u.path; q = dict(urllib.parse.parse_qsl(u.query)); m = r.method
        def j(o, c=200): route.fulfill(status=c, json=o, headers=CO)
        if m == "OPTIONS": return route.fulfill(status=200, headers=CO)
        if p.endswith("/runtimespecs"): return j({"runtimeSpecs": [{"key": {"variant": "VARIANT_CPU", "accelerator": "NONE", "shape": "SHAPE_STANDARD"}, "eligible": True}] + [{"key": {"variant": "VARIANT_GPU", "accelerator": a, "shape": "SHAPE_STANDARD"}, "eligible": a in s.gpus} for a in ("T4", "L4", "A100", "H100", "G4")]})
        if p.endswith("/subscription"): return j({"tier": "SUBSCRIPTION_TIER_" + s.tier})
        if "/operations/" in p: s.on = True; return j({"name": "operations/1", "done": True})
        if "/v1beta/runtimes" in p:
            if m == "POST":
                s.starts.append(json.loads(r.post_data)["runtimeSpec"]["accelerator"]); s.n = 0; s.off = False
                return j({"name": "operations/1", "done": False} if s.capacity else {"name": "operations/1", "done": True, "error": {"code": 9, "message": "x", "details": [{"reason": "ACCELERATOR_UNAVAILABLE"}]}})
            if m == "DELETE": s.on = False; s.stops += 1; return j({})
            return j({"name": "runtimes/ten-frames-studio", "runtimeSpec": {"accelerator": s.starts[-1]}}) if s.on else j({"error": {"code": 404}}, 404)
        if p.endswith("/about"): return j({"storageQuota": {"limit": "5000000000000", "usage": "900000000000"}})
        if p.startswith("/upload/"):
            body = r.post_data_buffer; parts = body.split(b"\r\n\r\n", 2); meta = json.loads(parts[1].split(b"\r\n")[0]); i = p.rsplit("/", 1)[1] if m == "PATCH" else f"f{len(s.files)}"
            s.files[i] = {**s.files.get(i, {}), **meta, "data": parts[2].rsplit(b"\r\n--", 1)[0], "mimeType": re.search(rb"Content-Type: (\S+)\r\n\r\n" + b"", parts[1] + b"\r\n\r\n").group(1).decode()}; return j({"id": i})
        if p == "/drive/v3/files" and m == "POST": i = f"f{len(s.files)}"; s.files[i] = {**json.loads(r.post_data), "data": b""}; return j({"id": i})
        if p == "/drive/v3/files":
            x = q["q"]; assert "'me' in owners" in x, x; name = re.search(r"name = '([^']+)'", x); par = re.search(r"'([^']+)' in parents", x)
            hit = [(i, f) for i, f in s.files.items() if not f.get("trashed") and (f["name"] == name[1] if name else par[1] in f.get("parents", []) if par else f["name"].startswith("ten-frames-model"))]
            return j({"files": [{"id": i, "name": f["name"], "mimeType": f.get("mimeType", ""), "size": str(f.get("size", len(f["data"]))), "description": f.get("description"), "appProperties": f.get("props")} for i, f in reversed(hit)]})
        i = p.rsplit("/", 1)[1]
        if m == "PATCH": s.files[i].update(json.loads(r.post_data)); return j({"id": i})
        return route.fulfill(body=s.files[i]["data"], content_type=s.files[i].get("mimeType") or "application/json", headers=CO)
    def run(s, route):
        code = json.loads(route.request.post_data)["code"]; compile(code, "sent", "exec"); d = json.loads(base64.b64decode(re.search(r'b64decode\("([^"]+)"', code).group(1)))
        assert "'" not in d["runtime"] and json.loads(route.request.post_data)["session"] == "runtimes/ten-frames-studio/sessions/ten-frames"
        if d.get("worker"): compile(d["worker"], "w", "exec"); s.jobs = []; s.stopped = set()
        for k, v in d.get("put", {}).items():
            if k == "link.want": s.link = None if v == "0" else {"state": "on", "url": "https://calm-fox.trycloudflare.com", "user": "unsloth", "password": "aa-bb-cc", "key": "sk-unsloth-secret", "model": "unsloth/Qwen3.5-9B-GGUF"}; continue
            if k[5:-5] in [x["id"] for x in s.jobs]: continue
            if k.startswith("jobs/"): s.jobs.append({**json.loads(v), "id": k[5:-5], "at": s.n})
            else: s.stopped.add(k[5:])
        if s.flaky and any(k.startswith("jobs/") for k in d.get("put", {})): s.flaky -= 1; return route.fulfill(status=504, body="<html>timeout</html>")
        s.n += 1; n = s.n - s.slow; views, model, text, off = [], None, "", d.get("offset", 0)
        for jb in s.jobs:
            ready = n > 4; fin = jb["fin"] = jb.get("fin") or (ready and s.n > jb["at"] + 3 and not getattr(s, "holding", False)); spec = jb["model"]
            model = {"id": spec["id"], "kind": spec["kind"], "state": "done" if ready else "working", "detail": "", "progress": .42 if n < 3 else None, "phase": None if ready else "get" if n < 3 else "load", "since": 1000, "took": {"get": 20, "load": 6} if ready else {}, "source": "web", "previous": s.jobs[-2]["model"]["id"] if len(s.jobs) > 1 and s.jobs[-2]["model"]["id"] != spec["id"] else None}
            v = {"id": jb["id"], "kind": jb["kind"], "state": "stopped" if jb["id"] in s.stopped else "done" if fin else "working", "detail": "Drawing the frames", "progress": .5, "error": None, "fileId": None}
            if jb["kind"] in ("image", "video") and ready and not fin and jb["id"] not in s.stopped: k = s.n - max(jb["at"], s.slow + 4); live = getattr(s, "live", None); v.update(live(k) if live else {"phase": "denoise", "step": k, "steps": 4, "left": None, "leftAt": 1000 + s.n * 5, "since": 1000 + s.n * 5, "began": 990 + s.n * 5}); v["model"] = jb["model"]["id"]; v["seconds"] = 5
            if jb["kind"] in ("image", "video") and fin: v.update(made=100.0, model=jb["model"]["id"], seconds=5)
            if jb["kind"] in ("image", "video") and fin:
                def add(prompt, mime): i = f"m{jb['id']}{len(s.files)}"; s.files[i] = {"name": prompt, "description": prompt, "parents": [jb["folder"]], "data": PIC, "mimeType": mime}; return i
                if "out" not in jb: jb["out"] = [None if x.startswith("BAD") else add(x, "image/png" if jb["kind"] == "image" else "video/mp4") for x in (jb.get("prompts") or [jb["prompt"]])]
            if jb["kind"] == "image": v["items"] = [{"prompt": x, "state": ("failed" if x.startswith("BAD") else "done") if fin else "working" if ready and i == 0 else "waiting", "fileId": jb["out"][i] if fin else None, "error": "refused" if x.startswith("BAD") else None} for i, x in enumerate(jb["prompts"])]
            if jb["kind"] == "video" and fin: v["fileId"] = jb["out"][0]
            views.append(v)
            if jb["id"] == d.get("reply") and ready:
                full = "".join(json.dumps(e) + "\n" for e in [{"think": "Let me think"}, {"say": "**Bold** and <img src=x onerror=alert(1)>\n\n- one\n- two\n\n```py\nprint('hi')  # " + "a long line of code " * 12 + "\n```\n"}, {"say": f"Turn {len(jb['messages'])}. Done é."}]); text = full[off:] if fin else full[off:].split("\n")[0] + "\n" if off == 0 else ""
        st = {"rev": s.n, "stage": "off" if s.off else "ready", "alive": True, "updated": time.time() if getattr(s, "live", None) else 1000 + s.n * 5, "install": {"state": "done" if n > 2 else "working", "detail": "", "since": 1000, "took": 33.0 if n > 2 else None}, "model": model, "link": getattr(s, "link", None), "save": {"id": "qwen3.5-9b", "state": "working", "detail": "", "progress": .3} if s.jobs and n == 6 else None, "jobs": views, "here": sorted({x["model"]["id"] for x in s.jobs}) if n > 4 else [], "offAt": None,
              "hw": {"gpu": "NVIDIA L4", "vram": 24.2, "vramUsed": 8.1, "ram": 56.8, "ramUsed": 6, "disk": 250, "diskFree": 180, "cpus": 12}}
        route.fulfill(json={"stdout": json.dumps({"status": st, "text": text, "offset": off + len(text.encode())}) + "\n"})
HUB_SEEN = []
with sync_playwright() as p:
    b = p.chromium.launch(); errors = []
    def hub(r):
        HUB_SEEN.append(r.request.url)
        if "search=" in r.request.url: return r.fulfill(json=[{"id": "OS-Software/Qwen4-Heretic-v3-GGUF", "pipeline_tag": "text-generation"}, {"id": "x/locked-GGUF", "gated": "manual"}], headers=CO)
        if "OS-Software" in r.request.url: return r.fulfill(json={"id": "OS-Software/Qwen4-Heretic-v3-GGUF", "pipeline_tag": "text-generation", "siblings": [{"rfilename": "h-UD-Q4_K_XL.gguf", "size": 5000000000}, {"rfilename": "v1/h-UD-Q4_K_XL.gguf", "size": 5000000000}]}, headers=CO)
        if r.request.url.split("?")[0].endswith("/models"): return r.fulfill(json=[{"id": "unsloth/Tiny-Coder-7B-GGUF"}, {"id": "unsloth/Huge-Coder-900B-GGUF"}, {"id": "unsloth/coder-embed-GGUF"}, {"id": "unsloth/coder-pics", "pipeline_tag": "text-to-image"}, {"id": "unsloth/FLUX.1-dev-GGUF", "pipeline_tag": "text-to-image"}, {"id": "unsloth/FLUX.1-Kontext-dev-GGUF", "pipeline_tag": "image-to-image"}, {"id": "unsloth/FLUX.9-new-GGUF", "pipeline_tag": "text-to-image"}], headers=CO)
        if "FLUX" in r.request.url: return r.fulfill(json={"id": "unsloth/" + r.request.url.split("/")[-1].split("?")[0], "siblings": [{"rfilename": f"f-{v}.gguf", "size": int(s * 1e9)} for v, s in (("Q8_0", 12.7), ("Q4_K_M", 6.9), ("Q2_K", 4))]}, headers=CO)
        big = "Huge" in r.request.url; k = 100 if big else 1
        r.fulfill(json={"id": "unsloth/" + ("Huge-Coder-900B" if big else "Tiny-Coder-7B") + "-GGUF", "gguf": {"chat_template": "x", "architecture": "qwen3"}, "cardData": {"license": "apache-2.0"}, "siblings": [{"rfilename": f"x-{v}.gguf", "size": int(s * k * 1e9)} for v, s in (("Q8_0", 9), ("UD-Q4_K_XL", 5), ("Q2_K", 3))]}, headers=CO)
    def page(f, w=1440, h=900, fast=True, before=None):
        c = b.new_context(viewport={"width": w, "height": h}); g = c.new_page(); g.set_default_timeout(8000); expect.set_options(timeout=8000)
        if fast: g.add_init_script("const st=window.setTimeout;window.setTimeout=(f,t,...a)=>st(f,t>=1000?150:t,...a)")
        g.on("pageerror", lambda e: errors.append(str(e))); g.on("console", lambda m: errors.append(m.text) if m.type == "error" and not re.search("404|410|504", m.text) else None)
        c.route("https://accounts.google.com/**", lambda r: r.fulfill(body=GSI, content_type="text/javascript")); c.route("https://colaboratory.googleapis.com/**", f.google); c.route("https://www.googleapis.com/**", f.google); c.route("**/api/run", f.run); c.route("**/api/invite", getattr(f, "invite", lambda r: r.fulfill(json={"state": "open", "pass": "open"}))); c.route("https://huggingface.co/**", hub)
        g.goto(URL); before and g.locator("#welcome .themepick select").select_option(before); g.locator("#signIn").click(); expect(g.locator("#app")).to_be_visible(); return g
    def shot(g, n): assert not re.search(r"\b(false|undefined|NaN|null)\b", g.locator("#app").inner_text()), n; assert g.evaluate("[...document.querySelectorAll('.model')].every(e=>e.scrollHeight<=e.clientHeight+1)"), n + " squashed"; g.wait_for_timeout(150); g.screenshot(path=f"{SHOTS}/s-{n}.png")
    nav = lambda g, n: g.locator("#nav").get_by_role("button", name=n).click()
    msg = lambda g: g.locator("#say")
    def t_chat():
        f = Fake(slow=4); f.flaky = 2; g = page(f); expect(g.locator("#models .model")).to_have_count(10); expect(g.get_by_role("button", name=re.compile("gpt-oss 120B"))).to_be_disabled(); expect(g.get_by_role("button", name=re.compile("Qwen3.8 27B"))).to_be_enabled()
        shot(g, "1-chat"); assert not f.starts
        g.locator("#page input[type=file]").set_input_files({"name": "cat.png", "mimeType": "image/png", "buffer": PIC}); expect(g.locator(".pins img")).to_be_visible()
        msg(g).fill("What is \"this\"? é"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator("#track")).to_be_visible(); expect(g.locator("#track li")).to_have_count(5); expect(g.locator("#top")).to_contain_text(re.compile("Getting your .* ready")); assert " is on" not in g.locator("#top").inner_text(); g.wait_for_timeout(500); expect(g.locator("#notice")).to_be_hidden(); expect(g.get_by_role("button", name="Stop")).to_be_visible(); msg(g).fill("too early"); msg(g).press("Enter"); assert g.locator(".msg.user").count() == 1; msg(g).fill(""); shot(g, "2-starting")
        a = g.locator(".msg").last; expect(a).to_contain_text("Turn 1. Done é."); assert g.evaluate("(()=>{const c=document.querySelector('.msg .code').getBoundingClientRect(),m=document.querySelector('.composer').getBoundingClientRect(),p=document.querySelector('.msg pre');return c.right<=m.right+1&&p.scrollWidth>p.clientWidth})()"), "long code stays in its box"; g.screenshot(path=f"{SHOTS}/s-37-code.png"); assert g.locator(".msg img[src=x]").count() == 0; expect(a.locator("li")).to_have_count(2); expect(a.locator("strong")).to_have_text("Bold"); expect(g.locator("#track")).to_be_hidden(); expect(g.locator("#top")).to_contain_text("GPU is on"); assert len(f.jobs) == 1; shot(g, "3-answer")
        assert f.starts == ["T4"] or f.starts == ["L4"], f.starts; jb = f.jobs[0]; assert jb["idle"] == 15 and jb["messages"][0]["images"] and jb["messages"][0]["text"] == "What is \"this\"? é"
        msg(g).fill("Second"); msg(g).press("Enter"); expect(g.locator(".msg").last).to_contain_text("Turn 3."); assert len(f.starts) == 1
        g.get_by_role("button", name=re.compile("Gemma 4 12B")).click(); g.wait_for_timeout(1700)
        f.off = True; before = f.stops; expect(g.locator("#notice")).to_contain_text("turned itself off after 15 minutes"); expect(g.locator("#top")).to_contain_text("Machine is off"); assert f.stops == before + 1 and not f.on
        saved = json.loads(next(x["data"] for x in f.files.values() if x["name"] == "ten-frames-settings.json")); assert saved["machine"] == f.starts[0] and saved["models"]["chat"] == "gemma-4-12b" and saved["times"]["install"] == 33, saved
        msg(g).fill("Third"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator(".msg").last).to_contain_text("Turn 5."); assert len(f.starts) == 2
        # a returning person: same setup offered, old chat opens
        g.wait_for_timeout(400); g.locator("#top").get_by_role("button", name="Turn off").click(); expect(g.locator("#top")).to_contain_text("Machine is off"); g2 = page(f); expect(g2.get_by_role("button", name=re.compile("Continue with (T4|L4) GPU and Gemma 4 12B"))).to_be_visible(); g2.locator("#chats button").first.click(); expect(g2.locator(".msg")).to_have_count(6); shot(g2, "4-back"); assert f.on is False and len(f.starts) == 2
    def t_search():
        f = Fake(); g = page(f); box = g.locator("#find"); box.press_sequentially("coder", delay=30); expect(g.locator("#models .found")).to_have_count(2); expect(g.locator(".finder")).to_contain_text("2 found"); assert g.evaluate("document.activeElement.id") == "find"
        tiny = g.locator(".found").nth(0); expect(tiny).to_contain_text("UD-Q4_K_XL"); expect(tiny).to_contain_text("Not tested here"); expect(g.locator(".found").nth(1).locator("button.model")).to_be_disabled(); shot(g, "14-search")
        tiny.locator("select").select_option("Q2_K"); expect(tiny.locator(".model")).to_contain_text("3 GB"); tiny.locator("select").select_option("UD-Q4_K_XL"); tiny.locator("button.model").click()
        box.fill(""); expect(g.locator("#models .model")).to_have_count(11); expect(g.locator(".found .model")).to_have_attribute("aria-pressed", "true")
        msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator(".msg").last).to_contain_text("Turn 1."); m = f.jobs[0]["model"]; assert m["load"] == {"model_path": "unsloth/Tiny-Coder-7B-GGUF", "gguf_variant": "UD-Q4_K_XL"} and m["files"] == {"unsloth/Tiny-Coder-7B-GGUF": ["x-UD-Q4_K_XL.gguf"]} and m["bytes"] == 5e9, m
        g.locator("#top").get_by_role("button", name="Turn off").click(); expect(g.locator("#top")).to_contain_text("Machine is off"); g.wait_for_timeout(600)
        g2 = page(f); expect(g2.get_by_role("button", name=re.compile("Continue with .* Tiny Coder 7B"))).to_be_visible(); g2.get_by_role("button", name="Remove Tiny Coder 7B").click(); expect(g2.locator("#models .model")).to_have_count(10)
    def t_findimage():
        f = Fake(); g = page(f); g.fill("#find", "coder"); expect(g.locator("#models .found")).to_have_count(2)
        g.get_by_role("button", name="Images", exact=True).click(); expect(g.locator("#find")).to_have_value(""); expect(g.locator("#models .found")).to_have_count(0); expect(g.locator(".finder")).to_contain_text("Search all Unsloth image models"); n = g.locator("#models .model").count()
        g.locator("#find").press_sequentially("flux", delay=30); expect(g.locator("#models .found")).to_have_count(1); expect(g.locator("#models")).to_contain_text("FLUX.9-new-GGUF can't be used here yet"); assert not [u for u in HUB_SEEN if "FLUX.9" in u]
        dev = g.locator(".found").first; expect(dev).to_contain_text("FLUX.1 dev"); expect(dev).to_contain_text("Q4_K_M"); expect(dev).to_contain_text("Non-commercial use only"); shot(g, "15-search-image")
        g.fill("#find", "kontext"); expect(g.locator(".finder")).to_contain_text("can't make new pictures"); g.get_by_text("Edit a picture", exact=True).first.click(); expect(g.locator("#find")).to_have_value("kontext"); expect(g.locator(".found").first).to_contain_text("Edits pictures"); g.get_by_text("Make new", exact=True).click()
        g.fill("#find", "dev"); expect(dev).to_contain_text("FLUX.1 dev"); dev.locator("button.model").click(); g.fill("#find", ""); expect(g.locator("#models .model")).to_have_count(n + 1)
        g.locator("#say").fill("a red kite"); g.get_by_role("button", name="Start machine and make images").click(); expect(g.locator("#results img").first).to_be_visible(timeout=20000); m = f.jobs[0]["model"]; assert m["load"] == {"model_path": "unsloth/FLUX.1-dev-GGUF", "gguf_filename": "f-Q4_K_M.gguf", "model_kind": "gguf"} and "files" not in m and m["kind"] == "image", m
        g.get_by_role("button", name="Chat", exact=True).click(); expect(g.locator("#models .model")).to_have_count(10)
        g.locator("#top").get_by_role("button", name="Turn off").click(); expect(g.locator("#top")).to_contain_text("Machine is off"); g.wait_for_timeout(600)
        g2 = page(f); g2.get_by_role("button", name="Images", exact=True).click(); g2.get_by_role("button", name="Remove FLUX.1 dev").click(); expect(g2.locator("#models .model")).to_have_count(n)
    def t_settings():
        f = Fake(); g = page(f); g.fill("#find", '/Qwen4-Heretic-v3-GGUF"'); expect(g.locator(".finder")).to_contain_text("Tick the box"); assert not [u for u in HUB_SEEN if "search=" in u]
        g.locator("#wide").check(); expect(g.locator(".found").first).to_contain_text("By OS-Software"); expect(g.locator(".finder")).to_contain_text("1 found"); shot(g, "16-search-wide"); g.locator("#wide").uncheck(); g.fill("#find", "")
        g.get_by_role("button", name="Settings", exact=True).click(); expect(g.locator("#page")).to_contain_text("Start your machine first"); expect(g.locator("#page pre")).to_contain_text("YOUR-API-KEY"); expect(g.locator("#models")).to_be_hidden()
        g.get_by_role("button", name="Chat", exact=True).click(); msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator(".msg").last).to_contain_text("Turn 1.")
        g.get_by_role("button", name="Settings", exact=True).click(); g.get_by_role("button", name="Make my link").click(); expect(g.get_by_role("link", name="Open Unsloth")).to_have_attribute("href", "https://calm-fox.trycloudflare.com")
        pg = g.locator("#page"); expect(pg).not_to_contain_text("aa-bb-cc"); expect(pg).not_to_contain_text("sk-unsloth-secret"); expect(pg.locator("pre")).to_contain_text("unsloth/Qwen3.5-9B-GGUF"); shot(g, "17-settings")
        g.get_by_role("button", name="Show password").click(); expect(pg).to_contain_text("aa-bb-cc"); g.get_by_role("button", name="Show api key").click(); expect(pg.locator("pre")).to_contain_text("sk-unsloth-secret"); g.get_by_text("Windows PowerShell").click(); expect(pg.locator("pre")).to_contain_text("Invoke-RestMethod")
        assert not [1 for x in f.files.values() if b"secret" in x["data"] or b"aa-bb" in x["data"]], "the key must not be saved to Drive"
        g.get_by_role("button", name="Close link").click(); expect(g.get_by_role("button", name="Make my link")).to_be_enabled(); expect(pg).not_to_contain_text("calm-fox")
        n = page(Fake(), 390, 844); n.get_by_role("button", name="Settings", exact=True).click(); expect(n.locator("#page")).to_contain_text("Use it from your own code"); shot(n, "18-settings-phone"); assert n.evaluate("document.documentElement.scrollWidth <= innerWidth")
    def t_loaded():
        f = Fake(gpus=("T4", "L4")); real = f.google; slow = []
        def google(r):   # the first save of the settings takes a long time
            if "/upload/" in r.request.url and b"ten-frames-settings" in (r.request.post_data_buffer or b"") and r.request.method == "POST" and not slow: slow.append(1); time.sleep(1.2)
            return real(r)
        f.google = google; g = page(f); expect(g.locator(".inuse")).to_have_count(0); msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator("#track")).to_be_visible(); expect(g.locator(".inuse")).to_have_count(0)
        expect(g.locator("#top .inuse")).to_have_text("Model loaded: Qwen3.5 9B", timeout=20000); nav(g, "Images"); expect(g.locator("#top .inuse")).to_contain_text("Qwen3.5 9B"); g.locator("#bar .themepick select").select_option("forest"); g.wait_for_timeout(1200); shot(g, "33-loaded")
        for th in ("santa", "jester"): g.locator("#bar .themepick select").select_option(th); g.wait_for_timeout(300)
        g.wait_for_timeout(1500); assert sum(x["name"] == "ten-frames-settings.json" for x in f.files.values()) == 1, "only one settings file"
        one = next(x for x in f.files.values() if x["name"] == "ten-frames-settings.json"); f.files["old"] = dict(one); g2 = page(f); expect(g2.locator("#chats li")).to_have_count(1); expect(g2.locator("#chats")).not_to_contain_text("settings")
        n = page(Fake(gpus=("T4",)), 360, 780); n.locator("#say").fill("hi"); n.get_by_role("button", name="Start machine and send").click(); expect(n.locator("#top .inuse")).to_be_visible(timeout=20000); assert n.evaluate("document.documentElement.scrollWidth <= innerWidth")
    def t_invite():
        CODE = "7-abcdefghijklmnop"; seen = []
        def gate(r):
            q = r.request; code = json.loads(q.post_data)["code"]; signed = "authorization" in q.headers; seen.append((code, signed)); no = lambda s, m: r.fulfill(status=403, json={"code": "INVITE", "state": s, "message": m})
            return no("none", "by invitation") if not code else no("taken", "another Google account") if signed and code.startswith("8") else r.fulfill(json={"state": "ok", "pass": "PASS" if signed else None})
        def ctx(path):
            f = Fake(gpus=("T4",)); f.runs = []; c = b.new_context(viewport={"width": 1280, "height": 860}, permissions=["clipboard-read", "clipboard-write"]); g = c.new_page(); g.set_default_timeout(8000); g.on("pageerror", lambda e: errors.append(str(e)))
            c.route("https://accounts.google.com/**", lambda r: r.fulfill(body=GSI, content_type="text/javascript")); c.route("https://colaboratory.googleapis.com/**", f.google); c.route("https://www.googleapis.com/**", f.google); c.route("https://huggingface.co/**", hub); c.route("**/api/invite", gate)
            c.route("**/api/run", lambda r: (f.runs.append(r.request.headers.get("x-pass")), f.run(r))); g.goto(URL + path); return f, g
        f, g = ctx(""); expect(g.locator("#signNote")).to_contain_text("by invitation"); expect(g.locator("#signIn")).to_be_hidden(); g.screenshot(path=f"{SHOTS}/s-34-no-invite.png")
        f, g = ctx("#" + CODE); assert g.url == URL, g.url; expect(g.locator("#signIn")).to_be_visible(); g.reload(); g.locator("#signIn").click(); expect(g.locator("#app")).to_be_visible(); assert (CODE, True) in seen
        msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator("#track")).to_be_visible(); expect(g.locator("#top .inuse")).to_be_visible(timeout=30000); assert f.runs and set(f.runs) == {"PASS"}, f.runs
        f, g = ctx("#8-abcdefghijklmnop"); g.locator("#signIn").click(); expect(g.locator("#signNote")).to_contain_text("another Google account"); expect(g.locator("#app")).to_be_hidden(); assert not f.runs
        # the owner's page
        rows = [{"n": i, "code": f"{i}-abcdefghijklmnop", "name": "", "given": None, "off": False, "used": None} for i in range(1, 101)]; rows[0].update(name="Me", given="2026-12-24", used="2026-12-24")
        def owner(r):
            if r.request.headers.get("authorization") != "Bearer right-key-right-key-right": return r.fulfill(status=401, json={"message": "That key is not right."})
            d = json.loads(r.request.post_data); x = rows[d["n"] - 1] if "n" in d else {}
            if d.get("given"): x["given"] = "2026-12-25"
            if "off" in d: x["off"] = d["off"]
            if "name" in d: x["name"] = d["name"]
            if d.get("free"): x.update(name="", given=None, used=None)
            r.fulfill(json={"links": rows})
        g.context.route("**/api/owner", owner); g.goto(URL.replace("studio/", "owner.html")); g.fill("#key", "wrong-key-wrong-key-wrong"); g.get_by_role("button", name="Open").click(); expect(g.locator("#note")).to_contain_text("not right")
        g.fill("#key", "right-key-right-key-right"); g.get_by_role("button", name="Open").click(); expect(g.locator("#rows tr")).to_have_count(100); g.fill("#who", "Priya <b>"); g.get_by_role("button", name="Copy a link for them").click(); expect(g.locator("#note")).to_contain_text("Copied link 2")
        assert g.evaluate("navigator.clipboard.readText()") == URL + "#2-abcdefghijklmnop"; two = g.locator("#rows tr").nth(1); expect(two).to_contain_text("Priya <b>"); two.get_by_role("button", name="Turn off").click(); expect(two).to_contain_text("Turned off"); g.screenshot(path=f"{SHOTS}/s-35-owner.png")
        one = g.locator("#rows tr").first; one.get_by_role("button", name="Free up").click(); expect(one).to_contain_text("In use"); one.get_by_role("button", name="Yes, free it").click(); expect(one).to_contain_text("Free")
        g.set_viewport_size({"width": 360, "height": 780}); assert g.evaluate("document.documentElement.scrollWidth <= innerWidth"); g.screenshot(path=f"{SHOTS}/s-36-owner-phone.png")
    def t_corner():
        # before anyone signs in: the home page, then the sign-in page, then the Studio
        f = Fake(); c = b.new_context(viewport={"width": 1440, "height": 900}); c.route("https://accounts.google.com/**", lambda r: r.fulfill(body=GSI, content_type="text/javascript")); h = c.new_page(); h.on("pageerror", lambda e: errors.append(str(e))); h.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        now = lambda: h.evaluate("document.documentElement.dataset.theme")
        h.goto(URL.replace("studio/", "")); s = h.get_by_label("Theme"); expect(s).to_have_value("classic"); assert now() == "classic"; box = s.bounding_box(); assert box["x"] > 1100 and box["y"] < 60, box
        for th in ("santa", "forest", "jester"): s.select_option(th); assert now() == th; h.wait_for_timeout(300); h.screenshot(path=f"{SHOTS}/s-29-home-{th}.png")
        h.goto(URL); assert now() == "jester"; expect(h.locator("#welcome .themepick select")).to_have_value("jester"); h.wait_for_timeout(300); h.screenshot(path=f"{SHOTS}/s-30-signin.png"); h.locator("#welcome .themepick select").select_option("forest"); h.reload(); assert now() == "forest"
        for u in ("", "studio/"):
            m = b.new_page(viewport={"width": 360, "height": 780}); m.goto(URL.replace("studio/", u)); assert m.evaluate("document.documentElement.scrollWidth <= innerWidth"); q = m.locator(".themepick.corner").bounding_box(); nm = m.locator(".name").first.evaluate("e => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().top }"); assert nm >= q["y"] + q["height"] and q["x"] > 100, (nm, q); m.screenshot(path=f"{SHOTS}/s-31-phone{'-studio' if u else ''}.png")
        # chosen before signing in: goes to the Drive. Another browser without a choice gets it from there
        g = page(f, before="forest"); assert g.evaluate("document.documentElement.dataset.theme") == "forest"; g.wait_for_timeout(1800); shot(g, "32-corner"); g2 = page(f); assert g2.evaluate("document.documentElement.dataset.theme") == "forest"
        sel = g.locator("#bar .themepick select"); sel.evaluate("e => { window.selWas = e }"); g.wait_for_timeout(5500); assert sel.evaluate("e => e === window.selWas"), "an open list must not be closed by updates"
    def t_making():
        f = Fake(gpus=("T4", "L4", "A100")); g = page(f); f.holding = True; t0 = time.time()
        jpg = "data:image/jpeg;base64," + base64.b64encode(PIC).decode(); now = time.time; start = {}; since = lambda ago: start.setdefault(ago, time.time() - ago)
        f.live = lambda k: {"phase": "denoise", "step": 0, "steps": 30, "left": None, "leftAt": now(), "since": now(), "began": since(65), "preview": None}
        nav(g, "Video"); msg(g).fill("two people dancing"); g.get_by_role("button", name="Start machine and make video").click()
        li = g.locator("#results li.working"); expect(li).to_contain_text("Drawing, step 1 of 30", timeout=30000); expect(li).to_contain_text("two people dancing"); expect(li.locator(".wait")).to_have_text("Working out the time left"); expect(li.locator(".line")).to_have_class(re.compile("busy")); expect(g.locator("#track")).to_be_hidden()
        expect(li).to_have_count(1); w = li.locator(".now").inner_text(); g.wait_for_timeout(2300); assert li.locator(".now").inner_text() != w, "the clock must tick between updates"; expect(li).to_be_in_viewport(); shot(g, "25-making-first"); g.evaluate("window.tileWas = document.querySelector('#results li.working')")
        f.live = lambda k: {"phase": "denoise", "step": 12, "steps": 30, "left": 480, "leftAt": since(1), "since": since(200), "began": since(320), "preview": jpg}
        expect(li).to_contain_text("Drawing, step 13 of 30", timeout=9000); expect(li.locator(".wait")).to_have_text("About 8 min left"); expect(li.locator(".sofar")).to_be_visible(); assert li.locator(".line i").evaluate("e => e.style.width") == "40%" and g.evaluate("tileWas === document.querySelector('#results li.working')"); expect(g.locator("#track")).to_be_hidden(); g.wait_for_timeout(900); shot(g, "26-making-steps")
        f.live = lambda k: {"phase": "save", "step": 30, "steps": 30, "left": None, "leftAt": now(), "since": now(), "began": since(320)}
        expect(li).to_contain_text("Saving to your Drive", timeout=9000); expect(li.locator(".wait")).to_have_text("Almost done"); f.holding = False; expect(g.locator("#results")).to_contain_text("Play: two people", timeout=12000); expect(g.locator("#track")).to_be_hidden()
        # an older machine only sends words and a share. The last video took 100 s for 5 s, so there is a time from the start
        f.holding = True; pct = [0]; f.live = lambda k: {"detail": "Drawing the frames", "progress": pct[0]}; msg(g).fill("waves"); g.get_by_role("button", name="Make video").click(); expect(li.locator(".wait")).to_have_text("About 2 min left", timeout=12000)
        pct[0] = .02; expect(li).to_contain_text("Drawing, 2%", timeout=9000); expect(li.locator(".wait")).to_contain_text(" left"); g.wait_for_timeout(600); shot(g, "27-making-old"); f.holding = False; expect(g.locator("#results")).to_contain_text("Play: waves", timeout=12000)
        n = page(f2 := Fake(gpus=("T4", "L4")), 390, 844); f2.holding = True; f2.live = lambda k: {"phase": "denoise", "step": 3, "steps": 8, "left": 20, "leftAt": now(), "since": since(8), "began": since(10), "preview": jpg}
        n.get_by_role("button", name="Images", exact=True).click(); n.locator("#say").fill("a fox\na boat"); n.get_by_role("button", name="Start machine and make images").click(); expect(n.locator("#results li.working")).to_contain_text("step 4 of 8", timeout=30000); expect(n.locator("#results li.working")).to_contain_text("Under a minute left"); expect(n.locator("#results")).to_contain_text("Waiting for its turn"); assert n.evaluate("document.documentElement.scrollWidth <= innerWidth"); n.locator("#results").scroll_into_view_if_needed(); shot(n, "28-making-phone")
    def t_themes():
        for th, name in (("santa", "Santa's Night"), ("forest", "Moku's Forest"), ("jester", "Wild Card")):
            f = Fake(slow=5); g = page(f); pick = g.locator("#bar .themepick select"); expect(pick).to_be_visible(); assert pick.evaluate("e => [...e.options].map(o => o.text).join()") == "Basic,Santa's Night,Moku's Forest,Wild Card" and pick.input_value() == "classic"
            pick.select_option(label=name); assert g.evaluate("document.documentElement.dataset.theme") == th; g.wait_for_timeout(1500)
            g.get_by_role("button", name="Chat", exact=True).click(); g.evaluate('''() => { window.seen = []; window.ran = []; new MutationObserver(() => { const a = document.querySelector('#stage .actor'), l = document.querySelector('#track .fill'); if (!a) return; const s = a.dataset.step; if (seen.at(-1) !== s) seen.push(s); const li = [...document.querySelectorAll('#track li')], n = li.findIndex((x) => !x.classList.contains('done')); if (n >= 0 && l && parseFloat(l.style.width) >= (n + 1) * 20) ran.push([n, l.style.width]) }).observe(document.getElementById('track'), { subtree: true, childList: true, attributes: true }) }''')
            msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator("#stage .scene")).to_be_visible(); g.wait_for_timeout(2200); shot(g, f"21-{th}"); assert g.evaluate("getComputedStyle(document.querySelector('#top .grow')).animationName") == "none"
            expect(g.locator("#track")).to_contain_text("is ready", timeout=20000); assert g.locator("#stage .actor").get_attribute("data-step") == "ready"; expect(g.locator("#track")).to_be_hidden(timeout=7000); seen = g.evaluate("seen"); assert seen[-1] == "ready" and len(seen) >= 3, seen; assert not g.evaluate("ran"), g.evaluate("ran")
            shot(g, f"22-{th}-chat"); g2 = page(f); assert g2.evaluate("document.documentElement.dataset.theme") == th, "the theme comes back next time"
        # every scene, big enough to look at
        g = b.new_context(viewport={"width": 1440, "height": 900}).new_page(); g.goto(URL.replace("studio/", "privacy.html")); g.add_style_tag(url="/studio/themes.css")
        g.evaluate('''async () => { const m = await import('/studio/themes.js'); const d = document.createElement('div'); d.id = 'all'; d.setAttribute('class', 'sheetall'); for (const t of ['santa', 'forest', 'jester']) for (const s of m.STEPS) { const x = document.createElement('div'); x.append(m.scene(t, s)); x.style.width = '270px'; x.style.padding = '12px 24px'; x.style.background = t === 'santa' ? '#123d2e' : t === 'forest' ? '#1f3b35' : '#2b1c45'; d.append(x) } d.style.display = 'grid'; d.style.gridTemplateColumns = 'repeat(5, 270px)'; document.body.replaceChildren(d) }'''); g.wait_for_timeout(500); g.locator("#all").screenshot(path=SHOTS + "/s-23-scenes.png")
        n = page(Fake(slow=5), 390, 844); n.locator("#bar .themepick select").select_option("santa"); n.locator("#say").fill("hi"); n.get_by_role("button", name="Start machine and send").click(); expect(n.locator("#stage .scene")).to_be_visible(); n.wait_for_timeout(500); shot(n, "24-santa-phone"); assert n.evaluate("document.documentElement.scrollWidth <= innerWidth")
    def t_media():
        f = Fake(gpus=("T4", "L4", "A100")); g = page(f); nav(g, "Computer"); g.locator(".machines button", has_text="L4 GPU").click(); shot(g, "5-computer"); nav(g, "Images"); expect(g.locator("#page")).to_contain_text("Write a prompt first"); msg(g).fill("1. a fox\nBAD one\na boat"); shot(g, "6-images"); g.get_by_role("button", name="Start machine and make images").click()
        expect(g.locator("#results img")).to_have_count(2); expect(g.locator("#results")).to_contain_text("Not made: refused"); assert f.starts == ["L4"]
        g.locator("#results .use").first.click(); expect(g.get_by_role("heading", name="Edit a picture")).to_be_visible(); expect(g.locator("#models .model")).to_have_count(2); msg(g).fill("make it night"); g.get_by_role("button", name="Edit", exact=True).first.click(); expect(g.locator("#results img")).to_have_count(3)
        e = f.jobs[-1]; assert e["source"] and e["model"]["edit"] == "reference" and all(int(x) % 16 == 0 for x in e["size"].split("x")); shot(g, "7-edit")
        nav(g, "Video"); msg(g).fill("waves"); g.get_by_label("2 seconds").check(); expect(g.locator(".switch")).to_contain_text("Wan 2.2 5B. It needs to be downloaded (20 GB)"); expect(g.locator(".switch")).to_contain_text("FLUX.2 klein 4B will be cleared from GPU memory"); shot(g, "8-video"); g.get_by_role("button", name="Switch model and make video").click(); expect(g.locator("#results")).to_contain_text("Play: waves"); expect(g.locator(".switch")).to_have_count(0); nav(g, "Images"); expect(g.locator(".switch")).to_contain_text("still on your machine"); count = len(f.jobs); assert f.jobs[-1]["kind"] == "video"; msg(g).fill(""); shot(g, "13-switch"); g.get_by_role("button", name="Switch to FLUX.2 klein 4B").click(); expect(g.locator(".switch")).to_have_count(0); expect(g.locator("#page")).to_contain_text("Choose a picture first" if g.get_by_label("Edit a picture").is_checked() and not g.locator(".pins img").count() else "first"); assert len(f.jobs) == count + 1 and f.jobs.pop()["kind"] == "load"; assert f.jobs[-1]["frames"] == 49 and f.jobs[-1]["size"] == "1280x704"
        nav(g, "Computer"); expect(g.locator("#page")).to_contain_text("16 GB empty"); shot(g, "9-computer-on"); g.locator("#top").get_by_role("button", name="Turn off").click(); expect(g.locator("#top")).to_contain_text("Machine is off"); assert f.stops == 1
    def t_plans():
        h = b.new_page(viewport={"width": 1440, "height": 900}); h.on("pageerror", lambda e: errors.append(str(e))); h.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        h.goto(URL.replace("studio/", "")); expect(h.locator(".train")).to_contain_text("Not ready yet"); assert h.locator(".train a, .train button").count() == 0; h.wait_for_timeout(300); h.screenshot(path=f"{SHOTS}/s-0-home.png")
        h.set_viewport_size({"width": 390, "height": 844}); assert h.evaluate("document.documentElement.scrollWidth") <= 390; h.screenshot(path=f"{SHOTS}/s-0-home-phone.png", full_page=True); h.route("https://accounts.google.com/**", lambda r: r.fulfill(body=GSI, content_type="text/javascript"))
        h.get_by_role("link", name="Studio").click(); expect(h.locator("#signIn")).to_be_visible(); expect(h.locator("#welcome")).to_contain_text("Google may stop yours"); h.set_viewport_size({"width": 1440, "height": 900}); h.screenshot(path=f"{SHOTS}/s-0-welcome.png")
        f = Fake(gpus=("T4",), tier="FREE"); g = page(f); expect(g.locator("#notice")).to_be_hidden(); expect(g.locator("#nav").get_by_role("button", name="Video")).to_be_disabled(); expect(g.get_by_role("button", name=re.compile("Qwen3.8 27B"))).to_be_disabled()
        msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator(".msg").last).to_contain_text("Turn 1."); assert f.starts == ["T4"]; shot(g, "12-free")
        f.on = False; g.context.route("**/api/run", lambda r: r.fulfill(status=410, json={"code": "GONE", "message": "gone"})); expect(g.locator("#notice")).to_contain_text("Google stopped your free machine")
        g = page(Fake(gpus=("T4",))); expect(g.locator("#nav").get_by_role("button", name="Video")).to_be_disabled(); expect(g.get_by_role("button", name=re.compile("Qwen3.8 27B"))).to_be_disabled(); expect(g.get_by_role("button", name=re.compile("Qwen3.5 9B")).last).to_be_enabled()
        f = Fake(capacity=False); g = page(f); msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); expect(g.locator("#notice")).to_contain_text("none of these machines free"); expect(g.locator("#top")).to_contain_text("Machine is off"); assert not f.jobs
        g = page(Fake(slow=5), 390, 844); assert g.evaluate("document.documentElement.scrollWidth") <= 390; msg(g).fill("hi"); g.get_by_role("button", name="Start machine and send").click(); g.wait_for_timeout(500); g.screenshot(path=f"{SHOTS}/s-11-phone.png", full_page=True); assert g.evaluate("document.documentElement.scrollWidth") <= 390
    for n in ONLY: globals()["t_" + n]() if "t_" + n in globals() else locals()["t_" + n](); print(n, "ok", flush=True)
    found = list(errors)   # before the pretend server is unplugged under pages that still ask for updates
    [c.unroute_all(behavior="ignoreErrors") for c in b.contexts]; print(ONLY, "page errors:", found or "none"); assert not found
