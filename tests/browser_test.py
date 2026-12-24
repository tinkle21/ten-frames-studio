"""Clicks through the real pages in Chromium. Google and Colab are simulated."""
import base64, functools, http.server, json, os, re, sys, threading, tomllib
from playwright.sync_api import sync_playwright, expect
HERE = os.path.dirname(os.path.abspath(__file__)); PUB = os.path.join(HERE, "..", "public"); SHOTS = sys.argv[1]
csp = tomllib.load(open(os.path.join(HERE, "..", "netlify.toml"), "rb"))["headers"][0]["values"]
class S(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
    def end_headers(self): [self.send_header(k, v) for k, v in csp.items()]; super().end_headers()
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(S, directory=PUB)); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://localhost:{srv.server_port}/ten.html"
PIC = open(os.path.join(HERE, "..", "..", "generated_images", "image_20261223_103415.png"), "rb").read()
GSI = """window.google={accounts:{oauth2:{initTokenClient:o=>({requestAccessToken(){setTimeout(()=>o.callback({access_token:'ya29.'+'a'.repeat(30),expires_in:3600}),20)}}),hasGrantedAllScopes:()=>!window.__untick}}}"""
class Fake:
    def __init__(s, l4=True, capacity=True, running=False): s.l4, s.capacity, s.on, s.jobs, s.n, s.deleted, s.job, s.bad_code = l4, capacity, running, [], 0, 0, None, []
    def google(s, route):
        r = route.request; u = r.url
        def j(o, c=200): route.fulfill(status=c, json=o, headers={"Access-Control-Allow-Origin": "*"})
        if r.method == "OPTIONS": return route.fulfill(status=200, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"})
        assert r.headers["authorization"].startswith("Bearer ya29.")
        if "/runtimespecs" in u: return j({"runtimeSpecs": [{"key": {"variant": "VARIANT_GPU", "accelerator": "T4", "shape": "SHAPE_STANDARD"}, "eligible": True}, {"key": {"variant": "VARIANT_GPU", "accelerator": "L4", "shape": "SHAPE_STANDARD"}, "eligible": s.l4}]})
        if "/subscription" in u: return j({"tier": "SUBSCRIPTION_TIER_PRO"})
        if "/operations/" in u: s.on = True; return j({"name": "operations/1", "done": True, "response": {}})
        if r.method == "POST":
            assert json.loads(r.post_data)["runtimeSpec"]["accelerator"] == "L4"
            return j({"name": "operations/1", "done": True, "error": {"code": 9, "message": "x", "details": [{"reason": "ACCELERATOR_UNAVAILABLE"}]}} if not s.capacity else {"name": "operations/1", "done": False})
        if r.method == "DELETE": s.on = False; s.deleted += 1; return j({})
        if "alt=media" in u: return route.fulfill(body=PIC, content_type="image/png", headers={"Access-Control-Allow-Origin": "*"})
        return j({"name": "runtimes/ten-frames"}) if s.on else j({"error": {"code": 404, "status": "NOT_FOUND", "message": "none"}}, 404)
    def run(s, route):
        code = json.loads(route.request.post_data)["code"]; compile(code, "sent", "exec")
        d = json.loads(base64.b64decode(re.search(r'b64decode\("([^"]+)"', code).group(1)))
        if "job" in d: s.job = d; s.jobs.append(d); s.n = 0; compile(d["worker"], "w", "exec"); return route.fulfill(json={"stdout": "ok\n"})
        s.n += 1; n = s.n
        w = lambda k: {"state": "done" if n > k else "working", "detail": "Copying the model from your Drive, 42%" if k == 2 else ""}
        ps = s.job["job"]["prompts"] if s.job else ["old one", "old two"]; jid = s.job["id"] if s.job else "old"
        items = [{"job": jid, "n": i + 1, "prompt": p, "state": "failed" if p.startswith("BAD") else "done" if n > 4 else "working" if n > 3 and i == 0 else "waiting", "error": "refused prompt" if p.startswith("BAD") else None, "fileId": f"f{i}" if n > 4 and not p.startswith("BAD") else None} for i, p in enumerate(ps)]
        route.fulfill(json={"stdout": json.dumps({"stage": "making", "alive": True, "steps": {"install": w(1), "model": w(2), "load": w(3)}, "items": items, "folderId": "fold", "save": {"state": "working" if n < 9 else "done", "detail": "Saving the model to your Drive, 10%"}}) + "\n"})
with sync_playwright() as p:
    b = p.chromium.launch(); errors = []
    def page(f, w=1280, h=900):
        c = b.new_context(viewport={"width": w, "height": h}); g = c.new_page()
        g.add_init_script("const st=window.setTimeout;window.setTimeout=(f,t,...a)=>st(f,t>=3000?120:t,...a)")
        g.on("pageerror", lambda e: errors.append(str(e))); g.on("console", lambda m: errors.append(m.text) if m.type == "error" and "404" not in m.text else None)
        c.route("https://accounts.google.com/**", lambda r: r.fulfill(body=GSI, content_type="text/javascript"))
        c.route("https://colaboratory.googleapis.com/**", f.google); c.route("https://www.googleapis.com/**", f.google); c.route("**/api/run", f.run); c.route("**/api/invite", getattr(f, "invite", lambda r: r.fulfill(json={"state": "open", "pass": "open"})))
        c.route("**/config.js", lambda r: r.fulfill(body="export const GOOGLE_CLIENT_ID='test'", content_type="text/javascript"))
        g.goto(URL); return g
    nxt = lambda g: g.locator("#next")
    def shot(g, n): g.wait_for_timeout(150); g.screenshot(path=f"{SHOTS}/{n}.png", full_page=True)
    # whole journey, with a prompt file
    f = Fake(); g = page(f); shot(g, "1-signin"); nxt(g).click()
    expect(g.locator("#check")).to_contain_text("Yes."); shot(g, "2-check"); nxt(g).click(); expect(nxt(g)).to_be_disabled()
    lines = ["1. A cozy wooden cabin on a snowy mountain", 'quote " and \\ and """ é 雪', "BAD prompt"] + [f"prompt {i}" for i in range(4, 13)]
    g.locator("#file").set_input_files({"name": "mine.txt", "mimeType": "text/plain", "buffer": "\r\n".join(lines).encode()})
    expect(g.locator("#count")).to_contain_text("2 more than 10"); g.get_by_label("Tall").check(); shot(g, "3-prompts"); nxt(g).click()
    assert not f.on, "GPU must stay off until Start"
    expect(nxt(g)).to_have_text("Start"); shot(g, "4-ready"); nxt(g).click()
    expect(g.locator("#lamp")).to_be_visible(); g.wait_for_timeout(200); shot(g, "5-working")
    expect(g.locator("#makeTitle")).to_contain_text("9 of 10 images are ready"); expect(g.locator("#sheet img")).to_have_count(9); shot(g, "6-made")
    job = f.jobs[0]["job"]; assert job["size"] == "832x1248" and job["prompts"][1] == lines[1] and job["prompts"][0].startswith("A cozy") and len(job["prompts"]) == 10
    nxt(g).click(); expect(nxt(g)).to_have_text("Turn off the GPU"); shot(g, "7-finish"); assert "fold" in g.locator("#folder").get_attribute("href")
    # a second batch while the GPU is still on
    g.locator("#back").click(); g.locator("#prompts").fill("only one"); nxt(g).click(); expect(g.locator("#makeTitle")).to_have_text("Your images are ready", timeout=8000); assert len(f.jobs) == 2 and f.jobs[1]["job"]["prompts"] == ["only one"]
    expect(g.locator("#sheet img")).to_have_count(1); nxt(g).click(); nxt(g).click(); expect(g.locator("#endTitle")).to_contain_text("GPU is off"); expect(g.locator("#lamp")).to_be_hidden(); assert f.deleted == 1; print("journey ok")
    # no L4 in the plan
    g = page(Fake(l4=False)); nxt(g).click(); expect(g.locator("#check")).to_contain_text("can't use an L4"); expect(nxt(g)).to_have_text("Check again"); shot(g, "8-no-l4"); print("no L4 ok")
    # nothing free right now
    f = Fake(capacity=False); g = page(f); nxt(g).click(); expect(g.locator("#check")).to_contain_text("Yes."); nxt(g).click(); g.locator("#example").click(); expect(g.locator("#count")).to_contain_text("10 of 10"); nxt(g).click(); nxt(g).click()
    expect(g.locator("#problem")).to_contain_text("Every L4 is in use"); expect(nxt(g)).to_have_text("Start"); assert not f.jobs; print("no capacity ok")
    # page reloaded while the GPU is on
    f = Fake(running=True); g = page(f); nxt(g).click(); expect(g.locator("#lamp")).to_be_visible(); expect(g.locator("#makeTitle")).to_have_text("Your images are ready", timeout=8000); g.locator("#offNow").click(); expect(g.locator("#endTitle")).to_contain_text("GPU is off"); print("reload ok")
    # turned off half way: the unmade prompts are kept
    f = Fake(running=True); g = page(f); nxt(g).click(); expect(g.locator("#makeTitle")).to_have_text("Getting your GPU ready"); g.locator("#offNow").click(); expect(g.locator("#endTitle")).to_contain_text("GPU is off"); nxt(g).click(); expect(g.locator("#prompts")).to_have_value("old one\nold two"); assert f.deleted == 1; print("stop half way ok")
    # box left unticked
    g = page(Fake()); g.evaluate("window.__untick=1"); nxt(g).click(); expect(g.locator("#signNote")).to_contain_text("Both boxes"); print("unticked ok")
    # phone
    g = page(Fake(), 390, 800); shot(g, "m1"); nxt(g).click(); expect(g.locator("#check")).to_contain_text("Yes."); nxt(g).click(); g.locator("#example").click(); expect(g.locator("#count")).to_contain_text("10 of 10"); shot(g, "m3")
    assert g.evaluate("document.documentElement.scrollWidth") <= 390; print("phone ok")
    print("page errors:", errors or "none"); assert not errors
