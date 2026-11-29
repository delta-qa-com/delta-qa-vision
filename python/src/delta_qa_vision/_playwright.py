"""The page of a Playwright test (the sync API, playwright.sync_api.Page) as the relay takes it — the steps of the
Playwright adapter of the JavaScript SDK: Playwright evaluates in each frame, a frame of another origin included, and
opens a session of Chromium's protocol on the page (new_cdp_session), detached when the relay closes it.

Playwright is imported only here, and only once a Playwright page is given."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Sequence, Tuple

from ._relay import RESIZE_TIMEOUT_MS, DocumentStillReceivingError, PageDocument, PageFunction, Size, capture, then_always

# The Chromium family, as a user agent names it — for a persistent context, which has no browser object.
_CHROMIUM_AGENT = re.compile(r"\b(Chrome|Chromium|HeadlessChrome|Edg)/")
# What Playwright says when the page changed under a call.
_CHANGING = ("Execution context was destroyed", "Frame was detached", "Object doesn't exist")
# The resize listener is named on the window, so that the page is left without it on every path.
_LISTEN_RESIZE = ("() => { const listening = { fired: false }; listening.listener = () => { listening.fired = true; };"
                  " window.addEventListener('resize', listening.listener, { once: true }); window.__deltaQaResized = listening; }")
_RESIZED = "() => window.__deltaQaResized !== undefined && window.__deltaQaResized.fired === true"
_FORGET_RESIZE = ("() => { const listening = window.__deltaQaResized;"
                  " if (listening !== undefined) { window.removeEventListener('resize', listening.listener); delete window.__deltaQaResized; } }")


class _Session:
    """A session of Chromium's protocol of its own, opened for the relay and detached when the relay closes it."""

    def __init__(self, session) -> None:
        self._session = session

    def send(self, method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._session.send(method, params)

    def close(self) -> None:
        self._session.detach()


class PlaywrightPageDriver:
    def __init__(self, page) -> None:
        self._page = page

    def framework(self) -> str:
        return "Playwright"

    def browser(self) -> Tuple[bool, str]:
        browser = self._page.context.browser
        if browser is None:
            # A persistent context has no browser object: its pages tell their engine by their user agent.
            user_agent = str(self._page.evaluate("() => navigator.userAgent"))
            return bool(_CHROMIUM_AGENT.search(user_agent)) and "Firefox/" not in user_agent, user_agent
        name = browser.browser_type.name
        return name == "chromium", f"{name} {browser.version}"

    def url(self) -> str:
        return self._page.url

    def title(self) -> str:
        return self._page.title()

    def documents(self) -> List[PageDocument]:
        top = self._page.main_frame
        documents = [PageDocument(top.url, 0, top)]
        for frame in self._page.frames:
            if frame is top or frame.url == "":
                # No document arrived in this frame: its reading would never answer, the page closed included.
                continue
            documents.append(PageDocument(frame.url, _depth_of(frame), frame))
        return documents

    def evaluate(self, document: PageDocument, fn: PageFunction, args: Sequence[Any]) -> Any:
        return document.handle.evaluate(_source(fn), list(args))

    def host_of(self, document: PageDocument):
        return document.handle.frame_element()

    def evaluate_on(self, element, fn: PageFunction, args: Sequence[Any]) -> Any:
        return element.evaluate(_source(fn), list(args))

    def release(self, element) -> None:
        element.dispose()

    def document_received(self, document: PageDocument) -> None:
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError
        frame = document.handle
        try:
            # Bounded by the navigation timeout of the page.
            frame.wait_for_load_state("domcontentloaded")
        except PlaywrightTimeoutError as late:
            raise DocumentStillReceivingError(frame.url, late.message) from late

    def open_cdp(self) -> _Session:
        return _Session(self._page.context.new_cdp_session(self._page))

    def viewport(self) -> Size:
        size = self._page.viewport_size
        if size is not None:
            return Size(int(size["width"]), int(size["height"]))
        # A context without a viewport: the page is as large as its window.
        width, height = self._page.evaluate("() => [window.innerWidth, window.innerHeight]")
        return Size(int(width), int(height))

    def resize(self, size: Size) -> None:
        if self.viewport() == size:
            return
        from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

        def resized() -> None:
            self._page.set_viewport_size({"width": size.width, "height": size.height})
            try:
                # The handle of the wait holds a value of the page: let go of it at once.
                self._page.wait_for_function(_RESIZED, timeout=RESIZE_TIMEOUT_MS).dispose()
            except PlaywrightTimeoutError as late:
                raise RuntimeError(f"The page never applied the size {size}: no resize event came within {RESIZE_TIMEOUT_MS} ms") from late

        self._page.evaluate(_LISTEN_RESIZE)
        then_always(resized, lambda: self._page.evaluate(_FORGET_RESIZE), "Removing the resize listener")

    def zone_selector_sets(self, zone: Any, kind: str, fn: PageFunction) -> Tuple[str, List[Any]]:
        from playwright.sync_api import ElementHandle, Locator
        if isinstance(zone, str):
            return f'selector "{zone}"', _of_locator(self._page.locator(zone), fn)
        if isinstance(zone, Locator):
            if zone.page is not self._page:
                raise ValueError(f"The zone to {kind} {zone} is a locator of another page: designate the zones on the page of the test")
            return str(zone), _of_locator(zone, fn)
        if isinstance(zone, ElementHandle):
            described = f"element {zone}"
            frame = zone.owner_frame()
            if frame is None:
                return described, []
            if frame.page is not self._page:
                raise ValueError(f"The zone to {kind} {described} is an element of another page: designate the zones on the page of the test")
            connected = frame.evaluate(_source(capture("connected")), [[zone]])
            if connected[0] is not True:
                return described, []
            return described, frame.evaluate(_source(fn), [[zone]])
        raise TypeError(f"A zone of a Playwright test is a selector, a Locator or an ElementHandle, got {zone!r}")

    def is_page_changing(self, error: BaseException) -> bool:
        from playwright.sync_api import Error as PlaywrightError
        return isinstance(error, PlaywrightError) and any(marker in error.message for marker in _CHANGING)


def _of_locator(locator, fn: PageFunction) -> List[Any]:
    # evaluate_all calls the function with the elements first: they become the one argument of fn.
    return locator.evaluate_all(f"function (elements) {{ return ({_source(fn)})([elements]); }}")


def _source(fn: PageFunction) -> str:
    """A function of the page as Playwright sends it: its source, which carries the capture script."""
    return f"function ({', '.join(fn.params)}) {{\n{fn.body}\n}}"


def _depth_of(frame) -> int:
    hops = 0
    parent = frame.parent_frame
    while parent is not None:
        hops += 1
        parent = parent.parent_frame
    return hops


def is_sync_page(driver: Any) -> bool:
    """Whether driver is a page of Playwright's sync API — read without importing Playwright when the driver is not one of its objects."""
    if not any(kind.__module__.startswith("playwright.") for kind in type(driver).__mro__):
        return False
    from playwright.sync_api import Page
    return isinstance(driver, Page)


def is_async_page(driver: Any) -> bool:
    if not any(kind.__module__.startswith("playwright.") for kind in type(driver).__mro__):
        return False
    from playwright.async_api import Page
    return isinstance(driver, Page)
