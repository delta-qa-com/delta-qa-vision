"""What the SDK throws, the same refusals as every Vision SDK: a test catches each by its class."""

from __future__ import annotations

from typing import Any, Mapping, Optional


class DeltaQaConfigurationError(Exception):
    """The environment does not let the SDK reach Delta-QA: a variable is missing or wrong — named, never its value."""

    def __init__(self, message: str, variable: str) -> None:
        super().__init__(message)
        self.variable = variable


class DeltaQaApiError(Exception):
    """A refusal answered by Delta-QA, or an answer the SDK cannot read: its code, and the ticket to quote. Never the API key."""

    def __init__(self, message: str, status: int, code: Optional[str] = None, ticket: Optional[str] = None,
                 params: Optional[Mapping[str, Any]] = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.ticket = ticket
        self.params = dict(params or {})


class DeltaQaUnreachableError(Exception):
    """Delta-QA could not be reached: no answer came, the network said why (its cause)."""


class LaunchResultTimeoutError(Exception):
    """The wait for the result of a closed launch ran out: Delta-QA still compares it; the launch keeps running there."""

    def __init__(self, launch_id: str, timeout_s: float, last_result: Optional[str]) -> None:
        last = "" if last_result is None else f" (last read: {last_result})"
        super().__init__(f"Delta-QA has not decided launch {launch_id} within {int(timeout_s * 1000)} ms{last}: the launch keeps running on Delta-QA")
        self.launch_id = launch_id


class ResourceUnreadableError(Exception):
    """A resource the page cites could not be read, for another reason than the network: nothing is sent."""

    def __init__(self, url: str, reason: str) -> None:
        super().__init__(f"The resource {url} could not be read: {reason}")
        self.url = url


class ResourceTooLargeError(Exception):
    """A resource is larger than Delta-QA admits in a check: nothing is sent."""

    def __init__(self, url: str, size: int, limit: int) -> None:
        super().__init__(f"The resource {url} weighs {size} bytes, more than the {limit} bytes Delta-QA admits")


class ZoneNotFoundError(Exception):
    """A zone of a check designates no element of the page: nothing is sent."""

    def __init__(self, kind: str, zone: str, size: Optional[str]) -> None:
        at = "" if size is None else f" at the size {size}"
        super().__init__(f"The zone to {kind} {zone} designates no element of the page{at}")


class UnsupportedDensityError(Exception):
    """The browser of the test is not at a device pixel ratio of 1: Delta-QA compares pages at a device pixel ratio of 1 only. Nothing is sent."""

    def __init__(self, device_pixel_ratio: float) -> None:
        super().__init__(f"The browser of the test is at a device pixel ratio of {device_pixel_ratio}: Delta-QA compares pages at a device pixel ratio of 1 only"
                         " — give the browser --force-device-scale-factor=1")


class UnsupportedBrowserError(Exception):
    """The browser of the test is not Chrome, Chromium or Edge, the browsers Delta-QA Vision captures a page in: nothing is opened."""

    code = "DELTAQA_UNSUPPORTED_BROWSER"

    def __init__(self, browser: str) -> None:
        super().__init__(f"Delta-QA Vision captures the page in Chrome, Chromium or Edge. This test runs in {browser}: run it under Chrome.")


class DuplicateCheckNameError(ValueError):
    """A check of the Vision test already has this name: the name pairs a check with its reference. Nothing is taken."""

    def __init__(self, name: str) -> None:
        super().__init__(f"The Vision test already has a check named {name}: give each check of a test its own name")


class VisionTestFailedError(AssertionError):
    """A launch of the Vision test was not passed: a difference awaits a judgment, or Delta-QA failed it."""

    def __init__(self, results: Any) -> None:
        launches = ", ".join(f"{launch.size} {launch.result}" for launch in results.launches)
        super().__init__(f"Delta-QA did not pass the Vision test {results.test_name}: {launches} — judge it in Delta-QA: {results.commit_url}")
        self.results = results
