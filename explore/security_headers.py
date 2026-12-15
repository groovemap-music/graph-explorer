"""Security response headers for every response graph-explorer sends.

graph-explorer is the public edge, and its page holds Delete Account and the 2FA controls, so
no other site may frame it, and the browser must not run script it did not ship.
"""

import base64
import hashlib
import re
from typing import TYPE_CHECKING

from starlette.datastructures import MutableHeaders


if TYPE_CHECKING:
    from pathlib import Path

    from starlette.types import ASGIApp, Message, Receive, Scope, Send


_INLINE_SCRIPT = re.compile(r"<script(?P<attrs>[^>]*)>(?P<body>.*?)</script>", re.DOTALL | re.IGNORECASE)


def inline_script_hashes(static_dir: Path) -> list[str]:
    """CSP `'sha256-...'` sources for every inline script in the shipped HTML pages.

    Hashing the scripts the pages actually contain lets script-src drop 'unsafe-inline': an
    injected inline script has no matching hash and does not run, while the theme bootstrap, the
    Alpine store and the import map still do. Editing one of those scripts changes its hash here
    on the next start, so nothing is kept in sync by hand.
    """
    hashes: set[str] = set()
    for page in sorted(static_dir.glob("*.html")):
        for match in _INLINE_SCRIPT.finditer(page.read_text(encoding="utf-8")):
            if "src=" in match.group("attrs").lower():
                continue
            digest = hashlib.sha256(match.group("body").encode("utf-8")).digest()
            hashes.add(f"'sha256-{base64.b64encode(digest).decode('ascii')}'")
    return sorted(hashes)


def build_csp(script_hashes: list[str]) -> str:
    """The Content-Security-Policy value.

    'unsafe-eval' is needed by the standard Alpine build, which compiles the x-data/@click
    expressions in index.html with `new Function`. Dropping it means moving to Alpine's CSP build
    and rewriting those expressions as registered components. style-src keeps 'unsafe-inline'
    for the style="" attributes in the markup and the style elements Plotly and d3 insert.
    """
    script_src = " ".join(["'self'", "'unsafe-eval'", *script_hashes])
    directives = [
        "default-src 'self'",
        f"script-src {script_src}",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "font-src 'self'",
        "connect-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
    ]
    return "; ".join(directives)


class SecurityHeadersMiddleware:
    """Set the security headers on every HTTP response, without overriding one already set."""

    def __init__(self, app: ASGIApp, *, static_dir: Path) -> None:
        self.app = app
        self.headers = {
            "Content-Security-Policy": build_csp(inline_script_hashes(static_dir)),
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "strict-origin-when-cross-origin",
        }

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                for name, value in self.headers.items():
                    if name not in headers:
                        headers[name] = value
            await send(message)

        await self.app(scope, receive, send_with_headers)
