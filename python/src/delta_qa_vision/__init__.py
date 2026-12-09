"""Delta-QA Vision for Python: a Selenium or Playwright test (Chrome, Chromium, Edge) sends its pages to Delta-QA, one check at a time.

    vision = delta_qa_vision.open(driver_or_page, VisionSettings(id="checkout", name="Checkout", commit=sha, branch=branch))
    vision.check("Cart", CheckSettings(ignore=["#now"]))

Delta-QA compares each check in the background: the last step of the CI reads the result of the commit
(npx @delta-qa/vision wait --commit <sha>).
"""

from __future__ import annotations

import os
import sys
from dataclasses import dataclass
from typing import Any, List, Mapping, Optional, Sequence

from ._gate import VisionGate
from ._relay import Checks, SentCheck, Size
from ._playwright import PlaywrightPageDriver, is_async_page, is_sync_page
from ._selenium import SeleniumPageDriver
from .errors import (DeltaQaApiError, DeltaQaConfigurationError, DeltaQaUnreachableError, ResourceTooLargeError,
                     ResourceUnreadableError, UnsupportedBrowserError, UnsupportedDensityError, ZoneNotFoundError)

__all__ = ["open", "VisionSettings", "CheckSettings", "VisionTest", "VisionCheck", "Size", "SentCheck",
           "DeltaQaApiError", "DeltaQaConfigurationError", "DeltaQaUnreachableError",
           "ResourceTooLargeError", "ResourceUnreadableError", "UnsupportedBrowserError", "UnsupportedDensityError", "ZoneNotFoundError"]


def _require_text(value: Any, setting: str, optional: bool = False) -> None:
    if value is None and optional:
        return
    if not isinstance(value, str) or value == "":
        none = ", or None when there is none" if optional else ""
        raise ValueError(f"The setting {setting} of a Vision test is a text that is not empty{none}")


@dataclass(frozen=True, kw_only=True)
class VisionSettings:
    """A Vision test: its id (what recognises it across runs), its name, the commit and the branch it tests; its tag and base branch.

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


def open(driver, settings: VisionSettings, env: Optional[Mapping[str, str]] = None) -> "VisionTest":  # noqa: A001 - the name of the Vision API
    """Prepares a Vision test on the page of a test — a Selenium WebDriver or a Playwright page (sync API): its settings, the
    environment read in its browser, the page at its own size when no size is declared. Nothing is sent: each check is sent alone."""
    page = _page_driver(driver)
    gate = VisionGate.from_environment(os.environ if env is None else env)
    test = {}
    if settings.app is not None:
        test["appName"] = settings.app
    test.update(testKey=settings.id, testName=settings.name, commit=settings.commit, branch=settings.branch)
    for key, value in (("tag", settings.tag), ("baseBranch", settings.base_branch)):
        if value is not None:
            test[key] = value
    return VisionTest(page, Checks.of(gate, page, test, settings.sizes))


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
    """A Vision test: each check is sent alone, one per size. Nothing opens or closes it; the with block is kept for the tests
    that use it, and sends nothing when it ends."""

    def __init__(self, driver, checks: Checks) -> None:
        self._driver = driver
        self._checks = checks

    def check(self, name: str, settings: CheckSettings = CheckSettings()) -> VisionCheck:
        """Takes the page at each size and sends it as the check of this name; Delta-QA compares it in the background. A name
        sent again in the test is sent again: the last check of a name replaces the former one."""
        if not isinstance(name, str) or name == "":
            raise ValueError(f"A check of the Vision API needs its name, a text that is not empty, got {name!r}")
        region = [] if settings.region is None else [settings.region]
        return VisionCheck(name, self._checks.check(self._driver, name, list(settings.ignore), region))

    def __enter__(self) -> "VisionTest":
        return self

    def __exit__(self, kind, error, trace) -> None:
        """Nothing to close: every check was sent when it was taken."""
