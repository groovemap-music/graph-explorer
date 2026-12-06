"""Keep host network changes away from a page under test.

Chrome watches the host's interfaces and, when one gains or loses an address, fails every request
still waiting for a connection with net::ERR_NETWORK_CHANGED, loopback included. On a Linux host
that runs both Chrome and Docker, starting a container is such a change: the new veth gets its IPv6
link-local address a moment after `docker run` returns, which is while the first page is loading.
Any other container or network on the host does the same at a time this suite cannot control.

Relaying the origin's requests through Playwright's own HTTP client means Chrome opens no socket for
them, so it has nothing to abort. Status, headers (CSP included) and body are the origin's, and a
request the origin refuses or cannot answer still fails in the page.
"""

from __future__ import annotations

from typing import TYPE_CHECKING

from playwright.sync_api import Error as PlaywrightError


if TYPE_CHECKING:
    from playwright.sync_api import BrowserContext, Route


def _relay(route: Route) -> None:
    try:
        response = route.fetch(max_redirects=0)
    except PlaywrightError:
        route.abort("failed")
        return
    route.fulfill(response=response)


def relay_origin(context: BrowserContext, origin: str) -> None:
    """Serve every request the context makes to `origin` through the relay."""
    context.route(f"{origin}/**", _relay)
