"""E2E: browser requests reach the Catalog API through explore/explore.py, the real proxy.

The E2E session runs explore.explore:app with API_BASE_URL pointed at the mock catalog, which serves
no static files. A page that loads and answers its /api/* calls has therefore been through the proxy.
"""

from __future__ import annotations

import pytest
from playwright.sync_api import Page, expect

from tests.e2e.sse import complete_events


@pytest.mark.e2e
def test_api_request_carries_what_only_the_proxy_adds(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    response = page.request.get(f"{explore_url}/api/nlq/status")

    assert response.ok
    assert response.json() == {"enabled": True}
    # The mock saw an x-forwarded-for: the proxy sets it from the peer, the browser never does.
    assert response.headers["x-mock-forwarded-for"] == "127.0.0.1"
    # The mock sends no security headers; the real app's middleware adds them to every response.
    assert response.headers["x-content-type-options"] == "nosniff"


@pytest.mark.e2e
def test_an_operation_outside_the_catalog_contract_is_refused_by_the_proxy(page: Page, explore_url: str) -> None:
    page.goto(explore_url)

    # The mock answers a DELETE of a GET-only route with 405: the 404 is the proxy's contract check.
    assert page.request.delete(f"{explore_url}/api/search").status == 404


@pytest.mark.e2e
def test_the_ask_stream_arrives_in_the_page_chunk_by_chunk(page: Page, explore_url: str) -> None:
    page.goto(explore_url)

    chunks = page.evaluate(
        """async (url) => {
            const response = await fetch(url, {
                method: "POST",
                headers: {"content-type": "application/json"},
                body: JSON.stringify({query: "slow stream"}),
            });
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            const seen = [];
            const start = performance.now();
            for (;;) {
                const {done, value} = await reader.read();
                if (done) break;
                seen.push({at: performance.now() - start, text: decoder.decode(value, {stream: true})});
            }
            return {type: response.headers.get("content-type"), seen};
        }""",
        f"{explore_url}/api/nlq/query",
    )

    assert chunks["type"].startswith("text/event-stream")
    # A reader may split the stream anywhere, so count complete events, not chunks: an event has
    # arrived with the chunk that completes it.
    events = complete_events(chunks["seen"])
    assert [e["event"] for e in events] == ["actions", "progress", "result"]
    # The mock pauses 0.4 s between events: a buffering proxy would deliver the first one with the last.
    assert events[-1]["at"] - events[0]["at"] > 500


@pytest.mark.e2e
def test_the_ask_pill_answers_through_the_proxy(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    page.locator('[data-testid="nlq-pill-collapsed"]').click()
    field = page.locator('[data-testid="nlq-pill-input"]')
    field.fill("slow stream")
    field.press("Enter")

    expect(page.locator('[data-testid="nlq-pill-answer"]')).to_contain_text("Mock graph answer", timeout=15_000)
