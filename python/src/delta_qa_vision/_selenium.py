"""The page of a Selenium test as the relay takes it — the steps of the selenium-webdriver adapter of the JavaScript
SDK, the same in every Selenium SDK. WebDriver evaluates in one document at a time: the adapter switches to a frame
by its tag, a frame of another origin included, comes back to the top document after each call — where the test must
be when it checks — and takes off the mark ChromeDriver leaves on each frame tag it switched into. Chromium's protocol
is ChromeDriver's (execute_cdp_cmd)."""

from __future__ import annotations

import re
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple, TypeVar

from ._relay import RESIZE_TIMEOUT_MS, DocumentStillReceivingError, PageDocument, PageFunction, Size, capture, then_always

_FRAME_TAGS = """const tags = [];
const walk = (root) => {
  for (const element of root.querySelectorAll("*")) {
    if (element.localName === "iframe" || element.localName === "frame") tags.push(element);
    if (element.shadowRoot) walk(element.shadowRoot);
  }
};
walk(document);
return tags;"""
_DRIVER_MARK = "cd_frame_id_"
_CHROMIUM = re.compile(r"^(chrome|chromium|msedge|microsoftedge|chrome-headless-shell)$", re.IGNORECASE)
_CHANGING = ("stale element", "no such frame", "execution context was destroyed")
# The resize listener is named on the window, so that the page is left without it on every path.
_LISTEN_RESIZE = ("window.__deltaQaResized = new Promise((resolve) => {"
                  " window.__deltaQaOnResize = () => resolve(true);"
                  " window.addEventListener('resize', window.__deltaQaOnResize, { once: true }); });")
# The timeout's timer is named on the window too: the forgetting clears it, the page keeps none.
_WAIT_RESIZE = (f"return Promise.race([window.__deltaQaResized,"
                f" new Promise((resolve) => {{ window.__deltaQaResizeTimer ="
                f" setTimeout(() => resolve(false), {RESIZE_TIMEOUT_MS}); }})]);")
_FORGET_RESIZE = ("if (window.__deltaQaOnResize) window.removeEventListener('resize', window.__deltaQaOnResize);"
                  " clearTimeout(window.__deltaQaResizeTimer);"
                  " delete window.__deltaQaOnResize; delete window.__deltaQaResized; delete window.__deltaQaResizeTimer;")

R = TypeVar("R")


class _Session:
    def __init__(self, driver) -> None:
        self._driver = driver

    def send(self, method: str, params: Dict[str, Any]) -> Dict[str, Any]:
        return self._driver.execute_cdp_cmd(method, params)

    def close(self) -> None:
        """ChromeDriver's session is the driver's own: there is nothing of the SDK's to close."""


class _Host:
    def __init__(self, parent: Tuple[int, ...], element: Any) -> None:
        self.parent = parent
        self.element = element


class SeleniumPageDriver:
    def __init__(self, driver) -> None:
        self._driver = driver
        self._natural: Optional[Size] = None

    def framework(self) -> str:
        return "Selenium"

    def browser(self) -> Tuple[bool, str]:
        capabilities = self._driver.capabilities
        name = capabilities.get("browserName") or ""
        return bool(_CHROMIUM.match(name)), f"{name} {capabilities.get('browserVersion') or ''}".strip()

    def url(self) -> str:
        return self._driver.current_url

    def title(self) -> str:
        return self._driver.title

    def documents(self) -> List[PageDocument]:
        self._require_top()
        documents = [PageDocument(str(self._driver.execute_script("return document.URL")), 0, ())]
        self._walk((), documents)
        return documents

    def _walk(self, path: Tuple[int, ...], documents: List[PageDocument]) -> None:
        tags = self._within(path, lambda: self._driver.execute_script(_FRAME_TAGS))
        for rank in range(len(tags)):
            child = path + (rank,)
            try:
                url = str(self._within(child, lambda: self._driver.execute_script("return document.URL")))
            except Exception as error:  # a frame the page is changing is left
                if self.is_page_changing(error):
                    continue
                raise
            documents.append(PageDocument(url, len(child), child))
            self._walk(child, documents)

    def evaluate(self, document: PageDocument, fn: PageFunction, args: Sequence[Any]) -> Any:
        return self._within(document.handle, lambda: self._driver.execute_script(_script(fn, 1), list(args)))

    def host_of(self, document: PageDocument) -> _Host:
        path = document.handle
        parent = path[:-1]
        tags = self._within(parent, lambda: self._driver.execute_script(_FRAME_TAGS))
        if path[-1] >= len(tags):
            from selenium.common.exceptions import NoSuchFrameException
            raise NoSuchFrameException(f"Frame was detached: the frame {document.url} has no tag in its parent any more")
        return _Host(parent, tags[path[-1]])

    def evaluate_on(self, element: _Host, fn: PageFunction, args: Sequence[Any]) -> Any:
        return self._within(element.parent, lambda: self._driver.execute_script(_script(fn, 2), element.element, list(args)))

    def release(self, element: _Host) -> None:
        """A WebElement holds nothing in the page: there is nothing to release."""

    def document_received(self, document: PageDocument) -> None:
        timeout_s = self._driver.timeouts.page_load
        deadline = time.monotonic() + timeout_s
        while True:
            state = self._within(document.handle, lambda: self._driver.execute_script("return document.readyState"))
            if state != "loading":
                return
            if time.monotonic() > deadline:
                raise DocumentStillReceivingError(document.url, f"still loading after the page load timeout of {int(timeout_s * 1000)} ms")
            time.sleep(0.05)

    def open_cdp(self) -> _Session:
        if not hasattr(self._driver, "execute_cdp_cmd"):
            raise TypeError("This WebDriver gives no access to Chromium's protocol (execute_cdp_cmd): Delta-QA Vision takes the page through it"
                            " — drive Chrome, Chromium or Edge with webdriver.Chrome() or webdriver.Edge()")
        return _Session(self._driver)

    def viewport(self) -> Size:
        width, height = self._driver.execute_script("return [window.innerWidth, window.innerHeight]")
        return Size(int(width), int(height))

    def resize(self, size: Size) -> None:
        current = self.viewport()
        if current == size:
            return
        if self._natural is None:
            self._natural = current
        session = self.open_cdp()

        def resized() -> None:
            if self._natural == size:
                # Back to the size the page had: the emulation is taken off, the window shows the page again.
                session.send("Emulation.clearDeviceMetricsOverride", {})
                self._natural = None
            else:
                # The size of the page itself, not of the window: what Playwright and Puppeteer set too.
                session.send("Emulation.setDeviceMetricsOverride", {"width": size.width, "height": size.height, "deviceScaleFactor": 1, "mobile": False})
            if self._driver.execute_script(_WAIT_RESIZE) is not True:
                raise RuntimeError(f"The page never applied the size {size}: no resize event came within {RESIZE_TIMEOUT_MS} ms")

        def listened() -> None:
            self._driver.execute_script(_LISTEN_RESIZE)
            then_always(resized, lambda: self._driver.execute_script(_FORGET_RESIZE), "Removing the resize listener")

        then_always(listened, session.close, "Closing the session of Chromium's protocol")

    def zone_selector_sets(self, zone: Any, kind: str, fn: PageFunction) -> Tuple[str, List[Any]]:
        from selenium.common.exceptions import StaleElementReferenceException
        from selenium.webdriver.common.by import By
        from selenium.webdriver.remote.webelement import WebElement
        self._require_top()
        if isinstance(zone, str):
            described = f'css selector "{zone}"'
            elements = self._driver.find_elements(By.CSS_SELECTOR, zone)
        elif isinstance(zone, tuple) and len(zone) == 2 and all(isinstance(part, str) for part in zone):
            described = f"{zone[0]} {zone[1]!r}"
            elements = self._driver.find_elements(*zone)
        elif isinstance(zone, WebElement):
            described = f"element {zone}"
            try:
                connected = self._driver.execute_script(_script(capture("connected"), 1), [[zone]])
            except StaleElementReferenceException:
                return described, []
            elements = [zone] if connected[0] is True else []
        else:
            raise TypeError(f"A zone of a Selenium test is a CSS selector, a (By, value) locator or a WebElement, got {zone!r}")
        if not elements:
            return described, []
        return described, self._driver.execute_script(_script(fn, 1), [elements])

    def is_page_changing(self, error: BaseException) -> bool:
        from selenium.common.exceptions import NoSuchFrameException, StaleElementReferenceException
        if isinstance(error, (StaleElementReferenceException, NoSuchFrameException)):
            return True
        message = str(error).lower()
        return any(marker in message for marker in _CHANGING)

    def _within(self, path: Tuple[int, ...], call: Callable[[], R]) -> R:
        """Runs call in the document at path, then comes back to the top document, taking ChromeDriver's marks off."""
        reached = 0
        try:
            reached = self._switch_to(path)
            return call()
        finally:
            if path:
                self._driver.switch_to.default_content()
                # The deepest mark first: reaching a parent marks again the tags above it, taken off after.
                for level in range(reached - 1, -1, -1):
                    self._switch_to(path[:level])
                    self._driver.execute_script(_FRAME_TAGS.replace("return tags;", "") + f"\ntags[arguments[0]]?.removeAttribute('{_DRIVER_MARK}');",
                                                path[level])
                    self._driver.switch_to.default_content()

    def _switch_to(self, path: Tuple[int, ...]) -> int:
        reached = 0
        for rank in path:
            tags = self._driver.execute_script(_FRAME_TAGS)
            if rank >= len(tags):
                from selenium.common.exceptions import NoSuchFrameException
                raise NoSuchFrameException("no such frame: the frame tag left the page")
            self._driver.switch_to.frame(tags[rank])
            reached += 1
        return reached

    def _require_top(self) -> None:
        """The test checks from the top document: the adapter could not give a frame back, which WebDriver does not name."""
        if self._driver.execute_script("return window === window.top") is not True:
            raise RuntimeError("The test is in a frame (driver.switch_to.frame): check from the top document, "
                               "after driver.switch_to.default_content()")


def _script(fn: PageFunction, arity: int) -> str:
    """A function of the page called by WebDriver: its source, then the arguments of execute_script."""
    args = ", ".join(f"arguments[{index}]" for index in range(arity))
    return f"return (function ({', '.join(fn.params)}) {{\n{fn.body}\n}}).call(null, {args});"
