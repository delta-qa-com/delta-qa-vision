"""The Vision gate of one Delta-QA server: one method per route of openapi/v1.yaml the SDK calls — the gate
of every Vision SDK. The key leaves only in the Authorization header, taken out of every text an error shows."""

from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Mapping, Optional

from .errors import DeltaQaApiError, DeltaQaConfigurationError, DeltaQaUnreachableError

API_PATH = "/api/vision/v1"
API_KEY_VARIABLE = "DELTAQA_API_KEY"
SERVER_URL_VARIABLE = "DELTAQA_SERVER_URL"
SAAS_SERVER_URL = "https://api.delta-qa.com"
_KEY_SHOWN_AS = "[API key]"
_HEADER_SAFE = re.compile(r"^[\x21-\x7e]+$")


def api_key_of(env: Mapping[str, str]) -> str:
    variable = API_KEY_VARIABLE
    if variable not in env:
        raise DeltaQaConfigurationError(f"No Delta-QA API key: set {variable} to an API key of your workspace — Settings → Workspace → API keys in Delta-QA", variable)
    key = env[variable]
    if key == "":
        raise DeltaQaConfigurationError(f"{variable} is set but empty: give it an API key of your workspace", variable)
    if not _HEADER_SAFE.match(key):
        raise DeltaQaConfigurationError(
            f"{variable} holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone", variable)
    return key


def server_url_of(env: Mapping[str, str]) -> str:
    value = env.get(SERVER_URL_VARIABLE)
    if value is None:
        return SAAS_SERVER_URL
    parsed = urllib.parse.urlparse(value)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise DeltaQaConfigurationError(
            f'{SERVER_URL_VARIABLE} is not an http(s) address: "{value}" — give the root of the Delta-QA server, e.g. {SAAS_SERVER_URL}',
            SERVER_URL_VARIABLE)
    return value.rstrip("/")


class VisionGate:
    def __init__(self, server_url: str, api_key: str) -> None:
        self.server_url = server_url
        self.__api_key = api_key

    @classmethod
    def from_environment(cls, env: Mapping[str, str]) -> "VisionGate":
        return cls(server_url_of(env), api_key_of(env))

    def __repr__(self) -> str:
        return f"VisionGate({self.server_url})"

    def open_launch(self, request: Mapping[str, Any]) -> Dict[str, Any]:
        return self._json(*self._call("POST", "/launches", _json_of(request), "application/json"))

    def declare_resources(self, sha256: List[str]) -> List[str]:
        return list(self._json(*self._call("POST", "/resources/missing", _json_of({"sha256": sha256}), "application/json"))["sha256"])

    def send_resource(self, sha256: str, content_type: str, data: bytes, url: str) -> None:
        self._call("PUT", f"/resources/{urllib.parse.quote(sha256, safe='')}", data, content_type, subject=f"the resource {url}")

    def add_check(self, launch_id: str, request: Mapping[str, Any]) -> Dict[str, Any]:
        return self._json(*self._call("POST", f"/launches/{urllib.parse.quote(launch_id, safe='')}/checks", _json_of(request), "application/json"))

    def close_launch(self, launch_id: str) -> None:
        self._call("POST", f"/launches/{urllib.parse.quote(launch_id, safe='')}/close", None, None)

    def read_launch(self, launch_id: str, timeout_s: float) -> Dict[str, Any]:
        return self._json(*self._call("GET", f"/launches/{urllib.parse.quote(launch_id, safe='')}", None, None, timeout_s=timeout_s))

    def _call(self, method: str, path: str, body: Optional[bytes], content_type: Optional[str], subject: Optional[str] = None,
              timeout_s: float = 300.0):
        url = f"{self.server_url}{API_PATH}{path}"
        request = urllib.request.Request(url, data=body, method=method,
                                         headers={"Accept": "application/json", "Authorization": f"Bearer {self.__api_key}"})
        if content_type is not None:
            request.add_header("Content-Type", content_type)
        try:
            with urllib.request.urlopen(request, timeout=timeout_s) as response:
                status, text = response.status, response.read().decode("utf-8")
        except urllib.error.HTTPError as refused:
            with refused:
                status, text = refused.code, refused.read().decode("utf-8", "replace")
        except (urllib.error.URLError, OSError) as error:
            raise DeltaQaUnreachableError(self._shown(f"Delta-QA unreachable: {method} {url} — {error}")) from error
        call = (method, urllib.parse.urlparse(url).path, status, text)
        if status < 200 or status >= 300:
            raise self._refusal(*call, subject)
        return call

    def _json(self, method: str, path: str, status: int, text: str) -> Dict[str, Any]:
        try:
            return json.loads(text)
        except ValueError:
            # The parsing error quotes the body, which may echo the key: the message shows the body, the key taken out — never its cause.
            raise DeltaQaApiError(self._shown(f"Delta-QA answered {method} {path} with HTTP {status} and a body that is not JSON — {text}"),
                                  status) from None

    def _refusal(self, method: str, path: str, status: int, text: str, subject: Optional[str]) -> DeltaQaApiError:
        about = "" if subject is None else f" ({subject})"
        prefix = f"Delta-QA refused {method} {path}{about}: HTTP {status}"
        try:
            body = json.loads(text)
        except ValueError:
            body = None
        if not isinstance(body, dict) or not isinstance(body.get("code"), str):
            return DeltaQaApiError(self._shown(f"{prefix} — {text}"), status)
        params = body.get("params") if isinstance(body.get("params"), dict) else {}
        details = f" {json.dumps(params, separators=(',', ':'), ensure_ascii=False)}" if params else ""
        meaning = f" — {body['message']}" if body.get("message") else ""
        ticket = f" (ticket {body['ticket']})" if body.get("ticket") else ""
        return DeltaQaApiError(self._shown(f"{prefix} {body['code']}{meaning}{details}{ticket}"), status, body["code"], body.get("ticket"), params)

    def _shown(self, text: str) -> str:
        return text.replace(self.__api_key, _KEY_SHOWN_AS)


def _json_of(value: Any) -> bytes:
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
