"""The same page, in the same Google Chrome, taken by the Python SDK on Selenium and on Playwright, and by the JavaScript SDK on
Playwright: the same HTML, the same resources with the same SHA-256, the same zone — the proof, across languages and frameworks,
that every SDK sends the same files. The JavaScript side is played by test/conformance/take-with-playwright.mjs of the JavaScript SDK, on its
build (dist/). It opens Chrome: it plays only where Chrome and that build are."""

import base64
import json
import pathlib
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

import delta_qa_vision
from delta_qa_vision import CheckSettings, Size, VisionSettings
from delta_qa_vision._playwright import PlaywrightPageDriver

JS_SDK = pathlib.Path(__file__).resolve().parent.parent.parent / "js"
SCRIPT = JS_SDK / "test/conformance/take-with-playwright.mjs"
CHROME = pathlib.Path("/Applications/Google Chrome.app")
PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")

# The build as a whole, never one of its files: a file renamed by the JavaScript SDK fails the script loudly, it never skips the test.
pytestmark = pytest.mark.skipif(not (CHROME.exists() and (JS_SDK / "dist/esm").is_dir()),
                                reason="needs Google Chrome and the build of the JavaScript SDK (npm run build)")


def serve(routes):
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            path = self.path.split("?", 1)[0]
            if path not in routes:
                self.send_error(404)
                return
            kind, body = routes[path]
            self.send_response(200)
            self.send_header("Content-Type", kind)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, *args):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


class LocalDeltaQa:
    """A local Delta-QA: it lacks every resource and receives each check as new."""

    def __init__(self):
        self.received = []
        self.sent = 0
        gate = self

        class Handler(BaseHTTPRequestHandler):
            def answer(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length)
                path = self.path
                gate.received.append((self.command, path, body))
                status, answer = 200, b""
                if path.endswith("/resources/missing"):
                    answer = json.dumps({"sha256": json.loads(body)["sha256"]}).encode()
                elif self.command == "PUT":
                    status = 201
                elif self.command == "POST" and path.endswith("/checks"):
                    gate.sent += 1
                    status, answer = 201, json.dumps({"checkId": f"c{gate.sent}", "isNew": True,
                                                      "comparisonUrl": f"https://app.delta-qa.example/comparisons/c{gate.sent}"}).encode()
                else:
                    status, answer = 404, b'{"code":"NOT_FOUND","message":"no such route","params":{},"ticket":"t"}'
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(answer)))
                self.end_headers()
                self.wfile.write(answer)

            do_GET = do_POST = do_PUT = answer

            def log_message(self, *args):
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def all(self, method, path):
        return [json.loads(body) for m, p, body in self.received if m == method and p == path]

    def only(self, method, path):
        matching = self.all(method, path)
        assert len(matching) == 1, f"{method} {path}"
        return matching[0]

    def env(self):
        return {"DELTAQA_API_KEY": "dqa_test", "DELTAQA_SERVER_URL": f"http://127.0.0.1:{self.server.server_port}"}


def png(name):
    return PNG + name.encode()


@pytest.fixture(scope="module")
def site():
    cdn_routes = {}
    cdn = serve(cdn_routes)
    cdn_url = f"http://127.0.0.1:{cdn.server_port}"
    cdn_routes.update({
        "/theme.css": ("text/css", b'@import "more.css"; .t { background: url(t.png) }'),
        "/more.css": ("text/css", b".m { color: red }"),
        "/t.png": ("image/png", png("t")),
        "/w.png": ("image/png", png("w")),
        "/widget": ("text/html", b'<!doctype html><html><body><img src="/w.png"><b>widget</b></body></html>'),
    })
    shop = serve({
        "/shop": ("text/html", (f'<!doctype html><html><head><title>Shop</title><link rel="stylesheet" href="/main.css"><link rel="stylesheet" href="'
                                f'{cdn_url}/theme.css"></head>\n      <body><img id="logo" src="/logo.png"><input id="name" value=""><p id="price">42 €</p>'
                                f'<time id="now">12:00</time>\n      <iframe src="{cdn_url}/widget" width="100" height="40"></iframe></body></html>').encode()),
        "/main.css": ("text/css", b".a { background: url(/bg.png) }"),
        "/logo.png": ("image/png", png("logo")),
        "/bg.png": ("image/png", png("bg")),
    })
    yield f"http://127.0.0.1:{shop.server_port}/shop"
    for server in (shop, cdn):
        server.shutdown()
        server.server_close()


@pytest.fixture(scope="module")
def driver():
    from selenium import webdriver
    options = webdriver.ChromeOptions()
    for argument in ("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1"):
        options.add_argument(argument)
    chrome = webdriver.Chrome(options=options)
    yield chrome
    chrome.quit()


def taken_by_javascript(url, width, height):
    """What the JavaScript SDK sends of the page, at this size."""
    out = subprocess.run(["node", str(SCRIPT), url, str(width), str(height), "Ada", "#now"], stdout=subprocess.PIPE, timeout=120, check=True)
    return json.loads(out.stdout)


def identified(resources):
    """Each resource by what identifies the file sent: its address, its status, its type, its hash."""
    return sorted(f"{r['url']} {r['status']} {r.get('contentType', '')} {r['sha256']}" for r in resources)


def test_a_check_on_selenium_sends_what_the_javascript_sdk_sends_on_playwright(site, driver):
    gate = LocalDeltaQa()
    driver.get(site)
    driver.execute_script("document.getElementById('name').value = 'Ada'")
    env = {"DELTAQA_API_KEY": "dqa_test", "DELTAQA_SERVER_URL": f"http://127.0.0.1:{gate.server.server_port}"}

    vision = delta_qa_vision.open(driver, VisionSettings(id="shop", name="Shop", commit="c0ffee", branch="main"), env)
    assert gate.received == [], "opening a test sends nothing"
    sent = vision.check("Shop", CheckSettings(ignore=["#now"]))

    assert [(one.check_id, one.is_new, one.comparison_url) for one in sent.sizes] == [("c1", True, "https://app.delta-qa.example/comparisons/c1")]
    check = gate.only("POST", "/api/vision/v1/checks")
    assert (check["testKey"], check["testName"], check["commit"], check["branch"], check["name"]) == ("shop", "Shop", "c0ffee", "main", "Shop")
    opened = check["environment"]
    reference = taken_by_javascript(site, opened["width"], opened["height"])
    assert check["html"] == reference["html"]
    assert identified(check["resources"]) == identified(reference["resources"])
    assert check.get("zones") == reference.get("zones")
    assert "Ada" in check["html"] and "widget" in check["html"] and "cd_frame_id_" not in check["html"]
    assert len(check["resources"]) == 7
    gate.server.shutdown()


def test_a_check_from_a_frame_is_refused_naming_how_to_come_back(site, driver):
    gate = LocalDeltaQa()
    driver.get(site)
    driver.switch_to.frame(0)
    try:
        env = {"DELTAQA_API_KEY": "dqa_test", "DELTAQA_SERVER_URL": f"http://127.0.0.1:{gate.server.server_port}"}
        with pytest.raises(RuntimeError, match="check from the top document"):
            delta_qa_vision.open(driver, VisionSettings(id="frame", name="Frame", commit="c0ffee", branch="main"), env)
    finally:
        driver.switch_to.default_content()
        gate.server.shutdown()


# --- Playwright ----------------------------------------------------------------------------------------------

@pytest.fixture(scope="module")
def page():
    """A page of Playwright's sync API in Google Chrome, at the size the JavaScript reference takes the page at."""
    from playwright.sync_api import sync_playwright
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(channel="chrome")
        try:
            context = browser.new_context(viewport={"width": 1280, "height": 720})
            yield context.new_page()
        finally:
            browser.close()


@pytest.fixture
def held(monkeypatch):
    """What the adapter holds in the browser: the sessions it opens and the frame tags it is given, each with whether it was let go."""
    sessions, tags = [], []
    open_cdp, host_of, release = PlaywrightPageDriver.open_cdp, PlaywrightPageDriver.host_of, PlaywrightPageDriver.release

    def opening(self):
        session = open_cdp(self)
        entry = {"closed": False}
        sessions.append(entry)
        close = session.close

        def closing():
            close()
            entry["closed"] = True
        session.close = closing
        return session

    def hosting(self, document):
        tag = host_of(self, document)
        tags.append({"tag": tag, "released": False})
        return tag

    def releasing(self, element):
        release(self, element)
        next(entry for entry in tags if entry["tag"] is element)["released"] = True

    monkeypatch.setattr(PlaywrightPageDriver, "open_cdp", opening)
    monkeypatch.setattr(PlaywrightPageDriver, "host_of", hosting)
    monkeypatch.setattr(PlaywrightPageDriver, "release", releasing)
    return sessions, tags


def opened_shop(page, site):
    page.goto(site, wait_until="load")
    page.evaluate("(value) => { document.getElementById('name').value = value; }", "Ada")


def test_a_check_on_playwright_sends_what_the_javascript_sdk_sends_on_playwright(site, page, held):
    gate = LocalDeltaQa()
    opened_shop(page, site)
    try:
        with delta_qa_vision.open(page, VisionSettings(id="shop", name="Shop", commit="c0ffee", branch="main"), gate.env()) as vision:
            vision.check("Shop", CheckSettings(ignore=["#now"]))
    finally:
        gate.server.shutdown()

    assert [(m, p) for m, p, _ in gate.received if m != "PUT"] == [("POST", "/api/vision/v1/resources/missing"), ("POST", "/api/vision/v1/checks")], \
        "a check is sent alone; the end of the with block sends nothing"
    check = gate.only("POST", "/api/vision/v1/checks")
    assert check["branch"] == "main"
    opened = check["environment"]
    assert (opened["width"], opened["height"], opened["browser"]) == (1280, 720, "CHROMIUM")
    reference = taken_by_javascript(site, 1280, 720)
    assert check["html"] == reference["html"]
    assert identified(check["resources"]) == identified(reference["resources"])
    assert check.get("zones") == reference.get("zones")
    assert "Ada" in check["html"] and "widget" in check["html"]
    assert len(check["resources"]) == 7
    sessions, tags = held
    assert sessions and all(session["closed"] for session in sessions), "every session of Chromium's protocol is detached"
    assert tags and all(tag["released"] for tag in tags), "every frame tag is disposed"


def test_a_zone_is_a_selector_a_locator_or_an_element_handle(site, page):
    gate = LocalDeltaQa()
    opened_shop(page, site)
    handle = page.query_selector("#now")
    try:
        with delta_qa_vision.open(page, VisionSettings(id="zones", name="Zones", commit="c0ffee", branch="main"), gate.env()) as vision:
            vision.check("Selector", CheckSettings(ignore=["#now"]))
            vision.check("Locator", CheckSettings(ignore=[page.locator("#now")]))
            vision.check("Handle", CheckSettings(ignore=[handle]))
    finally:
        handle.dispose()
        gate.server.shutdown()
    zones = [check["zones"] for check in gate.all("POST", "/api/vision/v1/checks")]
    assert len(zones) == 3 and zones[0] == zones[1] == zones[2]
    absent = LocalDeltaQa()
    try:
        vision = delta_qa_vision.open(page, VisionSettings(id="absent", name="Absent", commit="c0ffee", branch="main"), absent.env())
        with pytest.raises(delta_qa_vision.ZoneNotFoundError, match='selector "#absent"'):
            vision.check("Absent", CheckSettings(ignore=["#absent"]))
    finally:
        absent.server.shutdown()


def test_the_page_is_taken_at_each_size_then_given_back_its_own_without_the_listener(site, page, held):
    gate = LocalDeltaQa()
    opened_shop(page, site)
    try:
        with delta_qa_vision.open(page, VisionSettings(id="sizes", name="Sizes", commit="c0ffee", branch="main", sizes=[Size(800, 600), Size(1280, 720)]),
                                  gate.env()) as vision:
            vision.check("Shop")
    finally:
        gate.server.shutdown()
    sent = gate.all("POST", "/api/vision/v1/checks")
    assert [(one["name"], one["environment"]["width"], one["environment"]["height"]) for one in sent] == [("Shop", 800, 600), ("Shop", 1280, 720)]
    assert page.viewport_size == {"width": 1280, "height": 720}
    assert page.evaluate("() => window.__deltaQaResized === undefined")
    sessions, tags = held
    assert sessions and all(session["closed"] for session in sessions)
    assert tags and all(tag["released"] for tag in tags)
