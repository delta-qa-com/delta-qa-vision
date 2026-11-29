"""The relay: the steps every Vision SDK plays, in the same order — those of src/core/ of the JavaScript SDK.

The page is taken by the capture script of Delta-QA, which the package carries as its build
compiled it; the relay evaluates its functions, sends the commands of Chromium's protocol they need, reads
outside the page what the page cannot read, and talks to the gate. It writes no rule of a page.
"""

from __future__ import annotations

import base64
import hashlib
import http.client
import socket
import ssl
import time
import urllib.parse
import uuid
import weakref
from dataclasses import dataclass
from importlib import resources as package_files
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Tuple, TypeVar

from ._gate import VisionGate
from .errors import (DeltaQaApiError, LaunchResultTimeoutError, ResourceTooLargeError, ResourceUnreadableError, UnsupportedBrowserError,
                     UnsupportedDensityError, ZoneNotFoundError)

_API = "DeltaQaCapture"
_script: Optional[str] = None


def capture_script() -> str:
    """The capture script, read from the package at the first call."""
    global _script
    if _script is None:
        try:
            read = package_files.files(__package__).joinpath("delta-qa-capture.js").read_text(encoding="utf-8")
        except FileNotFoundError as missing:
            raise RuntimeError("The capture script is not in the package: run scripts/copy_capture.py") from missing
        if _API not in read:
            raise RuntimeError("delta-qa-capture.js is not the capture script: it declares no DeltaQaCapture")
        _script = read
    return _script


@dataclass(frozen=True)
class PageFunction:
    params: Tuple[str, ...]
    body: str


def capture(name: str) -> PageFunction:
    return PageFunction(("args",), f"{capture_script()}\nreturn {_API}.{name}.apply(null, args);")


def capture_on(name: str) -> PageFunction:
    return PageFunction(("element", "args"), f"{capture_script()}\nreturn {_API}.{name}.apply(null, [element].concat(args));")


def lost_drawings_declaration() -> str:
    return f"function (...contexts) {{\n{capture_script()}\nreturn {_API}.lostDrawings(contexts);\n}}"


@dataclass(frozen=True)
class Size:
    width: int
    height: int

    def __str__(self) -> str:
        return f"{self.width}x{self.height}"


@dataclass(frozen=True)
class PageDocument:
    url: str
    depth: int
    handle: Any


class DocumentStillReceivingError(Exception):
    def __init__(self, document_url: str, message: str) -> None:
        super().__init__(message)
        self.document_url = document_url


# The longest wait of an adapter for the page's resize event once it resized the page: the same in every adapter.
RESIZE_TIMEOUT_MS = 10_000

# What the relay asks of an adapter (SeleniumPageDriver, PlaywrightPageDriver):
#   framework(), browser() -> (is Chromium, name), url(), title(), documents() -> the top document first,
#   evaluate(document, fn, args), host_of(document) -> the frame tag, evaluate_on(tag, fn, args), release(tag),
#   document_received(document), open_cdp() -> a session with send(method, params) and close(),
#   viewport(), resize(size), zone_selector_sets(zone, kind, fn), is_page_changing(error).
# The relay closes every session it opens and releases every tag it is given, on every path.

T = TypeVar("T")


def _after_failure(failure: BaseException, cleanup: Callable[[], Any], what: str) -> None:
    """Runs cleanup once a step failed: the step's failure stays the one raised, the cleanup's is noted on it."""
    try:
        cleanup()
    except Exception as error:  # noted on the failure raised, never dropped
        failure.__notes__ = [*getattr(failure, "__notes__", []), f"{what} also failed: {error!r}"]


def then_always(body: Callable[[], T], cleanup: Callable[[], Any], what: str) -> T:
    """Runs body, then cleanup whatever happens: a failure of the cleanup is noted on the body's, or raised when the body succeeded."""
    try:
        value = body()
    except BaseException as failure:
        _after_failure(failure, cleanup, what)
        raise
    cleanup()
    return value


# --- The page --------------------------------------------------------------------------------------------

@dataclass(frozen=True)
class PageSnapshot:
    url: str
    title: str
    html: str
    engine_styles: str
    unreadable_canvases: List[str]


def top_of(documents: Sequence[PageDocument]) -> PageDocument:
    if not documents or documents[0].depth != 0:
        raise RuntimeError("The adapter listed no top document first: the page has none to take")
    return documents[0]


def take_snapshot(driver) -> PageSnapshot:
    """Takes the page. On every path: notes erased, frame marks taken off, frame tags released, WebGL contexts released, the session closed."""
    session = driver.open_cdp()
    # The contexts listed stay held by the page's protocol until their group is released.
    return then_always(lambda: then_always(lambda: _take(driver, session, _held_contexts(session)),
                                           lambda: session.send("Runtime.releaseObjectGroup", {"objectGroup": _HELD_CONTEXTS}),
                                           "Releasing the WebGL contexts held"),
                       session.close, "Closing the session of Chromium's protocol")


def _take(driver, session, contexts: List[str]) -> PageSnapshot:
    """Takes the page, the notes erased from every document on every path — those of a pass that failed halfway included."""
    refused: List[str] = []
    try:
        for result in _in_every_document(driver, "note"):
            refused.extend(result or [])
        documents = driver.documents()
        top = top_of(documents)
        unreadable = refused + _lost_drawings(session, contexts)
        read: List[Dict[str, str]] = []
        marked: List[Any] = []
        try:
            _read_frames(driver, documents, read, marked)
            url = driver.url()
            title = driver.title()
            html = driver.evaluate(top, capture("serialize"), [read])
        finally:
            _unmark(driver, marked)
        engine_styles = driver.evaluate(top, capture("engineStyles"), [])
        snapshot = PageSnapshot(url, title, html, engine_styles, unreadable)
    except BaseException as failure:
        _erase_notes_after(driver, failure)
        raise
    _in_every_document(driver, "eraseNotes")
    return snapshot


def _erase_notes_after(driver, failure: BaseException) -> None:
    """Erases the notes once the take failed: the failure of the take stays the one raised, the erase's is noted on it."""
    _after_failure(failure, lambda: _in_every_document(driver, "eraseNotes"), "Erasing the notes of the page")


def _unmark(driver, marked: List[Any]) -> None:
    """Takes the mark off every frame marked and releases its tag, even when one refuses: the first failure is raised, the others noted on it."""
    failure: Optional[BaseException] = None
    for element in marked:
        for step in (lambda: driver.evaluate_on(element, capture_on("unmarkFrame"), []), lambda: driver.release(element)):
            try:
                step()
            except Exception as error:  # every frame is unmarked and released before the first failure is raised
                if failure is None:
                    failure = error
                else:
                    failure.__notes__ = [*getattr(failure, "__notes__", []), f"Another frame tag also failed: {error!r}"]
    if failure is not None:
        raise failure


_HELD_CONTEXTS = "delta-qa-vision-held-contexts"


def _held_contexts(session) -> List[str]:
    canvas = session.send("Runtime.evaluate", {"expression": "document.querySelector('canvas') !== null", "returnByValue": True})["result"]
    if canvas.get("value") is not True:
        return []
    lists = []
    for kind in ("WebGLRenderingContext", "WebGL2RenderingContext"):
        prototype = session.send("Runtime.evaluate", {"expression": f"globalThis.{kind}?.prototype", "objectGroup": _HELD_CONTEXTS})["result"].get("objectId")
        if prototype is not None:
            lists.append(session.send("Runtime.queryObjects", {"prototypeObjectId": prototype, "objectGroup": _HELD_CONTEXTS})["objects"]["objectId"])
    return lists


def _lost_drawings(session, lists: List[str]) -> List[str]:
    if not lists:
        return []
    named = session.send("Runtime.callFunctionOn", {"objectId": lists[0], "functionDeclaration": lost_drawings_declaration(),
                                                    "arguments": [{"objectId": one} for one in lists], "returnByValue": True})
    if named.get("exceptionDetails") is not None:
        raise RuntimeError(f"The page refused to name its lost WebGL drawings: {named['exceptionDetails']}")
    return list(named["result"].get("value") or [])


def _in_every_document(driver, name: str) -> List[Any]:
    documents = driver.documents()
    results = [driver.evaluate(top_of(documents), capture(name), [True] if name == "note" else [])]
    for document in documents[1:]:
        try:
            results.append(driver.evaluate(document, capture(name), []))
        except Exception as error:  # a frame the page is changing (navigating, removed) is left out of the check
            if not driver.is_page_changing(error):
                raise
    return results


def _read_frames(driver, documents: Sequence[PageDocument], read: List[Dict[str, str]], marked: List[Any]) -> None:
    for frame in sorted((d for d in documents if d.depth > 0), key=lambda d: -d.depth):
        try:
            _read_frame(driver, frame, read, marked)
        except Exception as error:  # a frame the page is changing (navigating, removed) is left out of the check
            if not driver.is_page_changing(error):
                raise


def _read_frame(driver, frame: PageDocument, read: List[Dict[str, str]], marked: List[Any]) -> None:
    """Reads one frame and marks its tag. The tag is released on every path but one: once marked, it is marked's, released by _unmark."""
    element = driver.host_of(frame)

    def marking() -> bool:
        html = driver.evaluate(frame, capture("serialize"), [[]])
        if html == "":
            return False
        mark = str(uuid.uuid4())
        # An ATTRIBUTE navigates nothing — a srcdoc on the live frame would destroy its widget.
        driver.evaluate_on(element, capture_on("markFrame"), [mark])
        marked.append(element)
        read.append({"mark": mark, "html": html, "url": frame.url})
        return True

    try:
        handed_over = marking()
    except BaseException as failure:
        _after_failure(failure, lambda: driver.release(element), "Releasing the frame tag")
        raise
    if not handed_over:
        driver.release(element)


# --- The environment ---------------------------------------------------------------------------------------

def _environment_of(driver) -> Dict[str, Any]:
    return driver.evaluate(top_of(driver.documents()), capture("environment"), [])


def _require_chromium(driver) -> None:
    chromium, name = driver.browser()
    if not chromium:
        raise UnsupportedBrowserError(name)


def read_environment(driver) -> Dict[str, Any]:
    _require_chromium(driver)
    read = _environment_of(driver)
    if read["devicePixelRatio"] != 1:
        raise UnsupportedDensityError(read["devicePixelRatio"])
    if not (read["width"] > 0 and read["height"] > 0 and read["language"] and read["timezone"]):
        raise RuntimeError(f"The browser of the test gives no environment to open a launch in: {read}")
    return {"browser": "CHROMIUM", "width": int(read["width"]), "height": int(read["height"]), "language": read["language"],
            "timezone": read["timezone"], "colorScheme": "DARK" if read["dark"] else "LIGHT"}


def require_page(driver) -> None:
    _require_chromium(driver)
    density = _environment_of(driver)["devicePixelRatio"]
    if density != 1:
        raise UnsupportedDensityError(density)


# --- The zones ---------------------------------------------------------------------------------------------

MAX_ZONES = 100


def designate_zones(driver, ignore: Sequence[Any], check: Sequence[Any], size: Optional[Size]) -> Optional[Dict[str, Any]]:
    zones = {kind: _designate(driver, kind, designated, size) for kind, designated in (("ignore", ignore), ("check", check))}
    zones = {kind: found for kind, found in zones.items() if found}
    return zones or None


def _designate(driver, kind: str, designated: Sequence[Any], size: Optional[Size]) -> List[Dict[str, Any]]:
    zones = []
    for zone in designated:
        described, sets = driver.zone_selector_sets(zone, kind, capture("selectorSets"))
        if not sets:
            raise ZoneNotFoundError(kind, described, None if size is None else str(size))
        for selector_set in sets:
            if selector_set is None:
                raise TypeError(f"The zone to {kind} {described} designates an element of a frame: a zone is an element of the page itself")
            zones.append({"selectorSet": selector_set})
    if len(zones) > MAX_ZONES:
        raise ValueError(f"The zones to {kind} designate {len(zones)} elements, more than the {MAX_ZONES} Delta-QA admits in a check")
    return zones


# --- The resources -----------------------------------------------------------------------------------------

UNTYPED_BYTES = "application/octet-stream"
ANIMATED_IMAGE_MESSAGE_TYPE = "image/svg+xml"
MAX_RESOURCE_BYTES = 31_457_280
MAX_RESOURCES = 10_000
_COPIED = {"Image", "Font"}
_NO_COPY = ("Content unavailable", "No resource with given URL found")
_REDIRECTIONS = {301, 302, 303, 307, 308}
_MAX_REDIRECTIONS = 20
_OUTSIDE_TIMEOUT_S = 30


def sha256_hex(data: bytes) -> str:
    """The SHA-256 of bytes, lowercase hexadecimal — the form the gate compares."""
    return hashlib.sha256(data).hexdigest()


@dataclass(frozen=True)
class ReadResource:
    url: str
    status: int
    content_type: Optional[str]
    data: bytes
    sha256: str


@dataclass(frozen=True)
class _Answered:
    url: str
    final_url: str
    status: int
    content_type_header: str
    data: bytes


_UNREACHABLE = object()
# The types the browser used, by page, as read at its checks: a later check finds the type of a copy the browser no longer lists.
_TYPES_SEEN: "weakref.WeakKeyDictionary[Any, Dict[str, str]]" = weakref.WeakKeyDictionary()


class _BrowserView:
    def __init__(self, driver, session) -> None:
        self.driver = driver
        self.session = session
        self.types = _TYPES_SEEN.setdefault(driver, {})
        self.held: Dict[str, Dict[str, str]] = {}
        self.received = False
        self.enabled = False
        self._walk(self.session.send("Page.getResourceTree", {})["frameTree"])

    def _walk(self, tree: Mapping[str, Any]) -> None:
        frame_id = tree["frame"]["id"]
        for resource in tree.get("resources", []):
            address = resource["url"].split("#", 1)[0]
            kind = _base_type(resource.get("mimeType", ""))
            if kind:
                self.types[address] = kind
            if resource["type"] in _COPIED and not resource.get("failed") and not resource.get("canceled") and address not in self.held:
                self.held[address] = {"frameId": frame_id, "url": resource["url"]}
        for child in tree.get("childFrames", []):
            self._walk(child)

    def copy_of(self, url: str) -> Optional[bytes]:
        where = self.held.get(url)
        if where is None:
            return None
        if not self.received:
            _documents_received(self.driver, url)
            self.received = True
        try:
            if not self.enabled:
                # Never disabled after: under Selenium the session is ChromeDriver's own, and disabling the Page domain would break the driver;
                # a session of its own (Playwright) takes the domain with it when it is closed.
                self.session.send("Page.enable", {})
                self.enabled = True
            content = self.session.send("Page.getResourceContent", where)
        except Exception as error:  # the protocol's refusal is read: no copy, or a named failure
            if any(marker in str(error) for marker in _NO_COPY):
                return None
            raise ResourceUnreadableError(url, f"the browser's copy could not be read — {error}") from error
        if not content.get("base64Encoded"):
            raise ResourceUnreadableError(url, "the browser gave its copy as text, not as the bytes it received")
        return base64.b64decode(content["content"])


def _documents_received(driver, url: str) -> None:
    for document in driver.documents():
        try:
            driver.document_received(document)
        except DocumentStillReceivingError as still:
            raise ResourceUnreadableError(url, "the browser gives its copy once every document of the page is received, and the frame "
                                               f"{still.document_url} was still receiving its document at the page load timeout — {still}") from still
        except Exception as error:  # a document leaving the page is not waited for
            if not driver.is_page_changing(error):
                raise


def read_resources(driver, engine_styles: str) -> Tuple[List[ReadResource], List[str]]:
    """Reads every resource the page cites. The session of the browser's view is closed on every path."""
    session = driver.open_cdp()
    return then_always(lambda: _read_resources(driver, engine_styles, _BrowserView(driver, session)), session.close,
                       "Closing the session of Chromium's protocol")


def _read_resources(driver, engine_styles: str, browser: _BrowserView) -> Tuple[List[ReadResource], List[str]]:
    read: Dict[str, Tuple[_Answered, Optional[str]]] = {}
    tried: set = set()
    unreachable: List[str] = []
    documents = driver.documents()
    top = top_of(documents)
    user_agent = _environment_of(driver)["userAgent"]
    for document in documents:
        try:
            cited = driver.evaluate(document, capture("cited"), [engine_styles if document.depth == 0 else ""])
            following = list(cited["urls"])
            while following:
                fresh = [url for url in dict.fromkeys(following) if url not in tried]
                tried.update(fresh)
                answered, missed = _read_all(driver, document, cited, fresh, browser, browser.session, user_agent)
                unreachable.extend(missed)
                sheets = []
                for answer in answered:
                    content_type = _typed(answer, browser.types)
                    if content_type == "text/css":
                        sheets.append({"base64": base64.b64encode(answer.data).decode("ascii"), "contentType": answer.content_type_header,
                                       "url": answer.final_url})
                    read[answer.url] = (answer, content_type)
                following = [url for urls in driver.evaluate(top, capture("sheetsCited"), [sheets]) for url in urls] if sheets else []
        except Exception as error:  # a document the page is changing is left, as the snapshot leaves it
            if not driver.is_page_changing(error):
                raise
    return _frozen(driver, top, list(read.values())), unreachable


def _frozen(driver, top: PageDocument, read: List[Tuple[_Answered, Optional[str]]]) -> List[ReadResource]:
    head = driver.evaluate(top, capture("headBytes"), [])
    may = driver.evaluate(top, capture("mayBeAnimated"), [[base64.b64encode(answer.data[:head]).decode("ascii") for answer, _ in read]]) if read else []
    candidates = [index for index, maybe in enumerate(may) if maybe is True]
    stills = driver.evaluate(top, capture("stills"), [[base64.b64encode(read[index][0].data).decode("ascii") for index in candidates]]) if candidates else []
    still_of = {index: svg for index, svg in zip(candidates, stills) if isinstance(svg, str)}
    resources = []
    for index, (answer, content_type) in enumerate(read):
        svg = still_of.get(index)
        data = answer.data if svg is None else svg.encode("utf-8")
        resources.append(ReadResource(answer.url, answer.status, content_type if svg is None else ANIMATED_IMAGE_MESSAGE_TYPE, data, sha256_hex(data)))
    return resources


def _typed(answer: _Answered, types: Mapping[str, str]) -> Optional[str]:
    from_site = _base_type(answer.content_type_header)
    return from_site or types.get(answer.url) or types.get(answer.final_url)


def _base_type(header: str) -> str:
    return header.split(";", 1)[0].strip().lower()


def origin_of(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    default = parsed.port is None or (parsed.scheme, parsed.port) in (("http", 80), ("https", 443))
    return f"{parsed.scheme}://{parsed.hostname}" + ("" if default else f":{parsed.port}")


def _read_all(driver, document, cited, urls, browser, session, user_agent) -> Tuple[List[_Answered], List[str]]:
    read: List[_Answered] = []
    read_again = []
    for url in urls:
        data = browser.copy_of(url)
        if data is None:
            read_again.append(url)
        else:
            _add(read, _kept(url, url, 200, "", data))
    own = [url for url in read_again if origin_of(url) == cited["origin"]]
    by_request = [url for url in read_again if origin_of(url) != cited["origin"]]
    for answer in driver.evaluate(document, capture("readInPage"), [own]) if own else []:
        if "failure" in answer:
            raise ResourceUnreadableError(answer["url"], f"the page's fetch failed — {answer['failure']}")
        if "refused" in answer or "redirected" in answer:
            # Refused by the page (its Content Security Policy, or the network), or redirected: read outside the page.
            by_request.append(answer["url"])
            continue
        _add(read, _kept(answer["url"], answer["url"], int(answer["status"]), answer["contentType"], base64.b64decode(answer["base64"])))
    unreachable = []
    for url in by_request:
        answer = _read_outside(session, user_agent, url, cited["url"])
        if answer is _UNREACHABLE:
            unreachable.append(url)
        else:
            _add(read, answer)
    return read, unreachable


class _Late(Exception):
    """The whole answer of an address did not come within the deadline of its read."""


_READ_CHUNK = 65_536


def _get(address: str, headers: Mapping[str, str], url: str) -> Tuple[int, Any, bytes]:
    """One GET, never redirected: its status, its headers and its body. The body is read in chunks, cut beyond the size
    Delta-QA admits; the whole exchange, from the connection to the last byte, is bounded by one deadline."""
    deadline = time.monotonic() + _OUTSIDE_TIMEOUT_S
    parsed = urllib.parse.urlsplit(address)
    connection_class = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    connection = connection_class(parsed.hostname, parsed.port, timeout=_OUTSIDE_TIMEOUT_S)
    response = None
    try:
        connection.request("GET", urllib.parse.urlunsplit(("", "", parsed.path or "/", parsed.query, "")), headers=dict(headers))
        # Held here: the connection lets its socket go to the response when the server closes after it.
        sock = connection.sock
        sock.settimeout(_remaining(deadline))
        response = connection.getresponse()
        declared = response.getheader("content-length")
        if declared is not None and declared.strip().isdigit() and int(declared) > MAX_RESOURCE_BYTES:
            raise ResourceTooLargeError(url, int(declared), MAX_RESOURCE_BYTES)
        chunks: List[bytes] = []
        size = 0
        while True:
            if response.isclosed():
                break
            sock.settimeout(_remaining(deadline))
            chunk = response.read1(_READ_CHUNK)
            if not chunk:
                break
            size += len(chunk)
            if size > MAX_RESOURCE_BYTES:
                raise ResourceTooLargeError(url, size, MAX_RESOURCE_BYTES)
            chunks.append(chunk)
        return response.status, response.headers, b"".join(chunks)
    finally:
        if response is not None:
            response.close()
        connection.close()


def _remaining(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise _Late()
    return remaining


def _read_outside(session, user_agent: str, url: str, referrer: str):
    """Reads an address outside the page as the browser would ask for it: its cookies, its user agent, the Referer of its policy."""
    address = url
    if urllib.parse.urlsplit(address).scheme not in ("http", "https"):
        raise ResourceUnreadableError(url, "only an http(s) address is read outside the page")
    for _ in range(_MAX_REDIRECTIONS + 1):
        headers = {"User-Agent": user_agent}
        cookie = cookie_header(session, address)
        if cookie:
            headers["Cookie"] = cookie
        referer = referer_of(referrer, address)
        if referer is not None:
            headers["Referer"] = referer
        try:
            status, response_headers, data = _get(address, headers, url)
        except (ConnectionError, socket.gaierror, ssl.SSLError):
            return _UNREACHABLE
        except (_Late, TimeoutError) as late:
            raise ResourceUnreadableError(url, f"the SDK's request failed — no whole answer within {_OUTSIDE_TIMEOUT_S * 1000} ms") from late
        except (OSError, http.client.HTTPException) as error:
            raise ResourceUnreadableError(url, f"the SDK's request failed — {error!r}") from error
        location = response_headers.get("location")
        if status in _REDIRECTIONS and location is not None:
            address = urllib.parse.urljoin(address, location)
            if urllib.parse.urlsplit(address).scheme not in ("http", "https"):
                raise ResourceUnreadableError(url, f"redirected outside http(s), to {address}")
            continue
        return _kept(url, address, status, response_headers.get("content-type") or "", data)
    raise ResourceUnreadableError(url, f"more than {_MAX_REDIRECTIONS} redirections, the last to {address}")


def cookie_header(session, address: str) -> str:
    """The Cookie header the browser would send: its cookies for the address, the longest path first (RFC 6265 § 5.4), then by name."""
    cookies = sorted(session.send("Network.getCookies", {"urls": [address]})["cookies"], key=lambda c: (-len(c.get("path", "")), c.get("name", "")))
    return "; ".join(c["value"] if c["name"] == "" else f"{c['name']}={c['value']}" for c in cookies)


def referer_of(document_url: str, target: str) -> Optional[str]:
    """The Referer of the browser's default policy (strict-origin-when-cross-origin)."""
    source = urllib.parse.urlsplit(document_url)
    if source.scheme not in ("http", "https") or (source.scheme == "https" and urllib.parse.urlsplit(target).scheme == "http"):
        return None
    if origin_of(document_url) == origin_of(target):
        return document_url.split("#", 1)[0]
    return origin_of(document_url) + "/"


def _kept(url: str, final_url: str, status: int, content_type_header: str, data: bytes) -> Optional[_Answered]:
    if status < 200 or status >= 300 or not data:
        return None
    return _Answered(url, final_url, status, content_type_header, data)


def _add(read: List[_Answered], answer: Optional[_Answered]) -> None:
    if answer is not None:
        read.append(answer)


def send_missing(gate: VisionGate, resources: Sequence[ReadResource]) -> int:
    if not resources:
        return 0
    if len(resources) > MAX_RESOURCES:
        raise ValueError(f"The page cites {len(resources)} resources, more than the {MAX_RESOURCES} a check admits")
    by_hash: Dict[str, ReadResource] = {}
    for resource in resources:
        if len(resource.data) > MAX_RESOURCE_BYTES:
            raise ResourceTooLargeError(resource.url, len(resource.data), MAX_RESOURCE_BYTES)
        by_hash.setdefault(resource.sha256, resource)
    missing = gate.declare_resources(list(by_hash))
    for digest in missing:
        resource = by_hash[digest]
        gate.send_resource(digest, resource.content_type or UNTYPED_BYTES, resource.data, resource.url)
    return len(missing)


def cited(resource: ReadResource) -> Dict[str, Any]:
    entry: Dict[str, Any] = {"url": resource.url, "method": "GET", "requestBodyHash": "", "status": resource.status}
    if resource.content_type is not None:
        entry["contentType"] = resource.content_type
    entry["sha256"] = resource.sha256
    return entry


# --- The launches ------------------------------------------------------------------------------------------

RESULT_TIMEOUT_S = 15 * 60
POLL_INTERVAL_S = 2


@dataclass(frozen=True)
class TakenPage:
    snapshot: PageSnapshot
    resources: List[ReadResource]
    unreachable: List[str]
    zones: Optional[Dict[str, Any]]


@dataclass(frozen=True)
class SentCheck:
    size: Size
    step: int
    unreadable_canvases: List[str]
    unreachable_resources: List[str]


@dataclass(frozen=True)
class LaunchResult:
    size: Size
    launch_id: str
    result: str
    is_new: bool
    comparison_url: str


def take_page(driver, ignore: Sequence[Any], check: Sequence[Any], size: Optional[Size]) -> TakenPage:
    require_page(driver)
    zones = designate_zones(driver, ignore, check, size)
    snapshot = take_snapshot(driver)
    resources, unreachable = read_resources(driver, snapshot.engine_styles)
    return TakenPage(snapshot, resources, unreachable, zones)


class Launches:
    def __init__(self, gate: VisionGate, launches: List[Tuple[Size, str]], resizes: bool) -> None:
        self.gate = gate
        self.launches = launches
        self.resizes = resizes

    @classmethod
    def open(cls, gate: VisionGate, driver, request: Mapping[str, Any], sizes: Optional[Sequence[Size]]) -> "Launches":
        if sizes is not None:
            _require_sizes(sizes)
        environment = read_environment(driver)
        sent = dict(request)
        if sent.get("baseBranch") is None or sent.get("baseBranch") == sent.get("branch"):
            sent.pop("baseBranch", None)
        launches = []
        for size in sizes if sizes is not None else [Size(environment["width"], environment["height"])]:
            opening = dict(sent, environment=dict(environment, width=size.width, height=size.height))
            launches.append((size, gate.open_launch(opening)["launchId"]))
        return cls(gate, launches, sizes is not None)

    def check(self, driver, name: str, ignore: Sequence[Any], check: Sequence[Any]) -> List[SentCheck]:
        if self.resizes:
            before = driver.viewport()
            taken = []
            try:
                for size, _ in self.launches:
                    driver.resize(size)
                    taken.append(take_page(driver, ignore, check, size))
            finally:
                driver.resize(before)
        else:
            taken = [take_page(driver, ignore, check, None)]
        unique: Dict[str, ReadResource] = {}
        for page in taken:
            for resource in page.resources:
                unique.setdefault(resource.sha256, resource)
        send_missing(self.gate, list(unique.values()))
        sent = []
        for (size, launch_id), page in zip(self.launches, taken):
            request: Dict[str, Any] = {"name": name, "url": page.snapshot.url, "title": page.snapshot.title, "html": page.snapshot.html,
                                       "engineStyles": page.snapshot.engine_styles, "resources": [cited(r) for r in page.resources]}
            if page.zones is not None:
                request["zones"] = page.zones
            added = self.gate.add_check(launch_id, request)
            sent.append(SentCheck(size, int(added["step"]), page.snapshot.unreadable_canvases, page.unreachable))
        return sent

    def close(self) -> List[LaunchResult]:
        for _, launch_id in self.launches:
            try:
                self.gate.close_launch(launch_id)
            except DeltaQaApiError as refused:
                if refused.code != "LAUNCH_CLOSED":
                    raise
                # Already closed by Delta-QA: its result is read the same way.
        results = []
        for size, launch_id in self.launches:
            read = self._wait_for_result(launch_id)
            results.append(LaunchResult(size, launch_id, read["result"], bool(read.get("isNew")), read["comparisonUrl"]))
        return results

    def _wait_for_result(self, launch_id: str) -> Dict[str, Any]:
        deadline = time.monotonic() + RESULT_TIMEOUT_S
        last = None
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise LaunchResultTimeoutError(launch_id, RESULT_TIMEOUT_S, last)
            read = self.gate.read_launch(launch_id, remaining)
            last = read["result"]
            if last != "RUNNING":
                return read
            time.sleep(min(POLL_INTERVAL_S, max(deadline - time.monotonic(), 0)))


def commit_url(result: LaunchResult, commit: str) -> str:
    suffix = f"/comparisons/{result.launch_id}"
    if not result.comparison_url.endswith(suffix):
        raise RuntimeError(f"Delta-QA gave launch {result.launch_id} the comparison address {result.comparison_url}, not <app>{suffix}: "
                           f"the SDK cannot compose the link of commit {commit}")
    return f"{result.comparison_url[:-len(suffix)]}/ci/commit/{urllib.parse.quote(commit, safe='')}"


def _require_sizes(sizes: Sequence[Size]) -> None:
    if not sizes:
        raise ValueError("sizes is empty: declare at least one size, or leave sizes out to take the page at its own size")
    seen = set()
    for size in sizes:
        if size.width <= 0 or size.height <= 0:
            raise ValueError(f"A size is two whole numbers of CSS points above 0, got {size}")
        if size in seen:
            raise ValueError(f"The size {size} is declared twice: each size is one launch")
        seen.add(size)

