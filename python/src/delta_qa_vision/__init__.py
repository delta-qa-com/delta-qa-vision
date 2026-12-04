"""Delta-QA Vision for Python: a Selenium or Playwright test (Chrome, Chromium, Edge) sends its pages to Delta-QA and reads the verdict.

    with delta_qa_vision.open(driver_or_page, VisionSettings(id="checkout", name="Checkout", commit=sha, branch=branch)) as vision:
        vision.check("Cart", CheckSettings(ignore=["#now"]))
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass, field
from typing import Any, List, Mapping, Optional, Sequence, Set

from ._gate import VisionGate
from ._relay import LaunchResult, Launches, SentCheck, Size, commit_url
from ._playwright import PlaywrightPageDriver, is_async_page, is_sync_page
from ._selenium import SeleniumPageDriver
from .errors import (DeltaQaApiError, DeltaQaConfigurationError, DeltaQaUnreachableError, DuplicateCheckNameError, LaunchResultTimeoutError,
                     ResourceTooLargeError, ResourceUnreadableError, UnsupportedBrowserError, UnsupportedDensityError, VisionTestFailedError,
                     ZoneNotFoundError)

__all__ = ["open", "VisionSettings", "CheckSettings", "VisionTest", "VisionCheck", "VisionResults", "Size", "LaunchResult", "SentCheck",
           "DeltaQaApiError", "DeltaQaConfigurationError", "DeltaQaUnreachableError", "DuplicateCheckNameError", "LaunchResultTimeoutError",
           "ResourceTooLargeError", "ResourceUnreadableError", "UnsupportedBrowserError", "UnsupportedDensityError", "VisionTestFailedError",
           "ZoneNotFoundError"]

_PASSING = {"NEW", "PASSED"}


def _require_text(value: Any, setting: str, optional: bool = False) -> None:
    if value is None and optional:
        return
    if not isinstance(value, str) or value == "":
        none = ", or None when there is none" if optional else ""
        raise ValueError(f"The setting {setting} of a Vision test is a text that is not empty{none}")


@dataclass(frozen=True, kw_only=True)
class VisionSettings:
    """A Vision test: its id (its reference across runs), its name, the commit and the branch it tests; its tag and base branch.

    Every setting is given by its name: two texts side by side, such as the tag and the branch, are never taken one for the other."""

    id: str
    name: str
    commit: str
    branch: str
    tag: Optional[str] = None
    base_branch: Optional[str] = None
    app: Optional[str] = None
    sizes: Optional[Sequence[Size]] = None

    def __post_init__(self) -> None:
        for setting in ("id", "name", "commit"):
            _require_text(getattr(self, setting), setting)
        if not isinstance(self.branch, str) or self.branch == "":
            raise ValueError("The setting branch of a Vision test is required, a text that is not empty — the branch tested, "
                             f"e.g. GITHUB_HEAD_REF or GITHUB_REF_NAME, CI_COMMIT_BRANCH; got {self.branch!r}")
        for setting in ("tag", "base_branch", "app"):
            _require_text(getattr(self, setting), setting, optional=True)
        if self.sizes is not None:
            object.__setattr__(self, "sizes", tuple(self.sizes))


@dataclass(frozen=True)
class CheckSettings:
    """What a check leaves out (ignore: zones) or looks at alone (region: one zone).

    A zone is a selector (a str). Under Selenium, also a (By, value) locator or a WebElement; under Playwright, a Locator or an ElementHandle."""

    ignore: Sequence[Any] = ()
    region: Any = None


@dataclass(frozen=True)
class VisionCheck:
    name: str
    sizes: List[SentCheck]


@dataclass(frozen=True)
class VisionResults:
    test_name: str
    commit: str
    commit_url: str
    launches: List[LaunchResult]


def open(driver, settings: VisionSettings, env: Optional[Mapping[str, str]] = None) -> "VisionTest":  # noqa: A001 - the name of the Vision API
    """Opens a Vision test on the page of a test — a Selenium WebDriver or a Playwright page (sync API): one launch per size,
    the page at its own size when none is declared."""
    page = _page_driver(driver)
    gate = VisionGate.from_environment(os.environ if env is None else env)
    request = {}
    if settings.app is not None:
        request["appName"] = settings.app
    request.update(testKey=settings.id, testName=settings.name, commit=settings.commit, branch=settings.branch)
    for key, value in (("tag", settings.tag), ("baseBranch", settings.base_branch)):
        if value is not None:
            request[key] = value
    return VisionTest(page, Launches.open(gate, page, request, settings.sizes), settings.name, settings.commit)


def _page_driver(driver):
    """The adapter of the driver given, chosen by its type: neither Selenium nor Playwright is imported to read it."""
    if is_sync_page(driver):
        return PlaywrightPageDriver(driver)
    if is_async_page(driver):
        raise TypeError("delta_qa_vision.open takes a page of Playwright's sync API (playwright.sync_api.Page): "
                        "this page is of its async API — open it with sync_playwright(), or with the page fixture of pytest-playwright")
    if _is_selenium_driver(driver):
        return SeleniumPageDriver(driver)
    raise TypeError(f"delta_qa_vision.open takes a Selenium WebDriver or a Playwright page (playwright.sync_api.Page), got {type(driver).__name__}")


def _is_selenium_driver(driver) -> bool:
    remote = sys.modules.get("selenium.webdriver.remote.webdriver")
    if remote is not None and isinstance(driver, remote.WebDriver):
        return True
    firing = sys.modules.get("selenium.webdriver.support.event_firing_webdriver")
    return firing is not None and isinstance(driver, firing.EventFiringWebDriver)


class VisionTest:
    """An open Vision test: its checks, then its close, which waits for the verdict and raises when a launch is not passed."""

    def __init__(self, driver, launches: Launches, name: str, commit: str) -> None:
        self._driver = driver
        self._launches = launches
        self._name = name
        self._commit = commit
        self._names: Set[str] = set()
        self._closed: Optional[VisionResults] = None
        self._failure: Optional[BaseException] = None

    def check(self, name: str, settings: CheckSettings = CheckSettings()) -> VisionCheck:
        if not isinstance(name, str) or name == "":
            raise ValueError("A check of the Vision API needs its name, a text that is not empty")
        if self.is_closed:
            raise RuntimeError("check after close: this Vision test is closed — open another one")
        if name in self._names:
            raise DuplicateCheckNameError(name)
        self._names.add(name)
        region = [] if settings.region is None else [settings.region]
        return VisionCheck(name, self._launches.check(self._driver, name, list(settings.ignore), region))

    @property
    def is_closed(self) -> bool:
        return self._closed is not None or self._failure is not None

    def close(self) -> VisionResults:
        """Closes the launches and waits for their verdict; a second call gives the same results, or raises the same failure."""
        if self._failure is not None:
            raise self._failure
        if self._closed is not None:
            return self._closed
        try:
            read = self._launches.close()
        except Exception as error:  # the failure of the close is kept for a second call, then raised again
            self._failure = error
            raise
        results = VisionResults(self._name, self._commit, commit_url(read[0], self._commit), read)
        if any(launch.result not in _PASSING for launch in read):
            self._failure = VisionTestFailedError(results)
            raise self._failure
        self._closed = results
        return results

    def __enter__(self) -> "VisionTest":
        return self

    def __exit__(self, kind, error, trace) -> None:
        if kind is None:
            self.close()
        # A test that already failed keeps its own error: the launches stay open, closed by Delta-QA after its delay.
