"""E2E: browser requests reach the Catalog API through explore/explore.py, the real proxy.

The E2E session runs explore.explore:app with API_BASE_URL pointed at the mock catalog, which serves
no static files. A page that loads and answers its /api/* calls has therefore been through the proxy.
"""

from __future__ import annotations

import pytest
from playwright.sync_api import Page, expect

from tests.e2e.sse import complete_events
from tests.explore_test_app import MOCK_SLASHED_CATALOG_NUMBER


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


@pytest.mark.e2e
@pytest.mark.parametrize(("name", "node_type"), [("AC/DC", "artist"), ("Funk / Soul", "genre")])
def test_a_node_with_a_slash_in_its_name_opens_through_the_proxy(page: Page, explore_url: str, name: str, node_type: str) -> None:
    # The browser sends the slash as %2F. The proxy used to match the decoded path, see one segment
    # too many and refuse it before the catalog was asked; the panel then read "No details available".
    page.goto(explore_url)
    with page.expect_response(lambda r: "/api/node/" in r.url) as answered:
        page.evaluate("([name, type]) => window.exploreApp._onNodeClick(name, type)", [name, node_type])
    assert answered.value.status == 200
    expect(page.locator("#infoPanelTitle")).to_have_text(name, timeout=5000)
    expect(page.locator("#infoPanelBody")).not_to_contain_text("No details available")


@pytest.mark.e2e
def test_a_catalogue_number_with_a_slash_resolves_through_the_proxy(page: Page, explore_url: str) -> None:
    page.goto(explore_url)
    page.locator('.nav-link[data-pane="search"]').click()
    page.locator('[data-search-mode="catalog_number"]').click()

    page.locator("#searchPaneInput").fill(MOCK_SLASHED_CATALOG_NUMBER)
    with page.expect_response(lambda r: "/api/lookup/" in r.url) as answered:
        page.locator("#searchPaneInput").press("Enter")
    assert answered.value.status == 200

    cards = page.locator(".search-result-card")
    expect(cards.first).to_be_visible(timeout=10_000)
    expect(cards.first.locator(".search-result-name")).to_have_text("Never Gonna Give You Up")
    expect(cards.first.locator(".search-resolved-by")).to_have_text("resolved by catalogue number")


@pytest.mark.e2e
def test_a_lookup_the_proxy_refuses_is_not_told_as_a_missing_record(page: Page, explore_url: str) -> None:
    # A dot segment beside the slash is refused by the proxy itself, so nobody looked the record up.
    page.goto(explore_url)
    page.locator('.nav-link[data-pane="search"]').click()
    page.locator('[data-search-mode="catalog_number"]').click()

    page.locator("#searchPaneInput").fill("WARP/..")
    with page.expect_response(lambda r: "/api/lookup/" in r.url) as answered:
        page.locator("#searchPaneInput").press("Enter")
    assert answered.value.status == 404

    results = page.locator("#searchResults")
    expect(results).to_contain_text("Could not look that up", timeout=10_000)
    expect(results).not_to_contain_text("No release")
