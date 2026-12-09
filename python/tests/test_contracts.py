"""What the Python SDK shares with every SDK and with the server, read where it is written once: the shared SHA-256
vectors of `contract/`, the contract `contract/openapi/v1.yaml`, the capture script of `capture/`. Then the unit rules of
the SDK: the page left as the test found it, a file read outside the page bounded in size and in time."""

import base64
import json
import pathlib
import threading
import time

import pytest
import yaml

from delta_qa_vision import _relay
from delta_qa_vision._gate import VisionGate
from delta_qa_vision.errors import DeltaQaApiError, DeltaQaConfigurationError, ResourceTooLargeError, ResourceUnreadableError

REPOSITORY = pathlib.Path(__file__).resolve().parent.parent.parent
VECTORS = REPOSITORY / "contract/sha256-vectors.json"
CONTRACT = REPOSITORY / "contract/openapi/v1.yaml"
CAPTURE = REPOSITORY / "capture/delta-qa-capture.js"


def contract():
    return yaml.safe_load(CONTRACT.read_text(encoding="utf-8"))


def test_the_sha256_is_the_servers():
    vectors = json.loads(VECTORS.read_text(encoding="utf-8"))["vectors"]
    assert vectors
    for vector in vectors:
        assert _relay.sha256_hex(base64.b64decode(vector["base64"])) == vector["sha256"], vector["name"]


def test_the_routes_are_the_contracts():
    paths = contract()["paths"]
    for method, route in (("post", "/checks"), ("post", "/resources/missing"), ("put", "/resources/{sha256}")):
        assert method in paths[route], f"{method} {route}"


@pytest.mark.parametrize("schema, sent", [
    ("SendCheckRequest", {"appName", "testKey", "testName", "environment", "browser", "commit", "tag", "branch", "baseBranch",
                          "name", "url", "title", "html", "engineStyles", "resources", "zones"}),
    ("Environment", {"browser", "width", "height", "language", "timezone", "colorScheme"}),
    ("SentCheck", {"checkId", "comparedTo", "isNew", "comparisonUrl"}),
    ("CitedResource", {"url", "method", "requestBodyHash", "status", "contentType", "sha256"}),
    ("DeclareResourcesRequest", {"sha256"}),
])
def test_the_fields_are_the_schemas(schema, sent):
    read = contract()["components"]["schemas"][schema]
    assert set(read["properties"]) == sent
    assert set(read.get("required", [])) <= sent


def test_the_package_carries_the_capture_script():
    assert CAPTURE.exists(), "the capture script of the repository"
    assert _relay.capture_script() == CAPTURE.read_text(encoding="utf-8"), "run scripts/copy_capture.py"


def test_the_referer_is_the_browsers_default_policy():
    assert _relay.referer_of("https://shop.example/cart?id=1#top", "https://shop.example/a.png") == "https://shop.example/cart?id=1"
    assert _relay.referer_of("https://shop.example/cart", "https://cdn.example/a.png") == "https://shop.example/"
    assert _relay.referer_of("https://shop.example/cart", "http://cdn.example/a.png") is None
    assert _relay.referer_of("about:blank", "https://cdn.example/a.png") is None


def test_the_cookies_are_sent_the_longest_path_first_then_by_name():
    class Session:
        def send(self, method, params):
            assert method == "Network.getCookies" and params == {"urls": ["https://shop.example/a/b.png"]}
            return {"cookies": [{"name": "z", "value": "1", "path": "/"}, {"name": "b", "value": "2", "path": "/a"},
                                {"name": "a", "value": "3", "path": "/"}, {"name": "", "value": "bare", "path": "/"}]}

    assert _relay.cookie_header(Session(), "https://shop.example/a/b.png") == "b=2; bare; a=3; z=1"


def test_the_gate_names_a_missing_key_and_never_shows_one():
    with pytest.raises(DeltaQaConfigurationError, match="DELTAQA_API_KEY"):
        VisionGate.from_environment({})
    gate = VisionGate.from_environment({"DELTAQA_API_KEY": "dqa_secret", "DELTAQA_SERVER_URL": "http://127.0.0.1:9"})
    assert "dqa_secret" not in repr(gate)
    refusal = gate._refusal("POST", "/api/vision/v1/checks", 401, '{"code":"UNAUTHORIZED","message":"bad key dqa_secret"}', None)
    assert isinstance(refusal, DeltaQaApiError) and refusal.code == "UNAUTHORIZED"
    assert "dqa_secret" not in str(refusal) and "[API key]" in str(refusal)


# --- The page is left as the test found it -------------------------------------------------------------------

class NotingDriver:
    """A page of a top document and one frame: the frame refuses the notes, then (on demand) the erase."""

    def __init__(self, erase_fails=False):
        self.erase_fails = erase_fails
        self.called = []

    def documents(self):
        return [_relay.PageDocument("https://shop.example/", 0, "top"), _relay.PageDocument("https://ads.example/", 1, "frame")]

    def evaluate(self, document, fn, args):
        name = fn.body.rsplit(f"{_relay._API}.", 1)[1].split(".apply", 1)[0]
        self.called.append((document.handle, name))
        if document.handle == "frame" and (name == "note" or (name == "eraseNotes" and self.erase_fails)):
            raise RuntimeError(f"the frame refused {name}")
        return []

    def is_page_changing(self, error):
        return False


def test_the_notes_are_erased_when_a_frame_refuses_them():
    driver = NotingDriver()
    with pytest.raises(RuntimeError, match="refused note"):
        _relay._take(driver, None, [])
    assert ("top", "eraseNotes") in driver.called and ("frame", "eraseNotes") in driver.called


def test_a_failed_erase_leaves_the_first_failure_raised():
    driver = NotingDriver(erase_fails=True)
    with pytest.raises(RuntimeError, match="refused note") as raised:
        _relay._take(driver, None, [])
    assert ("top", "eraseNotes") in driver.called
    assert any("refused eraseNotes" in note for note in raised.value.__notes__)


class ResizingWebDriver:
    """A WebDriver whose page never gets the resize event."""

    def __init__(self):
        self.scripts = []

    def execute_script(self, script, *args):
        self.scripts.append(script)
        if script == "return [window.innerWidth, window.innerHeight]":
            return [800, 600]
        if "Promise.race" in script:
            return False
        return None

    def execute_cdp_cmd(self, method, params):
        return {}


def test_a_resize_that_never_applies_is_named_and_its_listener_removed():
    from delta_qa_vision._selenium import RESIZE_TIMEOUT_MS, SeleniumPageDriver
    driver = ResizingWebDriver()
    with pytest.raises(RuntimeError, match=f"never applied the size 400x300: no resize event came within {RESIZE_TIMEOUT_MS} ms"):
        SeleniumPageDriver(driver).resize(_relay.Size(400, 300))
    assert RESIZE_TIMEOUT_MS == 10_000
    assert "setTimeout(() => resolve(false), 10000)" in next(s for s in driver.scripts if "Promise.race" in s)
    assert "removeEventListener('resize', window.__deltaQaOnResize)" in driver.scripts[-1]
    # The timeout's timer is named, then cleared: the page keeps none.
    assert "window.__deltaQaResizeTimer = setTimeout(" in next(s for s in driver.scripts if "Promise.race" in s)
    assert "clearTimeout(window.__deltaQaResizeTimer)" in driver.scripts[-1]


# --- A file read outside the page ----------------------------------------------------------------------------

class NoCookies:
    def send(self, method, params):
        return {"cookies": []}


def serve_raw(answer):
    """A local server whose answer is written by answer(connection), byte by byte if it wants."""
    import socketserver

    class Handler(socketserver.BaseRequestHandler):
        def handle(self):
            self.request.recv(65_536)
            try:
                answer(self.request)
            except OSError:  # the SDK cut the answer: what the test wants
                pass

    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def test_a_file_read_outside_the_page_is_read_whole():
    server = serve_raw(lambda c: c.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 3\r\nConnection: close\r\n\r\nPNG"))
    try:
        answer = _relay._read_outside(NoCookies(), "ua", f"http://127.0.0.1:{server.server_address[1]}/a.png", "http://127.0.0.1/")
        assert (answer.status, answer.content_type_header, answer.data) == (200, "image/png", b"PNG")
    finally:
        server.shutdown()


def test_a_file_too_large_is_cut_while_it_is_read():
    def endless(connection):
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nConnection: close\r\n\r\n")
        chunk = b"\0" * 1_048_576
        for _ in range(64):
            connection.sendall(chunk)

    server = serve_raw(endless)
    try:
        with pytest.raises(ResourceTooLargeError, match=f"more than the {_relay.MAX_RESOURCE_BYTES} bytes"):
            _relay._read_outside(NoCookies(), "ua", f"http://127.0.0.1:{server.server_address[1]}/big.png", "http://127.0.0.1/")
    finally:
        server.shutdown()


def test_a_file_declared_too_large_is_not_read():
    server = serve_raw(lambda c: c.sendall(b"HTTP/1.1 200 OK\r\nContent-Length: 40000000\r\nConnection: close\r\n\r\n"))
    try:
        with pytest.raises(ResourceTooLargeError, match="weighs 40000000 bytes"):
            _relay._read_outside(NoCookies(), "ua", f"http://127.0.0.1:{server.server_address[1]}/big.png", "http://127.0.0.1/")
    finally:
        server.shutdown()


def test_a_slow_server_is_cut_at_the_deadline_of_the_whole_read(monkeypatch):
    def trickle(connection):
        connection.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: 100\r\n\r\n")
        for _ in range(100):
            connection.sendall(b"x")
            time.sleep(0.1)

    monkeypatch.setattr(_relay, "_OUTSIDE_TIMEOUT_S", 1)
    server = serve_raw(trickle)
    started = time.monotonic()
    try:
        with pytest.raises(ResourceUnreadableError, match="no whole answer within 1000 ms"):
            _relay._read_outside(NoCookies(), "ua", f"http://127.0.0.1:{server.server_address[1]}/slow.png", "http://127.0.0.1/")
        assert time.monotonic() - started < 3
    finally:
        server.shutdown()


# --- What the SDK holds in the browser is let go on every path -------------------------------------------------

class Session:
    def __init__(self, fails=None):
        self.fails = fails
        self.sent = []
        self.closed = 0

    def send(self, method, params):
        self.sent.append(method)
        if method == self.fails:
            raise RuntimeError(f"the browser refused {method}")
        if method == "Runtime.evaluate":
            return {"result": {"value": False}}
        return {}

    def close(self):
        self.closed += 1


class HoldingDriver(NotingDriver):
    """A page whose one frame serializes to what is given, or refuses to; its sessions and tags are counted."""

    def __init__(self, frame_html="<b>widget</b>", session_fails=None):
        super().__init__()
        self.frame_html = frame_html
        self.sessions = []
        self.session_fails = session_fails
        self.released = []

    def open_cdp(self):
        self.sessions.append(Session(self.session_fails))
        return self.sessions[-1]

    def evaluate(self, document, fn, args):
        name = fn.body.rsplit(f"{_relay._API}.", 1)[1].split(".apply", 1)[0]
        if name == "serialize" and document.handle == "frame":
            if isinstance(self.frame_html, Exception):
                raise self.frame_html
            return self.frame_html
        return "" if name in ("serialize", "engineStyles") else []

    def host_of(self, document):
        return "tag"

    def evaluate_on(self, element, fn, args):
        return None

    def release(self, element):
        self.released.append(element)

    def url(self):
        return "https://shop.example/"

    def title(self):
        return "Shop"


@pytest.mark.parametrize("frame_html", ["<b>widget</b>", "", RuntimeError("the frame refused serialize")])
def test_a_take_closes_its_session_and_releases_the_frame_tag_on_every_path(frame_html):
    driver = HoldingDriver(frame_html)
    if isinstance(frame_html, Exception):
        with pytest.raises(RuntimeError, match="refused serialize"):
            _relay.take_snapshot(driver)
    else:
        _relay.take_snapshot(driver)
    assert [session.closed for session in driver.sessions] == [1]
    assert "Runtime.releaseObjectGroup" in driver.sessions[0].sent
    assert driver.released == ["tag"]


def test_a_session_whose_release_fails_is_still_closed_and_the_failure_named():
    driver = HoldingDriver(session_fails="Runtime.releaseObjectGroup")
    with pytest.raises(RuntimeError, match="refused Runtime.releaseObjectGroup"):
        _relay.take_snapshot(driver)
    assert [session.closed for session in driver.sessions] == [1]


def test_the_reading_of_resources_closes_its_session_when_the_browser_refuses():
    driver = HoldingDriver(session_fails="Page.getResourceTree")
    with pytest.raises(RuntimeError, match="refused Page.getResourceTree"):
        _relay.read_resources(driver, "")
    assert [session.closed for session in driver.sessions] == [1]


class ResizingPage:
    """A Playwright page whose resize event never comes."""

    def __init__(self):
        self.viewport_size = {"width": 800, "height": 600}
        self.scripts = []
        self.waited = None

    def evaluate(self, script, *args):
        self.scripts.append(script)

    def set_viewport_size(self, size):
        self.viewport_size = size

    def wait_for_function(self, script, timeout):
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
        self.waited = timeout
        raise PlaywrightTimeoutError(f"Timeout {timeout}ms exceeded.")


def test_a_playwright_resize_that_never_applies_is_bounded_named_and_its_listener_removed():
    from delta_qa_vision._playwright import PlaywrightPageDriver
    page = ResizingPage()
    with pytest.raises(RuntimeError, match=f"never applied the size 400x300: no resize event came within {_relay.RESIZE_TIMEOUT_MS} ms"):
        PlaywrightPageDriver(page).resize(_relay.Size(400, 300))
    assert page.waited == _relay.RESIZE_TIMEOUT_MS == 10_000
    assert "addEventListener('resize'" in page.scripts[0]
    assert "removeEventListener('resize'" in page.scripts[-1]


def test_a_playwright_session_is_detached_when_closed():
    from delta_qa_vision._playwright import PlaywrightPageDriver

    class Cdp:
        detached = False

        def send(self, method, params):
            return {"method": method}

        def detach(self):
            self.detached = True

    cdp = Cdp()

    class Context:
        def new_cdp_session(self, page):
            return cdp

    class Page:
        context = Context()

    session = PlaywrightPageDriver(Page()).open_cdp()
    assert session.send("Page.enable", {}) == {"method": "Page.enable"}
    session.close()
    assert cdp.detached


def test_open_refuses_what_is_neither_selenium_nor_playwright_before_reading_the_environment():
    import delta_qa_vision
    with pytest.raises(TypeError, match="a Selenium WebDriver or a Playwright page"):
        delta_qa_vision.open(object(), delta_qa_vision.VisionSettings(id="t", name="T", commit="c", branch="main"), {})


@pytest.mark.parametrize("branch", [None, ""])
def test_a_vision_test_without_a_branch_is_refused_with_the_setting_named(branch):
    import delta_qa_vision
    with pytest.raises(ValueError, match=f"The setting branch of a Vision test is required, a text that is not empty .*; got {branch!r}$"):
        delta_qa_vision.VisionSettings(id="t", name="T", commit="c", branch=branch)


def test_a_vision_test_with_its_branch_left_out_is_refused():
    import delta_qa_vision
    with pytest.raises(TypeError, match="branch"):
        delta_qa_vision.VisionSettings(id="t", name="T", commit="c")


def test_the_settings_are_given_by_their_names():
    import delta_qa_vision
    with pytest.raises(TypeError):
        delta_qa_vision.VisionSettings("t", "T", "c", "main")


# --- A check is sent alone ---------------------------------------------------------------------------------------

class SendingGate:
    """A gate that lacks no resource and receives each check as new."""

    def __init__(self):
        self.checks = []

    def declare_resources(self, sha256):
        return []

    def send_check(self, request):
        self.checks.append(request)
        return {"checkId": f"c{len(self.checks)}", "isNew": True, "comparisonUrl": f"https://app.example/comparisons/c{len(self.checks)}"}


def taken(driver, ignore, check, size):
    return _relay.TakenPage(_relay.PageSnapshot("https://shop.example/", "Shop", "<html></html>", "", []), [], [], None)


ENVIRONMENT = {"browser": "CHROMIUM", "width": 1280, "height": 720, "language": "en", "timezone": "UTC", "colorScheme": "LIGHT"}


def test_a_check_carries_its_test_its_environment_and_its_commit(monkeypatch):
    monkeypatch.setattr(_relay, "take_page", taken)
    gate = SendingGate()
    test = {"appName": "Shop", "testKey": "cart", "testName": "Cart", "commit": "c0ffee", "tag": "v1", "branch": "feature", "baseBranch": "main"}
    checks = _relay.Checks(gate, test, [(_relay.Size(1280, 720), ENVIRONMENT)], resizes=False)
    sent = checks.check(None, "Cart", [], [])
    assert gate.checks == [dict(test, environment=ENVIRONMENT, name="Cart", url="https://shop.example/", title="Shop", html="<html></html>",
                                engineStyles="", resources=[])]
    assert set(gate.checks[0]) <= set(contract()["components"]["schemas"]["SendCheckRequest"]["properties"])
    assert [(one.check_id, one.is_new, one.compared_to, one.comparison_url) for one in sent] == [("c1", True, None, "https://app.example/comparisons/c1")]


@pytest.mark.parametrize("name", [None, ""])
def test_a_check_without_a_name_is_refused_before_the_page_is_taken(name):
    import delta_qa_vision

    class Refusing:
        def check(self, *args):
            raise AssertionError("the page is not taken")

    with pytest.raises(ValueError, match="A check of the Vision API needs its name"):
        delta_qa_vision.VisionTest(object(), Refusing()).check(name)


def test_a_name_sent_again_in_the_test_is_sent_a_second_time_without_an_error(monkeypatch):
    import delta_qa_vision

    monkeypatch.setattr(_relay, "take_page", taken)
    gate = SendingGate()
    test = {"testKey": "cart", "testName": "Cart", "commit": "c0ffee", "branch": "main"}
    vision = delta_qa_vision.VisionTest(object(), _relay.Checks(gate, test, [(_relay.Size(1280, 720), ENVIRONMENT)], resizes=False))
    vision.check("Cart")
    again = vision.check("Cart")
    assert again.name == "Cart"
    assert [check["name"] for check in gate.checks] == ["Cart", "Cart"]


def test_the_end_of_a_with_block_sends_nothing():
    import delta_qa_vision

    class Silent:
        def check(self, *args):
            raise AssertionError("nothing is sent")

    with delta_qa_vision.VisionTest(object(), Silent()) as vision:
        pass
    assert not hasattr(vision, "close")
