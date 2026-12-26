"""Cache headers for the static assets that change only with a release.

`/vendor` (scripts, fonts) and `/brand` (icons, tokens) are rebuilt with the image and nothing else
changes them, yet the static handler sends no `Cache-Control`, so a browser re-fetches megabytes it
already holds on every visit. A day is long enough to cover a session and a return the next
morning, and short enough that a release reaches everyone within a day; once it expires the
browser revalidates with the ETag the static handler already sends, and gets a 304.
"""

from typing import TYPE_CHECKING

from starlette.datastructures import MutableHeaders


if TYPE_CHECKING:
    from starlette.types import ASGIApp, Message, Receive, Scope, Send


CACHED_PREFIXES = ("/vendor/", "/brand/")
CACHE_CONTROL = "public, max-age=86400"


class StaticCacheMiddleware:
    """Send `Cache-Control` on successful `/vendor` and `/brand` responses, unless one is already set."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not scope["path"].startswith(CACHED_PREFIXES):
            await self.app(scope, receive, send)
            return

        async def send_with_cache_control(message: Message) -> None:
            if message["type"] == "http.response.start" and message["status"] in {200, 206, 304}:
                headers = MutableHeaders(scope=message)
                if "cache-control" not in headers:
                    headers["Cache-Control"] = CACHE_CONTROL
            await send(message)

        await self.app(scope, receive, send_with_cache_control)
